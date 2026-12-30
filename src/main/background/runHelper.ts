import { runCodexExec, codexReport } from '../cli/codexExec'
import { getSettings } from '../settings/store'
import { workSettingsFor } from '../projects/work'
import { keyFactsBlock } from '../memory/store'
import { memoryDb, memoryDbPath, memoryServerScriptPath } from '../memory/paths'
import { dollars } from '@shared/apiProviders'
import { briefBlock } from '../memory/brief'
import { NO_BROWSER_RULE } from '../memory/context'
import { helperTempEnv } from '../delegation/helperTemp'
import { localDocuments, localRecall } from '../delegation/codexTool'
import { runLocalAgent } from '../local/localAgent'
import { agentSecretEnv, helperSecretsNote, maskProjectSecrets } from '../secrets/vault'
import { apiReadyForHandoffs } from '../api/apiService'
import { chooseRoutes, helperAvailability, recentHandoffUse } from '../orchestrator/routing'
import { countsFromCodexEvents, recordUsage } from '../usage/tokens'
import { fadersOf, workModeOf } from '@shared/balance'
import type { BackgroundAgent, ReviewFinding } from '@shared/types'
import { reviewChanges } from '../review/codexReview'
import { reviewBlocked } from '../review/reviewFlow'
import type { HelperRun } from './backgroundJobs'

/** Longest a background to-do may run. */
export const BACKGROUND_TIMEOUT_MS = 30 * 60_000

/** What a background helper is told about where it is (ahead of the to-do). */
export const BACKGROUND_RULES = `You are doing one of the user's to-dos in the background, in a separate copy of their project (the current folder), while they carry on working in the original with Claude. When you finish, Starwright merges your changes into the original. So:
- Change only what the to-do needs; don't reformat or tidy other code (it makes clashes with the user's own work more likely).
- Don't install or update packages: node_modules is shared with the original project. If the to-do needs a new package, say so in your report instead.
- Don't commit, don't start servers that keep running, and don't touch git branches.
- Check your work the way the project checks itself (run its tests if it has them), then finish with a short report: what you changed, file by file, and how the checks went.`

function attempt<T>(fn: () => T): T | undefined {
  try {
    return fn()
  } catch {
    return undefined
  }
}

/** The equalizer's pick (the project's own, when it has them) of Codex and the API model for a background to-do (never the local model), or why nobody can take it. */
export async function chooseBackgroundAgent(projectId?: string): Promise<BackgroundAgent | string> {
  const settings = workSettingsFor(projectId)
  const { available, codexLow, apiLow } = await helperAvailability(settings)
  const faders = workModeOf(settings) === 'manual' ? fadersOf(settings) : undefined
  const routes = chooseRoutes({
    difficulty: 'moderate',
    kind: 'feature',
    // The API model from Settings does background to-dos, not the team's agents.
    available: { ...available, api: available.api && apiReadyForHandoffs(settings), local: false },
    codexLow,
    apiLow,
    faders,
    used: faders ? recentHandoffUse() : undefined
  })
  const pick = routes.find((r): r is BackgroundAgent => r === 'codex' || r === 'api')
  if (pick) return pick
  return faders && (available.codex || available.api)
    ? "The equalizer has Codex and the API model both at Off, so nobody can take a background to-do."
    : "Neither Codex nor the API model can take work right now (Codex isn't signed in or is held, and the API model is off, not set up or at its spending limit)."
}

/** Runs the helper in the copy of the project. */
export async function runBackgroundHelper(job: HelperRun): Promise<{ ok: boolean; report: string }> {
  const { projectId, projectPath, folder, signal } = job
  const keyFacts = attempt(() => keyFactsBlock(memoryDb(), projectId))
  const brief = attempt(() => briefBlock(projectId))
  const secretsNote = attempt(() => helperSecretsNote(projectId)) || undefined
  const env = { ...(attempt(() => agentSecretEnv(projectId)) ?? {}), ...helperTempEnv(projectId) }
  const memory = { scriptPath: memoryServerScriptPath(), dbPath: memoryDbPath(), projectId, projectPath }
  const task = `To-do:\n${job.text}`

  if (job.agent === 'codex') {
    const result = await runCodexExec({
      prompt: [BACKGROUND_RULES, secretsNote, task].filter(Boolean).join('\n\n'),
      env,
      cwd: folder,
      timeoutMs: BACKGROUND_TIMEOUT_MS,
      model: getSettings().codexModel ?? undefined,
      effort: getSettings().codexEffort ?? undefined,
      memory: { ...memory, keyFacts, brief, autoMemory: getSettings().autoMemory },
      signal
    })
    recordUsage(projectId, 'handoff', 'codex', countsFromCodexEvents(result.events))
    return { ok: result.exitCode === 0, report: maskProjectSecrets(projectId, codexReport(result)) }
  }

  if (!getSettings().apiHandoffs) return { ok: false, report: "Hand-offs to the API model are switched off in Starwright's Settings." }
  const result = await runLocalAgent({
    task: [BACKGROUND_RULES, keyFacts ? `Key facts:\n${keyFacts}` : undefined, brief, secretsNote, task, NO_BROWSER_RULE].filter(Boolean).join('\n\n'),
    via: 'api',
    env: attempt(() => agentSecretEnv(projectId)),
    temp: helperTempEnv(projectId),
    cwd: folder,
    timeoutMs: BACKGROUND_TIMEOUT_MS,
    signal,
    recall: (query) => localRecall(projectId, query),
    documents: localDocuments(projectId)
  })
  recordUsage(projectId, 'handoff', 'api', result.usage)
  const said = !result.ok && result.text && result.error ? `${result.error}\nIts last report: ${result.text}` : result.text || result.error || '(The API model finished with no report.)'
  const report = `${said}${result.costUsd ? `\n[${dollars(result.costUsd)}]` : ''}`
  return { ok: result.ok, report: maskProjectSecrets(projectId, report) }
}

/** One line per finding, for the message and the helper. */
function findingLines(findings: ReviewFinding[]): string {
  return findings.map((f, i) => `${i + 1}. [${f.severity}] ${f.file}${f.line ? `:${f.line}` : ''}: ${f.title}. ${f.detail}`).join('\n')
}

/**
 * Codex reviews a background to-do's work in the copy, as it reviews Claude's: never its own (Codex's
 * background work isn't reviewed), and not when reviews are off or Codex's plan is nearly used up. Real
 * problems (high or medium) go back to the helper for one round before the work comes in.
 */
export async function reviewBackground(job: HelperRun, diff: string): Promise<{ note: string; fix?: string }> {
  if (job.agent === 'codex') return { note: 'Not reviewed: Codex did it, and no agent reviews its own work.' }
  const blocked = reviewBlocked()
  if (blocked) return { note: `Not reviewed (${blocked.replace(/^skipped: /, '')}).` }
  if (!diff.trim()) return { note: 'Nothing to review.' }
  const result = await reviewChanges(job.folder, diff, job.text, job.signal, job.projectId, 'the API model')
  const serious = result.findings.filter((f) => f.severity === 'high' || f.severity === 'medium')
  const count = result.findings.length
  const found = count ? `\nFound ${count} issue${count === 1 ? '' : 's'}:\n${findingLines(result.findings)}` : ''
  const note = `Codex reviewed it: ${result.summary}${found}`
  if (!serious.length) return { note }
  return {
    note,
    fix: `Codex reviewed what you just did for the to-do "${job.text}" and flagged the problems below. Check each against the code: fix the real ones, and for any you believe are false alarms, say so in one line with the reason. Then report briefly what you changed. The same rules as before apply (no installs, no commits).\n\n${findingLines(serious)}`
  }
}
