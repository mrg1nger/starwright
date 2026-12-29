import type { AppSettings } from '@shared/types'
import { withProjectWork, withoutClaude } from '@shared/balance'
import { withLeader } from '@shared/leader'
import { getSettings } from '../settings/store'
import { claudeMissing } from '../cli/signedIn'
import { projectWork } from './store'

/**
 * The settings with this project's own equalizer laid over them (mode and faders), or the
 * global settings when it follows the global equalizer (or no project is given). Without Claude
 * signed in, or with another agent chosen to lead, Claude counts as Off.
 */
export function workSettingsFor(projectId?: string | null): AppSettings {
  const settings = withLeader(withProjectWork(getSettings(), projectWork(projectId)))
  return claudeMissing() ? withoutClaude(settings) : settings
}

/** " (this project)" when the project has its own equalizer settings, for the request log and the route tag. */
export function ownWorkMark(projectId?: string | null): string {
  return projectWork(projectId) ? ' (this project)' : ''
}
