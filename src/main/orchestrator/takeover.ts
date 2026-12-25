import { existsSync } from 'fs'
import type { VibeEvent } from '@shared/types'
import { codexReport, runCodexExec } from '../cli/codexExec'
import { changeStats, takeSnapshot, type FileChange } from '../git/snapshots'
import { handoffContext } from '../memory/context'
import { memoryDb, memoryDbPath, memoryServerScriptPath } from '../memory/paths'
import { briefBlock } from '../memory/brief'
import { finishHandoff, getMeta, keyFactsBlock, setMeta, startHandoff } from '../memory/store'
import { verifyChanges } from '../review/checks'
import { getSettings } from '../settings/store'
import { workSettingsFor } from '../projects/work'
import { countsFromCodexEvents, recordUsage } from '../usage/tokens'
import { runCline } from '../cli/clineExec'
import { clineModelFor } from '../cli/clineAcp'
import { clineReadyForHandoffs } from './routing'
import { claudeAtZero, fadersOf, localOnly } from '@shared/balance'
import { agentSecretEnv, helperSecretsNote } from '../secrets/vault'
import { runLocalAgent } from '../local/localAgent'
import { localRecall } from '../delegation/codexTool'
import { helperTempEnv } from '../delegation/helperTemp'
import { helperExtensionNote } from '../delegation/helperTools'
import { helperExtensions } from '../extensions/store'
import { chooseLeader } from './leader'

// When Claude's plan is used up, Codex takes the user's request directly:
// same chat, same memory, same checks, just without Claude in the middle.
// When Codex is out too, Cline does (if it's set up). With Claude's fader at
// Off, whoever the faders put first leads instead: Codex, Cline or the local
// model (chooseLeader in leader.ts).

const DELEGATION_TOOL_NAME = 'mcp__vibe_tools__run_codex_subtask'
const CLINE_TOOL_NAME = 'mcp__vibe_tools__run_cline_subtask'
const LOCAL_TOOL_NAME = 'mcp__vibe_tools__run_local_subtask'
const TIMEOUT_MS = 15 * 60_000
/** A whole request on the local model: twice a hand-off's time (it grows further for a slow writer). */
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
  /** Why Claude isn't doing it: its plan is used up, or the user set its fader to Off. */
  why?: 'limit' | 'faders'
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
    `[VibeApp note: while Claude was out (its plan limit was reached, or the user had set Claude's fader to Off), Codex handled ${many ? 'these requests' : 'this request'} directly, so ${many ? 'they are' : 'it is'} not in this conversation.`,
    "(Where an outcome says \"by Cline\" or \"by the local model\", that agent did it instead of Codex.) Those changes are in the working tree as uncommitted edits (Starwright doesn't commit for the user), so git status and git diff will show them mixed in with everything else. That is expected and is not part of the new request unless the user says so; don't try to untangle or revert them.",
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

/** Runs one request on Codex and reports it to the chat as a normal (delegated) turn. */
export async function runTakeover(req: TakeoverRequest): Promise<void> {
  const { projectId, projectPath, emit, signal } = req
  const toolUseId = `takeover-${Date.now()}`
  const request = { text: req.text, element: req.element, images: req.images }
  const prompt = [req.text, req.element].filter(Boolean).join('\n\n')

  // Who leads: Codex, Cline or the local model (chooseLeader), or why nobody can.
  const choice = await chooseLeader(projectId)
  if ('problem' in choice) {
    emit({ type: 'error', message: choice.problem })
    emit({ type: 'turn_complete' })
    return
  }
  if (choice.leader === 'cline') return runClineTakeover(req)
  if (choice.leader === 'local') return runLocalTakeover(req)
  // Codex turned away mid-request: Cline carries on, unless the faders keep Cline out.
  const settings = workSettingsFor(projectId)
  const clineAllowed = !localOnly(settings) && (!claudeAtZero(settings) || fadersOf(settings).cline > 0)
  const clineReady = clineAllowed && (await clineReadyForHandoffs(settings))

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
  let passToCline = false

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
    if (before) {
      const after = await takeSnapshot(projectPath, 'after takeover').catch(() => undefined)
      if (after) changes = await changeStats(projectPath, before, after).catch(() => null)
    }
    // Codex hit its own limit before changing anything: Cline takes the request instead.
    if (status === 'error' && clineReady && !changes?.length && /plan limit|usage limit|turned Codex away/i.test(report)) {
      passToCline = true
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
    if (!passToCline) {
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
  if (passToCline) await runClineTakeover(req, true)
}

/** The request on Cline: Claude and Codex are both out, or the faders put Cline first with Claude off. */
async function runClineTakeover(req: TakeoverRequest, afterCodex = false): Promise<void> {
  const { projectId, projectPath, emit, signal } = req
  const toolUseId = `takeover-cline-${Date.now()}`
  const prompt = [req.text, req.element].filter(Boolean).join('\n\n')
  const chosen = req.why === 'faders' && !afterCodex
  if (!afterCodex) emit({ type: 'takeover_started', resetsAt: req.resetsAt, why: req.why, by: 'cline' })
  emit({
    type: 'tool_call',
    toolUseId,
    name: CLINE_TOOL_NAME,
    input: { prompt: req.text },
    friendlyLabel: chosen ? 'Cline is handling your request' : 'Cline is handling your request (Claude and Codex are both out)'
  })
  const handoffId = attempt(() => startHandoff(memoryDb(), projectId, 'cline', prompt, req.text))
  const before = await takeSnapshot(projectPath, 'before takeover').catch(() => undefined)
  let status: 'done' | 'error' | 'stopped' = 'error'
  let report = ''
  let changes: FileChange[] | null = null
  let checks = ''
  let checksResult: boolean | null = null
  try {
    const context = await handoffContext(projectId, prompt, { text: req.text, element: req.element, images: req.images }, 'cline').catch(
      () => undefined
    )
    const result = await runCline(
      {
        prompt: [
          `You are working inside Starwright on the user's project in the current folder, ${chosen ? 'leading this request yourself: the user has switched Claude off and put you first' : 'because Claude and Codex are both at their plan limits'}. Do the user's request below completely, check it (run the project's tests if it has them), and finish with a short report of what you changed, file by file. Stay inside the project folder. If a command comes back \"BLOCKED by Starwright\", don't try another way: say in your report what the user needs to do. You share a memory with Claude and Codex through the vibe_memory tools (recall, where, history, handoffs); save anything worth keeping with remember.`,
          `Key facts:\n${attempt(() => keyFactsBlock(memoryDb(), projectId)) ?? '(none yet)'}`,
          attempt(() => briefBlock(projectId)),
          context,
          attempt(() => helperSecretsNote(projectId)),
          `The user's request:\n${prompt}`
        ]
          .filter(Boolean)
          .join('\n\n'),
        env: attempt(() => agentSecretEnv(projectId)),
        mode: 'build',
        cwd: projectPath,
        model: await clineModelFor('handoff'),
        goNutz: req.unsandboxed,
        timeoutMs: TIMEOUT_MS,
        signal,
        ask: req.ask ? (command) => req.ask!('Cline', command) : undefined,
        memory: { scriptPath: memoryServerScriptPath(), dbPath: memoryDbPath(), projectId, projectPath }
      },
      (activity) => emit({ type: 'delegation_activity', activity })
    )
    recordUsage(projectId, 'takeover', 'cline', result.usage)
    if (signal.aborted) throw new Error('Stopped by the user.')
    status = result.ok ? 'done' : 'error'
    report = result.text || result.error || '(Cline finished with no final message.)'
    if (result.blocked.length) report += `\n\nStarwright refused: ${[...new Set(result.blocked)].join('; ')}.`
    if (before) {
      const after = await takeSnapshot(projectPath, 'after takeover').catch(() => undefined)
      if (after) changes = await changeStats(projectPath, before, after).catch(() => null)
    }
    let checksOk = true
    if (status === 'done' && changes?.length) {
      const verdict = await verifyChanges(projectPath, changes.map((c) => c.path)).catch(() => ({ ok: null as boolean | null, summary: '' }))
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
  } catch (err) {
    if (signal.aborted) {
      status = 'stopped'
      report = 'Stopped by the user.'
      emit({ type: 'tool_result', toolUseId, ok: false, summary: 'Stopped.', raw: null })
      emit({ type: 'stopped' })
    } else {
      report = (err as Error).message
      emit({ type: 'tool_result', toolUseId, ok: false, summary: report, raw: null })
      emit({ type: 'error', message: `Cline couldn't finish this: ${report}` })
    }
  } finally {
    if (handoffId !== undefined) {
      attempt(() => finishHandoff(memoryDb(), handoffId, { status, report: [report, checks].filter(Boolean).join('\n\n'), files: changes?.map((c) => c.path) ?? null, checksOk: checksResult }))
    }
    writeCatchUp(projectId, [
      ...readCatchUp(projectId),
      { request: req.text, outcome: `${status} (by Cline). ${report}`, files: changes?.map((c) => c.path) ?? [], snapshot: req.snapshot }
    ])
    emit({ type: 'turn_complete' })
  }
}

/** The request on the local model: the faders put it first with Claude off (or Local only). */
async function runLocalTakeover(req: TakeoverRequest): Promise<void> {
  const { projectId, projectPath, emit, signal } = req
  const toolUseId = `takeover-local-${Date.now()}`
  const prompt = [req.text, req.element].filter(Boolean).join('\n\n')
  emit({ type: 'takeover_started', resetsAt: req.resetsAt, why: req.why, by: 'local' })
  emit({ type: 'tool_call', toolUseId, name: LOCAL_TOOL_NAME, input: { prompt: req.text }, friendlyLabel: 'The local model is handling your request' })
  const handoffId = attempt(() => startHandoff(memoryDb(), projectId, 'local', prompt, req.text))
  const before = await takeSnapshot(projectPath, 'before takeover').catch(() => undefined)
  let status: 'done' | 'error' | 'stopped' = 'error'
  let report = ''
  let changes: FileChange[] | null = null
  let checksResult: boolean | null = null
  try {
    const context = await handoffContext(projectId, prompt, { text: req.text, element: req.element, images: req.images }, 'local').catch(() => undefined)
    // The extensions the user gave the local model (Extensions screen), as in a hand-off; never the browser.
    const extensions = attempt(() => helperExtensions('local')) ?? []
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
      lead: true,
      extensions,
      ask: req.ask ? (command) => req.ask!('The local model', command) : undefined,
      cwd: projectPath,
      env: attempt(() => agentSecretEnv(projectId)),
      temp: helperTempEnv(projectId),
      goNutz: req.unsandboxed,
      signal,
      timeoutMs: LOCAL_TAKEOVER_MS,
      scaleToSpeed: true,
      recall: (query) => localRecall(projectId, query),
      onActivity: (activity) => emit({ type: 'delegation_activity', activity })
    })
    recordUsage(projectId, 'takeover', 'lmstudio', result.usage)
    if (signal.aborted) throw new Error('Stopped by the user.')
    status = result.ok ? 'done' : 'error'
    // Its own checks ran inside the run (sent back to it to fix when they failed).
    checksResult = result.ok ? null : false
    const why = !result.ok && result.error ? result.error : ''
    report = [why, result.text || (result.ok ? '' : '(The local model finished with no report.)')].filter(Boolean).join('\n\nIts last report: ')
    if (result.blocked.length) report += `\n\nStarwright refused: ${[...new Set(result.blocked)].join('; ')}.`
    if (before) {
      const after = await takeSnapshot(projectPath, 'after takeover').catch(() => undefined)
      if (after) changes = await changeStats(projectPath, before, after).catch(() => null)
    }
    emit({ type: 'tool_result', toolUseId, ok: result.ok, summary: report.slice(0, 300), raw: null })
    emit({ type: 'assistant_text', text: result.ok ? report : `The local model couldn't finish this. ${report}`, partial: false })
  } catch (err) {
    if (signal.aborted) {
      status = 'stopped'
      report = 'Stopped by the user.'
      emit({ type: 'tool_result', toolUseId, ok: false, summary: 'Stopped.', raw: null })
      emit({ type: 'stopped' })
    } else {
      report = (err as Error).message
      emit({ type: 'tool_result', toolUseId, ok: false, summary: report, raw: null })
      emit({ type: 'error', message: `The local model couldn't finish this: ${report}` })
    }
  } finally {
    if (handoffId !== undefined) {
      attempt(() => finishHandoff(memoryDb(), handoffId, { status, report, files: changes?.map((c) => c.path) ?? null, checksOk: checksResult }))
    }
    writeCatchUp(projectId, [
      ...readCatchUp(projectId),
      { request: req.text, outcome: `${status} (by the local model). ${report}`, files: changes?.map((c) => c.path) ?? [], snapshot: req.snapshot }
    ])
    emit({ type: 'turn_complete' })
  }
}
