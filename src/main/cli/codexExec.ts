import { execFile, execFileSync, spawn, type ChildProcess } from 'child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { randomUUID } from 'crypto'
import { promisify } from 'util'
import type { DelegationActivity } from '@shared/types'
import { activeExtensions, extensionInstructions } from '../extensions/store'
import { describeActivity, progressNote } from './codexActivity'
import { codexHookArgs } from '../guard/codexHookSetup'
import { toolHeld, toolInstalling } from '../updates/toolGate'

const execFileAsync = promisify(execFile)

const CODEX_MEMORY_INSTRUCTIONS = `You have a persistent memory shared with Claude through the vibe_memory MCP tools. The project's key facts are below; for anything else, search with recall (a short query like "sprites" or "tests"). Use where to find which file holds something (a map of every file with a one-line summary) before searching the code yourself, history to look up what the user said earlier, handoffs to see what earlier hand-offs did, plans to read a plan the user approved (a fact names it as "plan #3"), and other_projects before researching something this project hasn't done yet: the user's other projects may have done it already (adapt it; their hosts, paths and names aren't this project's). Before installing a tool for the computer (PlatformIO, arduino-cli, Go, a compiler, a CLI), check whether it's already installed: recall "installed tools", its usual folder, python -m <tool>; a tool not found by name may still be there. When you install one or find how to run one, save it with remember, global: true, category setup: what it is, where, and the command that runs it. {{SAVING}} If a remembered fact is wrong or outdated, fix it with update or forget instead of saving a contradicting one. Don't save secrets or temporary task state. Before an operational job (deploy, release, restart, restore, a test run), look for how it was done before (the project brief, key facts, recall "deploy" or "procedure", history) and follow that method rather than writing a new script or inventing steps. To add something to Starwright itself for this project (a dashboard panel, a button, a command that runs after requests or on a schedule), write a Starwright plugin: read plugin_guide first and run plugin_check when it's written; the user approves it in Starwright.`

const SAVE_MANUALLY = 'Before finishing, use remember to save anything worth keeping across sessions (how to run/build/test, decisions, gotchas), one standalone sentence per fact with a category.'
const SAVE_AUTOMATICALLY = "Starwright saves lasting facts from each request automatically, so don't call remember unless you were asked to remember something."

export interface CodexLaunch {
  file: string
  prefixArgs: string[]
  env?: NodeJS.ProcessEnv
}

const WINDOWS_TARGET = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc'
const WINDOWS_PACKAGE = process.arch === 'arm64' ? 'codex-win32-arm64' : 'codex-win32-x64'

/**
 * The native codex.exe inside an npm install, found the same way the
 * package's own bin/codex.js launcher finds it.
 */
function nativeCodexExe(packageRoot: string): string | undefined {
  const vendorRoots = [
    join(packageRoot, 'node_modules', '@openai', WINDOWS_PACKAGE, 'vendor'),
    join(packageRoot, '..', WINDOWS_PACKAGE, 'vendor'), // hoisted
    join(packageRoot, 'vendor')
  ]
  return vendorRoots.map((root) => join(root, WINDOWS_TARGET, 'bin', 'codex.exe')).find((p) => existsSync(p))
}

let cachedLaunch: CodexLaunch | undefined

/**
 * Finds a way to start Codex without going through cmd.exe. On Windows an npm
 * install is a codex.cmd shim, and spawning that means cmd.exe parses the
 * whole command line: quotes and & in arguments can split it into extra
 * commands, and it caps the line at ~8K characters.
 *
 * Best is the native codex.exe itself. The shim's bin/codex.js launcher
 * starts it without hiding its window, so from a windowless app every run
 * flashed a console window on screen. codex.js via this app's own Node
 * runtime (ELECTRON_RUN_AS_NODE) is the fallback.
 */
/**
 * Codex's web search for a run: live (true), off (false), or Codex's own default (undefined).
 * Searching happens on OpenAI's side, so the read-only sandbox doesn't stop it (checked on 0.158).
 */
export function codexWebSearchArgs(webSearch: boolean | undefined): string[] {
  return webSearch === undefined ? [] : ['-c', `web_search="${webSearch ? 'live' : 'disabled'}"`]
}

export async function resolveCodexLaunch(): Promise<CodexLaunch> {
  if (toolInstalling('codex')) throw new Error('Codex is being updated. Try again in a minute.')
  if (process.platform !== 'win32') return { file: 'codex', prefixArgs: [] }
  if (cachedLaunch && existsSync(cachedLaunch.prefixArgs[0] ?? cachedLaunch.file)) return cachedLaunch
  try {
    const { stdout } = await execFileAsync('where', ['codex'], { timeout: 5_000, windowsHide: true })
    const matches = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    // The first one on the PATH, as a terminal would run it (where lists them in PATH order):
    // not any codex.exe further along, which could be another copy than the one updated or tried.
    const first = matches.find((m) => /\.(exe|cmd)$/i.test(m))
    if (first?.toLowerCase().endsWith('.exe')) return (cachedLaunch = { file: first, prefixArgs: [] })
    const shim = first
    if (shim) {
      const packageRoot = join(dirname(shim), 'node_modules', '@openai', 'codex')
      const native = nativeCodexExe(packageRoot)
      if (native) {
        return (cachedLaunch = {
          file: native,
          prefixArgs: [],
          // What codex.js sets: lets Codex give the right update instructions.
          env: { ...process.env, CODEX_MANAGED_PACKAGE_ROOT: packageRoot, CODEX_MANAGED_BY_NPM: '1' }
        })
      }
      const codexJs = join(packageRoot, 'bin', 'codex.js')
      if (existsSync(codexJs)) {
        return (cachedLaunch = {
          file: process.execPath,
          prefixArgs: [codexJs],
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
        })
      }
    }
  } catch {
    // fall through to the cmd.exe route
  }
  // Last resort. The prompt goes over stdin, so only app-controlled paths
  // pass through cmd.exe here.
  return { file: 'cmd.exe', prefixArgs: ['/d', '/s', '/c', 'codex'] }
}

// Every Codex (and tool-check) process VibeApp has running, so quitting can
// stop them: otherwise a hand-off or review in progress kept running, and
// changing files, after VibeApp closed.
const running = new Set<ChildProcess>()
/** Which of them are Codex, so an update can wait until none is running. */
const runningTool = new Map<ChildProcess, 'codex'>()

/** Keeps track of a child process until it exits, so stopAllChildren can end it. */
export function trackChild<T extends ChildProcess>(child: T, tool?: 'codex'): T {
  running.add(child)
  if (tool) runningTool.set(child, tool)
  const gone = (): void => {
    running.delete(child)
    runningTool.delete(child)
  }
  child.once('exit', gone)
  child.once('error', gone)
  return child
}

/** How many Codex processes Starwright has running now. */
export function toolProcessCount(tool: 'codex'): number {
  let n = 0
  for (const [child, t] of runningTool) if (t === tool && child.exitCode === null && child.signalCode === null) n++
  return n
}

/**
 * Ends every tracked process and everything it started. Synchronous on
 * Windows: the app exits before an async taskkill would get to run.
 */
export function stopAllChildren(): void {
  for (const child of running) {
    if (!child.pid || child.exitCode !== null) continue
    if (process.platform === 'win32') {
      try {
        execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 10_000 })
      } catch {
        // already gone
      }
    } else {
      child.kill()
    }
  }
  running.clear()
}

export function killTree(child: ChildProcess): void {
  if (process.platform === 'win32' && child.pid) {
    // child.kill() only ends the direct child; Codex's own subprocesses
    // (and codex.exe under the node launcher) would keep running.
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
  } else {
    child.kill()
  }
}

export interface CodexExecArgs {
  prompt: string
  /** Extra environment variables for the run: the project's secrets, as Claude has them. */
  env?: Record<string, string>
  /** Who the task is from, as the prompt words it (default: "Task from Claude"). */
  taskLabel?: string
  cwd?: string
  timeoutMs?: number
  /** Starwright's own check of a Codex it just updated: runs while other work is held back. */
  updateCheck?: boolean
  /** Go Nutz mode: no sandbox, no approval prompts. EXTREMELY DANGEROUS -- see codex exec --help. */
  unsandboxed?: boolean
  /** Codex model override; omitted means Codex's own configured default. */
  model?: string
  /** How hard Codex thinks (low, medium, high, ...); omitted means Codex's own configured default. */
  effort?: string
  /** Look but don't touch: read-only sandbox (overrides the other sandbox options). */
  readOnly?: boolean
  /** With readOnly: these memory tools only (e.g. the to-do list), for answering a question. */
  readOnlyMemory?: { scriptPath: string; dbPath: string; projectId: string; projectPath: string; tools: string[] }
  /** Don't keep a Codex session file for this run. */
  ephemeral?: boolean
  /** Codex's web search: live (true) or off (false); omitted leaves Codex's own default. */
  webSearch?: boolean
  /** Image files to attach to the prompt (the user's pasted screenshots). */
  images?: string[]
  /** Continue an earlier Codex session (its thread id) instead of starting cold. */
  resumeThreadId?: string
  /** JSON Schema the final message must follow (it's then a JSON string). */
  outputSchema?: object
  /** Aborting kills the Codex process and rejects. */
  signal?: AbortSignal
  /** Codex leads: the server its run_subtask is on (handOffServer.ts). */
  team?: { url: string; key: string }
  /** Gets a switch for the time limit: off while other agents work for it, which isn't its own time. */
  onClock?: (clock: { pause: () => void; resume: () => void }) => void
  /** Codex's thread id, as soon as it starts (its session file has the tokens as it goes). */
  onThread?: (threadId: string) => void
  /** The shared memory MCP server's script and database, if memory access should be wired in. */
  memory?: {
    scriptPath: string
    dbPath: string
    /** App-generated id (safe to embed in a TOML string). */
    projectId: string
    /** The project's key facts, given to Codex up front. */
    keyFacts?: string
    /** The project brief (what a newcomer needs to know), if one has been written. */
    brief?: string
    /** The project folder, so the memory tool can tell when a file summary is out of date. */
    projectPath: string
    /** Relevant memories, recent hand-offs and the user's own words, ahead of the task. */
    context?: string
    /** VibeApp saves facts after each request, so Codex needn't. */
    autoMemory?: boolean
  }
}

export interface CodexExecResult {
  finalMessage: string
  exitCode: number
  events: CodexJsonEvent[]
  /** This run's thread id, for resuming it later. */
  threadId?: string
}

export interface CodexJsonEvent {
  type: string
  [key: string]: unknown
}

export type CodexProgressListener = (note: string) => void
export type CodexActivityListener = (activity: DelegationActivity) => void

/**
 * Runs `codex exec` non-interactively for one delegated subtask and returns
 * its final message. Uses --output-last-message to a temp file for a clean
 * final string, since the JSONL stream's last "agent_message" item is not
 * reliably the true final output (other item types can follow it).
 */
export async function runCodexExec(
  args: CodexExecArgs,
  onProgress?: CodexProgressListener,
  onActivity?: CodexActivityListener
): Promise<CodexExecResult> {
  const held = args.updateCheck ? undefined : toolHeld('codex')
  if (held) throw new Error(held)
  const tempDir = mkdtempSync(join(tmpdir(), 'vibeapp-codex-'))
  const outputPath = join(tempDir, `${randomUUID()}.txt`)

  // --sandbox and --approve-for-me are mutually exclusive CLI flags
  // (confirmed: codex exec rejects the combination outright). MCP tool
  // calls require approval even under workspace-write, so when memory
  // access is wired in we need --approve-for-me instead of an explicit
  // --sandbox -- confirmed experimentally that --approve-for-me alone
  // still enforces an equivalent workspace-only write boundary (a write
  // outside the project folder was denied), regardless of this machine's
  // own ~/.codex/config.toml sandbox default, so it's a safe substitute.
  // Tools the user installed in the Extensions screen (not for read-only reviews).
  const extensions = args.memory && !args.readOnly ? activeExtensions() : []
  const extensionNote = extensionInstructions(extensions)
  const instructions =
    CODEX_MEMORY_INSTRUCTIONS.replace('{{SAVING}}', args.memory?.autoMemory ? SAVE_AUTOMATICALLY : SAVE_MANUALLY) +
    (extensionNote ? `

${extensionNote}` : '')
  const prompt = args.resumeThreadId
    ? `Follow-up ${args.taskLabel ? "request from the user" : 'task from Claude'}, in the same overall request (you already have the context from earlier in this session; what you changed since then is in the project files):
${args.prompt}`
    : args.memory
    ? [
        instructions,
        `Key facts:\n${args.memory.keyFacts ?? '(none yet)'}`,
        args.memory.brief ? `Project brief:\n${args.memory.brief}` : undefined,
        args.memory.context,
        args.memory.context ? `${args.taskLabel ?? 'Task from Claude'}:\n${args.prompt}` : args.prompt
      ]
        .filter(Boolean)
        .join('\n\n')
    : args.prompt

  // Starwright's safety check before each of Codex's commands and edits: its own data folders are refused.
  const hookArgs = await codexHookArgs()
  const cliArgs = [
    'exec',
    ...hookArgs,
    ...(args.resumeThreadId ? [] : ['-']), // read the prompt from stdin; see resolveCodexLaunch
    '--json',
    ...(args.readOnly
      ? ['--sandbox', 'read-only']
      : args.unsandboxed
        ? ['--dangerously-bypass-approvals-and-sandbox']
        : args.memory
          ? []
          : ['--sandbox', 'workspace-write']),
    '--skip-git-repo-check',
    '-o',
    outputPath
  ]
  if (args.cwd) {
    cliArgs.push('-C', args.cwd)
  }
  if (args.model) {
    cliArgs.push('-m', args.model)
  }
  // A plain word only: it goes into a TOML override.
  if (args.effort && /^[a-z]+$/.test(args.effort)) {
    cliArgs.push('-c', `model_reasoning_effort="${args.effort}"`)
  }
  if (args.ephemeral) {
    cliArgs.push('--ephemeral')
  }
  cliArgs.push(...codexWebSearchArgs(args.webSearch))
  for (const image of args.images ?? []) {
    // --image=<file> takes exactly one value, so it can't swallow the prompt placeholder.
    cliArgs.push(`--image=${image}`)
  }
  if (args.outputSchema) {
    const schemaPath = join(tempDir, 'schema.json')
    writeFileSync(schemaPath, JSON.stringify(args.outputSchema), 'utf-8')
    cliArgs.push('--output-schema', schemaPath)
  }
  const extensionEnv: Record<string, string> = {}
  if (args.memory && !args.unsandboxed && !args.readOnly) {
    cliArgs.push('--approve-for-me')
  }
  if (args.memory && !args.readOnly) {
    // TOML parsing of -c overrides needs forward slashes even on Windows --
    // a backslash-escaped Windows path in the value breaks the parser
    // (confirmed experimentally).
    const toForwardSlash = (p: string): string => p.replace(/\\/g, '/')
    cliArgs.push(
      '-c',
      `mcp_servers.vibe_memory.command="${toForwardSlash(process.execPath)}"`,
      '-c',
      `mcp_servers.vibe_memory.args=["${toForwardSlash(args.memory.scriptPath)}","${toForwardSlash(
        args.memory.dbPath
      )}","${args.memory.projectId}","codex","${toForwardSlash(args.memory.projectPath)}"]`,
      '-c',
      'mcp_servers.vibe_memory.env={"ELECTRON_RUN_AS_NODE"="1"}'
    )
    for (const ext of extensions) {
      // Keys are passed through the environment (env_vars), not the command line.
      cliArgs.push(
        '-c',
        `mcp_servers.${ext.server}.command=${JSON.stringify(toForwardSlash(ext.command))}`,
        '-c',
        `mcp_servers.${ext.server}.args=${JSON.stringify(ext.args)}`
      )
      const names = Object.keys(ext.env)
      if (names.length) cliArgs.push('-c', `mcp_servers.${ext.server}.env_vars=${JSON.stringify(names)}`)
      Object.assign(extensionEnv, ext.env)
    }
    // Codex starts working without waiting for tool servers, so one that
    // takes a couple of seconds to start (any npx one, e.g. Playwright) was
    // simply missing and Codex improvised instead. Wait for them, up to a
    // limit (verified: it only waits as long as the servers take).
    if (extensions.length) cliArgs.push('-c', 'mcp_optional_startup_grace_ms=20000')
  } else if (args.readOnly && args.readOnlyMemory) {
    // A question answered read-only (Ask mode) may still use some memory tools,
    // such as the user's to-do list. Under the read-only sandbox Codex refuses
    // tool calls that need approval, so approve just these tools; the sandbox
    // keeps blocking file changes (both verified against codex-cli 0.158).
    const m = args.readOnlyMemory
    const toForwardSlash = (p: string): string => p.replace(/\\/g, '/')
    cliArgs.push(
      '-c',
      `mcp_servers.vibe_memory.command="${toForwardSlash(process.execPath)}"`,
      '-c',
      `mcp_servers.vibe_memory.args=["${toForwardSlash(m.scriptPath)}","${toForwardSlash(m.dbPath)}","${m.projectId}","codex","${toForwardSlash(m.projectPath)}"]`,
      '-c',
      'mcp_servers.vibe_memory.env={"ELECTRON_RUN_AS_NODE"="1"}',
      '-c',
      `mcp_servers.vibe_memory.enabled_tools=${JSON.stringify(m.tools.filter((t) => /^[a-z_]+$/.test(t)))}`,
      '-c',
      'mcp_servers.vibe_memory.default_tools_approval_mode="approve"'
    )
  }

  if (args.team) {
    // The key goes through the environment, not the command line. A hand-off may take as long as it's
    // allowed to (two agents, with a second go each), so Codex's own limit on a tool call is out of the way.
    extensionEnv.STARWRIGHT_TEAM_KEY = args.team.key
    cliArgs.push(
      '-c',
      `mcp_servers.starwright_team.url="${args.team.url}"`,
      '-c',
      'mcp_servers.starwright_team.bearer_token_env_var="STARWRIGHT_TEAM_KEY"',
      '-c',
      'mcp_servers.starwright_team.tool_timeout_sec=14400',
      '-c',
      'mcp_servers.starwright_team.default_tools_approval_mode="approve"'
    )
    if (!extensions.length) cliArgs.push('-c', 'mcp_optional_startup_grace_ms=20000')
  }

  // Resuming: the shared flags go before the subcommand (verified against the CLI).
  if (args.resumeThreadId) cliArgs.push('resume', args.resumeThreadId, '-')

  const launch = await resolveCodexLaunch()

  const events: CodexJsonEvent[] = []

  const exitCode = await new Promise<number>((resolve, reject) => {
    const child = trackChild(
      spawn(launch.file, [...launch.prefixArgs, ...cliArgs], {
        windowsHide: true,
        env: { ...(launch.env ?? process.env), ...(args.env ?? {}), ...extensionEnv }
      }),
      'codex'
    )
    let stdoutBuffer = ''
    let stderrOutput = ''

    let timeout: NodeJS.Timeout | undefined
    let left = args.timeoutMs ?? 0
    let since = 0
    const startClock = (): void => {
      if (!args.timeoutMs || timeout || child.exitCode !== null) return
      since = Date.now()
      timeout = setTimeout(() => {
        killTree(child)
        reject(new Error(`Codex subtask timed out after ${args.timeoutMs}ms`))
      }, left)
    }
    startClock()
    args.onClock?.({
      pause: () => {
        if (!timeout) return
        clearTimeout(timeout)
        timeout = undefined
        left = Math.max(1000, left - (Date.now() - since))
      },
      resume: startClock
    })

    const onAbort = (): void => {
      if (timeout) clearTimeout(timeout)
      killTree(child)
      reject(new Error('Codex run was cancelled'))
    }
    if (args.signal?.aborted) onAbort()
    args.signal?.addEventListener('abort', onAbort, { once: true })
    child.on('exit', () => args.signal?.removeEventListener('abort', onAbort))

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuffer += chunk.toString('utf-8')
      const lines = stdoutBuffer.split('\n')
      stdoutBuffer = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        try {
          const event = JSON.parse(line) as CodexJsonEvent
          events.push(event)
          if (event.type === 'thread.started' && typeof event.thread_id === 'string') args.onThread?.(event.thread_id)
          const activity = describeActivity(event)
          if (activity) {
            onActivity?.(activity)
            const note = progressNote(activity)
            if (note) onProgress?.(note)
          }
        } catch {
          // Non-JSON line (e.g. "Reading additional input from stdin..."); ignore.
        }
      }
    })

    child.stderr.on('data', (chunk: Buffer) => {
      stderrOutput += chunk.toString('utf-8')
    })

    child.on('error', (err) => {
      if (timeout) clearTimeout(timeout)
      reject(err)
    })

    child.on('exit', (code) => {
      if (timeout) clearTimeout(timeout)
      if (code === null) {
        reject(new Error(`Codex process exited without a code. stderr: ${stderrOutput.slice(0, 500)}`))
        return
      }
      resolve(code)
    })

    child.stdin.end(prompt)
  })

  let finalMessage = ''
  try {
    finalMessage = readFileSync(outputPath, 'utf-8').trim()
  } catch {
    // No output file written (e.g. the process crashed before finishing).
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }

  if (!finalMessage) {
    const lastAgentMessage = [...events]
      .reverse()
      .find((e) => e.type === 'item.completed' && isAgentMessageItem(e))
    finalMessage = isAgentMessageItem(lastAgentMessage) ? lastAgentMessage.item.text : ''
  }

  const threadId = events.find((e) => e.type === 'thread.started')?.thread_id
  return { finalMessage, exitCode, events, threadId: typeof threadId === 'string' ? threadId : undefined }
}

/**
 * Why a Codex run failed, in plain words, from its own error events (for
 * example its plan being used up), or undefined if it didn't report one.
 */
export function codexFailure(result: Pick<CodexExecResult, 'events'>): string | undefined {
  const failed = [...result.events].reverse().find((e) => e.type === 'turn.failed' || e.type === 'error')
  if (!failed) return undefined
  const raw = failed.type === 'turn.failed' ? (failed.error as { message?: string } | undefined)?.message : failed.message
  const message = typeof raw === 'string' ? raw.trim() : ''
  if (/usage limit|hit your limit/i.test(message)) {
    return `Codex's plan limit has been reached (it said: "${message.slice(0, 160)}"). It works again once the limit resets; the Codex meter at the top shows when.`
  }
  if (/\b429\b|too many requests|rate limit/i.test(message)) {
    // Not necessarily the plan limit: OpenAI also turns requests away for a while when too many arrive at once.
    return `OpenAI's servers turned Codex away just now ("${message.slice(0, 160)}"): too many requests in a short time, or the plan limit. Try again in a few minutes; if the Codex meter at the top is nearly full, it's the plan limit.`
  }
  return message ? `Codex stopped with an error: ${message.slice(0, 400)}` : undefined
}

/** A failed run in which Codex did nothing at all: its service can't be reached (its wording varies), or it was refused. */
export function codexNeverStarted(result: Pick<CodexExecResult, 'events' | 'finalMessage' | 'exitCode'>): boolean {
  if (result.exitCode === 0 || result.finalMessage) return false
  return !result.events.some((e) => {
    const item = (e as { item?: { type?: string } }).item
    return !!item && item.type !== 'error'
  })
}

/** A Codex run's report: its final message, or why it had none. */
export function codexReport(result: Pick<CodexExecResult, 'events' | 'finalMessage'>): string {
  return result.finalMessage || codexFailure(result) || '(Codex finished with no final message.)'
}

interface AgentMessageEvent extends CodexJsonEvent {
  item: { type: 'agent_message'; text: string }
}

function isAgentMessageItem(event: CodexJsonEvent | undefined): event is AgentMessageEvent {
  return (
    !!event &&
    typeof event.item === 'object' &&
    event.item !== null &&
    (event.item as { type?: string }).type === 'agent_message'
  )
}
