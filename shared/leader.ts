import { DEFAULT_FADERS, fadersOf, workModeOf, type AgentBalance, type HelperRoute, type WorkFaders, type WorkMode } from './balance'
import { teamOf, type TeamAgent } from './team'

// Who leads: takes the user's request, does it or splits it between the other agents, and reports
// back. Claude unless the user picks another agent (the equalizer's "Who leads", for every project or
// one). With another leader, Claude's own fader says how much of the work it's handed: at Off, none.

/** A helper route (Codex, the API model, the local model from Settings) or a team agent on one ("api:id"). */
export type LeaderId = 'claude' | HelperRoute | `api:${string}` | `local:${string}`

export interface Leader {
  id: Exclude<LeaderId, 'claude'>
  route: HelperRoute
  /** The team agent, when it's one of those. */
  member?: TeamAgent
  /** Its name in a sentence. */
  name: string
}

interface LeaderSettings {
  leader?: LeaderId | null
  team?: unknown
  workMode?: WorkMode | null
  workFaders?: Partial<WorkFaders> | null
  agentBalance?: AgentBalance
}

const ROUTE_NAMES: Record<HelperRoute, string> = { codex: 'Codex', api: 'the API model', local: 'the local model' }

/** A saved choice, or null when it isn't one. */
export function leaderIdOf(raw: unknown): LeaderId | null {
  return typeof raw === 'string' && /^(claude|codex|api|local|(api|local):[\w-]{1,40})$/.test(raw) ? (raw as LeaderId) : null
}

/** The agent behind an id, or null (Claude, or a team agent that's gone or switched off). */
export function findLeader(settings: { team?: unknown }, id: unknown): Leader | null {
  const clean = leaderIdOf(id)
  if (!clean || clean === 'claude') return null
  const [route, memberId] = clean.split(':') as [HelperRoute, string | undefined]
  if (!memberId) return { id: clean, route, name: ROUTE_NAMES[route] }
  const member = teamOf(settings).find((a) => a.on && a.via === route && a.id === memberId)
  return member ? { id: clean, route, member, name: member.name } : null
}

/** Who the user chose to lead instead of Claude, or null. One whose fader is at Off never works, so it doesn't lead either. */
export function chosenLeader(settings: LeaderSettings): Leader | null {
  const leader = findLeader(settings, settings.leader)
  if (!leader) return null
  return workModeOf(settings) === 'manual' && fadersOf(settings)[leader.route] === 0 ? null : leader
}

/** The settings with a chosen leader: on Auto, faders left from an earlier Manual don't count. Claude's stays as the user set it. */
export function withLeader<T extends LeaderSettings>(settings: T): T {
  if (!chosenLeader(settings) || workModeOf(settings) === 'manual') return settings
  return { ...settings, workMode: 'auto' as const, workFaders: { ...DEFAULT_FADERS } }
}

/**
 * Up to 0.61.0 picking another leader switched Claude off. For a choice saved then, the settings that say
 * so (Manual, Claude at Off), so an update doesn't start using the user's Claude plan. Null: nothing to
 * change (Claude leads, or the pick didn't count because its fader is at Off).
 */
export function claudeOffAsBefore(saved: Omit<LeaderSettings, 'team' | 'leader'> & { leader?: unknown }): { mode: 'manual'; faders: WorkFaders } | null {
  const leader = leaderIdOf(saved.leader)
  if (!leader || leader === 'claude') return null
  if (workModeOf(saved) !== 'manual') return { mode: 'manual', faders: { ...DEFAULT_FADERS, claude: 0 } }
  const faders = fadersOf(saved)
  return faders[leader.split(':')[0] as HelperRoute] === 0 ? null : { mode: 'manual', faders: { ...faders, claude: 0 } }
}

/** Everyone who can be picked: Claude, Codex, the two models from Settings and the team (switched on). */
export function leaderChoices(settings: { team?: unknown }): { id: LeaderId; label: string }[] {
  return [
    { id: 'claude', label: 'Claude' },
    { id: 'codex', label: 'Codex' },
    { id: 'api', label: 'API model' },
    { id: 'local', label: 'Local model' },
    ...teamOf(settings)
      .filter((a) => a.on)
      .map((a) => ({ id: `${a.via}:${a.id}` as LeaderId, label: `${a.name}${a.model ? ` (${a.model.split('/').at(-1)})` : ''}` }))
  ]
}

/** "The API model", at the start of a sentence. */
export const startName = (name: string): string => name.replace(/^the /, 'The ')
