import { app } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { AppSettings } from '@shared/types'
import { claudeOffAsBefore } from '@shared/leader'

const DEFAULTS: AppSettings = {
  dashboard: null,
  agentBalance: 'auto',
  leaderShares: true,
  limitTakeover: 'auto',
  autoAsk: true,
  rotateAtTokens: 120_000,
  autoCompact: true,
  remoteAccess: 'off',
  remotePort: 7428,
  remoteReadOnly: false,
  planBigRequests: 'ask',
  claudeModel: null,
  codexModel: null,
  codexEffort: null,
  trayMode: false,
  schedulesPaused: false,
  pluginsPaused: false,
  startWithWindows: false,
  backupDaily: true,
  backupDir: null,
  backupKeep: 7,
  backupLastAt: null,
  backupLastError: null,
  phoneAlerts: false,
  phoneAlertServer: 'https://ntfy.sh',
  phoneAlertTopic: null,
  themeId: 'midnight',
  smartRouting: true,
  aiRouting: true,
  codeMap: true,
  autoMemory: true,
  webSearch: true,
  freshSessions: false,
  exportAgentsFile: false,
  stepUpForComplex: false,
  codexReview: true,
  reviewLocal: false,
  checkClaude: true,
  checkRequest: true,
  apiHandoffs: true,
  apiHelpers: false,
  apiProvider: 'openrouter',
  apiUrl: null,
  apiModel: null,
  apiContext: null,
  apiPrices: null,
  apiMonthlyLimit: 10,
  apiTaskLimit: 1,
  team: [],
  lmStudioHelpers: false,
  localServer: 'lmstudio',
  lmStudioUrl: 'http://localhost:1234',
  lmStudioModel: null,
  llamaCppUrl: 'http://localhost:8080',
  llamaCppModel: null,
  lmStudioContextLength: 32_768,
  lmStudioUnloadMinutes: 60,
  localHandoffs: false,
  updateChecks: true,
  skippedVersion: null,
  skippedToolVersions: {},
  lastRunVersion: null
}

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

export function getSettings(): AppSettings {
  const file = settingsPath()
  if (!existsSync(file)) return { ...DEFAULTS }
  try {
    const saved = JSON.parse(readFileSync(file, 'utf-8')) as Partial<AppSettings>
    const before = saved.leaderShares ? null : claudeOffAsBefore(saved)
    return { ...DEFAULTS, ...saved, ...(before ? { workMode: before.mode, workFaders: before.faders } : {}), leaderShares: true }
  } catch {
    return { ...DEFAULTS }
  }
}

export function updateSettings(patch: Partial<AppSettings>): AppSettings {
  const next = { ...getSettings(), ...patch }
  writeFileSync(settingsPath(), JSON.stringify(next, null, 2), 'utf-8')
  return next
}
