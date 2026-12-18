import type { AppSettings } from '@shared/types'
import { withProjectWork } from '@shared/balance'
import { getSettings } from '../settings/store'
import { projectWork } from './store'

/**
 * The settings with this project's own equalizer laid over them (mode and faders), or the
 * global settings when it follows the global equalizer (or no project is given).
 */
export function workSettingsFor(projectId?: string | null): AppSettings {
  return withProjectWork(getSettings(), projectWork(projectId))
}

/** " (this project)" when the project has its own equalizer settings, for the request log and the route tag. */
export function ownWorkMark(projectId?: string | null): string {
  return projectWork(projectId) ? ' (this project)' : ''
}
