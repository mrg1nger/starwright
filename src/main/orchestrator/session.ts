import { EventEmitter } from 'events'
import { watch, type FSWatcher } from 'fs'
import { randomUUID } from 'crypto'
import {
  query,
  type SDKUserMessage,
  type HookCallback,
  type PreCompactHookInput,
  type PreToolUseHookInput,
  type SDKCompactBoundaryMessage
} from '@anthropic-ai/claude-agent-sdk'
import type { ConfirmationRequest, LiveUsageUpdate, QuestionAnswers, UserQuestion, VibeEvent } from '@shared/types'
import { mapSdkMessage } from './eventSchema'
import { createCodexDelegationServer } from '../delegation/codexTool'
import { memoryDb, memoryDbPath, memoryServerScriptPath } from '../memory/paths'
import { activeExtensions, extensionInstructions } from '../extensions/store'
import { installExtensionForAgent } from '../extensions/install'
import { buildSubagents } from './subagents'
import { staysInProject } from './commandScope'
import { isPlanFile, planModeBlock } from './planGuard'
import { currentPlan, noPlanReason } from './planText'
import { githubDanger, githubDenyReason } from './githubGuard'
import { CLAUDE_PLAN_LIMITS, parsePlanSteps, PLAN_INSTRUCTIONS } from '@shared/plan'
import { briefBlock } from '../memory/brief'
import { keyFactsBlock } from '../memory/store'
import { resolveClaudeExecutable } from '../cli/claudeBinary'
import { NOT_IN_STARWRIGHT, STARWRIGHT_CLAUDE_SETTINGS } from '../cli/claudeOptions'
import { projectMcpServers, projectSkills } from './projectMcp'
import { getSettings } from '../settings/store'
import { WEB_RULE } from '../memory/context'
import { agentSecretEnv, listSecrets } from '../secrets/vault'
import type { PreparedImage } from '../attachments/images'
import type { PreparedDocument } from '../attachments/documents'
import type { CodexThread, RequestContext } from '../delegation/codexTool'
import { claudeTrouble } from '../usage/claudeTrouble'
import { countsFromSdkResult, recordUsage } from '../usage/tokens'
import { LiveUsage, throttle } from './liveUsage'

/** Numbers each turn's live counts, across sessions (a reload mid-request starts a new session). */
let liveTurnSeq = 0

/** A compaction's outcome: conversation size (tokens) before and after. */
export interface CompactResult {
  before: number
  after: number
  trigger: 'manual' | 'auto'
  durationMs?: number
}

function memoryInstructions(autoMemory: boolean): string {
  const saving = autoMemory
    ? "2. Starwright saves lasting facts from each request automatically after you reply, so don't spend a step on it: call mcp__vibe_memory__remember only when the user asks you to remember something."
    : '2. Before your final reply, call mcp__vibe_memory__remember for each new lasting fact you learned or decided: what the project is, how to run/build/test/deploy it, decisions and why, the user\'s stated preferences, and non-obvious gotchas. One standalone sentence each, with a category; mark key: true only for facts needed on almost every request. Skip anything already remembered.'
  return MEMORY_INSTRUCTIONS_TEMPLATE.replace('{{SAVING}}', saving)
}

const MEMORY_INSTRUCTIONS_TEMPLATE = `# Project memory
You share a persistent memory with Codex through the mcp__vibe_memory tools. The key facts are listed below; more facts are stored than shown.
1. When the request touches something the key facts don't cover (a feature, file, bug, or past decision), call mcp__vibe_memory__recall with a short search first, e.g. "inventory" or "deploy".
{{SAVING}}
3. If a remembered fact turns out to be wrong or out of date, fix it with mcp__vibe_memory__update (or mcp__vibe_memory__forget), using its id. Don't save a new fact that contradicts an old one.
4. Never save secrets, credentials, or temporary task state. Use global: true only for preferences that apply to all the user's projects, and for tools installed on this computer (rule 9).
5. For trivial quick edits, don't save anything to memory.
6. To find where something lives in the code, call mcp__vibe_memory__where first (a map of the source files, each with a one-line summary) instead of searching files yourself. To look up what the user said earlier, use mcp__vibe_memory__history; to see what Codex did in earlier hand-offs, use mcp__vibe_memory__handoffs; to read a plan the user approved (a fact names it as "plan #3"), use mcp__vibe_memory__plans. Before researching how to do something this project hasn't done yet (a deploy or server setup, a login or payments, a library or tool you'd have to look up), call mcp__vibe_memory__other_projects with a few words: the user's other projects may have done it already, with commands that worked. Adapt what you find; their hosts, paths and names aren't this project's.
7. To deploy, use mcp__vibe_tools__run_deploy first (the project's saved Deploy). Before any other operational job (publish, release, restart a service, restore or migrate data, run the tests), or a deploy with no saved Deploy, find out how it was done before: the project brief and key facts below, mcp__vibe_memory__recall (try "deploy" or "procedure") and mcp__vibe_memory__history with kind "commands" (the commands actually run before, with whether they worked). Follow the method that worked. Don't write a new script or invent steps when one exists; if you find nothing, say so before working it out.
8. When the user wants something added to Starwright itself for this project (a dashboard or panel beside the chat, a button that runs a check, something that runs after each request or on a schedule), write a Starwright plugin: read mcp__vibe_memory__plugin_guide first, put it in .starwright/plugins/<name>, and run mcp__vibe_memory__plugin_check when it's written. You can't approve or run it: the user approves it in the 🧩 Plugins pane, so finish by saying what it does and what it asks for.
9. Tools on this computer: before installing a toolchain, CLI or SDK (PlatformIO, arduino-cli, Go, a compiler, a Python or npm package used as a command), check whether it's already installed. The global facts say what is on this computer and how to run it (mcp__vibe_memory__recall "installed tools"); a tool that isn't found by name may still be installed (pip --user, a tools folder), so look in its usual folder or try python -m <tool> before installing it again. When you install one, or find how to run one, save it with mcp__vibe_memory__remember, global: true, category setup: what it is, where it is and the command that runs it. Do this even when facts are saved automatically.`

const WEB_TOOL_NAMES = ['WebSearch', 'WebFetch']

/**
 * Claude's web tools are deferred (it has to load them with ToolSearch first), so without a word
 * about them it rarely thought to search. Nothing when the user switched web search off.
 */
function webInstructions(): string {
  return getSettings().webSearch ? `\n\n# The web\n${WEB_RULE} The tools are WebSearch and WebFetch (load them with ToolSearch if they aren't listed).` : ''
}

const APP_INSTRUCTIONS = `# Live preview
Starwright shows the user a live preview of their project next to this chat. It starts the preview with \`npm run dev\` (or \`npm start\`) when package.json has that script, otherwise it serves index.html from the project root. For web projects, keep one of those working so the user can see the result, and have dev servers print their local URL. Don't start long-running dev servers yourself; Starwright runs them.
Messages may start with bracketed notes from Starwright (for example, an element the user pointed at in the preview, or remembered facts and files that look relevant to the request). Use them as context; they're not something the user typed. Notes from a search are hints: check them against the code before relying on them.
Codex is automatically given the user's original request, the key facts and recent hand-offs when you hand it a task, so a task only needs to say what to do, which files are involved, and what done looks like.
Helpers: you can start sub-agents (the Agent tool) for self-contained jobs so this long conversation isn't re-read for them. Use explorer (cheap, read-only) to find where something is or survey several files, reviewer after a large or risky change (name the files and any rules that apply), and test-runner when test output would be long. They don't see this conversation, so put everything they need in the task. Don't use one for something a single file read would answer.
Starwright doesn't commit anything for the user, so the working tree usually holds uncommitted work from earlier requests (some done by Codex while you were unavailable). A whole-tree git diff or git status therefore shows much more than the current request changed. Judge what a request changed from hand-off results, which list their own files and diff, and don't try to untangle or revert earlier uncommitted work unless asked.
If the user wants a new tool for you and Codex ("add a tool that...", "make an MCP server for..."), build it as a small MCP server in the project, then call mcp__vibe_tools__install_extension so it's available everywhere. Don't edit .mcp.json for that: servers listed there are only seen by you in this project.
Schedules: when the user wants something to happen on a schedule or after each Deploy ("every morning…", "check the site every 15 minutes"), call mcp__vibe_tools__save_schedule (and list_schedules to see or change existing ones). Starwright runs those itself. Claude Code's own scheduling (the schedule and loop skills, CronCreate, RemoteTrigger, ScheduleWakeup) doesn't work inside Starwright: don't use it.
GitHub: Starwright uploads the project to its GitHub copy itself (from the project's GitHub button, after each request when that's on, or on a schedule) and brings in newer work from the user's other computer. Don't push, pull or merge with GitHub yourself unless the user asks. For a backup on a schedule, use save_schedule with the github_backup action.
Deploy: when the user asks to deploy or put it live (or a plan step deploys), call mcp__vibe_tools__run_deploy. Starwright runs the project's saved, checked Deploy steps with no AI and tells you how it went, which costs far less than deploying step by step yourself. If the project has none yet, offer to write one with save_deploy_recipe.`

/** What Claude hears when Plan mode turns a tool call away. */
function planDenyReason(blocked: string, refused: boolean): string {
  if (refused) {
    return `Plan mode is on, so Starwright didn't let this ${blocked}. The user chose to keep planning in this request: change nothing, and finish with the plan.`
  }
  return `Plan mode is on, so Starwright didn't let this ${blocked}. While planning, only look (read, search, read-only commands) and write the plan. If this was only to look or check, skip it or make it a step in the plan. If the user's message needs it done now, call mcp__vibe_tools__leave_plan_mode once, saying what you want to do and why: Starwright asks the user.`
}

/** Claude Code's own scheduling, which doesn't run inside VibeApp: VibeApp's schedules are the way. */
const OWN_SCHEDULING_TOOLS = new Set(['CronCreate', 'CronDelete', 'CronList', 'RemoteTrigger', 'ScheduleWakeup'])
function isOwnScheduling(toolName: string, input: unknown): boolean {
  if (OWN_SCHEDULING_TOOLS.has(toolName)) return true
  const skill = String((input as { skill?: string; command?: string })?.skill ?? (input as { command?: string })?.command ?? '')
  return toolName === 'Skill' && /^\/?(schedule|loop)\b/i.test(skill.trim())
}

function secretsInstructions(projectId: string): string {
  let names: string[] = []
  try {
    names = listSecrets(projectId).map((s) => s.name)
  } catch {
    // Vault unreadable; Claude just won't be told about any secrets.
  }
  return `

# Secrets
The user keeps API keys and other secrets in Starwright's Secrets panel (the 🔑 button in the chat header), not in project files. ${
    names.length
      ? `This project has: ${names.join(', ')}. Starwright sets them as environment variables when it runs the app preview and when you run commands (except ANTHROPIC_*/CLAUDE_* ones, which only the app gets).`
      : 'This project has none yet.'
  }
- Read secrets from the environment (process.env.NAME in Node; in Vite client code the name needs a VITE_ prefix and is read with import.meta.env.VITE_NAME). Never hard-code a secret value in a file, and never print, echo, or log one.
- Don't create .env files with real values. If the app needs a new secret, tell the user its name and ask them to add it in the Secrets panel; don't ask them to paste it into the chat.
- Anything in client-side (browser) code is visible to everyone who uses the app, so keys that must stay private belong in server-side code.`
}

/** A pushable async queue feeding query()'s streaming-input mode. */
class MessageQueue implements AsyncIterable<SDKUserMessage> {
  private pending: SDKUserMessage[] = []
  private waiter: ((msg: SDKUserMessage | null) => void) | undefined
  private closed = false

  push(content: SDKUserMessage['message']['content']): void {
    const message: SDKUserMessage = {
      type: 'user',
      message: { role: 'user', content },
      parent_tool_use_id: null
    }
    const waiter = this.waiter
    this.waiter = undefined
    if (waiter) {
      waiter(message)
    } else {
      this.pending.push(message)
    }
  }

  close(): void {
    this.closed = true
    const waiter = this.waiter
    this.waiter = undefined
    waiter?.(null)
  }

  async *[Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    while (!this.closed) {
      if (this.pending.length > 0) {
        yield this.pending.shift()!
        continue
      }
      const message = await new Promise<SDKUserMessage | null>((resolve) => {
        this.waiter = resolve
      })
      if (message) yield message
    }
  }
}

export class ClaudeSession extends EventEmitter {
  private queue: MessageQueue
  private queryHandle!: ReturnType<typeof query>
  private capturedSessionId: string | undefined
  private goNutz: boolean
  private disposed = false
  private dead = false
  private turnsInFlight = 0
  /** Set by stop() until the interrupted turn's result arrives. */
  private stopping = false
  /** Cancels running Codex hand-offs when the user presses Stop. */
  private delegationAbort = new AbortController()
  private reloadPending = false
  /** The PATH Claude Code was started with: its commands only find tools in these folders. */
  private queryPath = ''
  /** Whether the pending reload is for .mcp.json (shown in the chat) rather than secrets. */
  private reloadAnnounce = false
  private mcpWatcher: FSWatcher | undefined
  private reloadTimer: NodeJS.Timeout | undefined
  private activeModel: string | null = null
  /** The user's current request in their own words, passed along with Codex hand-offs. */
  private requestContext: RequestContext | undefined

  /** When the plan limit says Claude is usable again (epoch ms), from the last rate-limit event. */
  private limitResetsAt: number | undefined
  /** The limit has been reported for the current request. */
  private limitReported = false
  /** Plan mode is on for the next request. */
  private planning = false
  /** The file Claude last wrote its plan to (not a helper's own plan). */
  private planFile: string | undefined
  /** This turn's ExitPlanMode calls: the plan as sent, until canUseTool has shown it (or turned it away). */
  private plans = new Map<string, VibeEvent | 'handled'>()
  /** This request, the user chose "Keep planning": leave_plan_mode doesn't ask again. */
  private leavePlanRefused = false
  /** Set while a /compact turn runs; resolved when it ends. */
  private compaction: { resolve: (result: CompactResult | null) => void; result: CompactResult | null } | undefined
  /** Runs before Claude Code compacts on its own (near its limit), so what only the conversation knew is saved first. */
  beforeAutoCompact: (() => Promise<void>) | undefined
  /** Runs the project's saved Deploy for the run_deploy tool (set by the app). */
  deployRunner: (() => Promise<{ ok: boolean; text: string }>) | undefined

  /** The Codex session this request's hand-offs share (reset by each new request). */
  private codexThread: CodexThread | undefined
  /** Size of the conversation Claude last saw, in tokens (from its latest API call). */
  private lastContextTokens = 0
  /** Tokens while the current turn is still running (sent on 'live', not kept in the history). */
  private live = new LiveUsage()
  private liveTurn = ++liveTurnSeq
  private liveSend = throttle(() => this.emit('live', { kind: 'claude', turn: this.liveTurn, ...this.live.counts() } satisfies LiveUsageUpdate), 400)
  private sizeUnknown = false
  /** When Claude last finished a turn (epoch ms); 0 for a conversation resumed from disk, whose last turn may be long ago. */
  private lastActiveAt = 0
  /**
   * The long conversation, set aside while quick requests after a long gap run in a short fresh
   * session (see stepAside); picked up again by returnFromAside.
   */
  private parked: { sessionId: string; tokens: number; sizeUnknown: boolean } | undefined

  setRequestContext(context: RequestContext | undefined): void {
    this.requestContext = context
    this.codexThread = undefined
    this.leavePlanRefused = false
  }

  /**
   * Claude's leave_plan_mode: one prompt with what and why. Allowed, the rest of
   * the request is a Build (Go Nutz's rules again if it's on); refused, Claude
   * carries on planning and isn't asked about it again this request.
   */
  private async askToLeavePlan(what: string, why: string): Promise<string> {
    if (!this.planning) return "Plan mode isn't on: go ahead."
    if (this.leavePlanRefused) return 'The user already chose to keep planning in this request. Change nothing; finish with the plan.'
    const approved = await this.requestConfirmation('leave_plan_mode', { what, why }, `Claude wants to leave Plan mode and build: ${what}`, { what, why })
    if (!approved) {
      this.leavePlanRefused = true
      return 'The user chose to keep planning. Change nothing: finish exploring and write the plan, with what you wanted to do as steps in it.'
    }
    await this.setPlanning(false)
    this.emit('event', { type: 'plan_left', what } satisfies VibeEvent)
    return 'The user allowed it: Plan mode is off and the rest of this request is a normal Build. Go ahead with what you described.'
  }

  contextTokens(): number {
    return this.lastContextTokens
  }

  /** True for a resumed conversation that hasn't replied yet in this run (its size reads as 0 but may be large). */
  contextSizeUnknown(): boolean {
    return this.sizeUnknown
  }

  /**
   * Moves the conversation into a brand-new Claude session, so it stops
   * re-reading a very long history on every step. Only between requests;
   * the caller carries the earlier conversation over as a summary.
   */
  /**
   * Shrinks the conversation in place: Claude Code summarises it (following
   * `instructions`) and carries on in the same session. Only between
   * requests. Resolves with the sizes before and after, or null if it
   * couldn't run.
   */
  compact(instructions: string): Promise<CompactResult | null> {
    if (this.dead || this.disposed || this.turnsInFlight > 0 || this.compaction) return Promise.resolve(null)
    return new Promise((resolve) => {
      this.compaction = { resolve, result: null }
      this.turnsInFlight++
      this.emit('event', { type: 'compacting' } satisfies VibeEvent)
      this.queue.push(`/compact ${instructions}`)
    })
  }

  /** A turn ended: its last counts go out, and the next stream events count as a new turn. */
  private endLiveTurn(): void {
    if (this.live.counts().steps) this.liveSend.flush()
    else this.liveSend.cancel()
    this.live.reset()
    this.liveTurn = ++liveTurnSeq
  }

  private endCompaction(): void {
    const running = this.compaction
    this.compaction = undefined
    running?.resolve(running.result)
  }

  rotate(summary?: string): boolean {
    if (this.dead || this.disposed || this.turnsInFlight > 0) return false
    const before = this.lastContextTokens
    const old = this.queue
    this.parked = undefined
    this.capturedSessionId = undefined
    this.lastContextTokens = 0
    this.sizeUnknown = false
    this.queue = this.startQuery(undefined, this.goNutz)
    old.close()
    this.emit('event', { type: 'session_rotated', contextTokens: before, summary } satisfies VibeEvent)
    return true
  }

  /** How long since Claude last finished a turn (very long for a conversation resumed from disk). */
  idleMs(): number {
    return Date.now() - this.lastActiveAt
  }

  /** A quick request is running in a short fresh session, with the long conversation set aside. */
  isAside(): boolean {
    return !!this.parked
  }

  /**
   * Sets the long conversation aside and starts a short fresh one, for a quick request after a long
   * gap: the prompt cache has expired by then, so resuming would re-read the whole conversation at
   * full price for one small job (63k tokens for "how many VMs are on mini-srv?" on Lazarus). Only
   * between requests; false if it can't (a request running, or nothing to set aside).
   */
  stepAside(): boolean {
    if (this.dead || this.disposed || this.turnsInFlight > 0 || this.parked || !this.capturedSessionId) return false
    this.parked = { sessionId: this.capturedSessionId, tokens: this.lastContextTokens, sizeUnknown: this.sizeUnknown }
    const old = this.queue
    this.capturedSessionId = undefined
    this.lastContextTokens = 0
    this.sizeUnknown = false
    this.queue = this.startQuery(undefined, this.goNutz)
    old.close()
    return true
  }

  /** Picks the long conversation up again, leaving the short one behind. Only between requests. */
  returnFromAside(): boolean {
    if (!this.parked || this.dead || this.disposed || this.turnsInFlight > 0) return false
    const { sessionId, tokens, sizeUnknown } = this.parked
    this.parked = undefined
    const old = this.queue
    this.capturedSessionId = sessionId
    this.lastContextTokens = tokens
    this.sizeUnknown = sizeUnknown
    this.queue = this.startQuery(sessionId, this.goNutz)
    old.close()
    return true
  }

  constructor(
    private readonly projectId: string,
    private readonly projectPath: string,
    resumeSessionId?: string,
    initialGoNutz = false
  ) {
    super()
    this.goNutz = initialGoNutz
    this.capturedSessionId = resumeSessionId
    if (!resumeSessionId) this.lastActiveAt = Date.now()
    // A resumed conversation's size isn't known until its first reply.
    this.sizeUnknown = !!resumeSessionId
    this.queue = this.startQuery(resumeSessionId, initialGoNutz)
    this.watchMcpConfig()
  }

  /** (Re)creates the query() session and starts consuming its message stream. */
  private startQuery(resumeSessionId: string | undefined, goNutz: boolean): MessageQueue {
    this.queryPath = process.env.PATH ?? ''
    const memoryPaths = {
      scriptPath: memoryServerScriptPath(),
      dbPath: memoryDbPath(),
      projectId: this.projectId,
      projectPath: this.projectPath
    }
    // Key facts go straight into the instructions (cached by Claude Code
    // across turns) instead of costing a recall on every request. Opening
    // the database here also moves any old JSON memory in before the memory
    // server (a separate process) first reads it. A broken database costs
    // memory, not the chat.
    let keyFacts = '(Memory is unavailable right now.)'
    try {
      keyFacts = keyFactsBlock(memoryDb(), this.projectId)
    } catch (err) {
      console.warn('Reading key facts failed:', (err as Error).message)
    }
    const briefText = briefBlock(this.projectId)

    const codexServer = createCodexDelegationServer(
      this.projectPath,
      (note) => {
        const event: VibeEvent = { type: 'delegation_progress', toolUseId: '', note }
        this.emit('event', event)
      },
      () => this.goNutz,
      memoryPaths,
      () => this.delegationAbort.signal,
      () => this.requestContext,
      { get: () => this.codexThread, set: (thread) => (this.codexThread = thread) },
      (activity) => {
        const event: VibeEvent = { type: 'delegation_activity', activity }
        this.emit('event', event)
      },
      (step, status) => {
        const event: VibeEvent = { type: 'plan_progress', step, status }
        this.emit('event', event)
      },
      async (req) => {
        const result = await installExtensionForAgent(req, this.projectPath, ({ reason, input }) =>
          this.requestConfirmation('install_extension', input, reason)
        )
        if (result.ok) refreshExtensionsForAllSessions()
        return result
      },
      () => this.deployRunner?.() ?? Promise.resolve({ ok: false, text: 'Deploy is not available here.' }),
      (what, why) => this.askToLeavePlan(what, why),
      (agent, command) => this.askAboutCommand(agent, command),
      (tokens) => this.emit('live', { kind: 'handoff', ...tokens } satisfies LiveUsageUpdate),
      (left) => {
        const event: VibeEvent = { type: 'handoff_left', id: randomUUID(), ...left }
        this.emit('event', event)
      }
    )

    const memoryServer = {
      type: 'stdio' as const,
      // process.execPath is the Electron binary here, not plain Node -- it
      // needs ELECTRON_RUN_AS_NODE set on the child or it tries to boot a
      // full Electron app instead of running the script (see Phase 0 notes
      // on this exact failure mode).
      command: process.execPath,
      args: [memoryPaths.scriptPath, memoryPaths.dbPath, memoryPaths.projectId, 'claude', memoryPaths.projectPath],
      // Merged over the inherited environment by the CLI; passing all of
      // process.env here would serialize it onto the command line.
      env: { ELECTRON_RUN_AS_NODE: '1' },
      // MCP tools are otherwise deferred behind tool search, and Claude
      // skipped the memory instructions when it had to go looking first.
      alwaysLoad: true
    }

    // canUseTool is NOT called for a Bash command that stays inside the
    // session's allowed directories -- it only fires when Claude Code's own
    // path-boundary check flags a command as reaching outside them. A
    // destructive-command gate needs PreToolUse instead, which fires for
    // every tool use regardless of path. Confirmed experimentally: unlike
    // canUseTool, a PreToolUse hook is NOT skipped by permissionMode:
    // 'bypassPermissions', so the hook itself has to check goNutz and no-op
    // when Go Nutz mode is on.
    const destructiveCommandGate: HookCallback = async (input) => {
      if (input.hook_event_name !== 'PreToolUse') return { continue: true }
      const toolInput = input as PreToolUseHookInput

      if (isOwnScheduling(toolInput.tool_name, toolInput.tool_input)) {
        return {
          continue: true,
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason:
              "Claude Code's own scheduling doesn't run inside Starwright. Use mcp__vibe_tools__save_schedule instead: Starwright runs it (the user checks the draft and turns it on)."
          }
        }
      }

      // Whatever the mode (Go Nutz too): the user's GitHub account isn't Claude's to wreck.
      if (SHELL_TOOLS.has(toolInput.tool_name)) {
        const danger = githubDanger(String((toolInput.tool_input as { command?: string })?.command ?? ''))
        if (danger) {
          return {
            continue: true,
            hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: githubDenyReason(danger) }
          }
        }
      }

      // Where the plan is, for showing it as it is once written (see planText).
      if ((toolInput.tool_name === 'Write' || toolInput.tool_name === 'Edit') && !toolInput.agent_id) {
        const file = (toolInput.tool_input as { file_path?: string })?.file_path
        if (file && isPlanFile(file)) this.planFile = file
      }

      // Plan mode: only looking, whatever the mode (Go Nutz too). Claude Code's own plan
      // mode lets commands through, and VibeApp's tools are approved just below.
      if (this.planning) {
        const blocked = planModeBlock(toolInput.tool_name, toolInput.tool_input)
        if (blocked) {
          return {
            continue: true,
            hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: planDenyReason(blocked, this.leavePlanRefused) }
          }
        }
      }

      // External (non-SDK) MCP servers need an explicit permission grant
      // even under acceptEdits/allowDangerouslySkipPermissions -- confirmed
      // experimentally that a plain `{ continue: true }` from a PreToolUse
      // hook does NOT count as approval for them, unlike the in-process
      // vibe_tools server. Auto-allow every MCP tool call (our own
      // vibe_memory/vibe_tools as well as anything a project's .mcp.json
      // declares, including one Claude installs on its own mid-session) --
      // matches this app's "just do it" default for everything else rather
      // than singling out MCP calls for extra confirmation.
      if (toolInput.tool_name.startsWith('mcp__')) {
        return {
          continue: true,
          hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' }
        }
      }

      if (this.goNutz || !isLikelyDestructive(toolInput.tool_name, toolInput.tool_input)) {
        return { continue: true }
      }
      const approved = await this.requestConfirmation(
        toolInput.tool_name,
        toolInput.tool_input,
        `Claude wants to run a potentially destructive command via ${toolInput.tool_name}.`
      )
      // Approved: this exact command may run. Only "continue" left Claude Code's own permission
      // check (canUseTool) to ask about the same command a second time.
      if (approved) return { continue: true, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } }
      return {
        continue: true,
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: "The user clicked Deny for this in Starwright's Allow/Deny prompt. It was their choice, not a setting: don't retry it, and if it's really needed, explain why in plain words and let them decide."
        }
      }
    }

    // Tools the user installed once for every project (Extensions screen).
    const extensions = activeExtensions()
    const extensionServers = Object.fromEntries(
      extensions.map((e) => [e.server, { type: 'stdio' as const, command: e.command, args: e.args, env: e.env }])
    )

    const beforeCompact: HookCallback = async (input) => {
      if (input.hook_event_name === 'PreCompact' && (input as PreCompactHookInput).trigger === 'auto') {
        try {
          await this.beforeAutoCompact?.()
        } catch (err) {
          console.warn('Saving memory before compaction failed:', (err as Error).message)
        }
      }
      return { continue: true }
    }

    // Replaces the inherited environment, so start from process.env.
    // Helper agents must finish inside the request: left to run in the
    // background they report back after VibeApp has already called the
    // turn done (and reviewed a half-finished change).
    const claudeEnv: Record<string, string | undefined> = { ...process.env, ...agentSecretEnv(this.projectId), CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' }
    const skills = projectSkills(this.projectPath)

    const queue = new MessageQueue()
    this.activeModel = getSettings().claudeModel
    this.queryHandle = query({
      prompt: queue,
      options: {
        cwd: this.projectPath,
        pathToClaudeCodeExecutable: resolveClaudeExecutable(),
        // The reply as it's written: only used to count tokens live (the chat still shows whole messages).
        includePartialMessages: true,
        model: this.activeModel ?? undefined,
        env: claudeEnv,
        agents: buildSubagents(this.projectPath),
        permissionMode: this.planning ? 'plan' : goNutz ? 'bypassPermissions' : 'acceptEdits',
        // Always set so setPermissionMode('bypassPermissions') can be used
        // later to enter Go Nutz mode without recreating the session -- this
        // flag only takes effect once that mode is actually switched to.
        allowDangerouslySkipPermissions: true,
        resume: resumeSessionId,
        planModeInstructions: `${PLAN_INSTRUCTIONS}\n${CLAUDE_PLAN_LIMITS}`,
        systemPrompt: {
          type: 'preset',
          preset: 'claude_code',
          append: `${memoryInstructions(getSettings().autoMemory)}\n\n## Key facts\n${keyFacts}${briefText ? `\n\n## Project brief (what a newcomer needs to know)\n${briefText}` : ''}\n\n${APP_INSTRUCTIONS}${secretsInstructions(this.projectId)}${extensionInstructions(extensions) ? `

${extensionInstructions(extensions)}` : ''}${webInstructions()}`
        },
        // Tools that don't work in Starwright aren't offered, nor the web ones when the user switched
        // web search off (Settings).
        disallowedTools: [...NOT_IN_STARWRIGHT, ...(getSettings().webSearch ? [] : WEB_TOOL_NAMES), ...(skills.length ? [] : ['Skill'])],
        // Only the project's own skills (.claude/skills), not those of the user's Claude Code and account.
        skills,
        // Only the servers given here: the project's own .mcp.json, the user's Starwright extensions and
        // Starwright's. Not the MCP servers or claude.ai connectors of the user's own Claude Code (on
        // this computer: Starwright on other computers), which a build request has no reason to reach.
        strictMcpConfig: true,
        settings: { ...STARWRIGHT_CLAUDE_SETTINGS, disableClaudeAiConnectors: true },
        mcpServers: { ...projectMcpServers(this.projectPath, claudeEnv), ...extensionServers, vibe_tools: codexServer, vibe_memory: memoryServer },
        // Only called when Claude Code itself wants to ask (sensitive files
        // like .mcp.json, paths outside the project). With no handler those
        // requests were silently denied.
        canUseTool: async (toolName, input, options) => {
          // Plan mode: the plan is now on the user's screen as a card to approve, change or cancel
          // (see eventSchema). Letting the tool through would start building without that approval.
          if (toolName === 'ExitPlanMode') {
            const plan = currentPlan(this.planFile, input.plan)
            this.plans.set(options.toolUseID, 'handled')
            if (!plan) return { behavior: 'deny', message: noPlanReason(this.planFile) }
            this.emit('event', { type: 'plan_proposed', toolUseId: options.toolUseID, plan, steps: parsePlanSteps(plan) } satisfies VibeEvent)
            return {
              behavior: 'deny',
              message:
                "Starwright is showing this plan to the user to approve, change or cancel. End your turn now with one short line (for example \"Here's the plan.\") and do nothing else until they reply."
            }
          }
          // Claude asking the user something comes through here too. The
          // answers go back to it inside the tool's input.
          if (toolName === 'AskUserQuestion') {
            const answers = await this.requestAnswers(input)
            return answers
              ? { behavior: 'allow', updatedInput: { ...input, answers } }
              : {
                  behavior: 'deny',
                  message: "The user skipped these questions. Continue with your best judgment, or ask in plain text if you're blocked."
                }
          }
          // MCP tools were let through (or, in Plan mode, turned away) by the PreToolUse gate above.
          // In Plan mode Claude Code asks here all the same, which put a raw "Claude wants to use
          // mcp__..." prompt in front of Starwright's own leave-Plan-mode one.
          if (toolName.startsWith('mcp__')) return { behavior: 'allow', updatedInput: input }
          // Go Nutz: no prompts. Claude Code normally doesn't ask then (bypassPermissions), but
          // in plan mode, or on the way out of it into an approved plan's build, it still asked
          // for PowerShell commands it couldn't place, and Starwright passed that on as a prompt.
          // (Writing while planning is still stopped earlier, by the plan guard.)
          if (this.goNutz) return { behavior: 'allow', updatedInput: input }
          // On Windows, Claude Code asks before every PowerShell command, so outside Go Nutz
          // mode even running the tests raised a prompt. Ordinary commands that stay in the
          // project go ahead; risky ones (caught earlier by the PreToolUse gate) and anything
          // reaching outside the project still ask.
          const command = (input as { command?: string }).command ?? ''
          if (
            SHELL_TOOLS.has(toolName) &&
            !isLikelyDestructive(toolName, input) &&
            staysInProject(command, this.projectPath)
          ) {
            return { behavior: 'allow', updatedInput: input }
          }
          const filePath = (input as { file_path?: string }).file_path ?? ''
          if (/(^|[\\/])\.mcp\.json$/.test(filePath)) {
            // Lets Claude install MCP servers; watchMcpConfig reloads them.
            return { behavior: 'allow', updatedInput: input }
          }
          const approved = await this.requestConfirmation(
            toolName,
            input,
            options.title ?? `Claude wants to use ${toolName}.`
          )
          return approved
            ? { behavior: 'allow', updatedInput: input }
            : { behavior: 'deny', message: "The user clicked Deny for this in Starwright's Allow/Deny prompt. It was their choice, not a setting: don't retry it, and if it's really needed, explain why in plain words and let them decide." }
        },
        hooks: {
          PreToolUse: [{ hooks: [destructiveCommandGate] }],
          // VibeApp's own compactions save first; this covers Claude Code compacting by itself.
          PreCompact: [{ hooks: [beforeCompact], timeout: 120 }]
        }
      }
    })

    this.consume()
    return queue
  }

  /**
   * Watches the project's .mcp.json for changes and hot-reloads the session
   * on edit. The project's .mcp.json is read at session start (projectMcpServers;
   * the SDK did that itself before strictMcpConfig), but a change written
   * after the session has already started is NOT picked up live -- Claude
   * still can't see a newly-added server until a new query() call is made.
   * Recreating query() with resume: <the session's own id> picks up the new
   * .mcp.json while preserving Claude's conversation context (confirmed:
   * a fact told before the reload was still remembered after).
   */
  private watchMcpConfig(): void {
    // Watch the project directory rather than .mcp.json directly: fs.watch
    // on a path that doesn't exist yet throws immediately, but the common
    // case here is Claude CREATING .mcp.json mid-conversation (installing
    // an MCP server), not editing a pre-existing one -- confirmed
    // experimentally that watching the directory and filtering by filename
    // catches a create (reported as a 'rename' event, normal fs.watch
    // behavior) as well as edits.
    try {
      this.mcpWatcher = watch(this.projectPath, { persistent: false }, (_eventType, filename) => {
        if (filename !== '.mcp.json') return
        // Debounce: editors/writers often emit multiple change events per save.
        if (this.reloadTimer) clearTimeout(this.reloadTimer)
        this.reloadTimer = setTimeout(() => this.requestReload(), 500)
      })
    } catch {
      // The project directory itself doesn't exist (shouldn't normally
      // happen -- ensureRepo() runs before a session starts) or watching
      // isn't supported on this platform/filesystem; hot-reload is simply
      // unavailable in that case, not a fatal error.
    }
  }

  // Claude usually edits .mcp.json in the middle of a turn. Reloading then
  // would abandon that turn (its result is ignored once superseded) and leave
  // the UI waiting forever, so wait until no turn is running.
  private requestReload(announce = true): void {
    if (announce) this.reloadAnnounce = true
    if (this.turnsInFlight > 0) {
      this.reloadPending = true
      return
    }
    this.reload()
  }

  private reload(): void {
    if (this.disposed || this.dead) return
    const announce = this.reloadAnnounce
    this.reloadPending = false
    this.reloadAnnounce = false
    const oldQueue = this.queue
    this.queue = this.startQuery(this.capturedSessionId, this.goNutz)
    oldQueue.close()
    if (announce) {
      const event: VibeEvent = { type: 'task_progress', note: 'mcp_config_reloaded' }
      this.emit('event', event)
    }
  }

  /** Extensions changed: restart Claude Code (keeping the conversation) so it loads the new tool list. */
  refreshExtensions(): void {
    this.requestReload(false)
  }

  /** Secrets changed: restart Claude Code (keeping the conversation) so it gets the new environment. */
  refreshSecrets(): void {
    this.requestReload(false)
  }

  isDead(): boolean {
    return this.dead
  }

  /** The conversation to resume if this session has to be started again: the long one, even while it's set aside. */
  getCapturedSessionId(): string | undefined {
    return this.parked?.sessionId ?? this.capturedSessionId
  }

  isGoNutzMode(): boolean {
    return this.goNutz
  }

  async setModel(model: string | null): Promise<void> {
    if (this.dead || this.disposed) return
    await this.queryHandle.setModel(model ?? undefined)
    this.activeModel = model
  }

  /** Switches model for the next message only if it differs; null = the user's chosen model. */
  async useModel(model: string | null): Promise<void> {
    const target = model ?? getSettings().claudeModel
    if (target !== this.activeModel) await this.setModel(target)
  }

  async setGoNutzMode(enabled: boolean): Promise<void> {
    this.goNutz = enabled
    // A helper's Allow/Deny prompt already showing is answered Allow: Go Nutz means no prompts.
    if (enabled) {
      for (const [id, waiter] of [...this.confirmationWaiters]) {
        if (waiter.request.toolName !== 'helper_command') continue
        this.confirmationWaiters.delete(id)
        this.emit('confirmation_closed', id)
        waiter.resolve(true)
      }
    }
    if (!this.planning) await this.queryHandle.setPermissionMode(enabled ? 'bypassPermissions' : 'acceptEdits')
  }

  /** Plan mode: Claude may only look around and propose a plan. Off again for building (or Go Nutz). */
  async setPlanning(on: boolean): Promise<void> {
    if (this.dead || this.disposed || on === this.planning) return
    this.planning = on
    await this.queryHandle.setPermissionMode(on ? 'plan' : this.goNutz ? 'bypassPermissions' : 'acceptEdits')
  }

  private async consume(): Promise<void> {
    const queryHandle = this.queryHandle
    let failure: string | undefined
    try {
      for await (const message of queryHandle) {
        if (queryHandle !== this.queryHandle) return // superseded by a reload
        if (message.type === 'result') this.lastActiveAt = Date.now()
        if ('session_id' in message && message.session_id && message.session_id !== this.capturedSessionId) {
          this.capturedSessionId = message.session_id
          this.emit('session_id', message.session_id)
        }
        // The reply being written: tokens so far, a few times a second. Nothing else uses these.
        if (message.type === 'stream_event') {
          const m = message as { event: Parameters<LiveUsage['onStream']>[0]; parent_tool_use_id: string | null }
          if (!this.compaction && this.live.onStream(m.event, m.parent_tool_use_id)) this.liveSend.call()
          continue
        }
        if (message.type === 'result') this.endLiveTurn()
        // Plan limit reached: report it as itself (not as a crash or a normal
        // reply) so VibeApp can hand the request to Codex.
        if (message.type === 'rate_limit_event') {
          const info = (message as { rate_limit_info?: { status?: string; resetsAt?: number } }).rate_limit_info
          if (info?.resetsAt) this.limitResetsAt = info.resetsAt * 1000
        }
        // Its service being down is reported the same way. The result after it has no status when nothing answered.
        const trouble = claudeTrouble(message) ?? (this.limitReported && message.type === 'result' && message.is_error ? 'limit' : null)
        if (trouble) {
          if (!this.limitReported) {
            this.limitReported = true
            const raw = message as { type: string; result?: string; message?: { content?: { text?: string }[] } }
            const text =
              raw.type === 'result'
                ? String(raw.result ?? '')
                : (raw.message?.content ?? []).map((b) => b.text ?? '').join('')
            this.emit('event', {
              type: 'claude_limit',
              resetsAt: trouble === 'limit' ? (this.limitResetsAt ?? null) : null,
              message: text.trim() || (trouble === 'limit' ? "Claude's usage limit was reached." : "Claude's service isn't answering."),
              why: trouble
            } satisfies VibeEvent)
          }
          if (message.type === 'result') {
            this.turnsInFlight = Math.max(0, this.turnsInFlight - 1)
            this.stopping = false
            if (this.compaction) this.endCompaction()
            else this.emit('event', { type: 'turn_complete' } satisfies VibeEvent)
          }
          continue
        }
        // The conversation was compacted (asked for, or by Claude Code itself near its limit).
        if (message.type === 'system' && (message as { subtype?: string }).subtype === 'compact_boundary') {
          const meta = (message as unknown as SDKCompactBoundaryMessage).compact_metadata
          const result: CompactResult = {
            before: meta.pre_tokens,
            after: meta.post_tokens ?? 0,
            trigger: meta.trigger,
            durationMs: meta.duration_ms
          }
          if (meta.post_tokens) this.lastContextTokens = meta.post_tokens
          if (this.compaction) this.compaction.result = result
          // The SDK reports no usage for it; log an estimate (one read of the old context, one summary written).
          recordUsage(this.projectId, 'compact', 'claude', {
            fresh: 0,
            cached: meta.pre_tokens,
            output: meta.post_tokens ?? 0,
            steps: 1
          })
          this.emit('event', { type: 'session_compacted', ...result } satisfies VibeEvent)
          // Key facts and the project brief are part of Claude's instructions, which are set when a
          // session starts; restart it (keeping the compacted conversation) so what the save pass
          // just wrote is in front of Claude. Waits for the current turn to finish.
          this.requestReload(false)
          continue
        }
        // The end of a /compact turn: not a reply, so no usage line and no turn_complete.
        if (message.type === 'result' && this.compaction) {
          this.turnsInFlight = Math.max(0, this.turnsInFlight - 1)
          // Stop pressed during it: that's handled now, so the next reply isn't mistaken for a stopped one.
          this.stopping = false
          this.endCompaction()
          if (this.reloadPending && this.turnsInFlight === 0) this.reload()
          continue
        }
        // Helper agents' calls have their own small contexts; only the main conversation's count.
        if (message.type === 'assistant' && !(message as { parent_tool_use_id?: string | null }).parent_tool_use_id) {
          // Each API call reports how much it read: that's the conversation's size now.
          const u = (
            message.message as {
              usage?: { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number }
            }
          ).usage
          if (u) {
            this.lastContextTokens =
              (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0)
            this.sizeUnknown = false
          }
        }
        if (message.type === 'result') {
          this.turnsInFlight = Math.max(0, this.turnsInFlight - 1)
          const counts = countsFromSdkResult(message as Parameters<typeof countsFromSdkResult>[0])
          recordUsage(this.projectId, 'request', 'claude', counts)
          this.emit('event', {
            type: 'usage',
            steps: counts.steps,
            fresh: counts.fresh,
            cached: counts.cached,
            output: counts.output,
            model: counts.model
          } satisfies VibeEvent)
        }
        if (message.type === 'result' && this.stopping) {
          this.stopping = false
          this.emit('event', { type: 'stopped' } satisfies VibeEvent)
          this.emit('event', { type: 'turn_complete' } satisfies VibeEvent)
        } else {
          for (const event of mapSdkMessage(message)) {
            // Shown by canUseTool, once the plan file is written: the text here can be blank or outdated.
            if (event.type === 'plan_proposed') {
              if (!this.plans.has(event.toolUseId)) this.plans.set(event.toolUseId, event)
              continue
            }
            // Claude Code answered without asking (canUseTool never ran): show the plan as it was sent.
            if (event.type === 'tool_result') {
              const sent = this.plans.get(event.toolUseId)
              if (sent && sent !== 'handled' && sent.type === 'plan_proposed' && sent.plan) this.emit('event', sent)
              this.plans.delete(event.toolUseId)
            }
            this.emit('event', event)
          }
        }
        if (message.type === 'result') this.plans.clear()
        if (message.type === 'result' && this.reloadPending && this.turnsInFlight === 0) {
          this.reload()
        }
      }
    } catch (err) {
      failure = (err as Error).message
      // The SDK throws after a limit error result; that was already reported.
      if (this.limitReported) failure = undefined
    }
    if (queryHandle !== this.queryHandle || this.disposed) return
    // The Claude process is gone (crash, launch failure, auth error). Mark
    // the session dead so the next message starts a fresh one, and end the
    // current turn so the UI doesn't wait forever.
    this.dead = true
    this.queue.close()
    this.endCompaction()
    if (this.turnsInFlight > 0 || failure) {
      this.turnsInFlight = 0
      if (failure) this.emit('event', { type: 'error', message: failure } satisfies VibeEvent)
      this.emit('event', { type: 'turn_complete' } satisfies VibeEvent)
    }
  }

  private confirmationWaiters = new Map<
    string,
    { resolve: (approved: boolean, answers?: QuestionAnswers) => void; request: ConfirmationRequest }
  >()

  private requestConfirmation(toolName: string, input: unknown, reason: string, leavePlan?: ConfirmationRequest['leavePlan']): Promise<boolean> {
    return new Promise((resolve) => {
      const request: ConfirmationRequest = { id: randomUUID(), toolName, input, reason, ...(leavePlan ? { leavePlan } : {}) }
      this.confirmationWaiters.set(request.id, { resolve: (approved) => resolve(approved), request })
      this.emit('confirmation_request', request)
    })
  }

  /**
   * A helper's command that may reach outside the project: the same Allow/Deny prompt as
   * Claude's. Unanswered after a few minutes, it's refused and the prompt goes away, so a
   * hand-off nobody is watching doesn't wait forever.
   */
  askAboutCommand(agent: string, command: string): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false)
    // Go Nutz: no prompts, for the helpers as for Claude. Checked now, not when the helper
    // started: a Cline that keeps running holds the rules it began with, so turning Go Nutz on
    // mid-hand-off (or a project switched to it later) still showed Allow/Deny.
    if (this.goNutz) return Promise.resolve(true)
    const shown = command.length > 300 ? `${command.slice(0, 300)}…` : command
    return new Promise((resolve) => {
      const request: ConfirmationRequest = {
        id: randomUUID(),
        toolName: 'helper_command',
        input: { agent, command },
        reason: `${agent} wants to run a command that may reach outside the project: ${shown}`
      }
      const timer = setTimeout(() => {
        if (!this.confirmationWaiters.delete(request.id)) return
        this.emit('confirmation_closed', request.id)
        resolve(false)
      }, HELPER_ASK_MS)
      this.confirmationWaiters.set(request.id, {
        resolve: (approved) => {
          clearTimeout(timer)
          resolve(approved)
        },
        request
      })
      this.emit('confirmation_request', request)
    })
  }

  /** Shows Claude's questions to the user; resolves with their answers, or null if they skipped. */
  private requestAnswers(input: unknown): Promise<QuestionAnswers | null> {
    const questions = ((input as { questions?: UserQuestion[] })?.questions ?? []).filter(
      (q) => q && typeof q.question === 'string'
    )
    return new Promise((resolve) => {
      const request: ConfirmationRequest = {
        id: randomUUID(),
        toolName: 'AskUserQuestion',
        input,
        reason: 'Claude has a question for you.',
        questions
      }
      this.confirmationWaiters.set(request.id, {
        resolve: (approved, answers) => resolve(approved && answers ? answers : null),
        request
      })
      this.emit('confirmation_request', request)
    })
  }

  /** Confirmations still waiting on the user, so a remounted chat can show them again. */
  pendingConfirmations(): ConfirmationRequest[] {
    return [...this.confirmationWaiters.values()].map((w) => w.request)
  }

  resolveConfirmation(id: string, approved: boolean, answers?: QuestionAnswers): void {
    const waiter = this.confirmationWaiters.get(id)
    if (waiter) {
      waiter.resolve(approved, answers)
      this.confirmationWaiters.delete(id)
    }
  }

  /** Sends a message; images and scanned PDFs (Claude content blocks) go ahead of the text. */
  send(text: string, images: (PreparedImage['block'] | NonNullable<PreparedDocument['block']>)[] = []): void {
    // A tool was installed (a folder added to PATH) since Claude Code started: start it again,
    // keeping the conversation, so its commands find the tool by name.
    if (this.turnsInFlight === 0 && (process.env.PATH ?? '') !== this.queryPath) this.reload()
    this.limitReported = false
    this.turnsInFlight++
    this.queue.push(images.length ? [...images, { type: 'text', text }] : text)
  }

  isBusy(): boolean {
    return this.turnsInFlight > 0
  }

  /**
   * The user's Stop button. Interrupting ends the turn with an
   * error_during_execution result (confirmed experimentally), which consume()
   * reports as "stopped" rather than an error; the session stays usable.
   */
  async stop(): Promise<void> {
    if (this.dead || this.disposed || this.turnsInFlight === 0) return
    this.stopping = true
    // Codex runs inside a tool call; interrupting Claude doesn't end it.
    this.delegationAbort.abort()
    this.delegationAbort = new AbortController()
    // Unanswered prompts would otherwise hold the turn open.
    for (const { resolve } of this.confirmationWaiters.values()) resolve(false)
    this.confirmationWaiters.clear()
    await this.queryHandle.interrupt()
  }

  dispose(): void {
    this.disposed = true
    if (this.reloadTimer) clearTimeout(this.reloadTimer)
    this.liveSend.cancel()
    this.mcpWatcher?.close()
    for (const { resolve } of this.confirmationWaiters.values()) resolve(false)
    this.confirmationWaiters.clear()
    this.queue.close()
  }
}

/** How long a helper's command waits for Allow/Deny before it's refused. */
const HELPER_ASK_MS = 5 * 60_000

const DESTRUCTIVE_PATTERNS = [
  // rm -r on its own deletes a folder too (PowerShell's rm -r as well); -f only skips the questions.
  /\brm\s+(-[a-z]*r[a-z]*|--recursive)\b/i,
  /\bgit\s+push\s+.*(--force|-f\b)/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\s+-[a-z]*f/i,
  /\bdrop\s+(table|database)\b/i,
  /\bformat(-volume)?\b.*[a-z]:/i,
  // PowerShell / cmd equivalents -- Claude uses a PowerShell tool on Windows.
  // PowerShell takes any start of a parameter's name: -r, -rec and -Recurse are the same.
  /\b(remove-item|rm|ri|del|erase|rd|rmdir)\b.*\s(-r(e(c(u(r(se?)?)?)?)?)?\b|\/s\b)/i
]

const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])

export function isLikelyDestructive(toolName: string, input: unknown): boolean {
  if (!SHELL_TOOLS.has(toolName)) return false
  const command = (input as { command?: string })?.command ?? ''
  return DESTRUCTIVE_PATTERNS.some((pattern) => pattern.test(command))
}

const sessions = new Map<string, ClaudeSession>()

export function getOrCreateSession(
  projectId: string,
  projectPath: string,
  resumeSessionId?: string,
  initialGoNutz = false
): ClaudeSession {
  const existing = sessions.get(projectId)
  if (existing && !existing.isDead()) return existing
  if (existing) {
    resumeSessionId = existing.getCapturedSessionId() ?? resumeSessionId
    initialGoNutz = existing.isGoNutzMode()
    existing.dispose()
  }
  const session = new ClaudeSession(projectId, projectPath, resumeSessionId, initialGoNutz)
  sessions.set(projectId, session)
  return session
}

/** Applies a model change to every open chat; new chats read it from settings. */
export async function setModelForAllSessions(model: string | null): Promise<void> {
  await Promise.all([...sessions.values()].map((s) => s.setModel(model).catch(() => undefined)))
}

export function refreshExtensionsForAllSessions(): void {
  for (const s of sessions.values()) s.refreshExtensions()
}

export function getSession(projectId: string): ClaudeSession | undefined {
  return sessions.get(projectId)
}

export function disposeSession(projectId: string): void {
  sessions.get(projectId)?.dispose()
  sessions.delete(projectId)
}
