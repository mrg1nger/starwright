import { existsSync } from 'fs'
import type { VibeEvent } from '@shared/types'
import { codexNeverStarted, codexReport, runCodexExec } from '../cli/codexExec'
import { changeStats, takeSnapshot, type FileChange } from '../git/snapshots'
import { handoffContext } from '../memory/context'
import { memoryDb, memoryDbPath, memoryServerScriptPath } from '../memory/paths'
import { briefBlock } from '../memory/brief'
import { finishHandoff, getMeta, keyFactsBlock, setMeta, startHandoff } from '../memory/store'
import { verifyChanges } from '../review/checks'
import { getSettings } from '../settings/store'
import { workSettingsFor } from '../projects/work'
import { countsFromCodexEvents, recordUsage } from '../usage/tokens'
import { apiReady } from './routing'
import { claudeAtZero, fadersOf, localOnly } from '@shared/balance'
import { agentSecretEnv, helperSecretsNote } from '../secrets/vault'
import { isCommandJob } from '../local/commandJob'
import { runLocalAgent } from '../local/localAgent'
import { localRecall } from '../delegation/codexTool'
import { helperTempEnv } from '../delegation/helperTemp'
import { helperExtensionNote } from '../delegation/helperTools'
import { helperExtensions } from '../extensions/store'
import { chooseLeader, leaderAvailable, localMayStepIn } from './leader'

// When Claude's plan is used up, Codex takes the user's request directly:
// same chat, same memory, same checks, just without Claude in the middle.
// When Codex is out too, the API model does (if it's set up). With Claude's
// fader at Off, whoever the faders put first leads instead: Codex, the API
// model or the local model (chooseLeader in leader.ts).

const DELEGATION_TOOL_NAME = 'mcp__vibe_tools__run_codex_subtask'
const OWN_TOOL_NAMES = { local: 'mcp__vibe_tools__run_local_subtask', api: 'mcp__vibe_tools__run_api_subtask' } as const
const TIMEOUT_MS = 15 * 60_000
/** A whole request on Starwright's own agent: twice a hand-off's time (on the local model it grows further for a slow writer). */
const LOCAL_TAKEOVER_MS = 30 * 60_000

/** Per project: the Codex session takeovers continue, so follow-ups keep their context. */
const threads = new Map<string, { id: string; unsandboxed: boolean; turns: number; tokens: number }>()

/**
 * A Codex session is resumed for follow-ups, but every step re-reads all of
 * it, so one that has done a few requests or a lot of work starts over (the
 * key facts, relevant memories and recent hand-offs are given to the new one).
 */
const MAX_THREAD_TURNS = 3
const MAX_THREAD_TOKENS = 5_000_000

/** What Codex handled directly while Claude was out, kept (across restarts) for Claude's catch-up note. */
interface CatchUpItem {
  request: string
  outcome: string
  files: string[]
  /** The project as it was before this request, for a git diff against it. */
  snapshot?: string
}

const catchUpKey = (projectId: string): string => `catchup:${projectId}`

function readCatchUp(projectId: string): CatchUpItem[] {
  try {
    const raw = getMeta(memoryDb(), catchUpKey(projectId))
    return raw ? (JSON.parse(raw) as CatchUpItem[]) : []
  } catch {
    return []
  }
}

function writeCatchUp(projectId: string, items: CatchUpItem[]): void {
  attempt(() => {
    if (items.length) setMeta(memoryDb(), catchUpKey(projectId), JSON.stringify(items.slice(-8)))
    else memoryDb().prepare('DELETE FROM meta WHERE key = ?').run(catchUpKey(projectId))
  })
}

export interface TakeoverRequest {
  projectId: string
  projectPath: string
  text: string
  /** Description of an element the user pointed at, if any. */
  element?: string
  /** Saved image files the user attached. */
  images: string[]
  resetsAt: number | null
  /** Why Claude isn't doing it: its plan is used up, its service is down, or the user set its fader to Off. */
  why?: 'limit' | 'outage' | 'faders' | 'signed-out'
  /** The project as it was before this request (the Undo snapshot). */
  snapshot?: string
  unsandboxed: boolean
  /** Asks the user about a helper's command that only failed the folder check (Allow/Deny), as for Claude. None: refused. */
  ask?: (agent: string, command: string) => Promise<boolean>
  emit: (event: VibeEvent) => void
  signal: AbortSignal
}

function attempt<T>(work: () => T): T | undefined {
  try {
    return work()
  } catch (err) {
    console.warn('Takeover bookkeeping failed:', (err as Error).message)
    return undefined
  }
}

/** A note for Claude's next message, listing what Codex did while it was out. Clears the list. */
export function takeCatchUpNote(projectId: string): string | undefined {
  const items = readCatchUp(projectId)
  if (!items.length) return undefined
  writeCatchUp(projectId, [])
  const many = items.length > 1
  const lines = items.map((i, n) => {
    const more = i.files.length > 12 ? ` and ${i.files.length - 12} more` : ''
    const files = i.files.length ? ` Files: ${i.files.slice(0, 12).join(', ')}${more}.` : ''
    return `${n + 1}. "${i.request.slice(0, 200)}" -> ${i.outcome.slice(0, 300)}${files}`
  })
  const first = items.find((i) => i.snapshot)?.snapshot
  return [
    `[VibeApp note: while Claude was out (its plan limit was reached, its service was down, or the user had set Claude's fader to Off), Codex handled ${many ? 'these requests' : 'this request'} directly, so ${many ? 'they are' : 'it is'} not in this conversation.`,
    "(Where an outcome says \"by the API model\", \"by Cline\" or \"by the local model\", that agent did it instead of Codex.) Those changes are in the working tree as uncommitted edits (Starwright doesn't commit for the user), so git status and git diff will show them mixed in with everything else. That is expected and is not part of the new request unless the user says so; don't try to untangle or revert them.",
    first ? `To see exactly what Codex changed in that time: git diff ${first} (plus git status --short for new files).` : '',
    'Judge what changed during a request from the hand-off results (they list their own files and diff), not from a whole-tree git diff. The handoffs tool has the full reports.',
    'What Codex did:',
    ...lines
  ]
    .filter(Boolean)
    .join('\n') + ']'
}

export function forgetTakeover(projectId: string): void {
  threads.delete(projectId)
  writeCatchUp(projectId, [])
}

/** Codex was turned away part-way, in codexFailure's words. */
const CODEX_AWAY = /plan limit|usage limit|turned Codex away/i

/** The local model can take over a request that the agents before it couldn't start. */
async function localReady(projectId: string): Promise<boolean> {
  return localMayStepIn(workSettingsFor(projectId)) && (await leaderAvailable('local', projectId))
}

/** Runs one request on Codex and reports it to the chat as a normal (delegated) turn. */
export async function runTakeover(req: TakeoverRequest): Promise<void> {
  const { projectId, projectPath, emit, signal } = req
  const toolUseId = `takeover-${Date.now()}`
  const request = { text: req.text, element: req.element, images: req.images }
  const prompt = [req.text, req.element].filter(Boolean).join('\n\n')

  // Who leads: Codex, the API model or the local model (chooseLeader), or why nobody can.
  const choice = await chooseLeader(projectId)
  if ('problem' in choice) {
    emit({ type: 'error', message: choice.problem })
    emit({ type: 'turn_complete' })
    return
  }
  if (choice.leader === 'api') return runOwnAgentTakeover(req, 'api')
  if (choice.leader === 'local') return runOwnAgentTakeover(req, 'local')
  // Codex turned away mid-request: the API model carries on, unless the faders keep it out.
  const settings = workSettingsFor(projectId)
  const apiAllowed = !localOnly(settings) && (!claudeAtZero(settings) || fadersOf(settings).api > 0)
  const apiOk = apiAllowed && (await apiReady(settings))

  emit({ type: 'takeover_started', resetsAt: req.resetsAt, why: req.why, by: 'codex' })
  emit({
    type: 'tool_call',
    toolUseId,
    name: DELEGATION_TOOL_NAME,
    input: { prompt: req.text },
    friendlyLabel: 'Codex is handling your request'
  })

  const handoffId = attempt(() => startHandoff(memoryDb(), projectId, 'codex', prompt, req.text))
  const before = await takeSnapshot(projectPath, 'before takeover').catch(() => undefined)
  let status: 'done' | 'error' | 'stopped' = 'error'
  let report = ''
  let changes: FileChange[] | null = null
  let checks = ''
  /** Whether the automatic checks passed (null: none ran), for the hand-off record. */
  let checksResult: boolean | null = null
  let passOn: 'api' | 'local' | null = null

  try {
    const memory = {
      scriptPath: memoryServerScriptPath(),
      dbPath: memoryDbPath(),
      projectId,
      projectPath,
      keyFacts: attempt(() => keyFactsBlock(memoryDb(), projectId)),
      brief: attempt(() => briefBlock(projectId)),
      context: await handoffContext(projectId, prompt, request, 'codex').catch(() => undefined),
      // Claude's note-taker is out too, so Codex saves what it learns itself.
      autoMemory: false
    }
    const run = (resumeThreadId?: string) =>
      runCodexExec(
        {
          prompt: [prompt, attempt(() => helperSecretsNote(projectId))].filter(Boolean).join('\n\n'),
          env: attempt(() => agentSecretEnv(projectId)),
          taskLabel: "The user's request",
          cwd: projectPath,
          timeoutMs: TIMEOUT_MS,
          unsandboxed: req.unsandboxed,
          model: getSettings().codexModel ?? undefined,
          effort: getSettings().codexEffort ?? undefined,
          images: req.images.filter((p) => existsSync(p)),
          resumeThreadId,
          memory,
          signal
        },
        (note) => emit({ type: 'delegation_progress', toolUseId, note }),
        (activity) => emit({ type: 'delegation_activity', activity })
      )

    const earlier = threads.get(projectId)
    const tooBig = !!earlier && (earlier.turns >= MAX_THREAD_TURNS || earlier.tokens > MAX_THREAD_TOKENS)
    if (tooBig) threads.delete(projectId)
    const resumeId = !tooBig && earlier && earlier.unsandboxed === req.unsandboxed ? earlier.id : undefined
    let result = await run(resumeId)
    if (resumeId && result.exitCode !== 0 && !result.finalMessage && !signal.aborted) {
      threads.delete(projectId)
      recordUsage(projectId, 'takeover', 'codex', countsFromCodexEvents(result.events))
      result = await run(undefined)
    }
    const counts = countsFromCodexEvents(result.events)
    if (result.threadId && result.exitCode === 0) {
      const carried = threads.get(projectId)
      const sameThread = carried?.id === result.threadId
      threads.set(projectId, {
        id: result.threadId,
        unsandboxed: req.unsandboxed,
        turns: sameThread ? carried.turns + 1 : 1,
        tokens: (sameThread ? carried.tokens : 0) + counts.fresh + counts.cached
      })
    }
    recordUsage(projectId, 'takeover', 'codex', counts)
    emit({
      type: 'usage',
      steps: counts.steps,
      fresh: counts.fresh,
      cached: counts.cached,
      output: counts.output,
      model: counts.model
    })

    status = result.exitCode === 0 ? 'done' : 'error'
    report = codexReport(result)
    const neverStarted = !signal.aborted && codexNeverStarted(result)
    if (before) {
      const after = await takeSnapshot(projectPath, 'after takeover').catch(() => undefined)
      if (after) changes = await changeStats(projectPath, before, after).catch(() => null)
    }
    // Codex is out too, before changing anything: the API model takes the request, or else the local model.
    if (status === 'error' && !changes?.length && (neverStarted || CODEX_AWAY.test(report))) passOn = apiOk ? 'api' : (await localReady(projectId)) ? 'local' : null
    if (passOn) {
      emit({ type: 'tool_result', toolUseId, ok: false, summary: `Codex is out too: ${report.slice(0, 200)}`, raw: null })
    } else {
      let checksOk = true
      if (status === 'done' && changes?.length) {
        const verdict = await verifyChanges(
          projectPath,
          changes.map((c) => c.path)
        ).catch(() => ({ ok: null as boolean | null, summary: '' }))
        checks = verdict.summary
        checksOk = verdict.ok !== false
        checksResult = verdict.ok
      }
      emit({ type: 'tool_result', toolUseId, ok: status === 'done' && checksOk, summary: report.slice(0, 300), raw: null })
      emit({
        type: 'assistant_text',
        text: [report, checks && !checksOk ? `Automatic checks found a problem: ${checks}` : ''].filter(Boolean).join('\n\n'),
        partial: false
      })
    }
  } catch (err) {
    if (signal.aborted) {
      status = 'stopped'
      report = 'Stopped by the user.'
      emit({ type: 'tool_result', toolUseId, ok: false, summary: 'Stopped.', raw: null })
      emit({ type: 'stopped' })
    } else {
      report = (err as Error).message
      emit({ type: 'tool_result', toolUseId, ok: false, summary: report, raw: null })
      emit({ type: 'error', message: `Codex couldn't finish this: ${report}` })
    }
  } finally {
    if (handoffId !== undefined) {
      attempt(() =>
        finishHandoff(memoryDb(), handoffId, {
          status,
          report: [report, checks].filter(Boolean).join('\n\n'),
          files: changes?.map((c) => c.path) ?? null,
          checksOk: checksResult
        })
      )
    }
    if (!passOn) {
      writeCatchUp(projectId, [
        ...readCatchUp(projectId),
        {
          request: req.text,
          outcome: `${status}. ${report}`,
          files: changes?.map((c) => c.path) ?? [],
          snapshot: req.snapshot
        }
      ])
      emit({ type: 'turn_complete' })
    }
  }
  if (passOn) await runOwnAgentTakeover(req, passOn, 'Codex is out too')
}

/**
 * The request on Starwright's own agent, with the local model or the API model: the faders put it
 * first with Claude off (or Local only), or (the API model) Claude and Codex are both out.
 */
async function runOwnAgentTakeover(req: TakeoverRequest, via: 'local' | 'api', after?: string): Promise<void> {
  const { projectId, projectPath, emit, signal } = req
  const toolUseId = `takeover-${via}-${Date.now()}`
  const prompt = [req.text, req.element].filter(Boolean).join('\n\n')
  const who = via === 'api' ? 'the API model' : 'the local model'
  const Who = via === 'api' ? 'The API model' : 'The local model'
  if (!after) emit({ type: 'takeover_started', resetsAt: req.resetsAt, why: req.why, by: via })
  emit({
    type: 'tool_call',
    toolUseId,
    name: OWN_TOOL_NAMES[via],
    input: { prompt: req.text },
    friendlyLabel: after ? `${Who} is handling your request (${after})` : `${Who} is handling your request`
  })
  const handoffId = attempt(() => startHandoff(memoryDb(), projectId, via, prompt, req.text))
  const before = await takeSnapshot(projectPath, 'before takeover').catch(() => undefined)
  let status: 'done' | 'error' | 'stopped' = 'error'
  let report = ''
  let changes: FileChange[] | null = null
  let checksResult: boolean | null = null
  let passOn = false
  try {
    const context = await handoffContext(projectId, prompt, { text: req.text, element: req.element, images: req.images }, via).catch(() => undefined)
    // The extensions the user gave this model (Extensions screen), as in a hand-off; never the browser.
    const extensions = attempt(() => helperExtensions(via)) ?? []
    const images = req.images.length ? `(The user attached ${req.images.length === 1 ? 'an image' : `${req.images.length} images`}, which you can't see. If the request depends on ${req.images.length === 1 ? 'it' : 'them'}, say so in your report.)` : ''
    const result = await runLocalAgent({
      task: [
        `Key facts:\n${attempt(() => keyFactsBlock(memoryDb(), projectId)) ?? '(none yet)'}`,
        attempt(() => briefBlock(projectId)),
        context,
        attempt(() => helperSecretsNote(projectId)),
        helperExtensionNote(extensions),
        `The user's request:\n${prompt}`,
        images,
        'Do all of it, check it (run the project\'s tests if it has them), and finish with a short report for the user: what you changed, file by file, and anything left for them to do.'
      ]
        .filter(Boolean)
        .join('\n\n'),
      via,
      lead: true,
      commandJob: isCommandJob(prompt),
      extensions,
      ask: req.ask ? (command) => req.ask!(Who, command) : undefined,
      cwd: projectPath,
      env: attempt(() => agentSecretEnv(projectId)),
      temp: helperTempEnv(projectId),
      goNutz: req.unsandboxed,
      signal,
      timeoutMs: LOCAL_TAKEOVER_MS,
      // Only the local model's speed depends on this computer.
      scaleToSpeed: via === 'local',
      recall: (query) => localRecall(projectId, query),
      onActivity: (activity) => emit({ type: 'delegation_activity', activity })
    })
    recordUsage(projectId, 'takeover', via === 'api' ? 'api' : 'lmstudio', result.usage)
    if (signal.aborted) throw new Error('Stopped by the user.')
    status = result.ok ? 'done' : 'error'
    // Its own checks ran inside the run (sent back to it to fix when they failed).
    checksResult = result.ok ? null : false
    const why = !result.ok && result.error ? result.error : ''
    report = [why, result.text || (result.ok ? '' : `(${Who} finished with no report.)`)].filter(Boolean).join('\n\nIts last report: ')
    if (result.blocked.length) report += `\n\nStarwright refused: ${[...new Set(result.blocked)].join('; ')}.`
    if (before) {
      const after = await takeSnapshot(projectPath, 'after takeover').catch(() => undefined)
      if (after) changes = await changeStats(projectPath, before, after).catch(() => null)
    }
    // The API model's service never answered (down, or no internet): the local model takes the request.
    passOn = via === 'api' && !result.ok && !result.usage.steps && !changes?.length && (await localReady(projectId))
    emit({ type: 'tool_result', toolUseId, ok: result.ok, summary: report.slice(0, 300), raw: null })
    if (!passOn) emit({ type: 'assistant_text', text: result.ok ? report : `${Who} couldn't finish this. ${report}`, partial: false })
  } catch (err) {
    if (signal.aborted) {
      status = 'stopped'
      report = 'Stopped by the user.'
      emit({ type: 'tool_result', toolUseId, ok: false, summary: 'Stopped.', raw: null })
      emit({ type: 'stopped' })
    } else {
      report = (err as Error).message
      emit({ type: 'tool_result', toolUseId, ok: false, summary: report, raw: null })
      emit({ type: 'error', message: `${Who} couldn't finish this: ${report}` })
    }
  } finally {
    if (handoffId !== undefined) {
      attempt(() => finishHandoff(memoryDb(), handoffId, { status, report, files: changes?.map((c) => c.path) ?? null, checksOk: checksResult }))
    }
    if (!passOn) {
      writeCatchUp(projectId, [
        ...readCatchUp(projectId),
        { request: req.text, outcome: `${status} (by ${who}). ${report}`, files: changes?.map((c) => c.path) ?? [], snapshot: req.snapshot }
      ])
      emit({ type: 'turn_complete' })
    }
  }
  if (passOn) await runOwnAgentTakeover(req, 'local', "the API model couldn't be reached")
}
