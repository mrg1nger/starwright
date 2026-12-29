import { API_PROVIDERS, type ApiPrices, type ApiProviderId } from './apiProviders'
import { localServerOf, type LocalServerKind } from './localServer'
import type { AppSettings, TaskDifficulty, TaskKind } from './types'

// The team: extra agents the user names, each Starwright's own agent on a model of its own (another
// model on an AI service, or another local model or server). The API model and the local model set
// up in Settings stay the all-rounders; a team agent takes hand-offs next to them. The equalizer still
// decides between Codex, the API models and the local models; the team decides which one of them.

export interface TeamAgent {
  id: string
  name: string
  on: boolean
  via: 'api' | 'local'
  /** The AI service (via 'api'). Custom uses the address of the API model's settings, as its key does. */
  provider: ApiProviderId
  /** The model; for a local agent null means the one loaded on its server. */
  model: string | null
  /** A local agent's own server (null: the local model's). */
  url: string | null
  server: LocalServerKind
  /** The model's context and prices, when its service doesn't list them. */
  context: number | null
  prices: ApiPrices | null
  /** Most one task may spend, US dollars (null: the API model's limit; 0: no limit). */
  taskLimit: number | null
  /** The kinds of task it takes (empty: any). */
  kinds: TaskKind[]
  /** The hardest work it takes. */
  hardest: TaskDifficulty
  /** The user's words on its role, told to the agent and to Claude. */
  about: string
}

export const TASK_KINDS: { id: TaskKind; label: string }[] = [
  { id: 'feature', label: 'Features' },
  { id: 'bugfix', label: 'Bug fixes' },
  { id: 'tests', label: 'Tests' },
  { id: 'refactor', label: 'Refactoring' },
  { id: 'boilerplate', label: 'Boilerplate' },
  { id: 'docs', label: 'Docs' },
  { id: 'other', label: 'Other' }
]

export const MAX_TEAM = 8
const LEVELS: TaskDifficulty[] = ['simple', 'moderate', 'hard']
/** Names that already mean another agent. */
const TAKEN = new Set(['claude', 'codex', 'api', 'local', 'api model', 'local model', 'the api model', 'the local model', 'cline', 'helper'])

/** A name as it's kept: one short line, without the brackets and quotes hand-off notes are read by. */
export function cleanName(raw: unknown): string {
  return String(raw ?? '').replace(/[()[\]<>"“”;:\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 24).trim()
}

/** What's wrong with a name for an agent, or null. */
export function nameProblem(name: string, others: Pick<TeamAgent, 'name'>[]): string | null {
  const clean = cleanName(name).toLowerCase()
  if (!clean) return 'Give it a name.'
  if (TAKEN.has(clean)) return 'That name already means another agent.'
  if (others.some((o) => o.name.toLowerCase() === clean)) return 'Another agent has that name.'
  return null
}

const numberIn = (v: unknown, min: number): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= min ? v : null)
const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)

/** The saved team, tidied: unusable entries and repeated names are left out. */
export function teamOf(settings: { team?: unknown }): TeamAgent[] {
  if (!Array.isArray(settings.team)) return []
  const team: TeamAgent[] = []
  for (const raw of settings.team as (Partial<TeamAgent> | null)[]) {
    if (!raw || typeof raw !== 'object' || (raw.via !== 'api' && raw.via !== 'local')) continue
    const name = cleanName(raw.name)
    const id = String(raw.id ?? '').replace(/[^\w-]/g, '').slice(0, 40)
    if (!id || team.some((a) => a.id === id) || nameProblem(name, team)) continue
    const prices = raw.prices && numberIn(raw.prices.input, 0) !== null && numberIn(raw.prices.output, 0) !== null ? raw.prices : null
    const hardest = LEVELS.includes(raw.hardest as TaskDifficulty) ? (raw.hardest as TaskDifficulty) : 'simple'
    team.push({
      id,
      name,
      on: raw.on !== false,
      via: raw.via,
      provider: API_PROVIDERS.some((p) => p.id === raw.provider) ? raw.provider! : API_PROVIDERS[0].id,
      model: text(raw.model, 200),
      url: raw.via === 'local' ? text(raw.url, 300) : null,
      server: raw.server === 'llamacpp' ? 'llamacpp' : 'lmstudio',
      context: numberIn(raw.context, 2048),
      prices,
      taskLimit: numberIn(raw.taskLimit, 0),
      kinds: TASK_KINDS.map((k) => k.id).filter((k) => Array.isArray(raw.kinds) && raw.kinds.includes(k)),
      // Hard work never goes to a local model.
      hardest: raw.via === 'local' && hardest === 'hard' ? 'moderate' : hardest,
      about: String(raw.about ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)
    })
    if (team.length === MAX_TEAM) break
  }
  return team
}

/** The settings as this agent sees them: its own service, model, server and limits laid over them. */
export function settingsForAgent(settings: AppSettings, agent: TeamAgent | undefined): AppSettings {
  if (!agent) return settings
  if (agent.via === 'api') {
    return {
      ...settings,
      apiProvider: agent.provider,
      apiModel: agent.model,
      apiContext: agent.context,
      apiPrices: agent.prices,
      apiTaskLimit: agent.taskLimit ?? settings.apiTaskLimit
    }
  }
  const server = agent.url ? agent.server : localServerOf(settings)
  const url = agent.url ? (server === 'llamacpp' ? { llamaCppUrl: agent.url } : { lmStudioUrl: agent.url }) : {}
  return {
    ...settings,
    localServer: server,
    ...url,
    ...(server === 'llamacpp' ? { llamaCppModel: agent.model } : { lmStudioModel: agent.model }),
    lmStudioContextLength: agent.context ?? settings.lmStudioContextLength
  }
}

/** Tests, boilerplate and docs count as simple unless said to be hard (as chooseRoutes has it). */
function levelOf(kind: TaskKind, difficulty: TaskDifficulty): number {
  const plain = kind === 'tests' || kind === 'boilerplate' || kind === 'docs'
  return LEVELS.indexOf(difficulty === 'moderate' && plain ? 'simple' : difficulty)
}

/** Whether the agent takes this kind of task at this difficulty. */
export function takes(agent: TeamAgent, kind: TaskKind, difficulty: TaskDifficulty): boolean {
  return (!agent.kinds.length || agent.kinds.includes(kind)) && levelOf(kind, difficulty) <= LEVELS.indexOf(agent.hardest)
}

/** Most agents tried on one route before the task goes to the next: a task nobody manages shouldn't visit the whole team. */
export const TRIES_PER_ROUTE = 2

/**
 * Who on one route (the API models, or the local models) gets a task, best first. `undefined` is the
 * all-rounder from Settings. One that names this kind of task goes before an all-rounder; between
 * equals, the one given fewer hand-offs lately. The second, if the first fails, is preferably on
 * another service or server, in case that is what's wrong.
 */
export function orderTeam(
  members: (TeamAgent | undefined)[],
  task: { kind: TaskKind; difficulty: TaskDifficulty },
  used: (agent: TeamAgent | undefined) => number = () => 0
): (TeamAgent | undefined)[] {
  const ranked = members
    .filter((m) => !m || takes(m, task.kind, task.difficulty))
    .map((m, i) => ({ m, i, specialist: m?.kinds.length ? 0 : 1, used: used(m) }))
    .sort((a, b) => a.specialist - b.specialist || a.used - b.used || a.i - b.i)
    .map((x) => x.m)
  const home = (m: TeamAgent | undefined): string => (!m ? '' : m.via === 'api' ? m.provider : (m.url ?? ''))
  if (ranked.length < 3) return ranked
  const [first, ...rest] = ranked
  return [first, ...rest.filter((m) => home(m) !== home(first)), ...rest.filter((m) => home(m) === home(first))]
}

/** "Features, Tests · up to moderate". */
export function takesText(agent: TeamAgent): string {
  const kinds = agent.kinds.length ? agent.kinds.map((k) => TASK_KINDS.find((t) => t.id === k)!.label).join(', ') : 'Any kind of task'
  return `${kinds} · ${agent.hardest === 'simple' ? 'simple work only' : agent.hardest === 'moderate' ? 'up to moderate work' : 'up to hard work'}`
}

/** An agent named by the user or Claude, whatever the capitals. */
export function findAgent(team: TeamAgent[], name: string | undefined): TeamAgent | undefined {
  const wanted = cleanName(name).toLowerCase()
  return wanted ? team.find((a) => a.name.toLowerCase() === wanted) : undefined
}
