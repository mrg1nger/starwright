import { app } from 'electron'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import type { CalibrateAgent, CalibrateOptions, CalibrateRun, CalibrateSize, CalibrateState } from '@shared/calibrate'
import { AGENT_NAMES } from '@shared/calibrate'
import type { ConfirmationRequest, VibeEvent } from '@shared/types'
import { runCodexExec } from '../cli/codexExec'
import { codexRunModel } from '../cli/codexSessions'
import { checkCodexStatus } from '../cli/codex'
import { checkClaudeStatus } from '../cli/claude'
import { settingsForAgent, teamOf, type TeamAgent } from '@shared/team'
import { localServerModel } from '@shared/localServer'
import { getSettings } from '../settings/store'
import { apiStatus } from '../api/apiService'
import { lmStudioAvailable, lmStudioStatus, serverName } from '../cli/lmStudio'
import { runLocalAgent, type LocalAgentRun } from '../local/localAgent'
import { HANDOFF_TIMEOUT_MS, carryOnPrompt } from '../delegation/codexTool'
import { NO_BROWSER_RULE } from '../memory/context'
import { countsFromCodexEvents } from '../usage/tokens'
import { ClaudeSession } from '../orchestrator/session'
import { CODING_TASKS, type CodingTask } from './codingTasks'
import { REAL_TASKS } from './realTasks'

// The work equalizer's Calibrate button: the standard coding tasks (tests/eval/calibrate.test.ts runs
// the same ones) on each agent, each run the way its hand-off runs it (the same instructions, the
// 15-minute limit, one more go for the API model or the local model when they run out of time part-way), but
// alone, in a throwaway folder, with no fallback to another agent. Claude does the task itself, as
// the reference. Scored by checks the agent never sees; the renderer turns the runs into suggested
// fader positions (shared/calibrate.ts).

export type CalibrateTask = CodingTask & { size: CalibrateSize }

export const CALIBRATE_TASKS: CalibrateTask[] = [
  ...CODING_TASKS.map((t) => ({ ...t, size: 'small' as const })),
  ...REAL_TASKS.map((t) => ({ ...t, size: 'real' as const }))
]

/** The tasks and how many times each, for quick or full. */
export function planOf(options: CalibrateOptions): { tasks: CalibrateTask[]; times: number } {
  return options.full ? { tasks: CALIBRATE_TASKS, times: 2 } : { tasks: CALIBRATE_TASKS.filter((t) => t.size === 'small'), times: 1 }
}

/** A task's files in a temp folder, committed to git (as a project is). */
export function makeTaskProject(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'starwright-calibrate-'))
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), content)
  }
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: dir, stdio: 'ignore', windowsHide: true })
  }
  git('init')
  git('add', '-A')
  git('-c', 'user.email=calibrate@starwright.local', '-c', 'user.name=Starwright calibrate', 'commit', '-m', 'start')
  return dir
}

function changedFiles(dir: string): boolean {
  try {
    return execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8', windowsHide: true }).trim().length > 0
  } catch {
    return false
  }
}

export const RAN_OUT = /\b(timed out after|ran out of time)\b/i

export type Attempt = { ok: boolean; tokens: number; model?: string; error?: string; handedOff?: boolean; fixRounds?: number }

/** Parts of the local model's harness an evaluation can switch off, to measure what each is worth. */
export type LocalVariant = Pick<LocalAgentRun, 'fixRounds' | 'thinkWhenFixing' | 'editHelp' | 'onActivity'>

/** Claude in a build session doing the task itself; its Allow/Deny prompts are declined (nothing here needs one). */
async function runClaude(prompt: string, dir: string, signal?: AbortSignal): Promise<Attempt> {
  // One id for every calibration, so its usage shows as one line ("calibrate") in the usage report.
  const session = new ClaudeSession('calibrate', dir)
  const events: VibeEvent[] = []
  session.on('confirmation_request', (request: ConfirmationRequest) => {
    if (request.questions?.length) {
      session.resolveConfirmation(request.id, true, Object.fromEntries(request.questions.map((q) => [q.question, q.options[0]?.label ?? 'yes'])))
    } else session.resolveConfirmation(request.id, false)
  })
  try {
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        session.off('event', on)
        signal?.removeEventListener('abort', abort)
        resolve()
      }
      const abort = (): void => {
        session.stop().catch(() => undefined)
        done()
      }
      const timer = setTimeout(abort, HANDOFF_TIMEOUT_MS)
      const on = (event: VibeEvent): void => {
        events.push(event)
        if (event.type === 'turn_complete') done()
      }
      session.on('event', on)
      if (signal?.aborted) return abort()
      signal?.addEventListener('abort', abort, { once: true })
      session.send(`${prompt}\n\nDo this yourself: don't hand it to another agent.`)
    })
  } finally {
    // Closed now: its Claude Code holds the folder open.
    session.dispose()
  }
  const usage = events.filter((e): e is Extract<VibeEvent, { type: 'usage' }> => e.type === 'usage')
  const completed = events.some((e) => e.type === 'turn_complete')
  return {
    ok: completed,
    tokens: usage.reduce((n, u) => n + u.fresh + u.cached + u.output, 0),
    model: usage.at(-1)?.model,
    error: completed ? undefined : signal?.aborted ? 'stopped' : `timed out after ${HANDOFF_TIMEOUT_MS / 60_000} minutes`,
    handedOff: events.some((e) => e.type === 'tool_call' && /run_subtask|run_codex|run_api|run_local/.test(e.name))
  }
}

/** One agent on one prompt in `dir`, as its hand-off runs it. */
export async function runAgent(agent: CalibrateAgent, model: string | undefined, prompt: string, dir: string, signal?: AbortSignal, local?: LocalVariant, member?: TeamAgent): Promise<Attempt> {
  const own = member ? { name: member.name, settings: settingsForAgent(getSettings(), member) } : {}
  if (agent === 'codex') {
    const result = await runCodexExec({ prompt, cwd: dir, timeoutMs: HANDOFF_TIMEOUT_MS, signal })
    const counts = countsFromCodexEvents(result.events)
    const used = await codexRunModel(result.threadId).catch(() => null)
    return { ok: result.exitCode === 0, tokens: counts.fresh + counts.cached + counts.output, model: used?.model, error: result.exitCode === 0 ? undefined : result.finalMessage.slice(0, 200) }
  }
  if (agent === 'api') {
    const result = await runLocalAgent({ task: [`Task from Claude:\n${prompt}`, NO_BROWSER_RULE].join('\n\n'), via: 'api', model, cwd: dir, timeoutMs: HANDOFF_TIMEOUT_MS, signal, ...own })
    return { ok: result.ok, tokens: result.usage.fresh + result.usage.cached + result.usage.output, model: result.model ?? model, error: result.error, fixRounds: result.fixRounds }
  }
  if (agent === 'local') {
    const result = await runLocalAgent({ task: [`Task from Claude:\n${prompt}`, NO_BROWSER_RULE].join('\n\n'), cwd: dir, timeoutMs: HANDOFF_TIMEOUT_MS, signal, ...local, ...own })
    return { ok: result.ok, tokens: result.usage.fresh + result.usage.cached + result.usage.output, model: result.model, error: result.error, fixRounds: result.fixRounds }
  }
  return runClaude(prompt, dir, signal)
}

/** One task on one agent in a fresh folder, scored, with the API model's and the local model's one more go. */
export async function runTask(agent: CalibrateAgent, model: string | undefined, task: CalibrateTask, n: number, signal?: AbortSignal, local?: LocalVariant, member?: TeamAgent): Promise<CalibrateRun> {
  const dir = makeTaskProject(task.files)
  const started = Date.now()
  let attempt: Attempt
  let carriedOn = false
  try {
    attempt = await runAgent(agent, model, task.prompt, dir, signal, local, member)
    if (!attempt.ok && !signal?.aborted && (agent === 'api' || agent === 'local') && RAN_OUT.test(attempt.error ?? '') && changedFiles(dir)) {
      const first = attempt
      attempt = await runAgent(agent, model, carryOnPrompt(task.prompt), dir, signal, local, member)
      attempt.tokens += first.tokens
      carriedOn = true
    }
  } catch (err) {
    attempt = { ok: false, tokens: 0, error: (err as Error).message.slice(0, 200) }
  }
  const seconds = (Date.now() - started) / 1000
  let problem = task.check(dir)
  if (problem && attempt.error) problem = `${problem} (${attempt.error.replace(/\s+/g, ' ').slice(0, 120)})`
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
  } catch {
    // Still held open by a process that's ending: it's in the temp folder.
  }
  return {
    agent,
    ...(member ? { member: member.name } : {}),
    model: attempt.model ?? model,
    task: task.name,
    size: task.size,
    run: n,
    pass: !problem,
    problem: problem ?? undefined,
    seconds,
    tokens: attempt.tokens,
    timedOut: RAN_OUT.test(attempt.error ?? '') || seconds >= HANDOFF_TIMEOUT_MS / 1000,
    carriedOn,
    handedOff: attempt.handedOff || undefined,
    fixRounds: attempt.fixRounds || undefined
  }
}

/** Whether an agent can be run now, and the model to use (the API model: the one chosen in Settings). */
async function readiness(agent: CalibrateAgent, member?: TeamAgent): Promise<{ ok: true; model?: string } | { ok: false; why: string }> {
  if (member) {
    const own = settingsForAgent(getSettings(), member)
    if (member.via === 'local') return (await lmStudioAvailable(own)) ? { ok: true, model: localServerModel(own) ?? undefined } : { ok: false, why: `${serverName(own)} isn't answering at its address, or has no model` }
    const status = apiStatus(own)
    return status.ready ? { ok: true, model: status.model } : { ok: false, why: status.reason ?? 'not ready' }
  }
  if (agent === 'claude') return (await checkClaudeStatus()).status === 'logged_in' ? { ok: true } : { ok: false, why: 'Claude is not signed in' }
  if (agent === 'codex') return (await checkCodexStatus()).status === 'logged_in' ? { ok: true } : { ok: false, why: 'Codex is not signed in' }
  if (agent === 'api') {
    const status = apiStatus()
    return status.ready ? { ok: true, model: status.model } : { ok: false, why: `The API model can't be used (${status.reason})` }
  }
  const status = await lmStudioStatus()
  return status.running && status.models.some((m) => m.loaded) ? { ok: true } : { ok: false, why: `${serverName()} is not running with a model loaded` }
}

// ---- The one calibration at a time, its state and its saved result ----

type Send = (channel: string, ...args: unknown[]) => void
let send: Send = () => undefined
let state: CalibrateState = { status: 'idle', total: 0, done: 0, runs: [], skipped: [] }
let abort: AbortController | null = null
let loaded = false

const savedFile = (): string => join(app.getPath('userData'), 'calibration.json')

function changed(save = false): void {
  if (save) {
    try {
      writeFileSync(savedFile(), JSON.stringify(state, null, 2))
    } catch (err) {
      console.warn('Saving the calibration failed:', (err as Error).message)
    }
  }
  send('vibe:calibrate:changed', state)
}

export function setCalibrateSender(sender: Send): void {
  send = sender
}

/** The running calibration, or the last one finished (kept across restarts). */
export function calibrateState(): CalibrateState {
  if (!loaded) {
    loaded = true
    try {
      const file = savedFile()
      if (state.status === 'idle' && existsSync(file)) {
        const saved = JSON.parse(readFileSync(file, 'utf8')) as CalibrateState
        // One that was running when Starwright closed didn't finish.
        state = saved.status === 'running' || saved.status === 'stopping' ? { ...saved, status: 'stopped', current: undefined } : saved
      }
    } catch {
      // No usable saved result: start empty.
    }
  }
  return state
}

export function stopCalibration(): CalibrateState {
  if (state.status === 'running') {
    state = { ...state, status: 'stopping' }
    abort?.abort()
    changed()
  }
  return state
}

/** Starts a calibration in the background (one at a time). Returns at once with its state. */
export function startCalibration(options: CalibrateOptions): CalibrateState {
  calibrateState()
  if (state.status === 'running' || state.status === 'stopping') return state
  const agents = [...new Set(options.agents)].filter((a): a is CalibrateAgent => a in AGENT_NAMES)
  const members = teamOf(getSettings()).filter((a) => options.team?.includes(a.id))
  const targets: { agent: CalibrateAgent; member?: TeamAgent; name: string }[] = [
    ...agents.map((agent) => ({ agent, name: AGENT_NAMES[agent] })),
    ...members.map((member) => ({ agent: member.via, member, name: member.name }))
  ]
  if (!targets.length) throw new Error('Pick at least one agent to calibrate.')
  const { tasks, times } = planOf(options)
  abort = new AbortController()
  const signal = abort.signal
  state = { status: 'running', options: { agents, team: members.map((m) => m.id), full: options.full }, startedAt: new Date().toISOString(), total: targets.length * tasks.length * times, done: 0, runs: [], skipped: [] }
  changed(true)

  void (async () => {
    try {
      for (const { agent, member, name } of targets) {
        if (signal.aborted) break
        state = { ...state, current: `${name} · checking it's ready` }
        changed()
        const ready = await readiness(agent, member).catch((err: Error) => ({ ok: false as const, why: err.message }))
        if (!ready.ok) {
          state = { ...state, skipped: [...state.skipped, `${name}: ${ready.why}`], total: state.total - tasks.length * times }
          changed(true)
          continue
        }
        for (let n = 1; n <= times && !signal.aborted; n++) {
          for (const task of tasks) {
            if (signal.aborted) break
            state = { ...state, current: `${name} · ${task.name}${times > 1 ? ` (run ${n})` : ''}` }
            changed()
            const run = await runTask(agent, ready.model, task, n, signal, undefined, member)
            if (signal.aborted) break
            state = { ...state, runs: [...state.runs, run], done: state.done + 1 }
            changed(true)
          }
        }
      }
      state = { ...state, status: signal.aborted ? 'stopped' : 'done', current: undefined, finishedAt: new Date().toISOString() }
    } catch (err) {
      state = { ...state, status: 'failed', current: undefined, error: (err as Error).message, finishedAt: new Date().toISOString() }
    } finally {
      abort = null
      changed(true)
    }
  })()
  return state
}
