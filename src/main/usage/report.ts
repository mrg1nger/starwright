import type { RouteWork, WorkRoute } from '@shared/types'
import { dollars } from '@shared/apiProviders'
import { monthSpend } from '../api/apiService'
import { trackLines, type TrackSummary } from '../delegation/trackReport'
import { toolVersionLines } from '@shared/update'
import type { ToolVersions } from '@shared/types'
import type { MemoryReport, RequestLogRow } from '../memory/store'
import type { HealthSummary } from '../memory/health'
import type { MemoryHealthKind } from '@shared/types'
import type { StepKind } from './requestLog'

// A plain-text usage report: where Claude's plan went (by project, by kind of
// work, by request) and how the work was split with Codex. Read by people in
// Settings and by Claude Code through the API, so it's compact and labelled.

/**
 * A rough weight for plan usage, in "fresh Sonnet input token" units: a cached
 * read costs about a tenth of fresh input and output about five times as much
 * (API price ratios; plan limits aren't published), Haiku about a third of
 * Sonnet and Opus about five thirds. An estimate for comparing, not a bill.
 */
export function weight(t: { fresh: number; cached: number; output: number }, model?: string | null): number {
  const factor = /haiku/i.test(model ?? '') ? 1 / 3 : /opus/i.test(model ?? '') ? 5 / 3 : 1
  return (t.fresh + t.cached * 0.1 + t.output * 5) * factor
}

/** Helpers that always run on Haiku when the log has no model for them. */
const HAIKU_KINDS = new Set(['route', 'scribe', 'tidy', 'brief', 'codemap', 'summary'])

export interface UsageRow {
  projectId: string
  agent: string
  kind: string
  model: string | null
  runs: number
  fresh: number
  cached: number
  output: number
}

const STEP_LABELS: Record<StepKind, string> = {
  read: 'reading/searching',
  edit: 'editing files itself',
  command: 'local commands',
  server: 'server commands (ssh/scp)',
  browser: 'browser checks',
  handoff: 'hand-offs to Codex',
  api: 'hand-offs to the API model',
  local: 'hand-offs to the local model',
  deploy: 'saved Deploy',
  progress: 'plan ticks',
  memory: 'memory',
  helper: 'helpers',
  other: 'other'
}

const pct = (part: number, whole: number): string => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '-')
const k = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n)))
const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)

/** Claude's tool calls by kind, as "40% browser checks, 20% ...", biggest first. */
export function stepMix(tools: Record<string, number>, top = 5): string {
  const total = sum(Object.values(tools))
  if (!total) return 'no tool calls'
  return Object.entries(tools)
    .sort((a, b) => b[1] - a[1])
    .slice(0, top)
    .map(([kind, n]) => `${pct(n, total)} ${STEP_LABELS[kind as StepKind] ?? kind}`)
    .join(', ')
}

function addTools(into: Record<string, number>, tools: Record<string, number>): void {
  for (const [kind, n] of Object.entries(tools)) into[kind] = (into[kind] ?? 0) + n
}

const ROUTE_LABELS: Record<WorkRoute, string> = { claude: 'Claude', codex: 'Codex', api: 'API model', local: 'Local model' }
const ROUTES: WorkRoute[] = ['claude', 'codex', 'api', 'local']

/** "Claude 45% (10) · Codex 55% (12)": each route's share of one kind of work, routes with none left out. */
function shares(work: Record<WorkRoute, RouteWork>, pick: (w: RouteWork) => number): string {
  const total = sum(ROUTES.map((r) => pick(work[r])))
  if (!total) return 'none'
  return ROUTES.filter((r) => pick(work[r]) > 0)
    .map((r) => `${ROUTE_LABELS[r]} ${pct(pick(work[r]), total)} (${pick(work[r])})`)
    .join(' · ')
}

export type TeamWork = { name: string; model: string | null; total: number; failed: number; checksFailed: number; reworked: number }

/** Who did the work, per route: the numbers behind the work equalizer's meters. */
export function workSection(
  work: Record<WorkRoute, RouteWork>,
  extra: {
    byKind?: { route: WorkRoute; model?: string; kind: string; total: number; failed: number; checksFailed: number; reworked: number }[]
    reviews?: Record<string, number>
    team?: TeamWork[]
  } = {}
): string[] {
  const lines = [
    '## Who did the work',
    `- Building (Claude editing itself, or a hand-off): ${shares(work, (w) => w.build)}`,
    `- In charge of requests: ${shares(work, (w) => w.lead)}`,
    `- Reviews: ${shares(work, (w) => w.review)}`,
    `- Background jobs: ${shares(work, (w) => w.background)}`
  ]
  const handoffs = ROUTES.filter((r) => work[r].handoffs.total > 0).map((r) => {
    const h = work[r].handoffs
    return `${ROUTE_LABELS[r]} ${h.total} (${h.failed} failed; checks failed ${h.checksFailed} of ${h.checksRun} run; ${h.reworked} redone)`
  })
  if (handoffs.length) lines.push(`- Hand-offs and how they went: ${handoffs.join(' · ')}`)
  const reviewed = ROUTES.filter((r) => work[r].reviewed.total > 0).map(
    (r) => `${ROUTE_LABELS[r]} ${work[r].reviewed.serious} of ${work[r].reviewed.total}`
  )
  if (reviewed.length) lines.push(`- Reviews that found something serious in work it helped build: ${reviewed.join(' · ')}`)
  const fixes = ROUTES.filter((r) => work[r].reviewed.fixesChecked > 0).map(
    (r) => `${ROUTE_LABELS[r]} ${work[r].reviewed.fixesFailed} of ${work[r].reviewed.fixesChecked}`
  )
  if (fixes.length) lines.push(`- Fixes after a review that still failed the checks: ${fixes.join(' · ')}`)
  const reactions = ROUTES.filter((r) => work[r].requests.built > 0).map((r) => {
    const q = work[r].requests
    return `${ROUTE_LABELS[r]} ${q.complaints} said wrong, ${q.undone} undone, of ${q.built}`
  })
  if (reactions.length) lines.push(`- Your reaction to requests it helped build: ${reactions.join(' · ')}`)
  if (extra.team?.length) {
    lines.push(`- Your team's hand-offs: ${extra.team.map((t) => `${t.name}${t.model ? ` (${t.model})` : ''} ${t.total} (${t.failed} failed, ${t.checksFailed} checks failed, ${t.reworked} redone)`).join(' · ')}`)
  }
  if (extra.byKind?.length) {
    lines.push('- By kind of task (hand-offs, failed, checks failed, redone):')
    for (const k of extra.byKind) {
      lines.push(`  - ${ROUTE_LABELS[k.route]}${k.model ? ` (${k.model})` : ''}, ${k.kind}: ${k.total}, ${k.failed} failed, ${k.checksFailed} checks failed, ${k.reworked} redone`)
    }
  }
  const reviews = Object.entries(extra.reviews ?? {}).sort((a, b) => b[1] - a[1])
  if (reviews.length) lines.push(`- Second opinions: ${reviews.map(([why, n]) => `${why} ${n}`).join(' · ')}`)
  return lines
}

const MODE_LABELS: Record<string, string> = {
  build: 'Build requests',
  plan: 'Making a plan',
  plan_build: 'Building an approved plan',
  takeover: 'Codex alone (Claude out)'
}

const AGENT_NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex', api: 'API model', cline: 'Cline', local: 'Local model' }

/** The report's Memory section (see memory_misses and fact_uses in the store). */
export function memoryLines(m: MemoryReport, days: number): string[] {
  const lines = [`## Memory (last ${days} day${days === 1 ? '' : 's'}; counted from 0.27.0)`]
  const share = (g: { judged: number; relevant: number }): string => (g.judged ? `, ${Math.round((100 * g.relevant) / g.judged)}% of ${g.judged} judged mattered` : '')
  const given = [
    m.given.pushed.total ? `${m.given.pushed.total} pushed with requests${share(m.given.pushed)}` : '',
    m.given.brought.total ? `${m.given.brought.total} brought along by links${share(m.given.brought)}` : '',
    m.given.recalled.total ? `${m.given.recalled.total} looked up by agents${share(m.given.recalled)}` : ''
  ].filter(Boolean)
  lines.push(`- Facts given to agents: ${given.length ? given.join(' · ') : 'none yet'}`)
  const recalls = Object.entries(m.recalls)
    .sort((a, b) => b[1] - a[1])
    .map(([agent, n]) => `${AGENT_NAMES[agent] ?? agent} ${n}`)
  if (recalls.length) lines.push(`- Look-ups by agent: ${recalls.join(' · ')}`)
  const { missed, ignored, restated } = m.misses
  lines.push(
    missed + ignored + restated
      ? `- You told an agent what memory already held: ${missed} missed (it wasn't given to the agent), ${ignored} ignored (it was, and the agent still got it wrong), ${restated} said up front`
      : '- You told an agent what memory already held: never, so far'
  )
  if (m.weeks.length > 1) {
    lines.push(`- By week: ${m.weeks.map((w) => `${w.week} ${w.missed} missed, ${w.ignored} ignored, ${w.restated} up front`).join(' · ')}`)
  }
  for (const t of m.top) {
    const text = t.text ? `"${t.text.replace(/\s+/g, ' ').slice(0, 90)}"` : `(fact ${t.factId}, since corrected or removed)`
    lines.push(`- Missed or ignored: ${text} (${t.missed} missed, ${t.ignored} ignored)`)
  }
  return lines
}

const HEALTH_LABELS: Record<MemoryHealthKind, (n: number) => string> = {
  brief: (n) => `The project brief has lines that don't belong in it (its own instructions, rules the user never gave, whole commands): ${n} project${n === 1 ? '' : 's'}`,
  duplicate: (n) => `Facts saved twice in other words: ${n} pair${n === 1 ? '' : 's'}`,
  procedure: (n) => `Test steps saved as procedures, or procedures that delete things marked key: ${n}`,
  global: (n) => `Lessons saved in several projects that could be one fact for all: ${n}`
}

/**
 * The report's Memory health section: what Starwright's own check of what's saved found. A kind
 * showing up in several projects is more likely Starwright's doing than any one project's, so it's
 * said: that's the line to act on in Starwright itself.
 */
export function healthLines(h: HealthSummary & { handoffs?: Record<string, number> }, recalls: Record<string, number> = {}): string[] {
  const lines = [`## Memory health (Starwright's own check of what's saved; ${h.projectsChecked} project${h.projectsChecked === 1 ? '' : 's'} checked)`]
  const kinds = (Object.keys(HEALTH_LABELS) as MemoryHealthKind[]).filter((k) => h.byKind[k]?.issues)
  for (const k of kinds) {
    const { issues, projects } = h.byKind[k]!
    const where = projects.length ? ` (${projects.slice(0, 6).join(', ')}${projects.length > 6 ? ` and ${projects.length - 6} more` : ''})` : ''
    const many = k !== 'global' && projects.length >= 2 ? ": in several projects, so likely Starwright's own doing" : ''
    lines.push(`- ${HEALTH_LABELS[k](k === 'brief' ? projects.length || issues : issues)}${where}${many}`)
  }
  if (!kinds.length) lines.push(h.projectsChecked ? '- Nothing found in the last checks.' : '- Not checked yet (it runs once a day per project, after a request).')
  const helpers = Object.entries(h.handoffs ?? {}).filter(([agent, n]) => agent !== 'claude' && n > 0)
  if (helpers.length) {
    lines.push(`- Memory look-ups by the helpers: ${helpers.map(([agent, n]) => `${AGENT_NAMES[agent] ?? agent} ${recalls[agent] ?? 0} in ${n} hand-off${n === 1 ? '' : 's'}`).join(' · ')}`)
  }
  const count = (s: Partial<Record<MemoryHealthKind, number>>): number => Object.values(s).reduce((a, b) => a + (b ?? 0), 0)
  const applied = count(h.stats.applied)
  const dismissed = count(h.stats.dismissed)
  if (applied + dismissed) {
    const by = (Object.keys(HEALTH_LABELS) as MemoryHealthKind[])
      .filter((k) => h.stats.applied[k] || h.stats.dismissed[k])
      .map((k) => `${k} ${h.stats.applied[k] ?? 0}/${h.stats.dismissed[k] ?? 0}`)
    lines.push(`- Suggestions so far: ${applied} applied, ${dismissed} dismissed (applied/dismissed: ${by.join(', ')})`)
  }
  return lines
}

export function buildReport(input: {
  days: number
  usage: UsageRow[]
  requests: RequestLogRow[]
  projectNames: Map<string, string>
  /** Plan windows right now, e.g. "Claude weekly 44% used". */
  plans?: string[]
  /** Only this project (its name), when the report was filtered. */
  only?: string
  /** Who did the work, per route. */
  work?: Record<WorkRoute, RouteWork>
  /** The team's hand-offs, by agent. */
  team?: TeamWork[]
  byKind?: { route: WorkRoute; model?: string; kind: string; total: number; failed: number; checksFailed: number; reworked: number }[]
  /** Whether requests were reviewed, or why not, with counts. */
  reviews?: Record<string, number>
  /** The track record: who's moved down for which kinds of task, and how that went. */
  track?: TrackSummary
  /** Codex and the Claude SDK: the version in use and whether a newer one is out. */
  tools?: ToolVersions
  /** What memory gave agents, how much of it mattered, and what the user had to tell them again. */
  memory?: MemoryReport
  /** What the health check found, and the hand-offs per agent (to set the helpers' look-ups against). */
  health?: HealthSummary & { handoffs?: Record<string, number> }
}): string {
  const { days, usage, requests, projectNames } = input
  const name = (id: string): string => (id ? projectNames.get(id) ?? id : '(no project: Chat tab)')
  const lines: string[] = [
    `Starwright usage, last ${days} day${days === 1 ? '' : 's'}${input.only ? ` (${input.only} only)` : ''}`,
    'Weights are estimates in fresh-Sonnet-input units (cached reads x0.1, output x5, Haiku /3, Opus x5/3).'
  ]
  if (input.plans?.length) lines.push(`Plans now: ${input.plans.join(' · ')}`)
  if (input.work) lines.push('', ...workSection(input.work, { byKind: input.byKind, reviews: input.reviews, team: input.team }))
  if (input.track) lines.push('', ...trackLines(input.track))
  if (input.memory) lines.push('', ...memoryLines(input.memory, days))
  if (input.health) lines.push('', ...healthLines(input.health, input.memory?.recalls))
  if (input.tools?.tools.length) lines.push('', ...toolVersionLines(input.tools))

  // ---- Claude by project and by kind of work
  const claudeRows = usage.filter((u) => u.agent === 'claude')
  const w = (u: UsageRow): number => weight(u, u.model ?? (HAIKU_KINDS.has(u.kind) ? 'haiku' : null))
  const claudeTotal = sum(claudeRows.map(w))
  const byProject = new Map<string, number>()
  const byKind = new Map<string, { weight: number; runs: number }>()
  for (const u of claudeRows) {
    byProject.set(u.projectId, (byProject.get(u.projectId) ?? 0) + w(u))
    const kind = byKind.get(u.kind) ?? { weight: 0, runs: 0 }
    kind.weight += w(u)
    kind.runs += u.runs
    byKind.set(u.kind, kind)
  }
  lines.push('', `## Claude, by project (total ${k(claudeTotal)})`)
  for (const [id, wt] of [...byProject].sort((a, b) => b[1] - a[1])) lines.push(`- ${name(id)}: ${pct(wt, claudeTotal)} (${k(wt)})`)
  lines.push('', '## Claude, by kind of work')
  for (const [kind, v] of [...byKind].sort((a, b) => b[1].weight - a[1].weight)) {
    lines.push(`- ${kind}: ${pct(v.weight, claudeTotal)} (${v.runs} runs)`)
  }
  const codexRows = usage.filter((u) => u.agent === 'codex')
  if (codexRows.length) {
    const codexTotal = sum(codexRows.map((u) => weight(u)))
    const kinds = new Map<string, { weight: number; runs: number }>()
    for (const u of codexRows) {
      const v = kinds.get(u.kind) ?? { weight: 0, runs: 0 }
      v.weight += weight(u)
      v.runs += u.runs
      kinds.set(u.kind, v)
    }
    lines.push('', `## Codex, by kind of work (total ${k(codexTotal)}, on its own plan)`)
    for (const [kind, v] of [...kinds].sort((a, b) => b[1].weight - a[1].weight)) lines.push(`- ${kind}: ${pct(v.weight, codexTotal)} (${v.runs} runs)`)
  }
  const apiRows = usage.filter((u) => u.agent === 'api')
  if (apiRows.length) {
    const apiTotal = sum(apiRows.map((u) => weight(u)))
    const kinds = new Map<string, { weight: number; runs: number }>()
    for (const u of apiRows) {
      const v = kinds.get(u.kind) ?? { weight: 0, runs: 0 }
      v.weight += weight(u)
      v.runs += u.runs
      kinds.set(u.kind, v)
    }
    lines.push('', `## The API model, by kind of work (total ${k(apiTotal)} tokens, paid per use: ${dollars(monthSpend())} spent this month)`)
    for (const [kind, v] of [...kinds].sort((a, b) => b[1].weight - a[1].weight)) lines.push(`- ${kind}: ${pct(v.weight, apiTotal)} (${v.runs} runs)`)
  }

  const lmRows = usage.filter((u) => u.agent === 'lmstudio')
  if (lmRows.length) {
    const kinds = new Map<string, { tokens: number; runs: number }>()
    for (const u of lmRows) {
      const v = kinds.get(u.kind) ?? { tokens: 0, runs: 0 }
      v.tokens += u.fresh + u.cached + u.output
      v.runs += u.runs
      kinds.set(u.kind, v)
    }
    lines.push('', `## The local model, by kind of work (${sum(lmRows.map((u) => u.runs))} runs on this computer, free; background jobs here no longer use Claude)`)
    for (const [kind, v] of [...kinds].sort((a, b) => b[1].runs - a[1].runs)) lines.push(`- ${kind}: ${v.runs} runs (${k(v.tokens)} tokens)`)
  }

  // ---- requests: who did what
  if (!requests.length) {
    lines.push('', 'No Build or Plan requests recorded in this period (requests are recorded from this version on).')
    return lines.join('\n')
  }
  const reqWeight = (r: RequestLogRow): number => weight(r.claude, r.model)
  lines.push('', `## Requests (${requests.length})`)
  const modes = new Map<string, RequestLogRow[]>()
  for (const r of requests) modes.set(r.mode, [...(modes.get(r.mode) ?? []), r])
  for (const [mode, rows] of modes) {
    const tools: Record<string, number> = {}
    for (const r of rows) addTools(tools, r.tools)
    const withHandoff = rows.filter((r) => r.handoffs > 0).length
    lines.push(
      `- ${MODE_LABELS[mode] ?? mode}: ${rows.length}, avg ${Math.round(sum(rows.map((r) => r.claudeSteps)) / rows.length)} Claude steps and ${k(sum(rows.map(reqWeight)) / rows.length)} each; ${withHandoff} handed work off. Claude's tool calls: ${stepMix(tools)}`
    )
  }

  // ---- the Claude/helpers split: where routing asked for a helper (older rows' tags named Codex,
  // newer ones name the agent a hand-off would go to first, or "the helpers")
  const ROUTED = /Codex|Cline|API model|local model|helpers|does most of the work|do most of the work|suggested for a part/i
  const codexRouted = requests.filter((r) => r.mode !== 'plan' && r.mode !== 'takeover' && ROUTED.test(r.route ?? ''))
  if (codexRouted.length) {
    const handedOff = codexRouted.filter((r) => r.handoffs > 0)
    const after = (kind: StepKind): number => handedOff.filter((r) => (r.tools[kind] ?? 0) > 0).length
    lines.push(
      '',
      `## Teamwork (${codexRouted.length} requests routed to the helpers)`,
      `- Handed work off: ${handedOff.length} (${pct(handedOff.length, codexRouted.length)}). Didn't: ${codexRouted.length - handedOff.length}.`,
      `- After handing off, Claude still edited files in ${after('edit')}, checked in a browser in ${after('browser')}, ran server commands in ${after('server')} and local commands in ${after('command')}.`,
      `- Claude's share of the work there: ${stepMix(Object.fromEntries(Object.entries(handedOff.reduce<Record<string, number>>((acc, r) => (addTools(acc, r.tools), acc), {})).filter(([kind]) => kind !== 'handoff')))}`,
      `- Codex tokens per request that handed off: ${k(sum(handedOff.map((r) => weight(r.codex))) / Math.max(1, handedOff.length))}; Claude's: ${k(sum(handedOff.map(reqWeight)) / Math.max(1, handedOff.length))}.`
    )
  }
  const toLocal = requests.filter((r) => (r.tools.local ?? 0) > 0)
  if (toLocal.length) {
    lines.push(
      `- Local model: ${toLocal.length} request${toLocal.length === 1 ? '' : 's'} handed work to the local model (${sum(toLocal.map((r) => r.tools.local ?? 0))} hand-offs, free; Claude's per request there: ${k(sum(toLocal.map(reqWeight)) / toLocal.length)}).`
    )
  }
  const toApi = requests.filter((r) => (r.tools.api ?? 0) > 0)
  if (toApi.length) {
    lines.push(
      `- API model: ${toApi.length} request${toApi.length === 1 ? '' : 's'} handed work to the API model (${sum(toApi.map((r) => r.tools.api ?? 0))} hand-offs, ${k(sum(toApi.map((r) => weight(r.api))))} API model tokens; Claude's per request there: ${k(sum(toApi.map(reqWeight)) / toApi.length)}).`
    )
  }
  const deployByHand = requests.filter((r) => (r.tools.server ?? 0) >= 3).length
  const savedDeploys = requests.filter((r) => (r.tools.deploy ?? 0) > 0).length
  if (deployByHand || savedDeploys) {
    lines.push(`- Deploys: ${savedDeploys} with the saved Deploy, ${deployByHand} requests ran 3+ server commands by hand.`)
  }

  // ---- the most expensive requests
  lines.push('', '## Most expensive requests')
  for (const r of [...requests].sort((a, b) => reqWeight(b) - reqWeight(a)).slice(0, 6)) {
    lines.push(
      `- ${r.at.slice(0, 16).replace('T', ' ')} ${name(r.projectId)} · ${MODE_LABELS[r.mode] ?? r.mode} · "${r.text.replace(/\s+/g, ' ').slice(0, 70)}" · ${r.claudeSteps} steps, ${k(reqWeight(r))}, ${r.handoffs} hand-off(s), ${Math.round(r.seconds / 60)} min${r.outcome !== 'done' ? ` · ${r.outcome}` : ''}. ${stepMix(r.tools, 4)}`
    )
  }
  return lines.join('\n')
}
