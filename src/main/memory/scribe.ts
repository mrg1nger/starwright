import { MEMORY_CATEGORIES, type MemoryCategory } from '@shared/types'
import { detectSecrets } from '@shared/secretPatterns'
import { runHelperJob, type JsonSchema } from '../helpers/helperJob'
import { memoryDb } from './paths'
import { recentNotableCommands } from './commands'
import {
  carryFactFiles,
  carryFactLinks,
  factUsesBetween,
  forgetFact,
  getFact,
  getMeta,
  GLOBAL_SCOPE,
  handoffsFinishedBetween,
  judgeFactUses,
  listFacts,
  outdatedNotes,
  outdatedSuffix,
  recentHandoffs,
  recentMessages,
  recordMiss,
  rememberFact,
  setMeta,
  type MissKind
} from './store'
import { closestFact, recallFacts } from './meaning'
import { linkFact } from './links'
import { learnedFrom } from './context'
import { coverage, isThrowawayProcedure, procedureName, usesTestKey } from './wording'

/**
 * Saved again in other words, this alike (by meaning, 1 = the same) and keeping the old wording's
 * details, a new fact replaces the old one instead of sitting beside it. Measured on real memory:
 * the same fact saved twice scored 0.986-0.988, other wordings of one fact 0.948-0.953, and related
 * but different facts up to 0.932. Below this, the health check suggests a merge for the user to approve.
 */
export const SAME_FACT = 0.97
/** Share of the old fact's words the new one must keep to replace it. */
const KEEPS_DETAILS = 0.9

// After each request, a cheap background pass (the local or API model, or Haiku) decides what (if anything) is worth
// remembering. Having Claude and Codex do it themselves cost each of them an
// extra step per request, and depended on them remembering to.

export interface TurnRecord {
  /** What the user asked, in their words. */
  request: string
  /** The assistant's replies during the request. */
  replies: string[]
  /** Short labels of what was done ("Edited src/player.js"). */
  actions: string[]
  stopped: boolean
  hadError: boolean
  /** Commands that were run (secrets already scrubbed), for saving how things are done. */
  commands?: string[]
  /** The last look before a fresh session: save everything a newcomer would need. */
  thorough?: boolean
  /** The project files the request changed, for linking what is saved to them. */
  files?: string[]
  projectPath?: string
  /** When the request started: facts written since then mattered in it. */
  startedAt?: string
  /** When it finished (set when it's handed to the note-taker, if not before). */
  endedAt?: string
  /** What helpers (Codex, the API model, the local model) said was worth knowing, from their hand-offs in this request. */
  learned?: string[]
}

export interface ScribeResult {
  added: number
  updated: number
  forgotten: number
  /** Facts given in the request that the note-taker judged, and how many of them mattered. */
  judged?: number
  relevant?: number
  /** The user told an agent something memory already held, by kind. */
  misses?: Partial<Record<MissKind, number>>
}

/** A request's start and end (ISO). */
interface Window {
  start: string
  end: string
}

/** Recent requests' windows, newest last: a fact given in one of them was in front of the agent. */
const WINDOWS_KEPT = 3
const windowsKey = (projectId: string): string => `scribe_windows:${projectId}`

const FILES: JsonSchema = {
  type: 'array',
  items: { type: 'string' },
  description: 'Paths from FILES CHANGED that this fact is about; [] if none or unsure'
}

const SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    add: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          category: { type: 'string', enum: [...MEMORY_CATEGORIES] },
          key: { type: 'boolean' },
          global: { type: 'boolean' },
          files: FILES,
          // Forces a decision: a one-off instruction for this task isn't a preference.
          standing: {
            type: 'boolean',
            description:
              'true only if the user stated this as how things should generally be (always/never/I prefer), not as an instruction for this one task'
          }
        },
        required: ['text', 'category', 'key', 'global', 'files', 'standing'],
        additionalProperties: false
      }
    },
    update: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          text: { type: 'string' },
          files: FILES,
          fromUser: { type: 'boolean', description: 'true if the correction comes from what the USER said, false if from the work (files, commands, results)' }
        },
        // fromUser left out of required: a model that skips it mustn't cost the correction.
        required: ['id', 'text', 'files'],
        additionalProperties: false
      }
    },
    relevant: {
      type: 'array',
      items: { type: 'string' },
      description: 'Ids from FACTS THE ASSISTANT WAS GIVEN that bear on this exchange; [] if none'
    },
    told: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          correcting: {
            type: 'boolean',
            description: 'true if the user is putting the assistant right or reminding it; false if they only mention it up front'
          }
        },
        required: ['id', 'correcting'],
        additionalProperties: false
      },
      description: "Known facts the USER's own message says again; usually []"
    },
    forget: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, reason: { type: 'string' } },
        required: ['id', 'reason'],
        additionalProperties: false
      }
    }
  },
  required: ['add', 'update', 'forget', 'relevant', 'told'],
  additionalProperties: false
}

interface Plan {
  add: { text: string; category: MemoryCategory; key: boolean; global: boolean; files?: string[]; standing: boolean }[]
  update: { id: string; text: string; files?: string[]; fromUser?: boolean }[]
  forget: { id: string; reason: string }[]
  relevant?: string[]
  told?: { id: string; correcting: boolean }[]
}

/** The user's words that make something a standing rule rather than a request for this one task. */
const STANDING = /\b(always|never|from now on|prefer|every time|whenever|by default|as a rule|rules?|in (this|the) project|house style|don't ever|do not ever)\b/i

/** What the assistant says when something went wrong or nearly did. */
const INCIDENT = /\b(you should know|heads up|be careful|accidentally|by mistake|wiped|deleted .{0,40}by|data loss|went wrong|security (issue|risk|hole|problem)|real (problem|bug|risk))\b/i

/** A request with lessons in it: helpers' findings, or the assistant reporting a mistake or risk. */
export function hasLessons(turn: Pick<TurnRecord, 'learned' | 'replies'>): boolean {
  return !!turn.learned?.length || turn.replies.some((r) => INCIDENT.test(r))
}

/** Room for a little more when there are lessons to keep (3 otherwise, 8 before a fresh session). */
function changeLimit(turn: TurnRecord): number {
  if (turn.thorough) return MAX_CHANGES_THOROUGH
  return hasLessons(turn) ? MAX_CHANGES + 2 : MAX_CHANGES
}

/** At most this many "told again" a request: more is the note-taker misreading it. */
const MAX_TOLD = 3

const MAX_CHANGES = 3
const MAX_CHANGES_THOROUGH = 8

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function buildPrompt(turn: TurnRecord, known: string[], given: string[] = []): string {
  const actions = turn.actions.length ? turn.actions.slice(-25).join('\n') : '(none)'
  // Runs with a test key were for trying it out: never material for how the project is run.
  const real = (turn.commands ?? []).filter((c) => !usesTestKey(c))
  const commands = real.length ? real.slice(-25).join('\n') : ''
  const files = turn.files?.length ? turn.files.slice(0, 30).join('\n') : ''
  const limit = changeLimit(turn)
  const replies = turn.replies.map((r) => clip(r, 2500)).join('\n---\n') || '(no reply)'
  return `You keep the long-term memory of a software project that an AI coding assistant works on. After each exchange you decide what, if anything, is worth remembering for future sessions.

Worth remembering: what the project is; how to run, build, test or deploy it; decisions that were made and why; the user's standing preferences and rules; non-obvious pitfalls; naming and structure conventions that were agreed.
Always worth a "gotcha": something the assistant reports went wrong or nearly did (a mistake it caught, something deleted or broken by accident, a security risk found in review). Save how to avoid it next time, in one sentence, unless it is already known.
Not worth remembering: the task itself or its progress ("added a button"); things anyone can see in the code; temporary state; anything uncertain or guessed; anything already known; secrets, keys or passwords of any kind.

Procedures: if COMMANDS THAT WERE RUN show a multi-step routine that worked and that the project is really run by (a deploy, release, restart, backup, restore, migration, the test suite), save it as ONE fact in category "setup" that begins "Procedure - <name>:" and gives the commands in order exactly as run, plus what showed it succeeded (for example the check that came back fine). Use only commands that appear in that list, never invent steps, and refer to keys or passwords by their environment variable name, never their value. If a procedure with that name is already known, update it only when the working steps differ. A procedure fact can be up to 800 characters and is never "key". Steps that were only for trying something out are not procedures: starting it with a test key, wiping data to start again, killing a process left over, a one-off check. Leave such steps out of a procedure too, even when they came before the real routine. A procedure is what the user would run themselves (an npm script, a deploy), not the assistant's own check with a temporary server or temporary data.
Be conservative: most exchanges produce nothing, so return empty lists. One standalone sentence per fact (a procedure is the exception).
Record only what the exchange actually says or clearly shows. Never add details that weren't stated (ports, versions, file names, commands), even if they would be typical. When correcting a known fact, state only what is now known to be true: drop details that belonged to the old version (an old port, path or option) unless the exchange confirms they still hold.
A preference or rule counts only if the USER said it and it plainly applies beyond this one task. What the assistant chose to do is not a preference of the user's. Instructions for this task alone ("keep it tiny", "just acknowledge", "no code changes") are not preferences. Don't save the same idea twice in different words, and save at most ${limit} facts.
Only mark a fact "key" if it is the project's description, how to run it, or a standing rule the user gave.
Prefer correcting a known fact (update, using its id) over adding one that contradicts it; use forget when a known fact is now plainly untrue. A known fact marked "may be out of date" had its files changed a lot since it was saved: if this exchange shows what is true now, correct or forget it.
For every fact you add or update, list in files the paths from FILES CHANGED that it is about (none, if it isn't about particular files or there is no such list). "global" is only for the user's preferences that apply to ALL their projects. "key" is only for facts needed on almost every request. For each update, fromUser says whether the correction comes from what the USER said (true) or from the work: files, commands, results (false).

Two more judgements, about memory itself:
- relevant: of FACTS THE ASSISTANT WAS GIVEN (below, if any), the ids of those that bear on this exchange (it used them, or should have). [] if none did or none were given.
- told: known facts that the USER's own message says again, in their own words: something memory already said, with the same meaning, that the user told, reminded or corrected the assistant about. correcting is true when something went wrong for want of it: the assistant got it wrong, did something against it, asked, or it caused a failure, so the user repeats it ("like I said", "I told you", "no, it's…", "that failed because…"). correcting is false when the user simply includes it in a new request with nothing having gone wrong ("use tabs, as usual"). Only the user's words count, never what the assistant found or said. If what the user says differs from a known fact (the fact was wrong or is out of date), that's an update (or forget), never told. Usually [].

Known facts (id, category):
${known.length ? known.join('\n') : '(none yet)'}
${given.length ? `\nFACTS THE ASSISTANT WAS GIVEN in this request (found for it, or looked up):\n${given.join('\n')}\n` : ''}
The exchange:
USER: ${clip(turn.request, 3000)}
WHAT WAS DONE:
${actions}${files ? `\nFILES CHANGED:\n${files}` : ''}${commands ? `\nCOMMANDS THAT WERE RUN:\n${commands}` : ''}${
    turn.learned?.length
      ? `\nWHAT THE HELPERS FOUND OUT while doing hand-offs (Codex, the API model or the local model). Decide on each point: save it (usually as a gotcha) when it is a lasting, non-obvious fact about the project, or leave it when it is temporary or trivial (a port used for one check, a file that didn't exist yet, what was done):\n${turn.learned.map((l) => `- ${l}`).join('\n')}`
      : ''
  }
ASSISTANT'S REPLY:
${replies}${turn.thorough ? '\n\nThis is the last look before the conversation moves to a fresh session that will not remember any of it. Be thorough: save every durable thing a newcomer would need that is not already known (procedures, services and where they run, standing rules, decisions and why, non-obvious pitfalls), up to the limit.' : ''}`
}

/**
 * A last, thorough look at the recent conversation and the commands that were
 * run, before the chat moves into a fresh session (which keeps only what is
 * saved). Returns what it saved.
 */
export function runSavePass(projectId: string): Promise<ScribeResult> {
  const messages = recentMessages(memoryDb(), projectId, 24)
  // What the recent hand-offs said was worth knowing: the conversation alone doesn't show it.
  let learned: string[] = []
  try {
    learned = [...new Set(recentHandoffs(memoryDb(), projectId, 8).flatMap((h) => learnedFrom(h.report)))].slice(0, 12)
  } catch {
    learned = []
  }
  const users = messages.filter((m) => m.role === 'user').map((m) => clip(m.text, 600))
  const replies = messages.filter((m) => m.role !== 'user').map((m) => clip(m.text, 1200))
  return runScribe(projectId, {
    request: users.join('\n---\n'),
    replies: replies.slice(-10),
    actions: [],
    stopped: false,
    hadError: false,
    commands: recentNotableCommands(projectId, 25),
    thorough: true,
    learned
  })
}

const chains = new Map<string, Promise<unknown>>()

/** Decides and saves what's worth remembering from one request. One run per project at a time. */
export function runScribe(projectId: string, turn: TurnRecord): Promise<ScribeResult> {
  // Now, in order: the next request may start before this one's note-taking does.
  const endedAt = turn.endedAt ?? new Date().toISOString()
  const ended: TurnRecord = { ...turn, endedAt }
  const earlier = turn.startedAt && !turn.thorough ? takeWindow(projectId, { start: turn.startedAt, end: endedAt }) : []
  const run = (chains.get(projectId) ?? Promise.resolve()).then(() => scribe(projectId, ended, earlier))
  chains.set(
    projectId,
    run.catch(() => undefined)
  )
  return run
}

/** Records this request's window and returns the ones before it (newest last). Never throws. */
function takeWindow(projectId: string, current: Window): Window[] {
  try {
    const db = memoryDb()
    let before: Window[] = []
    try {
      const saved = JSON.parse(getMeta(db, windowsKey(projectId)) ?? '[]') as Window[]
      if (Array.isArray(saved)) before = saved.filter((w) => typeof w?.start === 'string' && typeof w?.end === 'string' && w.end <= current.start)
    } catch {
      before = []
    }
    setMeta(db, windowsKey(projectId), JSON.stringify([...before, current].slice(-WINDOWS_KEPT)))
    return before
  } catch {
    return []
  }
}

/**
 * Whether the user telling the assistant a fact again is memory failing, and how: `missed` when it
 * wasn't in front of the agent in the recent requests (search let it down), `ignored` when it was
 * (or it's a key fact, which every request has), `restated` when the user only said it up front.
 */
export function missKind(correcting: boolean, givenRecently: boolean): MissKind {
  if (!correcting) return 'restated'
  return givenRecently ? 'ignored' : 'missed'
}

async function scribe(projectId: string, turn: TurnRecord, earlier: Window[] = []): Promise<ScribeResult> {
  const result: ScribeResult = { added: 0, updated: 0, forgotten: 0 }
  if (turn.stopped || turn.hadError || !turn.request.trim()) return result
  const db = memoryDb()

  // What the helpers said was worth knowing, from the hand-offs that finished in this request.
  if (turn.startedAt && turn.endedAt && !turn.learned) {
    try {
      const learned = handoffsFinishedBetween(db, projectId, turn.startedAt, turn.endedAt).flatMap((h) => learnedFrom(h.report))
      if (learned.length) turn = { ...turn, learned: [...new Set(learned)].slice(0, 9) }
    } catch {
      // Without them, the note-taker sees Claude's side as before.
    }
  }

  // What the agents were given in this request, for judging whether it mattered.
  const window = turn.startedAt && turn.endedAt && !turn.thorough ? { start: turn.startedAt, end: turn.endedAt } : undefined
  const givenIds = window ? [...new Set(factUsesBetween(db, projectId, window.start, window.end).map((u) => u.factId))] : []
  const givenFacts = givenIds
    .flatMap((id) => {
      const f = getFact(db, id)
      return f && !f.forgottenAt ? [f] : []
    })
    .slice(0, 15)

  // The facts it might need to correct: what was given, key facts, and whatever the exchange touches.
  const seen = new Map<string, string>()
  const consider = (id: string, category: string, text: string, scope: string): void => {
    seen.set(id, `- [${id}] (${category}${scope === GLOBAL_SCOPE ? ', all projects' : ''}) ${clip(text, 220)}`)
  }
  for (const f of givenFacts) consider(f.id, f.category, f.text, projectId)
  for (const f of listFacts(db, projectId)) if (f.key) consider(f.id, f.category, f.text, projectId)
  for (const f of listFacts(db, GLOBAL_SCOPE)) if (f.key) consider(f.id, f.category, f.text, GLOBAL_SCOPE)
  const topic = `${turn.request} ${turn.replies.join(' ')}`.slice(0, 1500)
  // Not counted as a use: Starwright looking, not an agent needing them.
  for (const f of await recallFacts(db, projectId, topic, 15, false)) consider(f.id, f.category, f.text, projectId)

  // A fact that may be out of date says so, so this exchange can put it right.
  const outdated = outdatedNotes(db, [...seen.keys()])
  const known = [...seen.entries()].slice(0, 45).map(([id, line]) => `${line}${outdatedSuffix(outdated.get(id))}`)

  const answer = await runHelperJob({
    kind: 'scribe',
    // Something went wrong, or the helpers found things out: the lessons matter most here, so a
    // stronger model than the local one takes it when one is set up (on a real install the local
    // one let the biggest lesson of a build go, 2026-11-27).
    strong: hasLessons(turn),
    projectId,
    prompt: buildPrompt(turn, known, givenFacts.map((f) => `- [${f.id}] ${clip(f.text, 220)}`)),
    schema: SCHEMA
  })
  const plan = answer.structured as Plan | undefined
  if (!plan) return result

  // Memory's own record: what of what it gave mattered, and what the user had to say again.
  if (window && givenFacts.length && Array.isArray(plan.relevant)) {
    const ids = new Set(givenFacts.map((f) => f.id))
    const relevant = plan.relevant.filter((id) => ids.has(id))
    judgeFactUses(db, projectId, window.start, window.end, relevant)
    result.judged = givenFacts.length
    result.relevant = relevant.length
  }
  if (window && Array.isArray(plan.told)) {
    // In front of the agent lately: the requests before this one (a correction is about what came before).
    const from = earlier[0]?.start ?? new Date(Date.parse(window.start) - 2 * 3_600_000).toISOString()
    const recent = new Set(factUsesBetween(db, projectId, from, window.start).map((u) => u.factId))
    // A fact corrected or forgotten in this same pass was wrong, so the user wasn't repeating it.
    const done = new Set<string>([...plan.update.map((u) => u.id), ...plan.forget.map((f) => f.id)])
    for (const told of plan.told.slice(0, MAX_TOLD)) {
      const fact = typeof told?.id === 'string' ? getFact(db, told.id) : undefined
      if (!fact || fact.forgottenAt || !seen.has(fact.id) || done.has(fact.id)) continue
      done.add(fact.id)
      const kind = missKind(told.correcting === true, fact.key || recent.has(fact.id))
      try {
        recordMiss(db, projectId, fact.id, kind, turn.request)
        result.misses = { ...result.misses, [kind]: (result.misses?.[kind] ?? 0) + 1 }
      } catch (err) {
        console.warn('Recording a memory miss failed:', (err as Error).message)
      }
    }
  }

  const mine = (id: string): boolean => {
    const row = db.prepare('SELECT scope FROM facts WHERE id = ?').get(id) as { scope: string } | undefined
    return !!row && (row.scope === projectId || row.scope === GLOBAL_SCOPE)
  }
  const safe = (text: string): boolean => text.trim().length > 0 && detectSecrets(text).length === 0

  // What this run has written so far, so it doesn't write the same thing twice.
  const written: string[] = []
  const evidence = [turn.request, ...turn.replies, ...turn.actions, ...(turn.commands ?? []), ...(turn.learned ?? [])].join('\n')
  const maxChanges = changeLimit(turn)
  const changed = turn.files ?? []
  const link = (factId: string, text: string, chosen: string[] | undefined, scope: string): void => {
    // The user's preferences for every project aren't about this project's files.
    if (turn.projectPath && scope !== GLOBAL_SCOPE) linkFact(projectId, turn.projectPath, factId, text, Array.isArray(chosen) ? chosen : [], changed)
  }

  for (const raw of plan.update.slice(0, maxChanges)) {
    const old = getFact(db, raw.id)
    const text = grounded(raw.text, evidence)
    const item = { ...raw, text: text ?? raw.text }
    if (!old || text === null || !safe(item.text) || !mine(item.id)) continue
    // Retire the old wording (restorable from the Memory screen) rather than
    // overwriting it, so an automatic correction can always be undone.
    const row = db.prepare('SELECT scope FROM facts WHERE id = ?').get(item.id) as { scope: string }
    if (!forgetFact(db, item.id, item.fromUser === true ? 'corrected automatically (from what the user said)' : 'corrected automatically')) continue
    const saved = rememberFact(db, row.scope, item.text, 'scribe', { category: old.category, key: old.key }).fact
    db.prepare('UPDATE facts SET replaced_by = ? WHERE id = ? AND id != ?').run(saved.id, item.id, saved.id)
    carryFactFiles(db, item.id, saved.id)
    carryFactLinks(db, item.id, saved.id)
    link(saved.id, saved.text, item.files, row.scope)
    written.push(item.text)
    result.updated++
  }
  for (const item of plan.forget.slice(0, maxChanges)) {
    if (!mine(item.id)) continue
    if (forgetFact(db, item.id, `saved automatically: ${clip(item.reason, 120)}`)) result.forgotten++
  }
  for (const raw of plan.add.slice(0, maxChanges)) {
    const text = grounded(raw.text, evidence)
    if (text === null) continue
    const item = { ...raw, text }
    if (!safe(item.text)) continue
    // A "preference" the user only gave for this one task isn't one.
    if (item.category === 'preference' && !item.standing) continue
    // A feature the user asked for is a decision, not a standing rule, unless they said it as one.
    if (item.category === 'preference' && !item.global && !STANDING.test(turn.request)) item.category = 'decision'
    // A step for trying something out (a test key, wiping data to start again) isn't how the project is run.
    const procedure = procedureName(item.text) !== null
    if (procedure && (isThrowawayProcedure(item.text) || usesTestKey(item.text))) continue
    if (written.some((w) => overlap(w, item.text) >= 0.6)) continue
    const scope = item.global ? GLOBAL_SCOPE : projectId
    // Key facts are in every session's instructions, so a long one stays searchable instead of
    // being carried everywhere; a procedure is never key (it's found when a request needs it).
    const key = item.key && !procedure && item.text.length <= 400
    // Already saved in other words? The fuller wording replaces it (the old one can be restored).
    const same = await closestFact(db, scope, item.text)
    if (same && same.similarity >= SAME_FACT && coverage(same.fact.text, item.text) >= KEEPS_DETAILS && same.fact.text !== item.text) {
      if (!forgetFact(db, same.fact.id, 'saved again with more detail')) continue
      const saved = rememberFact(db, scope, item.text, 'scribe', { category: same.fact.category, key: !procedure && (same.fact.key || key) }).fact
      db.prepare('UPDATE facts SET replaced_by = ? WHERE id = ? AND id != ?').run(saved.id, same.fact.id, saved.id)
      carryFactFiles(db, same.fact.id, saved.id)
      carryFactLinks(db, same.fact.id, saved.id)
      link(saved.id, saved.text, item.files, scope)
      written.push(item.text)
      result.updated++
      continue
    }
    const saved = rememberFact(db, scope, item.text, 'scribe', { category: item.category, key }).fact
    link(saved.id, saved.text, item.files, scope)
    written.push(item.text)
    result.added++
  }
  return result
}

/**
 * Keeps a saved fact honest: every number in it (a port, a version, a size)
 * must appear in the exchange it came from. A clause with a number the
 * exchange never mentioned is dropped ("... which serves on port 5173" when
 * nobody said 5173); if the number is in the core of the fact, the fact is
 * rejected (null). Models fill in typical-looking details, and a wrong port
 * in memory misleads every later request.
 */
export function grounded(text: string, evidence: string): string | null {
  const numbers = [...new Set(text.match(/\b\d{2,}(?:\.\d+)*\b/g) ?? [])]
  const unsupported = numbers.filter((n) => !evidence.includes(n))
  if (!unsupported.length) return text
  let out = text
  for (const n of unsupported) {
    const escaped = n.replace(/\./g, '\\.')
    out = out.replace(new RegExp(`[,;(]\\s*[^,;()]*\\b${escaped}\\b[^,;()]*\\)?`, 'g'), '')
  }
  if (unsupported.some((n) => new RegExp(`\\b${n.replace(/\./g, '\\.')}\\b`).test(out))) return null
  out = out.replace(/\s+([.,;])/g, '$1').replace(/[,;\s]+$/, '').trim()
  if (!out) return null
  return /[.!?]$/.test(out) ? out : `${out}.`
}

/** Share of the shorter text's words that the other also has (1 = one contains the other). */
function overlap(a: string, b: string): number {
  const tokens = (t: string): Set<string> =>
    new Set((t.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !['the', 'and', 'for', 'with', 'that', 'this', 'are', 'was'].includes(w)))
  const x = tokens(a)
  const y = tokens(b)
  if (!x.size || !y.size) return 0
  let shared = 0
  for (const w of x) if (y.has(w)) shared++
  return shared / Math.min(x.size, y.size)
}

/**
 * A short summary of the conversation so far, to start a fresh Claude
 * session from. Written by Haiku from the saved history.
 */
export async function summarizeConversation(projectId: string): Promise<string> {
  const db = memoryDb()
  const messages = recentMessages(db, projectId, 60)
  if (!messages.length) return ''
  const handoffs = recentHandoffs(db, projectId, 4)
  const transcript = messages
    .map((m) => `${m.role === 'user' ? 'USER' : 'ASSISTANT'}: ${clip(m.text, 1200)}`)
    .join('\n\n')
  const work = handoffs.length
    ? `\n\nWork handed to Codex recently:\n${handoffs.map((h) => `- ${clip(h.brief, 160)} (${h.status})`).join('\n')}`
    : ''
  const answer = await runHelperJob({
    kind: 'summary',
    projectId,
    prompt: `Summarise this conversation between a user and an AI coding assistant, so a fresh session can pick it up without the history. At most 350 words, plain text, no greeting. Use these headings, leaving out any that are empty: STANDING RULES (anything the user said never to do, to leave alone, or always to do, quoted as closely as possible, including files or areas they said not to touch); IN PROGRESS (what was being worked on and what is left); DONE (briefly); DECISIONS (choices made and why, and user preferences that aren't obvious from the code); OPEN (questions or ideas the user raised that are unresolved). Be precise about names of files, features and settings. Don't repeat setup details (how to run it) that are saved elsewhere.\n\n${transcript}${work}`
  })
  return answer.text
}
