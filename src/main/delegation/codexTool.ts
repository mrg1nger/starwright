import { codexTokenReader, pollTokens } from './liveTokens'
import { documentsAnswer, hasDocuments, type DocumentQuery } from '../memory/documents'
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { app } from 'electron'
import { existsSync } from 'fs'
import { join } from 'path'
import * as z from 'zod/v4'
import { codexReport, runCodexExec, type CodexExecArgs, type CodexExecResult } from '../cli/codexExec'
import { isCommandJob } from '../local/commandJob'
import { runLocalAgent, type SubtaskArgs } from '../local/localAgent'
import { claudeHelper } from './claudeRun'
import { claudeMissing } from '../cli/signedIn'
import { claudeBlockedUntil, claudeOutage, noteClaudeLimit, noteClaudeOutage, peekUsage, percentLeft } from '../usage/usage'
import type { LeaderHelpers } from './leading'
import { progressNote } from '../cli/codexActivity'
import { getSettings } from '../settings/store'
import { TRIES_PER_ROUTE, findAgent, orderTeam, settingsForAgent, teamOf, type TeamAgent } from '@shared/team'
import { localServerModel } from '@shared/localServer'
import { apiReadyForHandoffs, apiStatus } from '../api/apiService'
import { lmStudioAvailable, localBase } from '../cli/lmStudio'
import { workSettingsFor } from '../projects/work'
import { addedLinesOf } from './redone'
import { memoryDb } from '../memory/paths'
import { codeSummariesFor, finishHandoff, keyFactsBlock, latestHandoffModel, memberCountsSince, noteFactUses, startHandoff, trackRows } from '../memory/store'
import { codexRunModel } from '../cli/codexSessions'
import { TRACK_DAYS, applyTrackRecord, assess, moveTag, orderNote, recordText, whoOf, type Track } from './trackRecord'
import { conventionsFor, recallFacts } from '../memory/meaning'
import { digestDiff } from './diffDigest'
import { leftoverNote } from './leftovers'
import { aboutOtherAgent } from './agentNotes'
import { briefBlock } from '../memory/brief'
import { HANDOFF_ENDING, NO_BROWSER_RULE, WEB_RULE, handoffContext } from '../memory/context'
import { currentHelperTools, helperExtensionNote, helperToolsNote } from './helperTools'
import { activeExtensions, extensionInstructions, helperExtensions } from '../extensions/store'
import { helperTempEnv } from './helperTemp'
import { addedFiles, changeStats, diffSnapshots, restoreSnapshot, takeSnapshot, type FileChange } from '../git/snapshots'
import { estimateReadTokens, fitsLocalContext } from './taskSize'
import { DEFAULT_LOAD_CONTEXT } from '../cli/lmStudio'
import { verifyChanges } from '../review/checks'
import { countsFromCodexEvents, recordUsage } from '../usage/tokens'
import type { AppSettings, DelegationActivity, LiveTokens, TaskDifficulty, TaskKind, WorkRoute } from '@shared/types'
import { agentId, agentName, routedNote, type HandoffAgent } from '@shared/handoff'
import { dollars } from '@shared/apiProviders'
import { chooseRoutes, helperAvailability, recentHandoffUse, type HelperRoute } from '../orchestrator/routing'
import { claudeAtZero, fadersOf, fadersText, workModeOf } from '@shared/balance'
import type { AgentInstallRequest } from '../extensions/install'
import { saveRecipe } from '../deploy/deploy'
import { listSchedules, saveSchedule, summarize as summarizeSchedule } from '../schedule/scheduler'
import { agentSecretEnv, helperSecretsNote, maskProjectSecrets } from '../secrets/vault'

export type DelegationProgressListener = (note: string) => void

/** What the user asked for in this turn, in their own words, to pass along with a hand-off. */
export interface RequestContext {
  text: string
  /** When the request started (ISO), so hand-offs redone later in it can be marked. */
  startedAt?: string
  /** Description of an element they pointed at in the preview. */
  element?: string
  /** Paths of images they attached (the originals). */
  images: string[]
}

/** A Codex session that later hand-offs in the same request can pick up. */
export interface CodexThread {
  id: string
  /** The mode it was started in; a session isn't carried across a Go Nutz change. */
  unsandboxed: boolean
}

/** How long a hand-off may run before it is stopped (real tasks on a big project take a while). */
export const HANDOFF_TIMEOUT_MS = 15 * 60_000
/** A routed hand-off to the API model or the local model with another agent behind it gets this long before it's passed on. */
const FALLBACK_TIMEOUT_MS = 10 * 60_000
const ROUTE_AGENT: Record<WorkRoute, HandoffAgent> = { claude: 'Claude', codex: 'Codex', api: 'API model', local: 'Local model' }

/** Who can be tried: Claude (when it isn't the one leading), Codex, the API model or local model from Settings, or a team agent ("api:id"). */
export type Candidate = WorkRoute | `api:${string}` | `local:${string}`
const routeOfCandidate = (c: Candidate): WorkRoute => c.split(':')[0] as WorkRoute
const defaultName = (c: Candidate): string => agentName(ROUTE_AGENT[routeOfCandidate(c)])

/** The local model's recall tool: this project's and the global facts that match, listed as Claude's recall lists them. */
export async function localRecall(projectId: string, query: string): Promise<string> {
  const found = await recallFacts(memoryDb(), projectId, query, 8)
  // Counted as looked up by the local model (or the API model: Starwright's own agent either way), as the memory tool counts Claude's and Codex's.
  noteFactUses(memoryDb(), projectId, found.map((f) => f.id), 'recalled', 'local')
  if (!found.length) return `Nothing remembered matches "${query}".`
  return `Remembered about "${query}":\n${found.map((f) => `- [${f.category}] ${f.text}`).join('\n')}`
}

/** The documents tool for Starwright's own agent, when the project has any: smaller parts, as its context can be small. */
export function localDocuments(projectId: string): ((query: DocumentQuery) => string) | undefined {
  return attempt(() => hasDocuments(memoryDb(), projectId)) ? (query) => documentsAnswer(memoryDb(), projectId, query, LOCAL_DOCUMENT_CHARS) : undefined
}
const LOCAL_DOCUMENT_CHARS = 8000

/** Below this share of a Claude plan window left, Claude is the last to be handed work. */
const CLAUDE_LOW = 15

/** Most memory context sent with a local-model hand-off (its room is limited). */
const LOCAL_CONTEXT_CHARS = 6000
/** The same for the API model: more room, but every token it reads is paid for. */
const API_CONTEXT_CHARS = 12000

/** Longest summary returned to Claude; the full report is kept for the handoffs tool. */
const SUMMARY_CHARS = 1500
/** A diff this small is included, so Claude doesn't have to open the files to review it. */
const DIFF_INLINE_CHARS = 4000

function currentKeyFacts(projectId: string): string | undefined {
  try {
    return keyFactsBlock(memoryDb(), projectId)
  } catch {
    return undefined // memory unavailable: Codex can still search it
  }
}

/** Never lets bookkeeping failures get in the way of the hand-off itself. */
function attempt<T>(work: () => T): T | undefined {
  try {
    return work()
  } catch (err) {
    console.warn('Hand-off bookkeeping failed:', (err as Error).message)
    return undefined
  }
}

/** The same for work that takes a moment (a memory search). */
async function attemptLater<T>(work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work()
  } catch (err) {
    console.warn('Hand-off bookkeeping failed:', (err as Error).message)
    return undefined
  }
}

function describeChanges(changes: FileChange[]): string {
  const shown = changes.slice(0, 12).map((c) => {
    const delta = [c.added ? `+${c.added}` : '', c.removed ? `-${c.removed}` : ''].filter(Boolean).join(' ')
    return `${c.path}${delta ? ` (${delta})` : ''}`
  })
  return `${shown.join(', ')}${changes.length > 12 ? ` and ${changes.length - 12} more` : ''}`
}

/** What an agent's work comes back with: its report, and the model it ran (as the agent reports it). */
type WorkResult = { report: string; ok: boolean; model?: string; effort?: string }

type HandOffResult = {
  content: { type: 'text'; text: string }[]
  isError: boolean
  /** before: the snapshot taken just before the hand-off, so a failed one's changes can be undone. */
  outcome: { ok: boolean; stopped: boolean; changed: number; before?: string; after?: string; files?: string[] }
}

/** A hand-off that failed with nobody left to take over, and the changes it left in the project. */
export interface LeftBehind {
  agent: string
  before: string
  after: string
  files: string[]
}

/**
 * Tries the routes in order: the next one gets the task when one fails (a Stop, or the last route,
 * ends it). One that failed after changing files has its changes undone first (with `undo`), so the
 * next agent starts from a clean project, and is told what the failed one reported; without `undo`,
 * or if undoing fails, a half-done change ends it there. The result says who did it, and who passed
 * it on and why.
 */
export async function tryInOrder(
  routes: Candidate[],
  /** since: on a second go, the snapshot from before the first, so its result covers both goes. */
  attempt: (route: Candidate, last: boolean, carryOn?: boolean, note?: string, since?: string) => Promise<HandOffResult>,
  task: string,
  options: {
    /** Agents left out before trying, in the header's words ("skipping the local model (…)"). */
    skipped?: string[]
    /** Puts the project back to a snapshot; true when it did. */
    undo?: (snapshot: string) => Promise<boolean>
    /** The last one failed or was stopped and left changes: the user is offered to remove them. */
    leftBehind?: (left: LeftBehind) => void
    /** What each is called in a sentence (a team agent: its name). */
    nameOf?: (candidate: Candidate) => string
  } = {}
): Promise<{ content: { type: 'text'; text: string }[]; isError: boolean; files?: string[]; by?: string }> {
  const passedOn: string[] = [...(options.skipped ?? [])]
  /** For the next agent, after one that failed was undone: what it reported. */
  let note: string | undefined
  for (let i = 0; i < routes.length; i++) {
    const last = i === routes.length - 1
    const who = (options.nameOf ?? defaultName)(routes[i])
    let result = await attempt(routes[i], last, false, note)
    const before = result.outcome.before
    let carried = false
    // The API model or the local model ran out of time part-way, with files already changed: nobody else can
    // take a half-done change over, so it gets one more go to finish (on Lazarus all four of Cline's
    // failures in a week were this, on 17-22 file features, left half-built for Claude).
    if (!result.outcome.ok && !result.outcome.stopped && result.outcome.changed > 0 && routes[i] !== 'codex' && ranOutOfTime(result)) {
      const first = result
      // Its files changed and diff count from before the first go: on Lazarus a second go that only
      // checked the first's work came back "no files changed", with no diff for Claude to review.
      result = await attempt(routes[i], last, true, note, before)
      carried = true
      if (result.outcome.changed === 0 && !result.outcome.ok) result = first // the second go did nothing: report the first
    }
    const { ok, stopped, changed } = result.outcome
    const why = (result.content[0]?.text ?? '').split('\n')[0].slice(0, 160)
    // Failed after changing files, with another agent to go: put the project back so that one
    // starts clean rather than on a half-done change (on Lazarus the local model's timeout left
    // nine scratch scripts in RAL-Command), and pass on what the failed one found.
    if (!ok && !stopped && changed > 0 && !last && before && options.undo && (await options.undo(before).catch(() => false))) {
      passedOn.push(`${who} couldn't finish (${why}) and its changes were undone`)
      note = `[Starwright: ${who} tried this task first and couldn't finish; its changes were undone, so the project is as it was before. What it reported, for what it found (don't assume any of it was done):\n${(result.content[0]?.text ?? '').slice(0, 1500)}]`
      continue
    }
    if (ok || stopped || changed > 0 || last) {
      const { after, files } = result.outcome
      // Nobody else takes it over: its half-done changes stay, and the user can remove them with one button.
      const offered = !ok && changed > 0 && !!before && !!after && !!files?.length && !!options.leftBehind
      if (offered) options.leftBehind!({ agent: who, before: before!, after: after!, files: files! })
      const offer = offered ? ` [The user can remove ${who}'s half-done changes with a button in the chat. If you carry on from them instead, say so.]` : ''
      const header = `[Starwright gave this ${task} task to ${who}${passedOn.length ? ` after ${passedOn.join('; ')}` : ''}${carried ? '; it ran out of time part-way and was given one more go to finish' : ''}.]`
      return { content: [{ type: 'text' as const, text: `${header}\n${result.content[0]?.text ?? ''}${offer}` }], isError: result.isError, files: result.outcome.files, by: who }
    }
    passedOn.push(`${who} couldn't do it (${why})`)
  }
  return { content: [{ type: 'text' as const, text: 'No agent could take the task.' }], isError: true }
}

/** The hand-off stopped at its time limit (Starwright's own agent's words for it, or Codex's). */
function ranOutOfTime(result: HandOffResult): boolean {
  return /\b(timed out after|ran out of time)\b/i.test(result.content[0]?.text ?? '')
}

/** What the agent is told on its second go at a task it ran out of time on. */
export function carryOnPrompt(prompt: string): string {
  return `You ran out of time on this task and stopped part-way; the changes you made are still in the project. Carry on from where you stopped: look at what's already done (git diff, the files), finish what's left, run the checks the task names, and end with your report on the whole task. Work efficiently: you have one more go.\n\nThe task:\n${prompt}`
}

/** Another agent than Claude leading the request (shared/leader.ts): who, and what the request may still spend. */
export interface LeadingAgent {
  /** Its name in a sentence. */
  name: string
  route: HelperRoute
  member?: TeamAgent
  /** Spent on the request so far, on API services: the leader's own steps and every hand-off. */
  spend: { usd: number }
  /** The most the whole request may spend (0: no limit). */
  limit: number
}

/** The hand-offs as Claude gets them: an MCP server for its session. */
export function createCodexDelegationServer(...args: Parameters<typeof createDelegation>): ReturnType<typeof createSdkMcpServer> {
  return createDelegation(...args).server
}

/** Hand-offs for one leader: Claude (through the server), or Starwright's own agent (runSubtask). */
export function createDelegation(
  projectPath: string,
  onProgress: DelegationProgressListener,
  isGoNutzMode: () => boolean,
  memory?: NonNullable<CodexExecArgs['memory']>,
  /** Aborted when the user presses Stop. */
  getStopSignal?: () => AbortSignal,
  getRequestContext?: () => RequestContext | undefined,
  codexThread?: { get: () => CodexThread | undefined; set: (thread: CodexThread | undefined) => void },
  /** Each step Codex takes, for the live feed in the chat. */
  onActivity?: (activity: DelegationActivity) => void,
  /** Building an approved plan: Claude reports each step starting and finishing. */
  onPlanProgress?: (step: number, status: 'doing' | 'done') => void,
  /** Registers an MCP server the agent built as an extension (asks the user first). */
  installExtension?: (req: AgentInstallRequest) => Promise<{ ok: boolean; message: string }>,
  /** Runs the project's saved Deploy recipe (no AI) and describes how it went. */
  runDeploy?: () => Promise<{ ok: boolean; text: string }>,
  /** Plan mode: asks the user whether Claude may stop planning and do something now. */
  leavePlan?: (what: string, why: string) => Promise<string>,
  /** Asks the user (Allow/Deny) about a helper's command that may reach outside the project, as for Claude's. */
  askAboutCommand?: (agent: string, command: string) => Promise<boolean>,
  /** The running hand-off's tokens so far, for its card. */
  onTokens?: (tokens: LiveTokens) => void,
  /** A failed hand-off left changes nobody took over: the chat offers to remove them. */
  onLeftBehind?: (left: LeftBehind) => void,
  /** Who leads, when it isn't Claude. */
  lead?: LeadingAgent
): {
  server: ReturnType<typeof createSdkMcpServer>
  runSubtask: (args: SubtaskArgs) => Promise<{ content: { type: 'text'; text: string }[]; isError: boolean; files?: string[]; by?: string }>
  /** Who could take a hand-off now, for the leader's instructions. */
  helpers: () => Promise<LeaderHelpers>
} {
  // Hand-offs share the project folder and the request's Codex session, and each one's
  // "files changed" comes from before/after snapshots, so two at once would edit the same
  // files and report each other's changes. Claude may ask for several at once; run them in turn.
  let queue: Promise<unknown> = Promise.resolve()
  const oneAtATime = <T>(work: () => Promise<T>): Promise<T> => {
    const run = queue.then(work)
    queue = run.catch(() => undefined)
    return run
  }

  // The project's secrets reach each helper as environment variables, as they reach Claude (the same
  // ones: Starwright's own keys stay hidden), and the task names them, so the helper knows they're there.
  const secrets = (): Record<string, string> | undefined => (memory ? attempt(() => agentSecretEnv(memory.projectId)) : undefined)
  const secretsNote = (): string | undefined => (memory ? attempt(() => helperSecretsNote(memory.projectId)) || undefined : undefined)
  // A helper's command can print one of those values: what's kept of its work doesn't show it.
  const maskReport = (text: string): string => (memory ? maskProjectSecrets(memory.projectId, text) : text)

  /** The leader itself, or a local model it can't run next to: never handed its own request's pieces. */
  const isLeader = (route: HelperRoute, member: TeamAgent | undefined, settings: AppSettings): boolean => {
    if (!lead || lead.route !== route) return false
    if (route === 'codex') return true
    const its = settingsForAgent(settings, lead.member)
    const other = settingsForAgent(settings, member)
    if (route === 'api') return its.apiProvider === other.apiProvider && its.apiModel === other.apiModel
    // One local server holds one model at a time well: the leader's would be unloaded for the other's.
    return localBase(its) === localBase(other)
  }

  /** Whether one API model or local model (the one from Settings, or a team agent) can take work now. */
  const readyNow = async (settings: AppSettings, via: 'api' | 'local', a?: TeamAgent): Promise<boolean> => {
    if (a && !a.on) return false
    if (isLeader(via, a, settings)) return false
    const own = settingsForAgent(settings, a)
    return via === 'api' ? apiReadyForHandoffs(own) : own.localHandoffs && (await lmStudioAvailable(own).catch(() => false))
  }

  // What each agent does with a hand-off; handOff() wraps it with snapshots, the record and the checks.
  const codexWork =
    (prompt: string, timeoutMs?: number) =>
    async (): Promise<WorkResult> => {
      const unsandboxed = isGoNutzMode()
      const signal = getStopSignal?.()
      const request = getRequestContext?.()
    const images = (request?.images ?? []).filter((p) => existsSync(p))
    const context = memory ? await attemptLater(() => handoffContext(memory.projectId, prompt, request, 'codex')) : undefined
    // Codex's tokens come from its session file as it writes it, once its thread id is known.
    let stopTokens: (() => void) | undefined
    const watchTokens = (threadId: string): void => {
      stopTokens?.()
      if (onTokens) stopTokens = pollTokens(codexTokenReader(threadId, new Date()), onTokens)
    }
    const run = (resumeThreadId?: string): Promise<CodexExecResult> =>
      runCodexExec(
        {
          onThread: watchTokens,
          prompt: [prompt, secretsNote(), memory ? HANDOFF_ENDING : undefined].filter(Boolean).join('\n\n'),
          // Without its sandbox, Codex's temp folder is a private one too (see helperTemp).
          env: { ...secrets(), ...(unsandboxed ? helperTempEnv(memory?.projectId ?? projectPath) : {}) },
          cwd: projectPath,
          timeoutMs: timeoutMs ?? HANDOFF_TIMEOUT_MS,
          unsandboxed,
          model: getSettings().codexModel ?? undefined,
          effort: getSettings().codexEffort ?? undefined,
          images,
          ...(lead ? { taskLabel: `Task from ${lead.name}` } : {}),
          resumeThreadId,
          // Read fresh at hand-off time: Claude may have just saved some.
          memory: memory
            ? {
                ...memory,
                keyFacts: currentKeyFacts(memory.projectId),
                brief: attempt(() => briefBlock(memory.projectId)),
                context,
                autoMemory: getSettings().autoMemory
              }
            : undefined,
          signal
        },
        onProgress,
        onActivity
      )

    // Pick up this request's earlier Codex session, if it's still valid.
    const thread = codexThread?.get()
    const resumeId = thread && thread.unsandboxed === unsandboxed ? thread.id : undefined
    let result: CodexExecResult
    let continued = !!resumeId
    try {
      result = await run(resumeId)
      if (resumeId && result.exitCode !== 0 && !result.finalMessage) {
        // The old session couldn't be resumed: start a new one instead.
        codexThread?.set(undefined)
        recordUsage(memory?.projectId, 'handoff', 'codex', countsFromCodexEvents(result.events))
        result = await run(undefined)
        continued = false
      }
    } finally {
      stopTokens?.()
    }
    if (result.threadId && result.exitCode === 0) codexThread?.set({ id: result.threadId, unsandboxed })
    recordUsage(memory?.projectId, 'handoff', 'codex', countsFromCodexEvents(result.events))
    // Codex's events don't name the model; its saved session does.
    const used = await attemptLater(() => codexRunModel(result.threadId ?? resumeId))
    return {
      report: `${continued ? '(Continued the earlier Codex session from this request.)\n' : ''}${codexReport(result)}`,
      ok: result.exitCode === 0,
      model: used?.model,
      effort: used?.effort
    }
    }

  /** A hand-off to Starwright's own agent, with the local model or the API model. */
  const ownWork =
    (via: 'local' | 'api', prompt: string, timeoutMs?: number, member?: TeamAgent) =>
    async (): Promise<WorkResult> => {
      const signal = getStopSignal?.()
      const request = getRequestContext?.()
    const who = member?.name ?? (via === 'api' ? 'the API model' : 'the local model')
    const Who = member?.name ?? (via === 'api' ? 'The API model' : 'The local model')
    const switchedOn = via === 'api' ? getSettings().apiHandoffs : getSettings().localHandoffs
    if (!switchedOn) {
      return { report: `Hand-offs to ${who} are switched off in Starwright's Settings. Do the work yourself or hand it to Codex.`, ok: false }
    }
    // Led by another agent, the request has one spending limit for the leader and everyone it hands work to.
    const its = settingsForAgent(getSettings(), member)
    const left = lead && via === 'api' && lead.limit > 0 ? lead.limit - lead.spend.usd : undefined
    if (left !== undefined && left <= 0) {
      return { report: `This request has reached its spending limit (${dollars(lead!.limit)}), so ${who} can't take it.`, ok: false }
    }
    const capped = left !== undefined ? { ...its, apiTaskLimit: its.apiTaskLimit > 0 ? Math.min(its.apiTaskLimit, left) : left } : its
    const context = memory ? await attemptLater(() => handoffContext(memory.projectId, prompt, request, via)) : undefined
    // Kept short: the local model's room is limited, and the task matters most (an API model's
    // room is bigger, but each token read is paid for).
    const background = [
      memory ? `Key facts:\n${currentKeyFacts(memory.projectId) ?? '(none yet)'}` : undefined,
      memory ? attempt(() => briefBlock(memory.projectId)) : undefined,
      context
    ]
      .filter(Boolean)
      .join('\n\n')
      .slice(0, via === 'api' ? API_CONTEXT_CHARS : LOCAL_CONTEXT_CHARS)
    // The extensions the user gave this model in the Extensions screen.
    const extensions = attempt(() => helperExtensions(via)) ?? []
    const task = [
      background ? `Background on the project (from Starwright's memory):\n${background}` : undefined,
      secretsNote(),
      helperExtensionNote(extensions),
      member?.about ? `You are ${member.name}, one of the user's agents. What they say about your role: ${member.about}` : undefined,
      `Task from ${lead?.name ?? 'Claude'}:\n${prompt}`,
      NO_BROWSER_RULE,
      memory ? HANDOFF_ENDING : undefined
    ]
      .filter(Boolean)
      .join('\n\n')
    const result = await runLocalAgent({
      task,
      via,
      settings: capped,
      ...(member ? { name: member.name } : {}),
      ...(lead ? { from: lead.name } : {}),
      env: secrets(),
      temp: helperTempEnv(memory?.projectId ?? projectPath),
      extensions,
      cwd: projectPath,
      goNutz: isGoNutzMode(),
      // Inspecting a server or running checks: no project files to change, so it isn't stopped for that.
      commandJob: isCommandJob(prompt),
      signal,
      timeoutMs: timeoutMs ?? HANDOFF_TIMEOUT_MS,
      // A local model writing slowly gets longer (up to 2½ times), instead of running out of time on work it's getting right.
      scaleToSpeed: via === 'local',
      // Read-only memory search, for what turns out to matter part-way (how things run here, where a tool is installed).
      recall: memory ? (query) => localRecall(memory.projectId, query) : undefined,
      documents: memory ? localDocuments(memory.projectId) : undefined,
      ask: askAboutCommand ? (command) => askAboutCommand(Who, command) : undefined,
      onTokens,
      onActivity: (activity) => {
        onActivity?.(activity)
        const note = progressNote(activity)
        if (note) onProgress(note)
      }
    })
    recordUsage(memory?.projectId, 'handoff', via === 'api' ? 'api' : 'lmstudio', result.usage)
    if (lead) lead.spend.usd += result.costUsd ?? 0
    if (signal?.aborted) throw new Error(`${Who} run was cancelled`)
    const blocked = result.blocked.length
      ? `\n[Starwright refused ${result.blocked.length === 1 ? 'one thing' : `${result.blocked.length} things`} ${who} tried: ${[...new Set(result.blocked)].join('; ')}. If it's needed, ask the user or do it yourself.]`
      : ''
    // Why it failed comes first: it's what the next agent and the header are told.
    const report = !result.ok && result.text && result.error ? `${result.error}\nIts last report: ${result.text}` : result.text || result.error || `(${Who} finished with no report.)`
    const cost = via === 'api' && result.costUsd ? `, ${dollars(result.costUsd)}` : ''
    return {
      report: `${report}\n[${result.model ?? who}, ${result.steps} steps${cost}]${blocked}`,
      ok: result.ok,
      model: result.model
    }
    }

  /** Why Claude can't be handed a piece of this request, or null. When it leads itself, it isn't its own helper. */
  const whyNoClaude = (settings: AppSettings): string | null => {
    if (!lead) return 'it is the one leading this request'
    if (claudeMissing()) return "it isn't signed in"
    if (claudeAtZero(settings)) return 'its fader in the equalizer is at Off'
    if (claudeBlockedUntil() !== null) return claudeOutage() ? "its service isn't answering" : 'its plan is used up for now'
    return null
  }

  /** A piece for Claude from another leader: a run of its own, apart from the project's Claude conversation. */
  const claudeWork =
    (prompt: string, timeoutMs?: number) =>
    async (): Promise<WorkResult> => {
      const signal = getStopSignal?.()
      const request = getRequestContext?.()
      const images = (request?.images ?? []).filter((p) => existsSync(p))
      const extensions = attempt(() => activeExtensions()) ?? []
      const context = memory ? await attemptLater(() => handoffContext(memory.projectId, prompt, request, 'claude')) : undefined
      const web = getSettings().webSearch
      const task = [
        `You are doing one piece of a bigger request that ${lead?.name ?? 'another agent'} leads for the user, in the project in this folder. Do just this piece, check it, and finish with a short report: what you changed, file by file, how you checked it, and anything left. Nobody can answer questions while you work. Don't commit or push anything.`,
        memory ? `Key facts:\n${currentKeyFacts(memory.projectId) ?? '(none yet)'}` : undefined,
        memory ? attempt(() => briefBlock(memory.projectId)) : undefined,
        context,
        secretsNote(),
        attempt(() => extensionInstructions(extensions)) || undefined,
        web ? WEB_RULE : undefined,
        images.length ? `Images the user attached (read them if the piece depends on them): ${images.join(', ')}` : undefined,
        `Task from ${lead?.name ?? 'the leader'}:\n${prompt}`,
        memory ? HANDOFF_ENDING : undefined
      ]
        .filter(Boolean)
        .join('\n\n')
      const result = await claudeHelper.run({
        prompt: task,
        cwd: projectPath,
        timeoutMs: timeoutMs ?? HANDOFF_TIMEOUT_MS,
        signal,
        goNutz: isGoNutzMode(),
        env: { ...secrets(), ...helperTempEnv(memory?.projectId ?? projectPath) },
        model: getSettings().claudeModel ?? undefined,
        web,
        images,
        extensions,
        memory: memory ? { scriptPath: memory.scriptPath, dbPath: memory.dbPath, projectId: memory.projectId, projectPath: memory.projectPath } : undefined,
        ask: askAboutCommand ? (command) => askAboutCommand('Claude', command) : undefined,
        onTokens,
        onActivity: (activity) => {
          onActivity?.(activity)
          const note = progressNote(activity)
          if (note) onProgress(note)
        }
      })
      if (result.counts.steps) recordUsage(memory?.projectId, 'handoff', 'claude', result.counts)
      if (result.trouble === 'limit') noteClaudeLimit(null)
      else if (result.trouble === 'outage') noteClaudeOutage()
      return { report: result.report, ok: result.ok, model: result.model }
    }

  /**
   * A hand-off Starwright routes: Claude says what the task is and how hard; the agents are tried
   * in the order chooseRoutes gives, the next one taking over when one fails without changing anything.
   */
  async function routedHandOff(args: {
    prompt: string
    kind: TaskKind
    difficulty: TaskDifficulty
    agent?: WorkRoute
    member?: string
    files?: string[]
    timeoutMs?: number
  }): Promise<{ content: { type: 'text'; text: string }[]; isError: boolean; files?: string[]; by?: string }> {
    // The project's own equalizer settings, when it has them.
    const settings = workSettingsFor(memory?.projectId)
    const { available, codexLow, apiLow } = await helperAvailability(settings)
    const faders = workModeOf(settings) === 'manual' ? fadersOf(settings) : undefined
    // Equal faders share the work: whoever took fewer hand-offs this past week goes first.
    const used = faders ? recentHandoffUse() : undefined
    const skipped: string[] = []
    const team = teamOf(settings)
    const memberOf = (c: Candidate): TeamAgent | undefined => team.find((a) => c === `${a.via}:${a.id}`)
    // An agent of the team the user named: tried first, or said why it can't be.
    const named = findAgent(team, args.member)
    if (args.member && !named) {
      const on = team.filter((a) => a.on).map((a) => a.name)
      return { content: [{ type: 'text' as const, text: `There is no agent called "${args.member}" on the user's team${on.length ? ` (there is: ${on.join(', ')})` : ''}. Leave member out and Starwright picks someone, or ask the user.` }], isError: true }
    }
    const asked = named?.via ?? args.agent
    const claudeAway = whyNoClaude(settings)
    if (args.agent === 'claude' && claudeAway) skipped.push(`skipping Claude (${claudeAway})`)
    const claudeLeft = percentLeft(peekUsage('claude'))
    const order1 = chooseRoutes({
      difficulty: args.difficulty,
      kind: args.kind,
      available: { ...available, claude: !claudeAway },
      codexLow,
      claudeLow: claudeLeft !== undefined && claudeLeft < CLAUDE_LOW,
      apiLow,
      asked,
      faders,
      used
    })
    // The API route is the API model from Settings and the team's API agents, and so with the local one: the
    // ones that can take work now and take this kind of task, best first (shared/team.ts).
    const counts = attempt(() => memberCountsSince(memoryDb(), new Date(Date.now() - 7 * 86_400_000).toISOString())) ?? {}
    let routes: Candidate[] = []
    for (const route of order1) {
      if (route === 'claude') {
        routes.push(route)
        continue
      }
      if (route === 'codex') {
        if (!isLeader('codex', undefined, settings)) routes.push(route)
        continue
      }
      const members = [undefined, ...team.filter((a) => a.via === route)]
      const ready = await Promise.all(members.map((m) => readyNow(settings, route, m)))
      const here = orderTeam(members.filter((_, i) => ready[i]), args, (m) => counts[`${route} ${m?.name ?? ''}`] ?? 0)
      routes.push(...here.map((m): Candidate => (m ? `${route}:${m.id}` : route)))
    }
    const first: Candidate | undefined = named ? `${named.via}:${named.id}` : undefined
    if (named && first) {
      const off = !named.on
        ? 'it is switched off in Settings'
        : faders && faders[named.via] === 0
          ? "its fader in the equalizer is at Off"
          : isLeader(named.via, named, settings)
            ? 'it is the one leading this request, or shares its local server'
          : !(await readyNow(settings, named.via, named))
            ? named.via === 'api'
              ? (apiStatus(settingsForAgent(settings, named)).reason ?? 'hand-offs to API models are switched off')
              : "its server isn't answering, or local hand-offs are switched off"
            : undefined
      if (off) skipped.push(`skipping ${named.name} (${off})`)
      else routes = [first, ...routes.filter((r) => r !== first)]
    }
    const nameOf = (c: Candidate): string => memberOf(c)?.name ?? defaultName(c)
    /** Asked for by name, so never left out or moved down. */
    const wanted: Candidate | undefined = first && routes[0] === first ? first : args.agent && routes.find((r) => routeOfCandidate(r) === args.agent)
    // The local model only gets what fits: a task whose files fill more than half its context has it
    // reading, losing what it read and running out of time, while another agent does it in seconds.
    // Not when the user asked for it by name, or when it's the only one there.
    if (routes.length > 1 && asked !== 'local' && routes.some((r) => routeOfCandidate(r) === 'local')) {
      const { tokens } = attempt(() => estimateReadTokens(projectPath, args.prompt, args.files)) ?? { tokens: 0 }
      for (const local of routes.filter((r) => routeOfCandidate(r) === 'local')) {
        const room = settingsForAgent(settings, memberOf(local)).lmStudioContextLength || DEFAULT_LOAD_CONTEXT
        if (routes.length < 2 || fitsLocalContext(tokens, room)) continue
        routes = routes.filter((r) => r !== local)
        skipped.push(`skipping ${nameOf(local)} (the files named come to about ${Math.round(tokens / 1000)}k tokens, more than half its ${room.toLocaleString()} tokens of context)`)
      }
    }
    // The track record: an agent (on its current model) that failed or had its work redone on 3 of
    // its last 5 hand-offs of this kind goes behind the next agent. Never one asked for by name.
    let moved: Track[] = []
    if (routes.length > 1) {
      const tracks = attempt(() => {
        const db = memoryDb()
        const since = new Date(Date.now() - TRACK_DAYS * 86_400_000).toISOString()
        return Object.fromEntries(
          routes.map((r) => {
            const route = routeOfCandidate(r)
            const own = settingsForAgent(settings, memberOf(r))
            // The model it would run now; one not chosen in Settings (Codex's, or the one loaded) is the last one recorded.
            const model = (route === 'api' ? own.apiModel : route === 'local' ? localServerModel(own) : route === 'claude' ? own.claudeModel : null) ?? latestHandoffModel(db, route)
            return [r, { ...assess(route, args.kind, trackRows(db, route, args.kind, since, model ?? undefined), model), name: memberOf(r)?.name }]
          })
        ) as Partial<Record<Candidate, Track>>
      })
      if (tracks) {
        const applied = applyTrackRecord(routes, tracks, wanted)
        routes = applied.routes
        moved = applied.moved
        for (const t of moved) {
          skipped.push(`moving ${whoOf(t, false)} down (${recordText(t)})`)
          onProgress(`${whoOf(t)} moved down for ${t.kind} tasks: ${t.bad} of its last ${t.of} failed or were redone`)
        }
      }
    }
    // A task nobody manages shouldn't visit the whole team: the best two of each route.
    const tried: Partial<Record<WorkRoute, number>> = {}
    routes = routes.filter((r) => {
      const route = routeOfCandidate(r)
      return (tried[route] = (tried[route] ?? 0) + 1) <= TRIES_PER_ROUTE
    })
    const order = orderNote(routes.map((r) => memberOf(r)?.name ?? r), moved)
    const movedDown = moved.map(moveTag).join('; ')
    let tries = 0

    if (!routes.length && order1.length) {
      return { content: [{ type: 'text' as const, text: `None of the user's agents that can work right now takes ${args.difficulty} ${args.kind} tasks (Settings → Models says what each one takes). Do it yourself.` }], isError: true }
    }
    if (!routes.length && faders && (['codex', 'api', 'local'] as const).some((r) => available[r])) {
      return {
        content: [
          {
            type: 'text' as const,
            text: `The user's equalizer settings don't let any agent take this ${args.difficulty} task (${fadersText(faders)}; the local model only takes simple work). Do it yourself.`
          }
        ],
        isError: true
      }
    }
    if (!routes.length) {
      return {
        content: [
          {
            type: 'text' as const,
            text: "No other agent can take work right now (Codex isn't signed in, and the API model and the local model are switched off, not set up or not running). Do it yourself."
          }
        ],
        isError: true
      }
    }
    return tryInOrder(routes, (candidate, last, carryOn, note, since) => {
      const route = routeOfCandidate(candidate)
      const member = memberOf(candidate)
      const agent = ROUTE_AGENT[route]
      onProgress(carryOn ? `${nameOf(candidate)} ran out of time part-way: carrying on to finish` : routedNote(agent, args.difficulty, args.kind, member?.name))
      // A cheaper agent with another behind it gets less time on simple work: a stall shouldn't hold
      // the request up. Moderate and hard work gets the full time (Cline's 10 minutes ran out on
      // every big feature it was given on Lazarus).
      const capped = !last && (route === 'api' || route === 'local') && !carryOn && args.difficulty === 'simple'
      const timeoutMs = capped ? Math.min(args.timeoutMs ?? HANDOFF_TIMEOUT_MS, FALLBACK_TIMEOUT_MS) : args.timeoutMs
      const task = note ? `${args.prompt}\n\n${note}` : args.prompt
      const prompt = carryOn ? carryOnPrompt(task) : task
      const work = route === 'claude' ? claudeWork(prompt, timeoutMs) : route === 'codex' ? codexWork(prompt, timeoutMs) : ownWork(route, prompt, timeoutMs, member)
      // The moves are put on the first try's record: the hand-off they changed.
      return handOff(agent, prompt, work, { kind: args.kind, difficulty: args.difficulty, order, movedDown: tries++ === 0 ? movedDown : undefined, member: member?.name }, since)
    }, `${args.difficulty} ${args.kind}`, {
      skipped,
      nameOf,
      leftBehind: onLeftBehind,
      undo: async (snapshot) => {
        await restoreSnapshot(projectPath, snapshot)
        onProgress('Undid the half-done changes before the next agent starts')
        return true
      }
    })
  }

  const helpers = async (): Promise<LeaderHelpers> => {
    const settings = workSettingsFor(memory?.projectId)
    const { available } = await helperAvailability(settings)
    const faders = workModeOf(settings) === 'manual' ? fadersOf(settings) : undefined
    const on = (route: HelperRoute): boolean => available[route] && (!faders || faders[route] > 0) && !(route === 'codex' && isLeader('codex', undefined, settings))
    const team = teamOf(settings).filter((a) => on(a.via))
    const ready = await Promise.all(team.map((a) => readyNow(settings, a.via, a)))
    return {
      claude: !whyNoClaude(settings),
      codex: on('codex'),
      api: on('api') && (await readyNow(settings, 'api')),
      local: on('local') && (await readyNow(settings, 'local')),
      team: team.filter((_, i) => ready[i])
    }
  }

  const server = createSdkMcpServer({
    name: 'vibe_tools',
    version: '1.0.0',
    tools: [
      tool(
        'leave_plan_mode',
        "Plan mode only: ask the user to let you stop planning and do something now (Starwright turned away a tool call because Plan mode is on). Use it only when the user's message needs it done now, not to look around or to run checks you could put in the plan. Starwright shows the user one prompt with what and why; if they allow it, the rest of this request is a normal Build. Ask at most once per request.",
        {
          what: z.string().min(3).describe('What you want to do now, in plain words, e.g. "deploy the server, then check the live admin page".'),
          why: z.string().min(3).describe('Why it needs doing now rather than in a plan, in plain words.')
        },
        async (args) => {
          const text = leavePlan ? await leavePlan(args.what.slice(0, 400), args.why.slice(0, 400)) : 'Plan mode is not available here.'
          return { content: [{ type: 'text' as const, text }] }
        },
        // Claude needs it at the moment a call is turned away, without a tool search first.
        { alwaysLoad: true }
      ),
      tool(
        'plan_progress',
        'While building a plan the user approved: report that a step (by its number in the plan) has started ("doing") or is finished ("done"). When a step finishes, pass next with the step you start now, so one call covers both. The user sees the plan as a checklist that ticks off as you go.',
        {
          step: z.number().int().min(1).describe('The step number in the approved plan.'),
          status: z.enum(['doing', 'done']),
          next: z.number().int().min(1).optional().describe('With status "done": the step you start next.')
        },
        async (args) => {
          // The end-to-end test switches the tool off to check VibeApp's backups (to-do list, honest finish).
          if (process.env.VIBEAPP_TEST_HOOKS === '1' && existsSync(join(app.getPath('userData'), 'test-no-plan-progress'))) {
            return { content: [{ type: 'text' as const, text: 'Progress reporting is not available right now; carry on.' }] }
          }
          onPlanProgress?.(args.step, args.status)
          const next = args.status === 'done' && args.next && args.next !== args.step ? args.next : undefined
          if (next) onPlanProgress?.(next, 'doing')
          return { content: [{ type: 'text' as const, text: `Step ${args.step}: ${args.status}.${next ? ` Step ${next}: doing.` : ''}` }] }
        }
      ),
      tool(
        'run_deploy',
        "Run this project's saved Deploy: Starwright runs the steps the user checked, with no AI, then the site check (and the rollback steps if something fails), and returns the result. Use it whenever the user asks to deploy or put it live, and for a deploy step in an approved plan, instead of deploying by hand. If the project has no saved Deploy yet, or it hasn't been checked, this says so: then offer to write one with save_deploy_recipe, and deploy by hand only if the user wants it live right now.",
        {},
        async () => {
          if (!runDeploy) return { content: [{ type: 'text' as const, text: 'Deploy is not available here.' }], isError: true }
          const result = await runDeploy()
          return { content: [{ type: 'text' as const, text: result.text }], isError: !result.ok }
        }
      ),
      tool(
        'save_deploy_recipe',
        "Save this project's one-click Deploy recipe, which Starwright runs by itself (no AI) when the user presses Deploy. Only when the user asks to set up or change Deploy. Use the steps that have actually worked before (the \"Procedure -\" facts from recall, the history tool with kind \"commands\" for what was actually run and worked, the project's scripts): exact commands in order, each run from the project folder in Git Bash (or PowerShell if you set shell), non-interactive, and stopping with an error if something fails (a non-zero exit stops the deploy). Back up live data first if earlier deploys did. Add a check URL that should answer once it's live, and rollback steps that put the previous version back if a step or the check fails, if that's possible. Refer to passwords and keys only as $NAME environment variables from the project's Secrets; never put a value in a step. Don't run the deploy yourself: the user checks the recipe and presses Deploy.",
        {
          name: z.string().describe('Short name, e.g. "Deploy Glyphlands to the VPS".'),
          shell: z.enum(['bash', 'powershell']).optional().describe('bash (Git Bash, the default) or powershell.'),
          steps: z
            .array(
              z.object({
                label: z.string().describe('What the step does, in plain words, e.g. "Back up the live data".'),
                run: z.string().describe('The command(s) to run.'),
                timeoutSec: z.number().int().optional().describe('Seconds before it counts as stuck (default 600).')
              })
            )
            .describe('In order.'),
          check: z
            .object({ url: z.string(), expectStatus: z.number().int().optional() })
            .optional()
            .describe('A web address that answers (2xx/3xx, or expectStatus) once the deploy is live.'),
          rollback: z
            .array(z.object({ label: z.string(), run: z.string(), timeoutSec: z.number().int().optional() }))
            .optional()
            .describe('Steps that restore the previous live version if a step or the check fails.'),
          notes: z.string().optional().describe('Anything the user should know (one or two sentences).')
        },
        async (args) => {
          if (!memory?.projectId) return { content: [{ type: 'text' as const, text: 'Deploy recipes are not available here.' }], isError: true }
          try {
            const saved = saveRecipe(memory.projectId, args, 'claude', false)
            return {
              content: [
                {
                  type: 'text' as const,
                  text: `Saved "${saved.name}" (${saved.steps.length} steps${saved.check ? ', with a site check' : ''}${saved.rollback ? ', with rollback' : ''}). The user now checks it in Starwright's Deploy window before it can run; tell them that, briefly, and don't deploy yourself.`
                }
              ]
            }
          } catch (err) {
            return { content: [{ type: 'text' as const, text: `Not saved: ${(err as Error).message}` }], isError: true }
          }
        }
      ),
      tool(
        'save_schedule',
        "Save a schedule for this project, which Starwright runs by itself while it's running (in the tray is enough). Only when the user asks for something to happen on a schedule or after each Deploy (\"every weekday at 7am run the tests\", \"check the site every 15 minutes\"). It's saved as a draft: the user checks it and turns it on in Starwright's Schedules window, so tell them that, briefly. Don't run the work now as well. A request runs as a normal chat message with nobody watching, so write it as a complete instruction (what to do, and what to report). Pass id to change an existing schedule (from list_schedules).",
        {
          id: z.string().optional().describe('An existing schedule to change (from list_schedules).'),
          name: z.string().describe('Short name, e.g. "Morning test run".'),
          action: z
            .discriminatedUnion('kind', [
              z.object({ kind: z.literal('request'), text: z.string().describe('The message to send, as the user would type it.'), mode: z.enum(['build', 'plan', 'ask']).describe('build changes code; plan proposes a plan and waits for approval; ask answers without changing anything.') }),
              z.object({ kind: z.literal('next_todo'), mode: z.enum(['build', 'plan']) }),
              z.object({ kind: z.literal('deploy') }),
              z.object({ kind: z.literal('site_check'), url: z.string(), onDown: z.string().optional().describe('A request to send you when the site goes down (once per outage).') }),
              z.object({ kind: z.literal('github_backup') })
            ])
            .describe("What runs: a request; the top to-do; the project's saved Deploy; a check that a web address is up (no AI); or an upload to the project's GitHub copy (no AI)."),
          when: z
            .discriminatedUnion('kind', [
              z.object({ kind: z.literal('once'), at: z.string().describe('Local date and time, e.g. 2026-11-02T19:00.') }),
              z.object({ kind: z.literal('daily'), time: z.string().describe('HH:MM, 24-hour, this computer\'s time.'), days: z.array(z.number().int().min(0).max(6)).describe('0 = Sunday … 6 = Saturday; all seven for every day.') }),
              z.object({ kind: z.literal('every'), minutes: z.number().int().describe('At least 60 for requests, 5 for site checks.') }),
              z.object({ kind: z.literal('after_deploy') })
            ])
            .describe('When it runs.'),
          maxPerDay: z.number().int().optional().describe('Requests: at most this many runs a day (default 3).'),
          skipAboveUsage: z.number().int().optional().describe("Requests: skip when Claude's plan usage is at or above this percent (default 90; 0 = never skip).")
        },
        async (args) => {
          if (!memory?.projectId) return { content: [{ type: 'text' as const, text: 'Schedules are not available here.' }], isError: true }
          try {
            const saved = saveSchedule(memory.projectId, args, 'claude', false)
            return {
              content: [
                { type: 'text' as const, text: `Saved the draft schedule "${saved.name}" (${summarizeSchedule(saved)}). It runs once the user checks it and turns it on in the Schedules window.` }
              ]
            }
          } catch (err) {
            return { content: [{ type: 'text' as const, text: `Not saved: ${(err as Error).message}` }], isError: true }
          }
        }
      ),
      tool(
        'list_schedules',
        "This project's schedules: what each runs, when, whether it's on, and how its last runs went.",
        {},
        async () => {
          if (!memory?.projectId) return { content: [{ type: 'text' as const, text: 'Schedules are not available here.' }], isError: true }
          const list = listSchedules(memory.projectId)
          const text = list.length
            ? list
                .map((s) => {
                  const last = s.runs[0]
                  return `- ${s.id}: "${s.name}" — ${summarizeSchedule(s)} — ${s.enabled ? 'on' : s.confirmed ? 'off' : 'draft, not yet checked'}${last ? ` — last run ${last.at}: ${last.status}${last.detail ? ` (${last.detail})` : ''}` : ''}`
                })
                .join('\n')
            : 'No schedules yet.'
          return { content: [{ type: 'text' as const, text }] }
        }
      ),
      tool(
        'install_extension',
        "Install an MCP server (a set of tools) for the user, available to you and to Codex in every project, switchable in Starwright's Extensions screen (where the user can also give it to the API model and the local model). Use it after you have built an MCP server in the project, or when the user asks to add one. The user is asked to confirm and the server is started once to check it works. Put the server's code in a project folder and pass it as sourceDir: the folder is copied into Starwright's data so it outlives the project, and \"{{dir}}\" in args becomes that copy's path (for example command \"node\", args [\"{{dir}}/index.js\"]). If it needs API keys, list their names in keys and read them from environment variables; never ask the user to paste a key into the chat.",
        {
          name: z.string().describe('Short human name, e.g. "Weather lookup".'),
          description: z.string().optional().describe('One sentence on what the tools do.'),
          command: z.string().describe('Program that runs the server, e.g. node, npx, python.'),
          args: z.array(z.string()).describe('Arguments; {{dir}} stands for the copied folder.'),
          sourceDir: z.string().optional().describe('Folder inside the project with the server code (relative or absolute).'),
          instructions: z.string().optional().describe('One or two sentences telling the agents when to use these tools.'),
          keys: z.array(z.string()).optional().describe('Names of environment variables it needs (e.g. WEATHER_API_KEY).')
        },
        async (args) => {
          if (!installExtension) {
            return { content: [{ type: 'text' as const, text: 'Installing extensions is not available here.' }], isError: true }
          }
          try {
            const result = await installExtension(args)
            return { content: [{ type: 'text' as const, text: result.message }], isError: !result.ok }
          } catch (err) {
            return {
              content: [{ type: 'text' as const, text: `Install failed: ${(err as Error).message}` }],
              isError: true
            }
          }
        }
      ),
      tool(
        'run_subtask',
        `Hand a scoped coding subtask to another agent and get its result. Starwright picks the agent from the user's settings, what each plan has left and how hard you say the task is: the local model (free, on this computer) or the API model (a paid AI service) for simple, well-specified work, Codex for harder work; if one fails, its changes are undone and the next one gets it, with what the failed one reported. Name the files it must read (files), so a task too big for the local model goes elsewhere. Each is given the user's request, the key facts and relevant memories, and several Codex hand-offs in one request continue the same Codex session, so say what to do, which files are involved, what \"done\" looks like and how to check it (tests to run; for visible changes, what to try in the browser). ${helperToolsNote(attempt(currentHelperTools) ?? { codex: [], api: [], local: [] })} Split bigger jobs and hand the simple parts off separately. The result says who did it, with its report, the files changed (with a small diff) the automatic checks (script syntax, JSON, the project's npm test) and any new files that look like scratch or backups; the full report is available from the handoffs tool. Hand-offs run one at a time (they share the project folder), so asking for several at once doesn't make them faster.`,
        {
          prompt: z.string().describe('The subtask: what to do, which files, what "done" looks like, and how to check it.'),
          kind: z.enum(['feature', 'bugfix', 'tests', 'refactor', 'boilerplate', 'docs', 'other']).describe('What kind of task it is.'),
          difficulty: z
            .enum(['simple', 'moderate', 'hard'])
            .describe(
              'simple: a clear change in named files, boilerplate, tests for existing code, a bug with a failing test. moderate: a typical feature or fix across a few files. hard: tricky, vague, or wide-reaching work.'
            ),
          agent: z.enum(['codex', 'api', 'local']).optional().describe('Only when the user asked for a particular agent: that one is tried first.'),
          member: z.string().optional().describe("Only when the user names one of their own agents (listed in Starwright's note when there are any): that one is tried first."),
          files: z
            .array(z.string())
            .optional()
            .describe('The files or folders the agent will need to read, when you know them (paths in the project). Starwright uses their size to pick an agent with room for them.'),
          timeoutMs: z.number().optional().describe('Optional timeout in milliseconds. Defaults to 15 minutes; the local model gets up to 2½ times as long when it writes slowly.')
        },
        (args) => oneAtATime(() => routedHandOff(args))
      )
    ]
  })

  return { server, runSubtask: (args) => oneAtATime(() => routedHandOff(args)), helpers }

  /**
   * One hand-off: logged in memory, with snapshots before and after so the
   * files changed (and a diff) come back to Claude, and the automatic checks.
   */
  async function handOff(
    agent: HandoffAgent,
    prompt: string,
    execute: () => Promise<WorkResult>,
    task?: { kind: TaskKind; difficulty: TaskDifficulty; order?: string; movedDown?: string; member?: string },
    /** A second go: compare against the snapshot from before the first go, not from now. */
    since?: string
  ): Promise<HandOffResult> {
    const signal = getStopSignal?.()
    const request = getRequestContext?.()
    const projectId = memory?.projectId
    /** Its name in a sentence. */
    const who = task?.member ?? agentName(agent)

    const handoffId = projectId
      ? attempt(() =>
          startHandoff(memoryDb(), projectId, agentId(agent), prompt, request?.text ?? null, {
            ...task,
            version: app.getVersion()
          })
        )
      : undefined
    const before = since ?? (await takeSnapshot(projectPath, 'before hand-off').catch(() => undefined))

    interface Outcome {
      changes: FileChange[] | null
      diff: string
      /** New files whose names say scratch or backup (leftovers.ts). */
      leftovers?: string
      checks: string
      checksOk: boolean | null
      after?: string
    }
    const outcome = async (status: 'done' | 'error' | 'stopped', report: string, used?: { model?: string; effort?: string }): Promise<Outcome> => {
      let changes: FileChange[] | null = null
      let leftovers: string | undefined
      let diff = ''
      let checks = ''
      let checksOk: boolean | null = null
      let after: string | undefined
      if (before) {
        after = await takeSnapshot(projectPath, 'after hand-off').catch(() => undefined)
        if (after) {
          changes = await changeStats(projectPath, before, after).catch(() => null)
          if (changes?.length) leftovers = leftoverNote(await addedFiles(projectPath, before, after).catch(() => []))
          if (changes?.length && status === 'done') {
            diff = await diffSnapshots(projectPath, before, after).catch(() => '')
          }
        }
      }
      // Only worth running when the agent finished normally and changed something.
      if (status === 'done' && changes?.length) {
        const verdict = await verifyChanges(
          projectPath,
          changes.map((c) => c.path)
        ).catch(() => ({ ok: null, summary: '' }))
        checks = verdict.summary
        checksOk = verdict.ok
      }
      if (handoffId !== undefined) {
        attempt(() =>
          finishHandoff(memoryDb(), handoffId, {
            status,
            // Kept in memory, where later agents and the user read it: no secret values.
            report: maskReport([report, checks].filter(Boolean).join('\n\n')),
            files: changes?.map((c) => c.path) ?? null,
            checksOk,
            model: used?.model,
            effort: used?.effort,
            // Whether this was redone is settled when the request ends, from these (redone.ts).
            addedLines: diff ? addedLinesOf(diff) : null
          })
        )
      }
      return { changes, diff, checks, checksOk, leftovers, after }
    }

    try {
      const { report: full, ok, model, effort } = await execute()
      const { changes, diff, checks, checksOk, leftovers, after } = await outcome(ok ? 'done' : 'error', full, { model, effort })

      const summary =
        full.length > SUMMARY_CHARS
          ? `${full.slice(0, SUMMARY_CHARS)}\n… (shortened; the full report is saved: handoffs tool, id ${handoffId ?? '?'})`
          : full
      const parts = [`${agent === 'Codex' ? 'Hand-off' : `${task?.member ? `${task.member} (${agent})` : agent} hand-off`}${handoffId !== undefined ? ` #${handoffId}` : ''}`]
      if (changes) parts.push(changes.length ? `files changed: ${describeChanges(changes)}` : 'no files changed')
      const lines = [summary, `[${parts.join(' · ')}]`]
      if (checks) lines.push(`[${checks}]`)
      if (leftovers) lines.push(leftovers)
      if (diff.trim()) {
        if (diff.length <= DIFF_INLINE_CHARS) {
          lines.push(`Diff:\n${diff.trim()}`)
        } else {
          // Too big to hand back whole: a digest built from the code map and the request.
          const summaries =
            (projectId && changes
              ? attempt(() =>
                  codeSummariesFor(
                    memoryDb(),
                    projectId,
                    changes.map((c) => c.path)
                  )
                )
              : undefined) ?? new Map<string, string>()
          lines.push(digestDiff(diff, changes ?? [], `${request?.text ?? ''} ${prompt}`, summaries))
        }
      }
      // Remembered conventions that bear on this change, so the review checks against them.
      if (projectId && changes?.length) {
        const text = [request?.text, prompt, ...changes.map((c) => c.path)].filter(Boolean).join(' ')
        // Notes about a different agent ("when Codex times out…") don't apply to this one's change.
        const rules = (await attemptLater(() => conventionsFor(memoryDb(), projectId, text, 6)))?.filter((r) => !aboutOtherAgent(r.text, agent)).slice(0, 4)
        if (rules?.length) {
          // Claude judges the change against them, so they're given to Claude.
          noteFactUses(memoryDb(), projectId, rules.map((r) => r.id), 'pushed', 'claude')
          lines.push(
            `[Remembered conventions that apply here; check the change against them:\n${rules
              .map((r) => `- ${r.text}`)
              .join('\n')}]`
          )
        }
      }
      return {
        content: [{ type: 'text' as const, text: lines.join('\n\n') }],
        isError: !ok || checksOk === false,
        outcome: { ok, stopped: false, changed: changes?.length ?? 0, before, after, files: changes?.map((c) => c.path) }
      }
    } catch (err) {
      const message = (err as Error).message
      const partial = await outcome(signal?.aborted ? 'stopped' : 'error', message).catch(() => undefined)
      // The agent may have changed files before it failed or was stopped; say which, so
      // nobody assumes the project is as it was.
      const touched = partial?.changes?.length
        ? `
[Files ${who} changed before it stopped: ${describeChanges(partial.changes)}. Check them before continuing; they may be half-done.]`
        : ''
      return {
        content: [{ type: 'text' as const, text: `${who} couldn't finish: ${message}${touched}` }],
        isError: true,
        outcome: {
          ok: false,
          stopped: !!signal?.aborted,
          changed: partial?.changes?.length ?? 0,
          before,
          after: partial?.after,
          files: partial?.changes?.map((c) => c.path)
        }
      }
    }
  }
}
