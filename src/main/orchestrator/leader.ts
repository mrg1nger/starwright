import type { HelperRoute } from '@shared/balance'
import type { AppSettings } from '@shared/types'
import { claudeAtZero, fadersOf, leadersInOrder, localOnly, workModeOf } from '@shared/balance'
import { LOCAL_SERVER_NAMES, localServerOf } from '@shared/localServer'
import { lmStudioAvailable } from '../cli/lmStudio'
import { claudeMissing, claudeOffReason, codexMissing } from '../cli/signedIn'
import { workSettingsFor } from '../projects/work'
import { peekUsage, percentLeft } from '../usage/usage'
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
export async function leaderAvailable(route: HelperRoute, projectId?: string): Promise<boolean> {
  if (route === 'codex') return !codexOut() && !codexMissing()
  if (route === 'api') return apiReady(workSettingsFor(projectId))
  return lmStudioAvailable()
}

/** The local model may take a request nobody above it could: hand-offs to it are on, and its fader isn't at Off. */
export function localMayStepIn(settings: AppSettings): boolean {
  return settings.localHandoffs && !(workModeOf(settings) === 'manual' && fadersOf(settings).local === 0)
}

/**
 * Who leads this project's request, or why nobody can. `available` stands in for the live checks in tests.
 */
export async function chooseLeader(
  projectId?: string,
  available: (route: HelperRoute) => Promise<boolean> = (r) => leaderAvailable(r, projectId)
): Promise<{ leader: HelperRoute } | { problem: string }> {
  const settings = workSettingsFor(projectId)
  if (!claudeAtZero(settings)) {
    // Claude's plan is used up or its service is down: Codex, else the API model, else the local model.
    if (await available('codex')) return { leader: 'codex' }
    if (await available('api')) return { leader: 'api' }
    if (localMayStepIn(settings) && (await available('local'))) return { leader: 'local' }
    // Codex can still try (it says itself when its plan is used up).
    if (!codexMissing()) return { leader: 'codex' }
    return { problem: "Claude is out right now, Codex isn't signed in, and neither the API model nor the local model can take the request, so nothing ran. Set one of them up in Settings, or try again when Claude is back." }
  }
  const order = leadersInOrder(fadersOf(settings))
  for (const route of order) if (await available(route)) return { leader: route }
  if (localOnly(settings)) {
    const server = LOCAL_SERVER_NAMES[localServerOf(settings)]
    return { problem: `Local only is on, and the local model can't be reached (start ${server}'s server with a model, or check Settings → Models). Nothing else is used in Local only, so nothing ran.` }
  }
  // Codex can still try (it says itself when its plan is used up).
  if (order.includes('codex') && !codexMissing()) return { leader: 'codex' }
  const names = order.map((r) => LEADER_NAMES[r].replace(/^The /, 'the ')).join(' and ')
  return { problem: `${claudeOffReason()}, and ${names} ${order.length === 1 ? "can't" : "can't either"} take the request right now (${order.includes('codex') ? `Codex isn't signed in${order.length > 1 ? '; ' : ''}` : ''}${order.includes('api') ? 'the API model isn\'t set up, or is at its spending limit' : ''}${order.includes('api') && order.includes('local') ? '; ' : ''}${order.includes('local') ? "the local model's server isn't answering" : ''}). ${claudeMissing() ? 'Set one of them up in Settings, or sign in to Claude in Settings → Accounts.' : 'Turn another one up in the equalizer, or Claude back on.'}` }
}
