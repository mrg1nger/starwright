import type { LocalServerKind } from './localServer'
import type { ApiPrices, ApiProviderId } from './apiProviders'
import type { TeamAgent } from './team'
import type { AgentBalance, ProjectWork, WorkFaders, WorkMode } from './balance'
import type { LeaderId } from './leader'
import type { PlanStep } from './plan'

export type CliName = 'claude' | 'codex'

/** Usage meters: the two signed-in CLIs' plans, and the API helper's spending this month. */
export type UsageSource = CliName | 'api'

export type AuthStatus = 'checking' | 'logged_in' | 'logged_out' | 'not_installed'

export interface CliStatus {
  cli: CliName
  status: AuthStatus
  detail?: string
  /**
   * The check didn't get a real answer (timed out on a busy machine, say).
   * `status` is only a guess then; keep whatever was known before.
   */
  inconclusive?: boolean
}

/**
 * One step in a Codex hand-off. A step that takes time is reported twice
 * with the same id: once when it starts, once when it finishes (done: true).
 */
export interface DelegationActivity {
  id: string
  step: 'say' | 'edit' | 'run' | 'tool'
  /** What happened, in plain words ("Created utils.js", "npm test"). */
  text: string
  /** The whole command, when `text` shows only its first statement. */
  full?: string
  /** Output or extra detail (a command's output, trimmed). */
  detail?: string
  done: boolean
  /** For commands and tools: whether it worked. */
  ok?: boolean
}

export interface UsageWindow {
  label: string
  /** Percentage of this plan window already used, 0-100. */
  usedPercent: number
  /** When the window resets, in epoch ms, if known. */
  resetsAt: number | null
}

/** Plan usage for one CLI's signed-in account (subscription windows, not raw token counts). */
export interface UsageSnapshot {
  cli: UsageSource
  status: 'ok' | 'unavailable' | 'error'
  plan?: string
  /** The API model's meter: the service and the model in use, shown as its name. */
  service?: string
  model?: string
  windows: UsageWindow[]
  /** Why usage isn't shown (status 'unavailable' or 'error'), or why shown numbers are old. */
  message?: string
  fetchedAt: number
  /** The last real numbers, kept because the latest check failed. */
  stale?: boolean
}

export type VibeEvent =
  | { type: 'assistant_text'; text: string; partial: boolean }
  | { type: 'tool_call'; toolUseId: string; name: string; input: unknown; friendlyLabel: string; /** Set when a helper agent made the call; the id of the Agent call that started it. */ parentToolUseId?: string }
  | { type: 'tool_result'; toolUseId: string; ok: boolean; summary: string; raw: unknown; parentToolUseId?: string }
  | { type: 'delegation_started'; toolUseId: string; subtaskPrompt: string }
  | { type: 'delegation_progress'; toolUseId: string; note: string }
  | { type: 'delegation_result'; toolUseId: string; ok: boolean; summary: string }
  | { type: 'task_progress'; note: string }
  | { type: 'turn_complete' }
  | { type: 'error'; message: string }
  /** The user pressed Stop; the turn ended early on purpose. */
  | { type: 'stopped' }
  /** Claude's plan limit was reached; it can't run until `resetsAt` (epoch ms, if known). 'outage': its service is down or can't be reached. */
  | { type: 'claude_limit'; resetsAt: number | null; message: string; why?: 'limit' | 'outage' }
  /** Codex is handling the request directly because Claude is out. */
  | { type: 'takeover_started'; resetsAt: number | null; /** 'faders': the user set Claude's fader to Off. 'signed-out': Claude Code isn't signed in here. 'outage': its service isn't answering. 'chosen': the user picked who leads. */ why?: 'limit' | 'outage' | 'faders' | 'signed-out' | 'chosen'; /** Who is doing it (Codex when not said). */ by?: 'codex' | 'api' | 'local'; /** A team agent's name. */ name?: string; /** Who should have led but can't right now. */ insteadOf?: string }
  /** Claude is out; the user can choose to let Codex handle the request. */
  | { type: 'takeover_offer'; text: string; resetsAt: number | null }
  /** One step of what Codex is doing during a hand-off (shown as a live feed under its card). */
  | { type: 'delegation_activity'; activity: DelegationActivity }
  /** What one request cost (tokens), shown quietly under the reply. */
  | { type: 'usage'; steps: number; fresh: number; cached: number; output: number; model?: string }
  /** The conversation was moved into a fresh Claude session to keep it fast. */
  /** The conversation is being compacted (shrunk in place) to keep it fast. */
  /** Plan mode: Claude proposed a plan, waiting for the user to approve, change or cancel it. */
  | { type: 'plan_proposed'; toolUseId: string; plan: string; steps: PlanStep[]; by?: 'claude' | 'codex' | 'api' | 'local' }
  /** Building an approved plan ended: how many of its steps were reported, and whether it was stopped. */
  | { type: 'plan_finished'; total: number; tracked: number; stopped: boolean }
  /** A big request was sent in Build: VibeApp asks whether to plan it first. */
  | { type: 'plan_suggested'; text: string }
  /** The user let Claude leave Plan mode mid-request: the rest of it is a Build. */
  | { type: 'plan_left'; what: string }
  /** The Deploy button ran (shown in the chat so the history says when it went live). */
  | { type: 'deploy_result'; name: string; ok: boolean; seconds: number; failedStep?: string; detail?: string; rolledBack?: boolean; stopped?: boolean }
  /** Claude wrote or changed the deploy recipe: the user should check it. */
  | { type: 'deploy_recipe_ready'; name: string; steps: number }
  /** A schedule started (a request's own message follows in the chat as usual). */
  | { type: 'scheduled_run'; scheduleId: string; name: string; what: string; text?: string }
  /** A message that waited in line started (its own message follows in the chat as usual). */
  | {
      type: 'background'
      phase: 'started' | 'applied' | 'clash' | 'nothing' | 'failed' | 'stopped' | 'discarded'
      id: string
      text: string
      agent: BackgroundAgent
      /** applied: the Undo point (the project just before it came in) and what changed. */
      snapshot?: string
      files?: { path: string; added: number; removed: number }[]
      /** The helper's own report. */
      report?: string
      /** What the review said (or why there wasn't one). */
      review?: string
      clash?: string[]
      message?: string
    }
  | { type: 'queued_run'; id?: string; text: string; mode: QueuedMessage['mode']; images: number; documents?: string[]; pointedAt: boolean; left: number }
  /** A message sent the cheap question way turned out to need a command run (a server's state, say): it goes on as a build request. */
  | { type: 'ask_rerouted'; text: string }
  /** A schedule ran something with no AI (Deploy, a site check) or was skipped: a line in the chat. */
  | { type: 'schedule_note'; name: string; text: string }
  /** Claude wrote a schedule: the user should check it and turn it on. */
  | { type: 'schedule_ready'; scheduleId: string; name: string; summary: string }
  /** Something about the GitHub copy worth a line in the chat (a backup that couldn't go, newer work fetched). */
  | { type: 'github_note'; text: string }
  /** A plain notice in the chat (e.g. Undo isn't available for this message). */
  | { type: 'note'; text: string }
  /** What the user decided about a proposed plan (kept so the chat shows it after reopening). */
  | { type: 'plan_decided'; toolUseId: string; decision: 'approved' | 'revised' | 'cancelled' }
  /** Building an approved plan: a step started or finished. */
  | { type: 'plan_progress'; step: number; status: 'doing' | 'done' }
  | { type: 'compacting' }
  | { type: 'session_compacted'; before: number; after: number; trigger: 'manual' | 'auto'; durationMs?: number }
  | { type: 'session_rotated'; contextTokens: number; /** What was carried into the new session. */ summary?: string }
  /** Smart model switching picked a model for this message. */
  | { type: 'route'; label: string; reason: string; detail?: string }
  /** Codex started reviewing the changes Claude just made. */
  /** by: who reviews; of: whose changes (in chats from before 0.66: Codex, and Claude's). */
  | { type: 'review_started'; by?: string; of?: string }
  | { type: 'review_result'; by?: string; of?: string; ok: boolean; summary: string; findings: ReviewFinding[]; fixing: boolean }
  /** The leader was asked to go back over the request, point by point, before it counts as done. */
  | { type: 'request_check' }
  /** A secret key was written into a project file. */
  | { type: 'secret_leak'; leaks: SecretLeak[] }
  /** Starwright's automatic checks on Claude's own changes: running, then how they went (fixing: Claude was asked to fix them). */
  | { type: 'checks'; phase: 'running' | 'done'; ok?: boolean | null; summary?: string; fixing?: boolean; afterFix?: boolean }
  /** A hand-off failed with nobody left to take over and left changes: the chat offers to remove them. */
  | { type: 'handoff_left'; id: string; agent: string; before: string; after: string; files: string[] }
  /** The user removed a failed hand-off's changes, or put them back. */
  | { type: 'handoff_cleanup'; id: string; action: 'removed' | 'restored'; undone: string[]; kept: string[] }

/** A browser or tool that has been paired for Remote access. */
export interface RemoteDevice {
  id: string
  name: string
  readOnly: boolean
  /** Stays paired until disconnected (otherwise it lapses after 12 hours unused). */
  remember: boolean
  createdAt: string
  lastSeen: string | null
  /** Connected right now. */
  online: boolean
}

/** The computer Starwright runs on. */
export interface HostInfo {
  name: string
  /** Its address on the network; missing when it's offline. */
  address?: string
  /** Its Tailscale name, when Tailscale is connected. */
  dnsName?: string
}

export interface RemoteStatus {
  running: boolean
  mode: 'off' | 'local' | 'lan'
  /** Addresses to open in a browser. */
  urls: string[]
  pairingCode: string
  readOnly: boolean
  devices: RemoteDevice[]
  /** The command that adds VibeApp's tools to Claude Code (the MCP server). */
  mcpCommand: string
  /** The Tailscale address with a certificate browsers trust (local-network mode, when Tailscale provides one). */
  trustedUrl?: string
  /** Why there's no trusted address, when Tailscale is installed but can't give one. */
  trustedProblem?: string
  error?: string
}

export type TalkAgent = 'claude' | 'codex' | 'api' | 'local'

/** Which of the optional Chat-tab agents are set up on this computer right now. */
export interface TalkAgentsReady {
  api: boolean
  local: boolean
}

export interface TalkMessage {
  role: 'user' | 'assistant'
  text: string
  /** Which agent wrote an assistant message. */
  agent?: TalkAgent
  at: number
}

export interface TalkConversation {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  messages: TalkMessage[]
}

export interface TalkSummary {
  id: string
  title: string
  updatedAt: number
}

/** A tool (an MCP server plus instructions) installed once and offered to Claude and Codex in every project. */
/** The result of starting an installed extension to see that it works. */
export type ExtensionCheck = { ok: true; tools: number } | { ok: false; error: string }

export interface ExtensionInfo {
  id: string
  name: string
  description: string
  command: string
  args: string[]
  /** Names only; the values stay in the encrypted store. */
  envNames: string[]
  instructions: string
  enabled: boolean
  catalogId?: string
  /** Keys it needs that haven't been supplied yet (it stays off until they are). */
  needsKeys: string[]
  /** Where an agent-built server's files were copied to (inside VibeApp's data folder). */
  folder?: string
  /** Also offered to the API model's hand-offs (off unless the user switches it on). */
  forApi?: boolean
  /** Also offered to the local model's hand-offs (off unless the user switches it on). */
  forLocal?: boolean
  /** Why it can't be given to the API model or the local model, when it can't (a browser). */
  notForApi?: string
  notForLocal?: string
}

export interface ExtensionDraft {
  name: string
  description?: string
  command: string
  args: string[]
  env: Record<string, string>
  instructions?: string
  catalogId?: string
  needsKeys?: string[]
  folder?: string
  enabled?: boolean
}

export interface ExtensionCatalogItem {
  id: string
  name: string
  description: string
  command: string
  args: string[]
  /** Keys the user has to supply (name shown as the label). */
  envNeeded: { name: string; label: string }[]
  instructions: string
  /** Program that must be installed for it to run. */
  requires: 'node'
}

export interface SecretSummary {
  name: string
  /** Masked, e.g. "••••a1b2". */
  preview: string
}

/** A secret found somewhere it would leak (project files that git or a deploy would pick up). */
export interface SecretLeak {
  file: string
  line: number
  /** The stored secret's name, or the kind of key recognized. */
  what: string
}

export interface ReviewFinding {
  severity: 'high' | 'medium' | 'low'
  file: string
  line: number | null
  title: string
  detail: string
}

/** An image or a document the user pasted, dropped, or picked for a message (told apart by mediaType). */
export interface ImageAttachment {
  name?: string
  mediaType: string
  /** Base64, no data: prefix. */
  data: string
}

/** A message typed while a request was running, waiting to go after it. */
export interface QueuedMessage {
  id: string
  text: string
  /** As it was when typed: Build, Plan or Ask. */
  mode: 'build' | 'plan' | 'ask'
  /** Build as a full request even if it reads like a question (send_message with mode 'build'). */
  forceBuild?: boolean
  addedAt: string
  images?: ImageAttachment[]
  picked?: PickedElement
  /** For the screens, which get the counts and names, not the files themselves. */
  pictures?: number
  documents?: string[]
  pointedAt?: boolean
}

/** Why the line isn't moving: 'waiting' carries on by itself once the user answers; the others need Resume. */
export interface QueuePause {
  reason: 'stopped' | 'error' | 'restart' | 'failed' | 'waiting'
  text: string
}

export interface QueueState {
  items: QueuedMessage[]
  paused: QueuePause | null
}

/** An element the user pointed at in the live preview (or, from the Run view, a run's output). */
export interface PickedElement {
  pageUrl: string
  selector: string
  tag: string
  text: string
  html: string
  /** Set when the user pointed at the output of a run in the Run view instead of a page element. */
  output?: { command: string; exitCode: number | null; text: string; selection?: boolean }
}

/** A saved way to run a project that isn't a web page (the Run view in the preview). */
export interface RunRecipe {
  id: string
  name: string
  /** One command line, run in the project folder (PowerShell on Windows). */
  command: string
  /** Typed into the program once it starts, a line at a time. */
  input?: string
  /** Runs again by itself after each request that changes files (stopped after a minute). */
  auto: boolean
  /** Made by Starwright from the project's files, not by the user. */
  guessed?: boolean
}

/** How a run went. */
export interface RunResult {
  runId: string
  command: string
  /** null when it was stopped or ran out of time. */
  exitCode: number | null
  startedAt: string
  durationMs: number
  /** The end of the output, as plain text. */
  output: string
  stopped?: boolean
  timedOut?: boolean
  /** Started by itself after a request. */
  auto?: boolean
  /** The last complete run of the same command before this one, and how the output differs. */
  previousOutput?: string
  changed?: { added: number; removed: number }
}

export interface RunState {
  runs: RunRecipe[]
  selected?: string
  /** The last complete run of each. */
  last: Record<string, RunResult>
  /** The run going now, if any (its terminal id). */
  active: { id: string; runId: string; startedAt: string; auto: boolean } | null
}

export type PreviewState =
  | { status: 'idle' }
  | { status: 'none'; message: string }
  | { status: 'starting'; command: string }
  | { status: 'running'; command: string; url: string }
  | { status: 'crashed'; command: string; exitCode: number | null }

/** A problem spotted in the running app (server output or the page itself). */
export interface PreviewProblem {
  source: 'server' | 'page'
  message: string
}

export interface ConfirmationRequest {
  id: string
  toolName: string
  input: unknown
  /** Human-readable description of what's being asked, e.g. "Claude wants to edit ~/x.txt". */
  reason: string
  /** Set when Claude is asking the user questions (AskUserQuestion) rather than asking permission. */
  questions?: UserQuestion[]
  /** Set when Claude asks to leave Plan mode: what it wants to do now, and why. */
  leavePlan?: { what: string; why: string }
}

export interface UserQuestion {
  question: string
  /** Short label, e.g. "Auth method". */
  header: string
  options: { label: string; description: string }[]
  multiSelect: boolean
}

/** Question text -> chosen label(s) (comma-separated for multi-select) or the user's own words. */
export type QuestionAnswers = Record<string, string>

export interface ProjectRecord {
  id: string
  path: string
  name: string
  lastOpened: string
  sdkSessionId?: string
  goNutzMode?: boolean
  /** Upload to GitHub by itself after each request (once the project has a GitHub copy). Turned on when the copy is made or downloaded in VibeApp. */
  githubAutoBackup?: boolean
  /** When the last GitHub backup went up (kept across restarts, for the GitHub window). */
  githubLastBackupAt?: string
  /** Its GitHub address (https://github.com/owner/name), noted while its folder is here, for downloading it again elsewhere. */
  githubUrl?: string
  /** The user's own labels for it, to filter the Projects list by. */
  tags?: string[]
  /** Its own equalizer settings (mode and faders), used instead of the global ones. None: it follows the global equalizer. */
  work?: ProjectWork
  /** In the list only (not saved): its folder isn't on this computer (a restore from another computer, or it was moved or deleted). */
  missing?: boolean
}

/** How the project on this computer compares with its copy on GitHub. */
export interface GitHubSync {
  /** The project has a GitHub copy (its "origin" is on github.com). */
  linked: boolean
  url: string | null
  branch: string
  /** Checkpoints here that GitHub doesn't have yet. */
  ahead: number
  /** Checkpoints on GitHub that aren't here (from another computer). */
  behind: number
  /** Changes here that aren't in a checkpoint yet. */
  dirty: boolean
  autoBackup: boolean
  /** The last backup went at this time (this run of VibeApp). */
  lastBackupAt?: string
  /** Why GitHub couldn't be checked or the last backup didn't go. */
  problem?: string
  /** The newer work on GitHub, newest first (its checkpoint messages). */
  incoming?: string[]
}

/** Getting the newer work from GitHub. */
export type GitHubGetResult =
  | { status: 'updated'; count: number; merged: boolean }
  | { status: 'up_to_date' }
  /** Both computers changed the same lines: nothing was changed here. */
  | { status: 'conflict'; files: string[] }

export interface GitHubRepoInfo {
  nameWithOwner: string
  description: string
  private: boolean
  updatedAt: string
}

export interface PublishStatus {
  ghInstalled: boolean
  ghLoggedIn: boolean
  /** The GitHub repo this project pushes to, if any. */
  githubUrl: string | null
  /** Secrets sitting in files that would be uploaded; publishing is blocked until they're gone. */
  leaks: SecretLeak[]
}

export interface CheckpointRecord {
  hash: string
  message: string
  date: string
}

export interface TranscriptEntry {
  direction: 'user' | 'event'
  text?: string
  event?: VibeEvent
  /** Snapshot of the project's files taken just before this message (for undo). */
  snapshot?: string
  /** Short description of an element the user pointed at, shown with the message. */
  attachment?: string
  /** Thumbnails (data: URLs) of images attached to the message. */
  images?: string[]
  /** Names of documents attached to the message. */
  documents?: string[]
}

export const MEMORY_CATEGORIES = ['about', 'setup', 'decision', 'preference', 'gotcha', 'other'] as const
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number]

/** The four routes work can take (the work equalizer's faders). */
export type WorkRoute = 'claude' | 'codex' | 'api' | 'local'

/** What one route did over a period: the work equalizer's meters. */
export interface RouteWork {
  /** Requests it handled as the one in charge (Claude normally; another agent when it took over). */
  lead: number
  /** Pieces of building: requests where Claude edited files itself, or hand-offs it carried out. */
  build: number
  /** Reviews of others' changes. */
  review: number
  /** Background jobs (memory, tidy-up, brief, code map, summaries, labelling requests). */
  background: number
  /** Hand-offs given to it, and how they went (reworked: Claude or a later hand-off redid its files). */
  handoffs: { total: number; failed: number; checksRun: number; checksFailed: number; reworked: number }
  /**
   * Reviews of changes it helped build: how many found something serious (high or medium), and after
   * the fixes, how many were checked and how many still failed the automatic checks.
   */
  reviewed: { total: number; serious: number; fixesChecked: number; fixesFailed: number }
  /** Requests it helped build, and the user's reaction: said the result was wrong, or pressed Undo. */
  requests: { built: number; complaints: number; undone: number }
}

/** How hard Claude says a hand-off is, and what kind of task (routed hand-offs). */
export type TaskDifficulty = 'simple' | 'moderate' | 'hard'
export type TaskKind = 'feature' | 'bugfix' | 'tests' | 'refactor' | 'boilerplate' | 'docs' | 'other'

/** One backup of VibeApp's data (a folder). */
export interface BackupInfo {
  path: string
  createdAt: string
  reason: 'nightly' | 'manual' | 'before restore' | 'export'
  bytes: number
  computer: string
  appVersion: string
  /** It holds a copy of the secrets and extension keys locked with the backup password (from 0.11.2). */
  secretsLocked?: boolean
  /** How long each part took to copy, and how many files it had (from 0.65.1). */
  parts?: { name: string; ms: number; files: number }[]
}

/**
 * Whether a backup's secrets can come back on this computer: none to restore; readable here
 * (made on this computer and Windows account); locked with the backup password; or neither (lost).
 */
export type BackupSecrets = 'none' | 'here' | 'locked' | 'lost'

/** One command in a project's deploy recipe, run from the project folder. */
export interface DeployStep {
  label: string
  run: string
  timeoutSec?: number
}

/** A project's one-click Deploy: written once (usually by Claude), checked by the user, then run by VibeApp. */
export interface DeployRecipe {
  name: string
  shell: 'bash' | 'powershell'
  steps: DeployStep[]
  /** Checked after the steps: the site answers (retried a few times while it restarts). */
  check?: { url: string; expectStatus?: number }
  /** Run if a step or the check fails, to put the live site back. */
  rollback?: DeployStep[]
  notes?: string
  by: 'claude' | 'user'
  /** The user has looked at the steps; only then can it run. */
  confirmed: boolean
  updatedAt: string
}

/** Progress of a running deploy, for the Deploy window. */
export type DeployEvent =
  | { type: 'started'; steps: string[]; hasCheck: boolean }
  | { type: 'step'; index: number; status: 'running' | 'ok' | 'failed' }
  | { type: 'output'; index: number; text: string }
  | { type: 'check'; status: 'running' | 'ok' | 'failed'; detail?: string }
  | { type: 'rollback'; status: 'running' | 'ok' | 'failed'; detail?: string }
  | {
      type: 'finished'
      ok: boolean
      seconds: number
      failedStep?: string
      output?: string
      checkDetail?: string
      rolledBack?: boolean
      stopped?: boolean
    }

/** What a schedule runs. */
export type ScheduleAction =
  /** A message to Claude (or Codex, as usual), in Build, Plan or Ask. */
  | { kind: 'request'; text: string; mode: 'build' | 'plan' | 'ask' }
  /** The top item of the to-do list, ticked off when it's done. */
  | { kind: 'next_todo'; mode: 'build' | 'plan' }
  /** The project's saved Deploy steps (no AI). */
  | { kind: 'deploy' }
  /** Is the site up? (no AI). Alerts when it goes down and comes back; can send Claude a request when it goes down. */
  | { kind: 'site_check'; url: string; onDown?: string }
  /** Upload the project to its GitHub copy (no AI). */
  | { kind: 'github_backup' }

/** When a schedule runs. */
export type ScheduleWhen =
  | { kind: 'once'; at: string }
  /** At a time of day (HH:MM, this computer's time) on the given weekdays (0 = Sunday); all seven = every day. */
  | { kind: 'daily'; time: string; days: number[] }
  | { kind: 'every'; minutes: number }
  /** Each time the project's Deploy succeeds. */
  | { kind: 'after_deploy' }

export interface ScheduleRun {
  at: string
  /** 'running' until it's done; 'waiting' when it needs the user (a plan, a question). */
  status: 'running' | 'ok' | 'failed' | 'skipped' | 'waiting'
  detail?: string
  trigger: 'time' | 'late' | 'manual' | 'deploy'
}

export interface Schedule {
  id: string
  projectId: string
  name: string
  action: ScheduleAction
  when: ScheduleWhen
  enabled: boolean
  /** Written by Claude: waits for the user to check it before it can run. */
  confirmed: boolean
  by: 'claude' | 'user'
  /** Requests to Claude/Codex: at most this many runs a day. */
  maxPerDay: number
  /** Requests to Claude/Codex: skipped when Claude's plan usage is at or above this percent (0 = never skip). */
  skipAboveUsage: number
  /** When it's next due (computed). */
  nextAt?: string
  runs: ScheduleRun[]
  createdAt: string
  updatedAt: string
  /** Site checks: what the last check found. */
  siteUp?: boolean
}

/** One item on a project's to-do list. */
/** Who does a background to-do. */
export type BackgroundAgent = 'codex' | 'api'
/** A clash's answer: the background version wins the clashing lines, the user's do, or it's dropped. */
export type BackgroundChoice = 'background' | 'mine' | 'discard'

/** A to-do being done in the background, in a copy of the project (one per project). */
export interface BackgroundJob {
  id: string
  projectId: string
  text: string
  todoId?: string
  agent: BackgroundAgent
  /**
   * working: the helper is at it; reviewing: Codex is checking it; fixing: the helper is fixing what the review
   * found; ready: done, waiting for the project to be free; bringing: merging in; clash: waiting for a choice.
   */
  status: 'working' | 'reviewing' | 'fixing' | 'ready' | 'bringing' | 'clash'
  startedAt: string
  /** The files both changed, when status is clash. */
  clash?: string[]
}

export interface TodoItem {
  id: string
  text: string
  done: boolean
  /** Who added it: the user, or an agent noting something left for later. */
  source: 'user' | 'claude' | 'codex'
  createdAt: string
  doneAt: string | null
}

export interface MemoryFact {
  id: string
  text: string
  category: MemoryCategory
  /** Key facts go into Claude's and Codex's instructions up front; the rest are searched when needed. */
  key: boolean
  source: 'claude' | 'codex' | 'user' | 'tidy' | 'scribe'
  createdAt: string
  updatedAt: string
  lastUsedAt: string | null
  useCount: number
  /** Set when a fact was forgotten (by an agent, the tidy-up, or merged into another); it can be restored. */
  forgottenAt: string | null
  forgottenReason: string | null
  /** The fact that replaced this one (a correction or a merge), when it was forgotten for that. */
  replacedBy: string | null
  /** The project files this fact is about (on the Memory screen). */
  files?: string[]
  /** Why it may be out of date: one of its files changed a lot or is gone. */
  mayBeOutdated?: string | null
  /** Facts it keeps mattering together with (ids, strongest first): found with it, they come along. */
  goesWith?: string[]
}

/**
 * Memory's health check: problems Starwright finds in what is saved, each with the fix it suggests.
 * Nothing changes until the user picks an action.
 */
export type MemoryHealthKind =
  /** The project brief repeats Starwright's own instructions, lists rules the user never gave, or copies whole commands. */
  | 'brief'
  /** Two facts in one memory that say the same thing. */
  | 'duplicate'
  /** A test or clean-up step saved as a procedure, or a procedure that deletes things marked key. */
  | 'procedure'
  /** The same lesson saved in several projects: it could be one fact for all projects. */
  | 'global'

export type MemoryHealthAction = 'rewrite-brief' | 'merge' | 'unmark-key' | 'forget' | 'make-global'

export interface MemoryHealthIssue {
  /** Stable for the same problem, so a dismissed one stays dismissed. */
  id: string
  kind: MemoryHealthKind
  /** A project id, or "global" for one that spans projects. */
  scope: string
  title: string
  /** Why Starwright thinks so, in a sentence. */
  detail: string
  /** The facts involved (with the project's name when it spans projects). */
  facts?: { id: string; text: string; key: boolean; project?: string }[]
  /** Brief lines it would take out or change, each with why. */
  lines?: { line: string; why: string }[]
  /** What the fix would write: the merged fact, the fact for all projects, or the cleaned brief. */
  proposed?: string
  actions: MemoryHealthAction[]
}

export interface MemoryHealth {
  checkedAt: string | null
  issues: MemoryHealthIssue[]
}

export interface MemoryTidyResult {
  categorized: number
  merged: number
  outdated: number
  /** Facts nobody had looked up in a long time, retired. */
  unused: number
  /** Facts marked "may be out of date" that were checked and kept. */
  checked: number
}

/** How memory is searched on this computer (the Memory screen shows it). */
export interface MemorySearchStatus {
  byMeaning: boolean
  model: string | null
  facts: number
  factsDone: number
  files: number
  filesDone: number
}

export interface ApprovedPlan {
  id: number
  title: string
  text: string
  approvedAt: string
}

export type MemoryScope = 'project' | 'global'

/** Every CSS variable a theme may set; see the :root block in styles.css. */
export const THEME_VARS = [
  'font',
  'radius',
  'bg',
  'bg-image',
  'surface',
  'surface-raised',
  'surface-sunken',
  'border',
  'text',
  'text-muted',
  'accent',
  'accent-text',
  'accent-glow',
  'title',
  'user-bubble',
  'success-bg',
  'success-text',
  'warning-bg',
  'warning-text',
  'danger',
  'danger-bg',
  'danger-text',
  'delegation-bg',
  'delegation-text',
  'overlay'
] as const

export type ThemeVar = (typeof THEME_VARS)[number]

export interface ThemeDefinition {
  id: string
  name: string
  description?: string
  source: 'built-in' | 'custom' | 'generated'
  vars: Record<ThemeVar, string>
  /** Optional replacement for "Claude is working…". */
  thinkingLabel?: string
  /** How much the theme's color (bg) is laid over its background picture so text reads, 0 to 0.85. */
  imageDim?: number
  /** Set when listed: the theme has a background picture (<id>.jpg in the themes folder). */
  hasImage?: boolean
  /** Set when listed: a small copy of the picture, for the theme card. */
  imagePreview?: string
}

/** How a file differs from the last checkpoint (git status). */
export type FileChange = 'modified' | 'added' | 'deleted' | 'untracked' | 'renamed'

/** The Files pane's list: project-relative paths with forward slashes, as .gitignore leaves them. */
export interface ProjectFileList {
  files: string[]
  changed: Record<string, FileChange>
  /** More files than are listed. */
  truncated: boolean
}

/** One file for the Files pane: its text, a picture, or only its size (binary, or likely to hold secrets). */
export type ProjectFileContent =
  | { kind: 'text'; path: string; size: number; text: string; truncated: boolean }
  | { kind: 'image'; path: string; size: number; dataUrl: string }
  | { kind: 'binary'; path: string; size: number }
  | { kind: 'secret'; path: string; size: number }

export type DashboardCardId = 'stats' | 'projects' | 'tokens' | 'versions' | 'activity' | 'todos' | 'schedules' | 'work' | 'backup'

export interface DashboardCard {
  id: DashboardCardId
  /** Takes the full width instead of one column. */
  wide?: boolean
}

/** The Dashboard's numbers over a period of whole days, today included. */
export interface DashboardStats {
  /** One entry per day, oldest first, with the new and written tokens of each route (cached re-reads left out). */
  days: { day: string; tokens: Record<WorkRoute, number> }[]
  tokens: { fresh: number; cached: number; output: number }
  requests: number
  handoffs: number
  /** Time spent on requests. */
  seconds: number
  /** Projects with a request in the period. */
  activeProjects: number
  projects: number
  /** Ids of projects working on something now. */
  working: string[]
  /** The latest requests, newest first, whenever they were. */
  latest: { at: string; projectId: string; projectName: string; text: string; outcome: string; seconds: number }[]
  openTodos: { count: number; first: { projectId: string; projectName: string; text: string }[] }
}

export interface AppSettings {
  /** The Dashboard's cards, in order (null: never changed, the usual ones). */
  dashboard: DashboardCard[] | null
  /** How work leans between Claude and Codex ("auto" follows which plan has more left). */
  agentBalance: AgentBalance
  /** The work equalizer: Auto (Starwright decides) or Manual (the faders decide). Unset: from agentBalance. */
  workMode?: WorkMode
  /** The equalizer's faders, 0 (off) to 4 (first choice) per route. Unset: from agentBalance. */
  workFaders?: WorkFaders
  /** Who leads requests (shared/leader.ts). Not set: Claude. */
  leader?: LeaderId
  /** Saved since 0.62.0, when picking a leader stopped switching Claude off (claudeOffAsBefore in shared/leader.ts). */
  leaderShares?: boolean
  /** When Claude's plan limit is reached: let Codex take the request, ask first, or just report it. */
  limitTakeover: 'auto' | 'ask' | 'off'
  /** Send plain questions typed in Build mode to the cheaper Ask path. */
  autoAsk: boolean
  /** Conversation size (tokens) past which a long chat moves to a fresh session, when that's switched on. */
  rotateAtTokens: number
  /** Compact the conversation automatically once it passes rotateAtTokens. */
  autoCompact: boolean
  /** Remote access: off, this computer only (browser and API), or the local network too. */
  remoteAccess: 'off' | 'local' | 'lan'
  remotePort: number
  /** Remote screens and the API can look but not act. */
  remoteReadOnly: boolean
  /** Big requests sent in Build: ask whether to plan them first, always plan them, or just build. */
  planBigRequests: 'ask' | 'always' | 'off'
  /** null = whatever the Claude Code account/settings default to. */
  claudeModel: string | null
  /** null = whatever ~/.codex/config.toml defaults to. */
  codexModel: string | null
  /** How hard Codex thinks (low … max); null = whatever ~/.codex/config.toml defaults to. */
  codexEffort: string | null
  /** Closing the window leaves VibeApp running in the system tray. */
  trayMode: boolean
  /** Every project's schedules are paused (they don't run, and nothing is made up for afterwards). */
  schedulesPaused: boolean
  /** Every plugin is paused: no panels, commands, hooks or schedules (see Plugins). */
  pluginsPaused: boolean
  /** Start VibeApp with Windows, in the tray (installed app only). */
  startWithWindows: boolean
  /** Back up VibeApp's data once a day. */
  backupDaily: boolean
  /** Where backups go; null = Documents\VibeApp Backups. */
  backupDir: string | null
  /** How many backups are kept. */
  backupKeep: number
  backupLastAt: string | null
  backupLastError: string | null
  /** Alerts on the phone through the ntfy app. */
  phoneAlerts: boolean
  phoneAlertServer: string
  phoneAlertTopic: string | null
  themeId: string
  /** Pick a cheaper Claude model for small edits and when plan usage runs low. */
  smartRouting: boolean
  /** Let Haiku label each request (size, and how much suits Codex) instead of keyword rules. */
  aiRouting: boolean
  /** Keep a one-line summary of every source file, so agents can find where things live. */
  codeMap: boolean
  /** A background Haiku pass saves lasting facts after each request, so the agents don't spend a turn on it. */
  autoMemory: boolean
  /** Claude and Codex may search the web when an answer needs it (chats, questions, Claude's build requests). */
  webSearch: boolean
  /** Start a fresh Claude session (seeded from memory and a summary) when the conversation gets very long. */
  freshSessions: boolean
  /** Write the project's key facts into an AGENTS.md block, for other tools opened in the folder. */
  exportAgentsFile: boolean
  /** Let smart switching go above the chosen model (to Opus) for complex requests. Off: the chosen model is a ceiling. */
  stepUpForComplex: boolean
  /** A second opinion: another agent than the one that led reviews a request's changes. (Only Codex reviewing Claude up to 0.65, hence the name.) */
  codexReview: boolean
  /** The local model may give it, when nobody else can. */
  reviewLocal: boolean
  /** Run the automatic checks (script syntax, JSON, npm test) after Claude changes code itself, and have Claude fix a failure. */
  checkClaude: boolean
  /** Before a request counts as done, whoever led it checks the work against it, point by point. */
  checkRequest: boolean
  /** Claude may hand work to Starwright's own agent on the API service (when a key and model are set). */
  apiHandoffs: boolean
  /** VibeApp's background jobs (saving memory, tidy-up, brief, summaries) run on the API model instead of Haiku. Off by default: it costs money. */
  apiHelpers: boolean
  /** Which service the API helper uses. */
  apiProvider: ApiProviderId
  /** The service's OpenAI-style address, for Custom (e.g. https://example.com/v1). */
  apiUrl: string | null
  /** The model to use on the service. */
  apiModel: string | null
  /** The model's context in tokens, when the service doesn't list it (null: the list's figure, else 128k). */
  apiContext: number | null
  /** Prices per million tokens, when the service doesn't list them (null: the list's, else not counted). */
  apiPrices: ApiPrices | null
  /** Most the API helper may spend in a calendar month, US dollars (0: no limit). */
  apiMonthlyLimit: number
  /** Most one task (a hand-off, a question, a whole request) may spend, US dollars (0: no limit). */
  apiTaskLimit: number
  /** More agents next to the API model and the local model, each with a model of its own (shared/team.ts). */
  team: TeamAgent[]
  /** VibeApp's background jobs run on a model in LM Studio on this computer (first choice, before the API model and Haiku). */
  lmStudioHelpers: boolean
  /** Which server runs the local model: LM Studio, or llama.cpp's llama-server. */
  localServer: LocalServerKind
  /** LM Studio's server address (Developer → Start Server). */
  lmStudioUrl: string
  /** llama-server's address (one model started with -m, or several with --models-dir). */
  llamaCppUrl: string
  /** llama.cpp model to use (router mode); null = the one loaded now. */
  llamaCppModel: string | null
  /** LM Studio model for background jobs and hand-offs; null = the one loaded now. */
  lmStudioModel: string | null
  /** The context (tokens) Starwright loads the model with when it isn't loaded yet (capped at what the model supports). */
  lmStudioContextLength: number
  /** A model Starwright loaded is unloaded after this many minutes unused (0 = kept loaded). Ones loaded by hand are never touched. */
  lmStudioUnloadMinutes: number
  /** Claude may hand coding work to VibeApp's own agent on the LM Studio model. */
  localHandoffs: boolean
  /** Look for new versions on GitHub Releases (at start and every few hours). */
  updateChecks: boolean
  /** A version the user chose to skip: no banner for it (a newer one still shows). */
  skippedVersion: string | null
  /** The same for Codex: a new version of it not to mention again. */
  skippedToolVersions: Partial<Record<ToolId, string>>
  /** The version that ran last time, to notice an update and say so once. */
  lastRunVersion: string | null
}

/** A chat model LM Studio has downloaded. */
export interface LmStudioModel {
  id: string
  /** In memory now (others load on first use, which takes a while). */
  loaded: boolean
  /** How much text it takes at once, in tokens. */
  contextLength?: number
  /** Its name for people, when the id isn't one (llama.cpp's file paths). */
  label?: string
}

/** Whether LM Studio's server answers, and with which models. */
export interface LmStudioStatus {
  running: boolean
  /** The address that was tried. */
  url: string
  models: LmStudioModel[]
  error?: string
  /** The kind of server asked. */
  server?: LocalServerKind
  /** llama.cpp in router mode (--models-dir): it lists, loads and unloads models; otherwise it serves the one it was started with. */
  router?: boolean
}

/** A new VibeApp version on GitHub Releases, and how far installing it has got. */
export interface UpdateState {
  status: 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'error'
  /** The running version. */
  current: string
  /** The newest version found. */
  version?: string
  /** That version's release page ("What's new"). */
  releaseUrl?: string
  /** All releases. */
  releasesUrl: string
  /** Download progress, 0-100. */
  percent?: number
  error?: string
  checkedAt?: string
  /** False when running from source (npm run dev): there's nothing to install over. */
  canInstall: boolean
  /** Updated since last time: the version it was (for a one-time "updated" note). */
  updatedFrom?: string
}

/** Tokens so far while work is still running (sent live, never kept in the history). */
export interface LiveTokens {
  /** Claude: the conversation's size now. A hand-off: everything it has read so far, cached or not. */
  read: number
  /** Written so far (Claude's step still being written is estimated until it ends). */
  written: number
  /** Steps (API calls) so far. */
  steps: number
}

/** A model the API service offers (GET /models). */
export interface ApiModel {
  id: string
  name?: string
  contextLength?: number
  /** Per million tokens, when the service lists prices (OpenRouter does). */
  prices?: ApiPrices
  /** Whether it can call tools, when the service says (OpenRouter does); the agent needs them. */
  tools?: boolean
}

/** Whether the API helper can take work, and what it has spent this month. */
export interface ApiStatus {
  ready: boolean
  /** Why not, in a few words. */
  reason?: string
  provider: ApiProviderId
  providerName: string
  model?: string
  spent: number
  monthlyLimit: number
  taskLimit: number
}

/** Whether a team agent can take work now, for Settings. */
export interface TeamStatus {
  id: string
  ready: boolean
  /** Why not, in a few words. */
  reason?: string
  /** Its service or server ("OpenCode Go", "LM Studio"). */
  where: string
  /** The model it would use. */
  model?: string
}

/** What vibe:chat:live carries: Claude's turn, or the hand-off running now. */
export type LiveUsageUpdate = ({ kind: 'claude'; turn: number } | { kind: 'handoff' }) & LiveTokens

/** The tools Starwright runs work through, for the new-version notice. */
export type ToolId = 'codex' | 'claude'

export interface ToolVersion {
  tool: ToolId
  /** Its npm package. */
  package: string
  /** The version Starwright uses here (none: not installed, or it couldn't be told). */
  installed?: string
  /** The newest version published on npm. */
  latest?: string
  /** latest is newer than installed. */
  newer: boolean
  /** Built into Starwright (the Claude Agent SDK): comes with a Starwright update, nothing to do. */
  bundled: boolean
  /** Why npm couldn't be asked. */
  error?: string
  /** Installed with npm (so Starwright can update it); false: some other way, updated the way it was installed. */
  npm?: boolean
  /** The newest version this Starwright was tested with (Codex). */
  testedWith?: string
  /** latest is newer than testedWith: nobody has tried it with Starwright yet. */
  untested?: boolean
  /** What changed in latest. */
  notesUrl?: string
}

/** Where an update Starwright runs (Codex) has got to. */
export type ToolUpdatePhase =
  | 'waiting'
  | 'installing'
  | 'checking'
  | 'done'
  | 'failed'
  | 'rolling-back'
  | 'rolled-back'
  | 'kept'
  | 'error'

export interface ToolUpdateState {
  phase: ToolUpdatePhase
  /** The version before the update (what a roll back puts back). */
  from?: string
  /** The version being installed. */
  to: string
  /** When this phase started (ISO). */
  at: string
  /** What's happening now, or what went wrong, in plain words. */
  message?: string
  /** What Starwright's check found wrong with the new version. */
  problems?: string[]
}

export interface ToolVersions {
  tools: ToolVersion[]
  checkedAt?: string
  /** Updates Starwright is running, or has run and not yet been told it can forget. */
  updates?: Partial<Record<ToolId, ToolUpdateState>>
}

/** Where tokens went over a period, by kind of work. */
export interface UsageSummaryRow {
  kind: string
  runs: number
  fresh: number
  cached: number
  output: number
}

export interface ModelOption {
  value: string
  displayName: string
  description: string
}

export interface CodexModelOption extends ModelOption {
  /** The thinking efforts this model supports (e.g. low, medium, high). */
  efforts: { value: string; description: string }[]
  defaultEffort?: string
}

export interface CodexModelList {
  models: CodexModelOption[]
  /** What the user's own Codex config uses when VibeApp doesn't say. */
  defaultModel?: string
  defaultEffort?: string
}
