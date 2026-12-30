import type { HelperRoute } from '@shared/balance'
import type { AppSettings } from '@shared/types'
import { claudeAtZero, fadersOf, leadersInOrder, localOnly, workModeOf } from '@shared/balance'
import { chosenLeader, startName } from '@shared/leader'
import { settingsForAgent, type TeamAgent } from '@shared/team'
import { LOCAL_SERVER_NAMES, localServerOf } from '@shared/localServer'
import { lmStudioAvailable } from '../cli/lmStudio'
import { claudeMissing, claudeOffReason, codexMissing } from '../cli/signedIn'
import { workSettingsFor } from '../projects/work'
import { claudeBlockedUntil, peekUsage, percentLeft } from '../usage/usage'
import { apiReady } from './routing'

// Who leads a request Claude isn't doing (it builds, plans and answers it itself).
// Claude's plan used up, or its service down: Codex, then the API model, then the local model.
// Claude's fader at Off: whoever the faders put first (leadersInOrder) that can take work now.

/** Below this share of Codex's plan left, Codex counts as out. */
export const CODEX_OUT_BELOW = 3

export const LEADER_NAMES: Record<HelperRoute, string> = { codex: 'Codex', api: 'The API model', local: 'The local model' }

function codexOut(): boolean {
  const left = percentLeft(peekUsage('codex'))
  return left !== undefined && left < CODEX_OUT_BELOW
}

/** Whether each agent could lead right now (Codex: its plan isn't used up; the API model: set up and within its spending limit; the local model: its server answers). */
export async function leaderAvailable(route: HelperRoute, projectId?: string, member?: TeamAgent): Promise<boolean> {
  if (route === 'codex') return !codexOut() && !codexMissing()
  const settings = settingsForAgent(workSettingsFor(projectId), member)
  if (route === 'api') return apiReady(settings)
  return lmStudioAvailable(settings)
}

/** Who leads: a route, on a team agent's model when one was picked. insteadOf: the user's pick, when it can't right now. */
export interface LeaderChoice {
  leader: HelperRoute
  member?: TeamAgent
  insteadOf?: string
}

/** The local model may take a request nobody above it could: hand-offs to it are on, and its fader isn't at Off. */
export function localMayStepIn(settings: AppSettings): boolean {
  return settings.localHandoffs && !(workModeOf(settings) === 'manual' && fadersOf(settings).local === 0)
}

/** The user picked another leader, but only Claude can take the request now (and isn't at Off). */
export async function claudeStandsIn(projectId?: string): Promise<boolean> {
  const choice = await chooseLeader(projectId)
  return 'problem' in choice && !!choice.claudeCan
}

/**
 * Who leads this project's request, or why nobody can. `available` stands in for the live checks in tests.
 */
export async function chooseLeader(
  projectId?: string,
  available: (route: HelperRoute, member?: TeamAgent) => Promise<boolean> = (r, member) => leaderAvailable(r, projectId, member)
): Promise<LeaderChoice | { problem: string; claudeCan?: boolean }> {
  const settings = workSettingsFor(projectId)
  // The agent the user picked; when it can't, the others by their faders.
  const chosen = chosenLeader(settings)
  if (chosen && (await available(chosen.route, chosen.member))) return { leader: chosen.route, ...(chosen.member ? { member: chosen.member } : {}) }
  const instead = chosen ? { insteadOf: chosen.name } : {}
  if (!chosen && !claudeAtZero(settings)) {
    // Claude's plan is used up or its service is down: Codex, else the API model, else the local model.
    if (await available('codex')) return { leader: 'codex' }
    if (await available('api')) return { leader: 'api' }
    if (localMayStepIn(settings) && (await available('local'))) return { leader: 'local' }
    // Codex can still try (it says itself when its plan is used up).
    if (!codexMissing()) return { leader: 'codex' }
    return { problem: "Claude is out right now, Codex isn't signed in, and neither the API model nor the local model can take the request, so nothing ran. Set one of them up in Settings, or try again when Claude is back." }
  }
  const order = leadersInOrder(fadersOf(settings))
  for (const route of order) if (await available(route)) return { leader: route, ...instead }
  if (localOnly(settings)) {
    const server = LOCAL_SERVER_NAMES[localServerOf(settings)]
    return { problem: `Local only is on, and the local model can't be reached (start ${server}'s server with a model, or check Settings → Models). Nothing else is used in Local only, so nothing ran.` }
  }
  // The user's pick can't lead, nor can anyone else: Claude, if it isn't at Off or out itself.
  if (chosen && !claudeAtZero(settings) && claudeBlockedUntil() === null) {
    return { problem: `${startName(chosen.name)} is set to lead but can't right now, and no other agent can either, so Claude is leading this request.`, claudeCan: true }
  }
  // Codex can still try (it says itself when its plan is used up).
  if (order.includes('codex') && !codexMissing()) return { leader: 'codex', ...instead }
  const names = order.map((r) => LEADER_NAMES[r].replace(/^The /, 'the ')).join(' and ')
  return { problem: `${chosen ? `${startName(chosen.name)} is set to lead but can't right now` : claudeOffReason()}, and ${names} ${order.length === 1 ? "can't" : "can't either"} take the request right now (${order.includes('codex') ? `Codex isn't signed in${order.length > 1 ? '; ' : ''}` : ''}${order.includes('api') ? 'the API model isn\'t set up, or is at its spending limit' : ''}${order.includes('api') && order.includes('local') ? '; ' : ''}${order.includes('local') ? "the local model's server isn't answering" : ''}). ${chosen ? 'Pick who leads in the equalizer at the top, or check Settings → Models.' : claudeMissing() ? 'Set one of them up in Settings, or sign in to Claude in Settings → Accounts.' : 'Turn another one up in the equalizer, or Claude back on.'}` }
}
