import type { AppSettings, ReviewFinding, WorkRoute } from '@shared/types'
import { fadersOf, workModeOf } from '@shared/balance'
import { settingsForAgent, teamOf, type TeamAgent } from '@shared/team'
import { apiLowNow, apiReadyForHandoffs } from '../api/apiService'
import { lmStudioAvailable } from '../cli/lmStudio'
import { claudeMissing, codexMissing } from '../cli/signedIn'
import { claudeHelper } from '../delegation/claudeRun'
import { runLocalAgent } from '../local/localAgent'
import { workSettingsFor } from '../projects/work'
import { toolHeld } from '../updates/toolGate'
import { recordUsage } from '../usage/tokens'
import { claudeBlockedUntil, peekUsage, percentLeft } from '../usage/usage'
import { parseReview, reviewChanges, reviewPrompt, type ReviewResult } from './codexReview'

// Who gives the second opinion on a request's changes, and the review itself. Always another agent
// than the one that led: Codex first, then Claude, then an API model. The local model only when the
// user switched that on (reviewLocal), and only when nobody else can.

/** Below this share of a plan left, it's saved for real work. */
const REVIEW_MIN_LEFT = 15

/** An agent as reviews see it: a route, on a team agent's model when it's one of those. */
export interface Agent {
  route: WorkRoute
  member?: TeamAgent
}

export interface Reviewer extends Agent {
  /** Its name in a sentence ("Codex", "the API model", a team agent's name). */
  name: string
}

const NAMES: Record<WorkRoute, string> = { claude: 'Claude', codex: 'Codex', api: 'the API model', local: 'the local model' }
export const agentName = (agent: Agent): string => agent.member?.name ?? NAMES[agent.route]

/** The same agent under another name: one service's same model, or anything on the local model. */
function sameAgent(settings: AppSettings, a: Agent, b: Agent): boolean {
  if (a.route !== b.route) return false
  if (a.route !== 'api') return true
  const one = settingsForAgent(settings, a.member)
  const other = settingsForAgent(settings, b.member)
  return one.apiProvider === other.apiProvider && one.apiModel === other.apiModel
}

async function canReview(settings: AppSettings, agent: Agent): Promise<boolean> {
  const left = (cli: 'claude' | 'codex'): boolean => (percentLeft(peekUsage(cli)) ?? 100) >= REVIEW_MIN_LEFT
  if (agent.route === 'codex') return peekUsage('codex')?.status !== 'error' && !codexMissing() && !toolHeld('codex') && left('codex')
  if (agent.route === 'claude') return !claudeMissing() && claudeBlockedUntil() === null && left('claude')
  const own = settingsForAgent(settings, agent.member)
  if (agent.route === 'api') return apiReadyForHandoffs(own) && !apiLowNow(own).low
  return own.localHandoffs && (await lmStudioAvailable(own).catch(() => false))
}

/** Who reviews what `leader` did, or why nobody does. `available` stands in for the live checks in tests. */
export async function pickReviewer(
  projectId: string | undefined,
  leader: Agent,
  available?: (agent: Agent) => Promise<boolean>
): Promise<Reviewer | { skipped: string }> {
  const settings = workSettingsFor(projectId)
  if (!settings.codexReview) return { skipped: 'skipped: reviews switched off' }
  const team = teamOf(settings).filter((a) => a.on)
  const of = (route: 'api' | 'local'): Agent[] => [{ route }, ...team.filter((a) => a.via === route).map((member) => ({ route, member }))]
  const order: Agent[] = [{ route: 'codex' }, { route: 'claude' }, ...of('api'), ...(settings.reviewLocal ? of('local') : [])]
  const off = (route: WorkRoute): boolean => workModeOf(settings) === 'manual' && fadersOf(settings)[route] === 0
  for (const agent of order) {
    if (off(agent.route) || sameAgent(settings, agent, leader)) continue
    if (await (available ?? ((a) => canReview(settings, a)))(agent)) return { ...agent, name: agentName(agent) }
  }
  return { skipped: 'skipped: no other agent available' }
}

/** What an agent without a fixed reply format is told about its answer. */
const AS_JSON = `Reply with ONLY a JSON object, no other text, in exactly this form:
{"summary": "one or two plain sentences", "findings": [{"severity": "high" | "medium" | "low", "file": "path/in/project.js", "line": 12, "title": "short title", "detail": "what goes wrong, and when"}]}
With nothing wrong, "findings" is [].`

/** A small model with 32k of context also has to fit its instructions and the files it reads. */
const LOCAL_DIFF_CHARS = 30_000

export interface ReviewJob {
  projectId?: string
  projectPath: string
  diff: string
  request: string
  /** Who made the changes. */
  by: string
  signal?: AbortSignal
  /** false: the local model answers straight away (to measure what thinking is worth). */
  thinking?: boolean
}

/** Runs the review. None of the reviewers can change anything. Throws when it can't run or its answer is unusable. */
export async function runReview(reviewer: Agent, job: ReviewJob): Promise<ReviewResult> {
  const { projectId, projectPath, diff, request, by, signal } = job
  if (reviewer.route === 'codex') return reviewChanges(projectPath, diff, request, signal, projectId, by)
  const settings = settingsForAgent(workSettingsFor(projectId), reviewer.member)
  if (reviewer.route === 'claude') {
    const result = await claudeHelper.run({
      prompt: `${reviewPrompt(request, diff, by)}\n\n${AS_JSON}`,
      cwd: projectPath,
      timeoutMs: 300_000,
      signal,
      readOnly: true,
      goNutz: false,
      model: settings.claudeModel ?? undefined,
      web: false,
      images: [],
      extensions: []
    })
    if (result.counts.steps) recordUsage(projectId, 'review', 'claude', result.counts)
    if (!result.ok) throw new Error(result.report)
    return parseReview(result.report)
  }
  const via = reviewer.route
  const result = await runLocalAgent({
    task: `${reviewPrompt(request, diff, by, via === 'local' ? LOCAL_DIFF_CHARS : undefined)}\n\n${AS_JSON}`,
    via,
    settings,
    ...(reviewer.member ? { name: reviewer.member.name } : {}),
    cwd: projectPath,
    readOnly: true,
    // Thinking first is worth it here (tests/eval/review.test.ts, Qwen3.6 35B, 2026-12-30): 8 of 8 planted
    // mistakes found instead of 6, no false alarms either way, about 25 s instead of 4. Now and then it
    // thinks for many minutes, hence the limit.
    ...(via === 'local' ? { thinking: job.thinking ?? true } : {}),
    signal,
    timeoutMs: via === 'local' ? 240_000 : 300_000
  })
  recordUsage(projectId, 'review', via === 'api' ? 'api' : 'lmstudio', result.usage)
  if (!result.ok) throw new Error(result.error ?? 'it gave no answer')
  return parseReview(result.text)
}

/** The findings worth fixing before the request is done. */
export const seriousOf = (findings: ReviewFinding[]): ReviewFinding[] => findings.filter((f) => f.severity !== 'low')
