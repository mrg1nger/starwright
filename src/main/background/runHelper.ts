import { runCodexExec, codexReport } from '../cli/codexExec'
import { runCline } from '../cli/clineExec'
import { clineModelFor } from '../cli/clineAcp'
import { getSettings } from '../settings/store'
import { keyFactsBlock } from '../memory/store'
import { memoryDb, memoryDbPath, memoryServerScriptPath } from '../memory/paths'
import { briefBlock } from '../memory/brief'
import { NO_BROWSER_RULE } from '../memory/context'
import { helperTempEnv } from '../delegation/helperTemp'
import { CLINE_INSTRUCTIONS } from '../delegation/codexTool'
import { agentSecretEnv, helperSecretsNote, maskProjectSecrets } from '../secrets/vault'
import { chooseRoutes, helperAvailability, recentHandoffUse } from '../orchestrator/routing'
import { countsFromCodexEvents, recordUsage } from '../usage/tokens'
import { fadersOf, workModeOf } from '@shared/balance'
import type { BackgroundAgent } from '@shared/types'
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

/** The equalizer's pick of Codex and Cline for a background to-do (never the local model), or why nobody can take it. */
export async function chooseBackgroundAgent(): Promise<BackgroundAgent | string> {
  const settings = getSettings()
  const { available, codexLow, clineLow } = await helperAvailability(settings)
  const faders = workModeOf(settings) === 'manual' ? fadersOf(settings) : undefined
  const routes = chooseRoutes({
    difficulty: 'moderate',
    kind: 'feature',
    available: { ...available, local: false },
    codexLow,
    clineLow,
    faders,
    used: faders ? recentHandoffUse() : undefined
  })
  const pick = routes.find((r): r is BackgroundAgent => r === 'codex' || r === 'cline')
  if (pick) return pick
  return faders && (available.codex || available.cline)
    ? "The equalizer has Codex and Cline both at Off, so nobody can take a background to-do."
    : "Neither Codex nor Cline can take work right now (Codex isn't signed in or is held, and Cline is off or not set up)."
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

  if (!getSettings().clineHandoffs) return { ok: false, report: "Hand-offs to Cline are switched off in Starwright's Settings." }
  const result = await runCline({
    prompt: [
      CLINE_INSTRUCTIONS,
      BACKGROUND_RULES,
      keyFacts ? `Key facts:\n${keyFacts}` : undefined,
      brief,
      secretsNote,
      task,
      NO_BROWSER_RULE
    ]
      .filter(Boolean)
      .join('\n\n'),
    env,
    mode: 'build',
    cwd: folder,
    model: await clineModelFor('handoff'),
    timeoutMs: BACKGROUND_TIMEOUT_MS,
    signal,
    memory
  })
  recordUsage(projectId, 'handoff', 'cline', result.usage)
  const report = result.text || result.error || '(Cline finished with no final message.)'
  return { ok: result.ok, report: maskProjectSecrets(projectId, report) }
}
