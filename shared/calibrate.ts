import { FADER_LABELS, faderProblem, type WorkFaders } from './balance'
import type { WorkRoute } from './types'

// Calibrate (the work equalizer's button): the same standard coding tasks on each agent, scored by
// checks the agent never sees, then suggested fader positions. Run on demand only: it spends real
// plan usage, and a small set of tasks is noisy.

export type CalibrateAgent = WorkRoute
export type CalibrateSize = 'small' | 'real'

export interface CalibrateRun {
  agent: CalibrateAgent
  /** The team agent's name, when it was one's run (its route is `agent`). */
  member?: string
  model?: string
  task: string
  size: CalibrateSize
  run: number
  pass: boolean
  problem?: string
  seconds: number
  tokens: number
  timedOut: boolean
  carriedOn: boolean
  /** Local model only: how many times its work was sent back because the checks failed. */
  fixRounds?: number
  /** Claude only: it handed the task off after all (so the run doesn't measure Claude). */
  handedOff?: boolean
}

export interface CalibrateOptions {
  agents: CalibrateAgent[]
  /** Team agents to run too, by id. */
  team?: string[]
  /** Quick: the 5 small tasks once (minutes). Full: those plus the 5 real-size ones, twice (an hour or more). */
  full: boolean
}

export interface CalibrateState {
  status: 'idle' | 'running' | 'stopping' | 'done' | 'stopped' | 'failed'
  options?: CalibrateOptions
  startedAt?: string
  finishedAt?: string
  /** Runs planned and finished. */
  total: number
  done: number
  /** What's running now, e.g. "Codex · fix a bug". */
  current?: string
  runs: CalibrateRun[]
  /** Agents that couldn't be run, and why. */
  skipped: string[]
  error?: string
}

export interface CalibrateScore {
  agent: CalibrateAgent
  member?: string
  model?: string
  size: CalibrateSize
  passed: number
  total: number
  medianSeconds: number
  maxSeconds: number
  /** Average tokens a task. */
  tokens: number
  timedOut: number
}

export const AGENT_NAMES: Record<CalibrateAgent, string> = { claude: 'Claude', codex: 'Codex', api: 'API model', local: 'Local model' }

/** The agreed rule for the local model: simple tasks pass at least 4 in 5, each in under 3 minutes, none timed out. */
export const LOCAL_MAX_SECONDS = 180

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0
}

/** Pass rate, time and usage per agent (and model) and task size. */
export function scoreRuns(runs: CalibrateRun[]): CalibrateScore[] {
  const scores: CalibrateScore[] = []
  const keys = [...new Set(runs.map((r) => `${r.agent}\u0000${r.model ?? ''}\u0000${r.member ?? ''}`))]
  for (const key of keys) {
    const [agent, model, member] = key.split('\u0000') as [CalibrateAgent, string, string]
    for (const size of ['small', 'real'] as const) {
      const rs = runs.filter((r) => r.agent === agent && (r.model ?? '') === model && (r.member ?? '') === member && r.size === size)
      if (!rs.length) continue
      scores.push({
        agent,
        member: member || undefined,
        model: model || undefined,
        size,
        passed: rs.filter((r) => r.pass).length,
        total: rs.length,
        medianSeconds: median(rs.map((r) => r.seconds)),
        maxSeconds: Math.max(...rs.map((r) => r.seconds)),
        tokens: Math.round(rs.reduce((n, r) => n + r.tokens, 0) / rs.length),
        timedOut: rs.filter((r) => r.timedOut).length
      })
    }
  }
  return scores
}

export interface FaderSuggestion {
  faders: WorkFaders
  /** Why each fader is where it is. */
  why: Record<WorkRoute, string>
}

const pct = (passed: number, total: number): string => `${passed}/${total}`

/**
 * Fader positions from a calibration. Claude's fader is about how much of your Claude plan to spend,
 * not quality, so it stays where it is; an agent that wasn't measured stays too.
 * - Codex and the API model by pass rate over every task: 90% or more Often, 70% Sometimes, 40% Rarely, else Off;
 *   one step down if any run timed out.
 * - The local model by the agreed rule (small tasks 4 in 5, under 3 minutes each, no timeouts): Often
 *   if it holds (routing gives it simple work only), else Off (background jobs only).
 */
export function suggestFaders(runs: CalibrateRun[], current: WorkFaders): FaderSuggestion {
  const faders: WorkFaders = { ...current }
  const why: Record<WorkRoute, string> = {
    claude: 'Claude\'s fader is about how much of your Claude plan to spend, not quality: left as it is.',
    codex: 'Not measured: left as it is.',
    api: 'Not measured: left as it is.',
    local: 'Not measured: left as it is.'
  }
  // A fader is about the agent from Settings; the team's own runs are shown beside it.
  const measured = (agent: CalibrateAgent): CalibrateRun[] => runs.filter((r) => r.agent === agent && !r.member)

  for (const agent of ['codex', 'api'] as const) {
    const rs = measured(agent)
    if (!rs.length) continue
    const passed = rs.filter((r) => r.pass).length
    const rate = passed / rs.length
    let level = rate >= 0.9 ? 3 : rate >= 0.7 ? 2 : rate >= 0.4 ? 1 : 0
    const timedOut = rs.filter((r) => r.timedOut).length
    if (timedOut && level > 0) level--
    faders[agent] = level
    why[agent] = `Passed ${pct(passed, rs.length)}${timedOut ? `, ${timedOut} ran out of time` : ''}: ${FADER_LABELS[level]}.`
  }

  const local = measured('local')
  const small = local.filter((r) => r.size === 'small')
  if (small.length) {
    const passed = small.filter((r) => r.pass).length
    const slow = small.filter((r) => r.seconds >= LOCAL_MAX_SECONDS).length
    const timedOut = local.filter((r) => r.timedOut).length
    const holds = passed / small.length >= 0.8 && !slow && !timedOut
    const real = local.filter((r) => r.size === 'real')
    const realText = real.length ? `; real-size ${pct(real.filter((r) => r.pass).length, real.length)}` : ''
    faders.local = holds ? 3 : 0
    why.local = holds
      ? `Simple tasks ${pct(passed, small.length)}, all under 3 minutes${realText}: keeps simple hand-offs (Often).`
      : `Simple tasks ${pct(passed, small.length)}${slow ? `, ${slow} took 3 minutes or more` : ''}${timedOut ? `, ${timedOut} ran out of time` : ''}${realText}: background jobs only (Off).`
  }

  // Never suggest something the equalizer refuses (Claude off needs someone to lead).
  if (faderProblem(faders)) {
    faders.codex = Math.max(1, faders.codex)
    why.codex += ' Kept at Rarely or above: with Claude off, someone has to lead every request.'
  }
  return { faders, why }
}
