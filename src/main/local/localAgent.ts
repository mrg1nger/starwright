import { spawn } from 'child_process'
import { randomUUID } from 'crypto'
import { app } from 'electron'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'path'
import { OUTSIDE_PROJECT, commandDanger } from '../guard/commandPolicy'
import { killTree, trackChild } from '../cli/codexExec'
import { bashPath } from '../deploy/deploy'
import { countsFromChatUsage, ensureModelLoaded, holdModel, localBase, lmStudioStatus, pickModel, serverName, type ModelReady } from '../cli/lmStudio'
import { localServerModel, localServerOf, modelLabel } from '@shared/localServer'
import { apiBase, apiProviderOf, dollars, reportedCost, stepCost, type ApiPrices } from '@shared/apiProviders'
import { runsElsewhere } from './commandJob'
import { addSpend, apiHeaders, apiModelInfo, apiStatus } from '../api/apiService'
import { apiKey } from '../api/apiKey'
import { getSettings } from '../settings/store'
import { maskText } from '../secrets/maskSecrets'
import type { TokenCounts } from '../usage/tokens'
import { TASK_KINDS } from '@shared/team'
import type { AppSettings, DelegationActivity, LiveTokens, TaskDifficulty, TaskKind } from '@shared/types'
import { fileTimeOf, listProcesses, startedBy, stopProcesses, type RecordedProcess } from '../preview/leftovers'
import { StreamStopped, progressText, stepSummary, streamChat, type StreamedReply, type ToolCall } from './chatStream'
import { startExtensionBridge, type BridgeTool, type ExtensionBridge } from './extensionBridge'
import type { ActiveExtension } from '../extensions/store'
import { CODE_FILE, projectTestScript, projectTestsNow, syntaxProblem, verifyChanges } from '../review/checks'
import { nearestText, placesOf } from './editHelp'
import { looksLeftOver } from '../delegation/leftovers'

// VibeApp's own coding agent, on the local model (LM Studio or llama.cpp) or, as the API helper, on
// a model at an AI service the user gave a key for (via: 'api'). The model can only ask
// for one of the tools below; VibeApp carries each request out itself, after
// Starwright's checks (inside the project, nothing destructive,
// no pushing). Nothing else is reachable, except the tools of extensions the user
// gave it in the Extensions screen (off for each one unless switched on; never a
// browser), which Starwright starts and passes calls to (extensionBridge).
//
// Codex on LM Studio was tried first (2026-11-14): Codex puts system messages
// mid-conversation, which Qwen's chat template refuses, so every request failed.

export interface LocalAgentRun {
  task: string
  /** Whose model does the work: the local model (the default), or the API service's (Settings → Models). */
  via?: 'local' | 'api'
  /** A team agent: its name in messages, and the settings as it sees them (its own service, model, server and limits). */
  name?: string
  settings?: AppSettings
  /** The project folder: every path and command stays inside it. */
  cwd: string
  /** Go Nutz: commands may reach outside the project (pushing and account changes still can't). */
  goNutz?: boolean
  /** Leading a whole request (Claude is off): told it works for the user, not Claude. */
  lead?: boolean
  /** Leading: what it's told, once its work passes the checks, to go back over the request before it's done. */
  requestCheck?: string
  /** Leading: hands a piece of the request to another agent (the run_subtask tool), and what it's told about when to. */
  handOff?: { note: string; run: (args: SubtaskArgs) => Promise<{ text: string; ok: boolean; files?: string[]; /** Not started: Starwright asked who it's for. */ asked?: boolean }> }
  /** What the whole request has cost so far, hand-offs included: held to the limit for one task together. */
  spend?: { usd: number }
  /** Who gave it the task (Claude when not said). */
  from?: string
  /** Only looking (an Ask or a plan): list, read, search and recall; no edits, commands or extensions, and its reply is the answer. */
  readOnly?: boolean
  signal?: AbortSignal
  timeoutMs?: number
  /** A hand-off: the time limit grows when the model writes slower than the limits were set for (limitForSpeed). */
  scaleToSpeed?: boolean
  /** Searches Starwright's memory (this project and the global facts): offered as the recall tool when given. Read-only. */
  recall?: (query: string) => Promise<string>
  /** Reads the documents the user attached (the documents tool), when the project has any. */
  documents?: (query: { id?: number; part?: number; search?: string }) => string
  /** The task is commands rather than edits (isCommandJob): running many without changing the project is the work, not a loop. */
  commandJob?: boolean
  /** Most model turns before it's stopped. */
  maxSteps?: number
  /** Let the model think before each step. Off by default: on the eval (2026-11-14) it scored the same at about half the speed. */
  thinking?: boolean
  /** How many times its work is sent back when Starwright's checks on it fail (MAX_FIX_ROUNDS otherwise; 0 accepts its report as it is). */
  fixRounds?: number
  /** Let the model think while it fixes what the checks found. Off by default: on the real-size tasks (2026-12-13) both passed 20 of 20, and it was slower. */
  thinkWhenFixing?: boolean
  /** false: no help at each edit (the closest text when one doesn't apply, a syntax check after it), to measure what it's worth. */
  editHelp?: boolean
  model?: string
  onActivity?: (activity: DelegationActivity) => void
  /** Tokens so far: estimated while a step runs, exact once it ends. */
  onTokens?: (tokens: LiveTokens) => void
  /** Extra environment variables for its commands: the project's secrets, as Claude has them. */
  env?: Record<string, string>
  /** TEMP, TMP and TMPDIR for its commands: a private folder (see helperTemp). Not secrets: never masked. */
  temp?: Record<string, string>
  /** Asks the user about a command that only failed the folder check (Allow/Deny), as for Claude. None: refused. */
  ask?: (command: string) => Promise<boolean>
  /** The user's extensions given to the local model (Extensions screen): their tools are offered next to its own. */
  extensions?: ActiveExtension[]
  /** Set by runModel: the running extensions, stopped when the run ends. */
  bridge?: ExtensionBridge
  /** Set by runLocalAgent: when the run started and must end, and what its commands left running in the background. */
  startedAt?: number
  deadline?: number
  leftBehind?: RecordedProcess[]
  /** Reading the context for longer than this, with it more than half full, twice in a row, hands the task over (for tests; SLOW_STEP_MS otherwise). */
  slowStepMs?: number
  /** No output for this long part-way through a reply ends the run (for tests; STALL_MS otherwise). */
  stallMs?: number
  /** A step running longer than this gets a live line in the hand-off (for tests; PROGRESS_AFTER_MS otherwise). */
  progressAfterMs?: number
  /** Lets LM Studio's model be unloaded again once the run is over. */
  releaseModel?: () => void
  /** Set by runLocalAgent: what memory was already searched for after a failed command (once each). */
  recalledFor?: Set<string>
  /** Set by runLocalAgent: each file it edited, and whether that one could be read before (one that couldn't isn't its mistake). */
  readBefore?: Map<string, boolean>
}

/** A piece of work a leading agent hands to another one, as Claude's run_subtask takes it. */
export interface SubtaskArgs {
  prompt: string
  kind: TaskKind
  difficulty: TaskDifficulty
  agent?: 'claude' | 'codex' | 'api' | 'local'
  member?: string
  files?: string[]
}

export interface LocalAgentResult {
  ok: boolean
  /** On an API service: what it cost, in US dollars (0 when the service gives no prices). */
  costUsd?: number
  /** The model's final report. */
  text: string
  error?: string
  model?: string
  steps: number
  usage: TokenCounts
  /** What VibeApp refused, in plain words. */
  blocked: string[]
  /** How many times its work was sent back because the checks failed. */
  fixRounds?: number
}

const SYSTEM = `You are a coding agent working for Claude inside Starwright, on the user's project in the current folder. You can only act through the tools. Work like this:
1. Look before you change: find the right files (list_files, search) and read the parts you need.
2. Make the change with edit_file (exact text from the file, enough lines to be unique) or write_file for new files.
3. Check it the way the task says (run the tests it names with run_command). If something fails, fix it and check again.
4. When done, reply WITHOUT calling a tool: a short report of what you changed, file by file, and how the checks went.
Rules: paths are relative to the project folder. Stay inside the project. Don't start servers or watchers that keep running (commands time out). Some commands are refused by Starwright (deleting folders, pushing, anything outside the project): if a result says "BLOCKED by Starwright", don't try another way, say in your report what was needed. Keep going until the task is done or you are truly stuck; then say what's left.`

/** Leading (Claude is off): the request comes from the user, and the report goes to them. */
const LEAD_START = `You are a coding agent inside Starwright, doing the user's request yourself on their project in the current folder: Claude is switched off, so nobody checks your work before the user sees it. You can only act through the tools. Work like this:`

/** Answering a question or making a plan: it can look but not change anything. */
const READ_ONLY_SYSTEM = `You are a coding agent inside Starwright, looking at the user's project in the current folder to answer them. You can only look: list_files, read_file and search (and recall, if offered). You can't change files or run commands. Find what you need, then reply WITHOUT calling a tool, with exactly what the user asked for (an answer, or a plan in the form asked). Paths are relative to the project folder. Don't guess about code you haven't read; say what you looked at.`

/** The tools that can only look. */
const LOOK_TOOLS = new Set(['list_files', 'read_file', 'search', 'recall', 'documents'])

function systemFor(run: LocalAgentRun): string {
  if (run.readOnly) return run.recall ? READ_ONLY_SYSTEM + RECALL_NOTE : READ_ONLY_SYSTEM
  const base = run.lead ? SYSTEM.replace(/^[^\n]*\n/, () => `${LEAD_START}\n`) : run.from ? SYSTEM.replace('working for Claude', () => `working for ${run.from}`) : SYSTEM
  return [base, run.recall ? RECALL_NOTE : '', run.handOff ? `\n${run.handOff.note}` : ''].join('')
}

/**
 * Added when memory is there to search. On Lazarus (3 weeks to 2026-12-17) the local model made no
 * memory look-ups in 40 hand-offs while Codex made 721 in 81: the tool was offered but never named in
 * how to work, and a small model doesn't reach for a tool it isn't told about.
 */
const RECALL_NOTE = `
Memory: Starwright remembers how things are done in this project and on this computer. Before working out how to run, build or test something, where a tool is installed, or why something keeps failing, use recall with a few words ("run tests", "build firmware", "platformio") and follow what it says.`

/**
 * What a failed command was trying to do, as a few words to search memory for: the program and its
 * first word that isn't an option ("npm test", "pio run", "qb64pe"), past any `cd … &&` and VAR=value.
 */
export function commandSubject(command: string): string | null {
  const main = command.split(/&&|\|\||;|\n/).map((part) => part.trim()).filter((part) => part && !/^cd\s/.test(part))[0]
  if (!main) return null
  const words = main.split(/\s+/).filter((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w))
  const program = words[0]?.replace(/^.*[\\/]/, '').replace(/\.(exe|cmd|bat|sh)$/i, '').replace(/^["']|["']$/g, '')
  if (!program) return null
  const next = words.slice(1).find((w) => /^[a-z][\w:-]*$/i.test(w))
  return next && !/^(-|\.)/.test(next) && next.length <= 24 ? `${program} ${next}` : program
}

/**
 * After a command fails: what memory holds about it, once per subject per run, or '' when it holds
 * nothing. Counted as looked up by the local model (localRecall notes it), since it was put in front of it.
 */
async function recallAfterFailure(command: string, run: LocalAgentRun): Promise<string> {
  const subject = commandSubject(command)
  if (!run.recall || !subject || run.recalledFor?.has(subject)) return ''
  run.recalledFor?.add(subject)
  const found = await run.recall(subject).catch(() => '')
  if (!found.startsWith('Remembered about')) return ''
  return `\n\nStarwright's memory, looked up because this failed:\n${clip(found, 2000)}`
}

const TOOLS = [
  {
    name: 'list_files',
    description: 'List files and folders under a folder of the project (dependency and build folders are skipped).',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'Folder, relative to the project. Default: the project folder.' } } }
  },
  {
    name: 'read_file',
    description: 'Read a text file. Long files come back in parts: pass start_line to read further.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' }, start_line: { type: 'integer', description: 'First line to read (1-based). Default 1.' } },
      required: ['path']
    }
  },
  {
    name: 'search',
    description: 'Search the project\'s text files for a word or phrase (case-insensitive). Returns file:line: text for each match.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string' }, path: { type: 'string', description: 'Only under this folder.' } },
      required: ['query']
    }
  },
  {
    name: 'edit_file',
    description: 'Replace text in a file. old_text must be copied exactly from the file and appear once (include surrounding lines to make it unique), unless replace_all is true.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' }, replace_all: { type: 'boolean' } },
      required: ['path', 'old_text', 'new_text']
    }
  },
  {
    name: 'write_file',
    description: 'Create a file, or replace a whole file, with this content. Folders are created as needed.',
    parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] }
  },
  {
    name: 'run_command',
    description: 'Run a shell command (bash) in the project folder and get its output, e.g. npm test or node script.js. Times out after 2 minutes unless timeout_seconds says otherwise (at most 10 minutes).',
    parameters: {
      type: 'object',
      properties: { command: { type: 'string' }, timeout_seconds: { type: 'integer' } },
      required: ['command']
    }
  }
].map((f) => ({ type: 'function' as const, function: f }))

/**
 * Offered when Starwright's memory is there to search (a hand-off, not calibration). Read-only: it
 * can't save, since its reports aren't always right. The summary in its task is picked before it
 * starts; this finds what turns out to matter part-way (how the tests run here, where a tool is
 * installed, a pitfall), instead of working it out or installing something again.
 */
const RECALL_TOOL = {
  type: 'function' as const,
  function: {
    name: 'recall',
    description:
      "Search Starwright's memory of this project, and what's kept for the whole computer (where tools are installed and how to run them): how things are done here, decisions, pitfalls. Use it before working something out from scratch or installing a tool. A few words, e.g. \"run tests\", \"platformio\".",
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }
  }
}

const DOCUMENTS_TOOL = {
  type: 'function' as const,
  function: {
    name: 'documents',
    description:
      'Read the documents the user attached (PDF, Word, Excel...), as text. No arguments: lists them. id: reads that one, a part at a time. search: finds the lines with those words and which part they are in. A long document is only started in the request: read the rest here.',
    parameters: { type: 'object', properties: { id: { type: 'integer' }, part: { type: 'integer' }, search: { type: 'string' } } }
  }
}

const LEVELS: TaskDifficulty[] = ['simple', 'moderate', 'hard']

/** Offered to an agent leading a request, when another agent can take work. */
export const SUBTASK_TOOL = {
  type: 'function' as const,
  function: {
    name: 'run_subtask',
    description:
      'Hand one self-contained piece of the request to another agent and wait for its result: its report, the files it changed with a diff, and the automatic checks. It works in the same project folder but does not see this conversation, so put everything it needs in prompt.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What to do, which files, what "done" looks like and how to check it (the tests to run).' },
        kind: { type: 'string', enum: TASK_KINDS.map((k) => k.id) },
        difficulty: { type: 'string', enum: LEVELS, description: 'simple: a clear change in named files, boilerplate, docs, tests for existing code. moderate: a typical feature or fix across a few files. hard: tricky, vague or wide-reaching.' },
        agent: { type: 'string', enum: ['claude', 'codex', 'api', 'local'], description: 'Only when the user asked for that agent.' },
        member: { type: 'string', description: 'The name of one of the user\'s own agents, when they asked for it. Naming it in prompt does nothing.' },
        files: { type: 'array', items: { type: 'string' }, description: 'The files it will need to read.' }
      },
      required: ['prompt', 'kind', 'difficulty']
    }
  }
}

/** The model's arguments made usable, or what's wrong with them. */
export function subtaskArgs(args: Record<string, unknown>): SubtaskArgs | string {
  const prompt = String(args.prompt ?? '').trim()
  if (prompt.length < 10) return 'Give the piece of work in prompt: what to do, which files, what "done" looks like and how to check it.'
  const kind = TASK_KINDS.some((k) => k.id === args.kind) ? (args.kind as TaskKind) : 'other'
  const difficulty = LEVELS.includes(args.difficulty as TaskDifficulty) ? (args.difficulty as TaskDifficulty) : 'moderate'
  return {
    prompt,
    kind,
    difficulty,
    ...(args.agent === 'claude' || args.agent === 'codex' || args.agent === 'api' || args.agent === 'local' ? { agent: args.agent } : {}),
    ...(typeof args.member === 'string' && args.member.trim() ? { member: args.member } : {}),
    ...(Array.isArray(args.files) ? { files: args.files.filter((f): f is string => typeof f === 'string') } : {})
  }
}

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'out', 'build', 'release', '.next', 'coverage', '.venv', 'venv', '__pycache__', 'test-results', '.cache'])
const READ_LINES = 400
const OUTPUT_CHARS = 12_000
const MAX_FILE_BYTES = 1_000_000

/** Where a path the model gave points, or null when it's outside the project. */
export function projectPath(cwd: string, path: unknown): string | null {
  if (typeof path !== 'string' || !path.trim()) return null
  const full = resolve(cwd, path.trim())
  const rel = relative(resolve(cwd), full)
  if (rel.startsWith('..') || isAbsolute(rel)) return null
  return full
}

function shown(cwd: string, full: string): string {
  return relative(cwd, full).split(sep).join('/') || '.'
}

function clip(text: string, max = OUTPUT_CHARS): string {
  if (text.length <= max) return text
  const head = Math.floor(max * 0.25)
  return `${text.slice(0, head)}\n… (${text.length - max} characters left out) …\n${text.slice(text.length - (max - head))}`
}

function isText(buffer: Buffer): boolean {
  return !buffer.subarray(0, 8000).includes(0)
}

function walk(root: string, each: (file: string) => boolean | void, limit = 5000): void {
  let count = 0
  const visit = (dir: string): boolean => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return true
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue
        if (!visit(resolve(dir, e.name))) return false
      } else if (e.isFile()) {
        if (++count > limit || each(resolve(dir, e.name)) === false) return false
      }
    }
    return true
  }
  visit(root)
}

/**
 * Replaces old with new in content. Exact first; then, for text quoted with
 * different line endings or trailing spaces, a line-by-line match ignoring them.
 */
export function applyEdit(content: string, oldText: string, newText: string, all = false): { content: string } | { error: string } {
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const body = content.replace(/\r\n/g, '\n')
  const from = oldText.replace(/\r\n/g, '\n')
  const to = newText.replace(/\r\n/g, '\n')
  if (!from) return { error: 'old_text is empty. To create or replace a whole file, use write_file.' }
  const count = body.split(from).length - 1
  let next: string | undefined
  if (count === 1 || (count > 1 && all)) next = body.split(from).join(to)
  else if (count > 1) return { error: `old_text appears ${count} times. Include more surrounding lines so it appears once, or set replace_all.` }
  else {
    const lines = body.split('\n')
    const want = from.replace(/\n$/, '').split('\n').map((l) => l.trimEnd())
    const starts: number[] = []
    for (let i = 0; i + want.length <= lines.length; i++) {
      if (want.every((w, j) => lines[i + j].trimEnd() === w)) starts.push(i)
    }
    if (starts.length !== 1) {
      return {
        error: starts.length
          ? `old_text appears ${starts.length} times. Include more surrounding lines so it appears once.`
          : 'old_text was not found in the file. Read the file again and copy the text exactly.'
      }
    }
    const i = starts[0]
    next = [...lines.slice(0, i), ...to.replace(/\n$/, '').split('\n'), ...lines.slice(i + want.length)].join('\n')
  }
  return { content: eol === '\n' ? next : next.replace(/\n/g, '\r\n') }
}

/** Before the first edit of a file: whether it can be read as it is. */
async function noteBefore(label: string, existed: boolean, run: LocalAgentRun): Promise<void> {
  if (run.editHelp === false || !run.readBefore || run.readBefore.has(label)) return
  run.readBefore.set(label, !existed || (await syntaxProblem(run.cwd, label).catch(() => null)) === null)
}

/**
 * After an edit: what's wrong when the file can't be read any more, so a lost bracket is put right now
 * and not found many steps later. Only a note: a change can take more than one edit.
 */
async function brokenNote(label: string, run: LocalAgentRun): Promise<string> {
  if (run.editHelp === false || !run.readBefore?.get(label)) return ''
  const problem = await syntaxProblem(run.cwd, label).catch(() => null)
  // HTML in a .js file is React's way of writing (JSX), which Node can't read but the project's tools can.
  if (!problem || /Unexpected token '<'/.test(problem)) return ''
  return `\nBut the file has a syntax error now: ${problem}. If the rest of this change doesn't put that right, read that part of the file and fix it before going on.`
}

interface ToolOutcome {
  text: string
  activity: Omit<DelegationActivity, 'id' | 'done'>
  blocked?: string
  /** The files another agent changed (a hand-off). */
  files?: string[]
}

/**
 * Git's bin\bash.exe only starts usr\bin\bash.exe and ends; that one ends too once the command has,
 * which leaves nothing linking a background process to the command that started it. Running the
 * real bash directly keeps that link, so what a command leaves running can be found and stopped.
 */
function realBash(bash: string | undefined): string | undefined {
  if (!bash || process.platform !== 'win32') return bash
  const dir = dirname(bash)
  // Git\bin\bash.exe (not Git\usr\bin\bash.exe, which is already the real one).
  const launcher = basename(dir).toLowerCase() === 'bin' && basename(dirname(dir)).toLowerCase() !== 'usr'
  const real = join(dirname(dir), 'usr', 'bin', 'bash.exe')
  return launcher && existsSync(real) ? real : bash
}

/** How long to wait for a command's output to end after the command itself has. */
const OUTPUT_GRACE_MS = 1_500

export interface ShellResult {
  code: number | null
  output: string
  timedOut: boolean
  /** Something the command started is still running in the background (a server, say). */
  background: boolean
}

/**
 * Runs one command and always comes back: when it ends, when its time is up, or when the run is
 * stopped. A command that starts something in the background (`npm run dev &`) ends while that
 * process keeps its output open, which used to leave the run waiting for ever; now the run carries
 * on after a moment, and what was left running goes into `leftBehind` to be stopped when the run ends.
 */
export function runShell(
  command: string,
  cwd: string,
  timeoutSec: number,
  signal?: AbortSignal,
  extra: Record<string, string> = {},
  leftBehind?: RecordedProcess[]
): Promise<ShellResult> {
  return new Promise((done) => {
    const startedAt = Date.now() - 1_000
    const bash = realBash(bashPath())
    // Set when Starwright itself runs under a test runner: the project's `node --test` would then run
    // nothing and exit 0, so the model sees failing tests as passing (found on the harder tasks, 2026-12-29).
    const inherited = { ...process.env, NODE_TEST_CONTEXT: undefined }
    const child = trackChild(
      bash
        ? spawn(bash, ['-lc', command], { cwd, env: { ...inherited, ...extra, MSYSTEM: process.env.MSYSTEM ?? 'MINGW64', CHERE_INVOKING: '1', CI: '1' }, windowsHide: true })
        : spawn(command, { cwd, shell: true, env: { ...inherited, ...extra, CI: '1' }, windowsHide: true })
    )
    let output = ''
    const add = (d: Buffer): void => {
      output += d.toString()
      if (output.length > 400_000) output = output.slice(-200_000)
    }
    child.stdout?.on('data', add)
    child.stderr?.on('data', add)
    let timedOut = false
    let finished = false
    let grace: NodeJS.Timeout | undefined
    // What the command started and left running (found after it has ended).
    const collectLeftovers = async (stopNow: boolean): Promise<boolean> => {
      if (!child.pid) return false
      const found = startedBy(await listProcesses(), child.pid, fileTimeOf(startedAt)).map(({ pid, created, name }) => ({ pid, created, name }))
      if (stopNow) await stopProcesses(found)
      else leftBehind?.push(...found)
      return found.length > 0
    }
    const finish = (code: number | null, background = false): void => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      if (grace) clearTimeout(grace)
      signal?.removeEventListener('abort', onAbort)
      // Stop listening: a background process may keep these open for as long as it runs.
      child.stdout?.destroy()
      child.stderr?.destroy()
      done({ code, output, timedOut, background })
    }
    // Ended, but its output is still open: something it started is still running.
    const endWithoutOutput = (code: number | null): void => {
      if (finished) return
      const stopNow = timedOut || !!signal?.aborted
      void collectLeftovers(stopNow)
        .catch(() => false)
        .then((background) => finish(code, background && !stopNow))
    }
    const timer = setTimeout(() => {
      timedOut = true
      killTree(child)
      grace = setTimeout(() => endWithoutOutput(null), OUTPUT_GRACE_MS * 2)
    }, timeoutSec * 1000)
    const onAbort = (): void => {
      killTree(child)
      endWithoutOutput(null)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    child.once('error', (err) => {
      output += `\n${err.message}`
      finish(null)
    })
    child.once('exit', (code) => {
      if (!grace) grace = setTimeout(() => endWithoutOutput(code), OUTPUT_GRACE_MS)
    })
    child.once('close', (code) => finish(code))
  })
}

async function runTool(name: string, args: Record<string, unknown>, run: LocalAgentRun): Promise<ToolOutcome> {
  const { cwd } = run
  // Only looking: it isn't offered anything else, but a model may call a tool it saw earlier anyway.
  if (run.readOnly && !LOOK_TOOLS.has(name)) {
    return { text: `BLOCKED by Starwright: ${name} isn't available here; you can only look (list_files, read_file, search). Reply with your answer.`, activity: { step: 'tool', text: `Refused ${name} (only looking)`, ok: false } }
  }
  // One of the user's extensions: passed on, and what it said masked like a command's output.
  const ext = run.bridge?.describe(name)
  if (ext) {
    const result = await run.bridge!.call(name, args)
    const text = maskText(result.text, Object.entries(run.env ?? {}).map(([n, value]) => ({ name: n, value })))
    return {
      text: clip(text),
      activity: { step: 'tool', text: `Used ${ext.extension}: ${ext.tool}`, detail: clip(text, 2000), ok: result.ok }
    }
  }
  const outside = (what: string): ToolOutcome => ({
    text: `BLOCKED by Starwright: ${what} is outside the project folder. Use a path inside the project.`,
    activity: { step: 'tool', text: `Refused: ${what} (outside the project)`, ok: false },
    blocked: `${what} outside the project`
  })
  switch (name) {
    case 'run_subtask': {
      if (!run.handOff) return { text: 'Nobody else can take work in this run. Do it yourself.', activity: { step: 'tool', text: 'Hand-off (nobody to take it)', ok: false } }
      const task = subtaskArgs(args)
      if (typeof task === 'string') return { text: task, activity: { step: 'tool', text: 'Hand-off (nothing given)', ok: false } }
      const result = await run.handOff.run(task)
      if (result.asked) return { text: result.text, activity: { step: 'tool', text: 'Starwright asked who this piece is for', ok: true } }
      return {
        text: clip(result.text),
        files: result.files,
        activity: { step: 'tool', text: `Handed off: ${task.prompt.split('\n')[0].slice(0, 100)}`, detail: clip(result.text, 2000), ok: result.ok }
      }
    }
    case 'recall': {
      const query = String(args.query ?? '').trim()
      if (!run.recall) return { text: 'There is no memory to search in this run.', activity: { step: 'tool', text: 'Recall (no memory)', ok: false } }
      if (!query) return { text: 'Give a few words to search for.', activity: { step: 'tool', text: 'Recalled (no query)', ok: false } }
      let found: string
      try {
        found = await run.recall(query)
      } catch (err) {
        return { text: `Memory search failed (${(err as Error).message}). Carry on without it.`, activity: { step: 'tool', text: `Recall failed: "${query.slice(0, 60)}"`, ok: false } }
      }
      const text = maskText(found, Object.entries(run.env ?? {}).map(([n, value]) => ({ name: n, value })))
      return { text: clip(text, 6000), activity: { step: 'tool', text: `Recalled "${query.slice(0, 60)}"`, detail: clip(text, 2000), ok: true } }
    }
    case 'documents': {
      if (!run.documents) return { text: 'The user has not attached any documents.', activity: { step: 'tool', text: 'Documents (none)', ok: false } }
      const whole = (v: unknown): number | undefined => (Number.isFinite(Number(v)) && Number(v) >= 1 ? Math.floor(Number(v)) : undefined)
      const query = { id: whole(args.id), part: whole(args.part), search: typeof args.search === 'string' ? args.search : undefined }
      return { text: run.documents(query), activity: { step: 'tool', text: query.search?.trim() ? `Searched the attached documents: ${query.search.trim().slice(0, 60)}` : query.id ? `Read attached document #${query.id}${query.part ? ` (part ${query.part})` : ''}` : 'Checked the attached documents', ok: true } }
    }
    case 'list_files': {
      const dir = projectPath(cwd, args.path ?? '.')
      if (!dir) return outside(String(args.path))
      if (!existsSync(dir)) return { text: `No folder ${shown(cwd, dir)}.`, activity: { step: 'tool', text: `Listed ${shown(cwd, dir)} (missing)`, ok: false } }
      const files: string[] = []
      walk(dir, (f) => {
        files.push(shown(cwd, f))
      }, 400)
      return {
        text: files.length ? `${files.join('\n')}${files.length >= 400 ? '\n… (more files; list a sub-folder)' : ''}` : '(no files)',
        activity: { step: 'tool', text: `Listed ${shown(cwd, dir)}`, ok: true }
      }
    }
    case 'read_file': {
      const file = projectPath(cwd, args.path)
      if (!file) return outside(String(args.path))
      const label = shown(cwd, file)
      if (!existsSync(file) || !statSync(file).isFile()) return { text: `No file ${label}.`, activity: { step: 'tool', text: `Read ${label} (missing)`, ok: false } }
      const buffer = readFileSync(file)
      if (!isText(buffer)) return { text: `${label} isn't a text file.`, activity: { step: 'tool', text: `Read ${label} (not text)`, ok: false } }
      const lines = buffer.toString('utf8').replace(/\r\n/g, '\n').split('\n')
      const start = Math.max(1, Math.floor(Number(args.start_line) || 1))
      const end = Math.min(lines.length, start + READ_LINES - 1)
      const part = clip(lines.slice(start - 1, end).join('\n'), 30_000)
      const note = start > 1 || end < lines.length ? `(${label}: lines ${start}-${end} of ${lines.length}${end < lines.length ? `; read on with start_line ${end + 1}` : ''})\n` : ''
      return { text: `${note}${part}`, activity: { step: 'tool', text: `Read ${label}`, ok: true } }
    }
    case 'search': {
      const query = String(args.query ?? '').toLowerCase()
      if (!query) return { text: 'Give a query to search for.', activity: { step: 'tool', text: 'Searched (no query)', ok: false } }
      const dir = projectPath(cwd, args.path ?? '.')
      if (!dir) return outside(String(args.path))
      const hits: string[] = []
      walk(dir, (f) => {
        try {
          if (statSync(f).size > MAX_FILE_BYTES) return
          const buffer = readFileSync(f)
          if (!isText(buffer)) return
          const lines = buffer.toString('utf8').split(/\r?\n/)
          for (let i = 0; i < lines.length && hits.length < 100; i++) {
            if (lines[i].toLowerCase().includes(query)) hits.push(`${shown(cwd, f)}:${i + 1}: ${lines[i].trim().slice(0, 200)}`)
          }
        } catch {
          // unreadable: skip
        }
        return hits.length < 100
      })
      return {
        text: hits.length ? `${hits.join('\n')}${hits.length >= 100 ? '\n… (more matches; search a sub-folder or a longer phrase)' : ''}` : 'No matches.',
        activity: { step: 'tool', text: `Searched for "${String(args.query).slice(0, 60)}"`, ok: true }
      }
    }
    case 'edit_file':
    case 'write_file': {
      const file = projectPath(cwd, args.path)
      if (!file) return outside(String(args.path))
      const label = shown(cwd, file)
      if (label === '.' || (existsSync(file) && statSync(file).isDirectory())) {
        return { text: 'Give the path of a file, not a folder.', activity: { step: 'edit', text: `Edit of ${label} (a folder)`, ok: false } }
      }
      if (/(^|\/)\.git(\/|$)/.test(label)) {
        return { text: 'BLOCKED by Starwright: the .git folder is not to be changed.', activity: { step: 'edit', text: `Refused: changing ${label}`, ok: false }, blocked: `changing ${label}` }
      }
      const existed = existsSync(file)
      if (name === 'write_file') {
        if (typeof args.content !== 'string') return { text: 'Missing content.', activity: { step: 'edit', text: `Write of ${label} (nothing given)`, ok: false } }
        // Writing a file again with what it already holds (on Lazarus the local model rewrote the
        // same failing script five times running) changes nothing: say so, so it tries something else.
        if (existed && readFileSync(file, 'utf8') === args.content) {
          return {
            text: `${label} already has exactly this content: writing it again changes nothing. If it isn't working, the problem is elsewhere; if you can't get past it, stop and say in your report what's left.`,
            activity: { step: 'edit', text: `Rewrote ${label} (no change)`, ok: true }
          }
        }
        await noteBefore(label, existed, run)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, args.content, 'utf8')
        const broken = await brokenNote(label, run)
        return { text: `${existed ? 'Replaced' : 'Created'} ${label}.${broken}`, activity: { step: 'edit', text: `${existed ? 'Rewrote' : 'Created'} ${label}`, ...(broken ? { detail: broken.trim() } : {}), ok: true } }
      }
      if (!existed) return { text: `No file ${label}. Use write_file to create it.`, activity: { step: 'edit', text: `Edit of ${label} (missing)`, ok: false } }
      const before = readFileSync(file, 'utf8')
      const oldText = String(args.old_text ?? '')
      const result = applyEdit(before, oldText, String(args.new_text ?? ''), args.replace_all === true)
      const help = 'error' in result && oldText && run.editHelp !== false ? placesOf(before, oldText) || (/not found/.test(result.error) ? nearestText(before, oldText) : '') : ''
      if ('error' in result) return { text: `${result.error}${help}`, activity: { step: 'edit', text: `Edit of ${label} didn't apply`, ok: false } }
      await noteBefore(label, true, run)
      writeFileSync(file, result.content, 'utf8')
      const broken = await brokenNote(label, run)
      return { text: `Edited ${label}.${broken}`, activity: { step: 'edit', text: `Edited ${label}`, ...(broken ? { detail: broken.trim() } : {}), ok: true } }
    }
    case 'run_command': {
      const command = String(args.command ?? '').trim()
      if (!command) return { text: 'Give a command.', activity: { step: 'run', text: 'Command (empty)', ok: false } }
      let danger = commandDanger(command, { projectPath: cwd, goNutz: run.goNutz, dataPaths: [app.getPath('userData')] })
      // Only the folder check failed: the user decides, as for Claude's commands.
      if (danger === OUTSIDE_PROJECT && run.ask && (await run.ask(command).catch(() => false))) danger = null
      if (danger) {
        return {
          text: `BLOCKED by Starwright: ${danger} is not allowed in this run. Do not try another way round it; say in your report that it needs the user.`,
          activity: { step: 'run', text: command.slice(0, 120), full: command, detail: `Refused: ${danger}`, ok: false },
          blocked: danger
        }
      }
      // Never past the end of the whole run.
      const left = Math.floor(((run.deadline ?? Infinity) - Date.now()) / 1000)
      const timeout = Math.max(5, Math.min(600, left, Math.floor(Number(args.timeout_seconds) || 120)))
      const result = await runShell(command, cwd, timeout, run.signal, { ...(run.env ?? {}), ...(run.temp ?? {}) }, run.leftBehind)
      // The command has the project's secrets; what it printed doesn't show them (`env`, a config dump).
      // Only here: a file's contents stay as they are, or an edit could write the label into the file.
      result.output = maskText(result.output, Object.entries(run.env ?? {}).map(([name, value]) => ({ name, value })))
      const failed = result.timedOut || result.code !== 0
      const remembered = failed ? maskText(await recallAfterFailure(command, run), Object.entries(run.env ?? {}).map(([n, value]) => ({ name: n, value }))) : ''
      const output = clip(result.output.trim() || '(no output)') + remembered
      const status = result.timedOut
        ? `Stopped after ${timeout} s (still running).`
        : `Exit code ${result.code}.${result.background ? " Something it started is still running in the background (a server, say); Starwright stops it when this task ends. Don't wait for it or start it again." : ''}`
      return {
        text: `${status}\n${output}`,
        activity: { step: 'run', text: command.split('\n')[0].slice(0, 120), full: command, detail: clip(result.output.trim(), 2000), ok: result.code === 0 && !result.timedOut }
      }
    }
    default:
      return { text: `There is no tool called ${name}. Use list_files, read_file, search, edit_file, write_file or run_command${run.recall ? ' (or recall)' : ''}.`, activity: { step: 'tool', text: `Unknown tool ${name}`, ok: false } }
  }
}

/** How much of a reply that was cut off stays in the conversation. */
const CUT_KEPT_CHARS = 1500

function isJson(text: string): boolean {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  tool_calls?: ToolCall[]
  tool_call_id?: string
}

const TRIMMED = '[Earlier output removed to save room. Read or run it again if you still need it.]'

/**
 * Shrinks older tool results once the conversation fills much of the model's context. With labels
 * (tool call id → "read_file src/a.js"), the note says what was removed, so the model knows what it
 * has lost instead of reading everything again.
 */
export function trimConversation(
  messages: Message[],
  keepRecent = 6,
  labels?: Map<string, string>,
  onTrim?: (toolCallId: string) => void
): number {
  const tools = messages.map((m, i) => (m.role === 'tool' && !m.content.startsWith('[Earlier output ') ? i : -1)).filter((i) => i >= 0)
  let trimmed = 0
  for (const i of tools.slice(0, Math.max(0, tools.length - keepRecent))) {
    const label = messages[i].tool_call_id ? labels?.get(messages[i].tool_call_id!) : undefined
    messages[i] = { ...messages[i], content: label ? trimmedNote(label) : TRIMMED }
    if (messages[i].tool_call_id) onTrim?.(messages[i].tool_call_id!)
    trimmed++
  }
  return trimmed
}

function trimmedNote(label: string): string {
  return `[Earlier output removed to save room: ${label}. Read again only the lines you still need, and get on with the change: reading the same files over and over ends the run.]`
}

/** How often the same part of a file may be read before the run is stopped (an edit to the file resets it). */
export const MAX_READS_OF_A_PART = 3
/** Re-reads in all before the run is stopped: the task needs more than fits in the model's context. */
export const MAX_REREADS = 8
/**
 * Reads of parts whose earlier read was removed to save room, before the run is stopped. Needing
 * back a few lines it lost is fine; reading a batch of them again means the task doesn't fit in the
 * model's context, and it would only lose them again (it read 20 files, lost 8, and read those 8
 * again until the time ran out).
 */
export const MAX_DROPPED_REREADS = 3
/**
 * Reading the context for longer than this before writing anything, while it is more than half
 * full, means the model is wading through more than it can handle: on Lazarus (2026-11-19) such
 * steps took 2-2½ minutes, so only a few fit before the time ran out, and Cline then did the whole
 * task in 30 seconds. Only the reading counts (the time to the first token): writing a big file at
 * 11 tokens a second takes minutes and is fine. It takes SLOW_READS_TO_HAND_OVER such steps in a
 * row; the first step (which may load the model) and the step after trimming (which reads the
 * whole conversation again, once) don't count.
 */
export const SLOW_STEP_MS = 90_000
export const SLOW_READS_TO_HAND_OVER = 2
/**
 * The most the local model may write in one reply (less when its context is small). On 2026-12-29 it
 * wrote 23,535 tokens in one go, thirteen minutes, until its context was full. A big file is well
 * under this. An API service sets its own limit (they differ on what the setting is called).
 */
export const MAX_REPLY_TOKENS = 12_000
/** Replies cut off in a row before the run is stopped. */
export const MAX_CUT_OFF = 3
/** Nothing for this long part-way through a reply: the model has stopped. */
export const STALL_MS = 120_000
/** A step running longer than this gets a live line in the hand-off: reading, about N%, or writing at N tok/s. */
export const PROGRESS_AFTER_MS = 5_000

/**
 * Counts the model's reads, to spot it cycling through files it has already read (A, B, C, A, B, C):
 * each read is new to the check for one call in a row, so that alone never stops it, and it would
 * read until the time ran out. Reading a file again after changing it is fine.
 */
export class ReadTracker {
  private parts = new Map<string, number>()
  private rereads = 0
  /** Parts whose read was removed from the conversation to save room. */
  private lost = new Set<string>()
  private lostRereads = 0

  private static key(path: unknown, startLine: unknown): string {
    return `${String(path ?? '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase()}:${Math.max(1, Math.floor(Number(startLine) || 1))}`
  }

  /** A read of the file from start_line: how many times that part has now been read, and whether it's time to stop. */
  read(path: unknown, startLine: unknown): { times: number; stop: boolean } {
    const key = ReadTracker.key(path, startLine)
    const times = (this.parts.get(key) ?? 0) + 1
    this.parts.set(key, times)
    if (times > 1) this.rereads++
    if (this.lost.delete(key)) this.lostRereads++
    return {
      times,
      stop: times > MAX_READS_OF_A_PART || this.rereads > MAX_REREADS || this.lostRereads > MAX_DROPPED_REREADS
    }
  }

  /** That read's output was removed to save room. */
  dropped(path: unknown, startLine: unknown): void {
    this.lost.add(ReadTracker.key(path, startLine))
  }

  /** The file changed: reading it again is checking the change, not going round in circles. */
  changed(path: unknown): void {
    const prefix = ReadTracker.key(path, 1).replace(/:1$/, ':')
    for (const key of [...this.parts.keys()]) if (key.startsWith(prefix)) this.parts.delete(key)
    for (const key of [...this.lost]) if (key.startsWith(prefix)) this.lost.delete(key)
  }

  /** The files read most often, for the message when the run is stopped. */
  mostRead(): string {
    const byFile = new Map<string, number>()
    for (const [key, times] of this.parts) {
      const file = key.replace(/:\d+$/, '')
      byFile.set(file, (byFile.get(file) ?? 0) + times)
    }
    return [...byFile].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([f, n]) => `${f} ${n}×`).join(', ')
  }
}

/**
 * The writing speed (tokens a second) the hand-off time limits were set for. A model writing slower
 * gets longer, in proportion: on Lazarus (2026-12-02) the local model wrote at 30-40 tokens a second,
 * took about 40 s a step, and ran out of time on 6 of 13 hand-offs in one project, nearly all of
 * them work it was getting right. Stalls and slow reading still end a run early (STALL_MS, SLOW_STEP_MS).
 */
export const REFERENCE_WRITE_RATE = 60
/** However slow it writes, at most this many times the usual limit. */
export const MAX_TIME_FACTOR = 2.5
/** A step's writing counts towards the speed only from this many tokens and this long. */
const MIN_MEASURED_TOKENS = 20
const MIN_MEASURED_MS = 1000
/** The writing speed last measured for each model, so the next task starts with the right limit. */
const writeRates = new Map<string, number>()

/** The time limit for a model writing at this many tokens a second (the base limit when it's unknown or fast enough). */
export function limitForSpeed(baseMs: number, tokensPerSecond: number | undefined): number {
  if (!tokensPerSecond || tokensPerSecond >= REFERENCE_WRITE_RATE) return baseMs
  return Math.round(baseMs * Math.min(MAX_TIME_FACTOR, REFERENCE_WRITE_RATE / tokensPerSecond))
}

/**
 * How many times work that fails Starwright's checks is sent back before the hand-off counts as
 * failed. On the calibration (2026-11-30) all 4 of its failures on real-size tasks were reports of
 * finished work with npm test failing, given after under two minutes of the fifteen it had.
 */
export const MAX_FIX_ROUNDS = 3

/**
 * Asking for a report before it's too late. On Lazarus (2026-11-26 to 12-10) 11 of 41 local hand-offs
 * ran to the time limit or were cut off, nearly all debugging what it couldn't crack: 30-50 steps
 * of probe scripts (_probe.mjs, _debug.mjs, tests/probe5.test.js) and npm test with one filter after
 * another. Out of time, a run ends with no report, and the next agent starts over knowing nothing
 * of what it found. Commands in a row without a change to the project: a note at the first figure,
 * a request for its report at the second.
 */
export const PROBES_NOTED = 10
export const PROBES_TO_WRAP_UP = 16
/**
 * Steps left when it's told they're running out, so it can finish what matters (runs with enough
 * steps for that). With one step to spare it's asked for its report: on Lazarus (2026-12-26) a run
 * used all 60 and ended with none.
 */
export const STEPS_LEFT_NOTED = 10
/** With this share of its time left, it's asked to finish and report. */
export const WRAP_UP_TIME_SHARE = 0.2

type WrapUp = 'probing' | 'time' | 'steps'

export function wrapUpPrompt(why: WrapUp, minutesLeft?: number): string {
  const reason =
    why === 'steps'
      ? 'You have used nearly all the steps this task gets.'
      : why === 'time'
        ? `Your time for this task is nearly up (about ${minutesLeft ?? 1} minute${minutesLeft === 1 ? '' : 's'} left).`
        : `You have run ${PROBES_TO_WRAP_UP} commands in a row without changing the project.`
  return `${reason} Stop here, without calling any more tools. Reply with your final report: what you changed, file by file, what still fails, and what you found out (the cause, or your best explanation and what you ruled out), so the next agent can carry on from there.`
}
/** How much of a failing test run it is shown: enough for the failures themselves. */
const FIX_TAIL_CHARS = 3_000

/** What the model is told when the checks on its work fail. */
export function fixPrompt(failed: string, failedBefore: boolean): string {
  return `[Starwright] Not done yet: the checks on your changes failed.
${failed.replace(/^checks FAILED: /, '')}

Find the cause and fix it, then run the checks yourself before you report again. If a test you wrote is what's wrong, correct it: work out the right value from what the task asks for. Don't change tests that were already there unless the task says to, and don't weaken, skip or delete a test to make it pass.${
    failedBefore
      ? " The project's tests were already failing before you changed anything: if fixing that is the task, or you caused this failure, carry on until they pass; if it has nothing to do with the task, leave it alone and say so in your report."
      : ''
  }`
}

const minutes = (ms: number): string => {
  if (ms < 60_000) return `${Math.round(ms / 1000)} seconds`
  const m = Math.round(ms / 60_000)
  return `${m} minute${m === 1 ? '' : 's'}`
}

/** Runs one task to the end on LM Studio's model. Never throws: failures come back in the result. */
export async function runLocalAgent(task: LocalAgentRun): Promise<LocalAgentResult> {
  const startedAt = Date.now()
  const api = task.via === 'api'
  // The messages are written for the local model; on an API service they name the API model.
  const named = (text: string): string => (task.name ? nameWording(text, task.name) : api ? apiWording(text) : text)
  const onActivity = task.onActivity && (api || task.name) ? (a: DelegationActivity) => task.onActivity!({ ...a, text: named(a.text), ...(a.detail ? { detail: named(a.detail) } : {}) }) : task.onActivity
  const run: LocalAgentRun = { ...task, onActivity, startedAt, deadline: startedAt + (task.timeoutMs ?? 15 * 60_000), leftBehind: [], recalledFor: new Set(), readBefore: new Map() }
  try {
    const result = await runModel(run)
    return api || task.name ? { ...result, text: named(result.text), ...(result.error ? { error: named(result.error) } : {}) } : result
  } finally {
    run.bridge?.close()
    run.releaseModel?.()
    // Servers its commands started in the background end with the task.
    const stopped = await stopProcesses(run.leftBehind!).catch(() => [] as string[])
    if (stopped.length) run.onActivity?.({ id: 'local-cleanup', done: true, step: 'run', text: `Stopped what the task left running (${stopped.join(', ')})`, ok: true })
  }
}

/** "the local model" → "the API model", in what an API run shows. */
export function apiWording(text: string): string {
  return text.replace(/\b([Tt])he local model\b/g, '$1he API model').replace(/\bLocal model\b/g, 'API model').replace(/\blocal model\b/g, 'API model')
}

/** The same for a team agent, by its name ("Builder ran out of time"). */
export function nameWording(text: string, name: string): string {
  return text.replace(/\bthe (?:local|API) model's\b/gi, () => `${name}'s`).replace(/\bthe (?:local|API) model\b/gi, () => name).replace(/\bLocal model\b/g, () => name)
}

/** Where the model is: the local server's chat address, or the API service's with its key. */
interface Endpoint {
  url: string
  headers?: Record<string, string>
  model: string
  context: number
  contextKnown: boolean
  prices?: ApiPrices
  /** The service's name ("LM Studio", "OpenRouter"). */
  name: string
}

/** Tries after the service says "too many requests" (429), waiting longer each time. */
const RATE_LIMIT_TRIES = 3

type OwnTool = (typeof TOOLS)[number] | typeof RECALL_TOOL | typeof DOCUMENTS_TOOL | typeof SUBTASK_TOOL

async function runModel(run: LocalAgentRun): Promise<LocalAgentResult> {
  const settings = run.settings ?? getSettings()
  const api = run.via === 'api'
  const base = api ? apiBase(settings) : localBase(settings)
  const name = api ? apiProviderOf(settings).name : serverName(settings)
  const usage: TokenCounts = { fresh: 0, cached: 0, output: 0, steps: 0 }
  /** What this run has cost on the API service so far. */
  let costUsd = 0
  const blocked: string[] = []
  const startedAt = run.startedAt ?? Date.now()
  /** The limit it was given, before any allowance for writing slowly. */
  const baseMs = run.deadline! - startedAt
  const maxSteps = run.maxSteps ?? 60
  /** Its report, once accepted, while it goes back over the request (requestCheck). */
  let accepted: { text: string; note?: string } | undefined
  /** It has changed files since. */
  let editedSince = false
  const fail = (error: string, steps: number, model?: string, text = ''): LocalAgentResult => {
    // Finished work isn't lost because the look back over it went wrong.
    if (accepted && !editedSince && !run.signal?.aborted) {
      return { ok: true, text: `${[accepted.text, accepted.note && `[${accepted.note}]`].filter(Boolean).join('\n')}\n\n(It didn't finish checking this against your request, so look it over: ${error})`, model, steps, usage, blocked, ...(api ? { costUsd } : {}) }
    }
    return { ok: false, text, error, model, steps, usage, blocked, ...(api ? { costUsd } : {}) }
  }
  /** Tokens a second it writes at (this run's steps, or an earlier task's at first). */
  let writeRate: number | undefined
  let toldLonger = false
  /** Time spent on Starwright's own checks: not the model's, so its limit moves by as much. */
  let checkMs = 0
  const offTheClock = async <T>(work: () => Promise<T>): Promise<T> => {
    const from = Date.now()
    try {
      return await work()
    } finally {
      checkMs += Date.now() - from
      run.deadline! += Date.now() - from
    }
  }
  const setSpeed = (rate: number | undefined): void => {
    writeRate = rate
    if (!run.scaleToSpeed || !rate) return
    const limit = limitForSpeed(baseMs, rate)
    run.deadline = startedAt + limit + checkMs
    if (limit > baseMs && !toldLonger) {
      toldLonger = true
      emit({ step: 'tool', text: `The local model writes at about ${Math.round(rate)} tokens a second, so it gets ${minutes(limit)} for this task instead of ${minutes(baseMs)}`, ok: true })
    }
  }
  const outOfTime = (steps: number, model?: string): LocalAgentResult => {
    const limit = run.deadline! - startedAt - checkMs
    const why = run.scaleToSpeed && writeRate && limit > baseMs ? `, longer than the usual ${minutes(baseMs)} because it writes at about ${Math.round(writeRate)} tokens a second` : ''
    return fail(`The local model ran out of time (${minutes(limit)}${why}).`, steps, model)
  }

  let activityId = 0
  const emit = (a: Omit<DelegationActivity, 'id' | 'done'>, done = true): void => run.onActivity?.({ id: `local-${++activityId}`, done, ...a })
  let endpoint: Endpoint
  if (api) {
    const ready = apiStatus(settings)
    if (!ready.ready) return fail(`The API model can't be used: ${ready.reason}.`, 0)
    const key = apiKey(apiProviderOf(settings).id)!
    const model = run.model ?? settings.apiModel!
    const info = await apiModelInfo(settings)
    // One session id for the whole run (OpenCode Go asks for a stable one per conversation).
    endpoint = { url: `${base}/chat/completions`, headers: apiHeaders(settings, key, randomUUID()), model, context: info.contextLength, contextKnown: true, prices: info.prices, name }
  } else {
    const status = await lmStudioStatus(base, localServerOf(settings))
    if (!status.running) return fail(status.error ?? `${name} is not running.`, 0)
    const model = run.model ?? pickModel(status.models, localServerModel(settings))
    if (!model) return fail(`${name} has no chat model to use.`, 0)
    const shown = modelLabel(model)
    let ready: ModelReady
    try {
      ready = await ensureModelLoaded(model, (size) =>
        emit({ step: 'tool', text: size ? `Loading ${shown} in ${name} (${size.toLocaleString()} tokens of context)…` : `Waiting for ${name} to load ${shown}…` }, false),
        settings
      )
    } catch (err) {
      return fail((err as Error).message, 0, model)
    }
    // Not unloaded for being idle while this task is using it.
    run.releaseModel = holdModel(model, settings)
    if (ready.loadedNow) {
      emit({ step: 'tool', text: `Loaded ${shown} in ${name}${ready.seconds ? ` in ${Math.round(ready.seconds)} s` : ''} (${(ready.contextLength ?? 0).toLocaleString()} tokens of context)`, ok: true })
    }
    const listed = status.models.find((m) => m.id === model)
    // Only a loaded model's size is its real one (otherwise it's the most the model supports).
    const loadedContext = ready.contextLength ?? (listed?.loaded ? listed.contextLength : undefined)
    endpoint = { url: `${base}/v1/chat/completions`, model, context: loadedContext ?? 8_192, contextKnown: loadedContext !== undefined, name }
  }
  const model = endpoint.model
  // Known from an earlier task: the limit fits this model from the start.
  setSpeed(writeRates.get(model))
  let context = endpoint.context
  const contextKnown = endpoint.contextKnown
  /** The most this task may spend on the API service (0: no limit). */
  const taskLimit = api ? settings.apiTaskLimit : 0
  const monthLeft = api && settings.apiMonthlyLimit > 0 ? settings.apiMonthlyLimit - apiStatus(settings).spent : Infinity

  // The user's extensions for the local model: started now, their tools offered next to its own.
  const all: OwnTool[] = [...TOOLS, ...(run.recall ? [RECALL_TOOL] : []), ...(run.documents ? [DOCUMENTS_TOOL] : []), ...(run.handOff ? [SUBTASK_TOOL] : [])]
  const own = run.readOnly ? all.filter((t) => LOOK_TOOLS.has(t.function.name)) : all
  let tools: (OwnTool | BridgeTool)[] = own
  let task = run.task
  if (run.extensions?.length && !run.readOnly) {
    const names = run.extensions.map((e) => e.name).join(', ')
    emit({ step: 'tool', text: `Starting the extensions: ${names}…` }, false)
    run.bridge = await startExtensionBridge(run.extensions, { cwd: run.cwd, env: run.temp, signal: run.signal })
    tools = [...own, ...run.bridge.tools]
    emit({
      step: 'tool',
      text: `${run.bridge.tools.length} extension tool${run.bridge.tools.length === 1 ? '' : 's'} ready${run.bridge.problems.length ? ` (${run.bridge.problems.join('; ')})` : ''}`,
      ok: run.bridge.problems.length === 0
    })
    if (run.bridge.problems.length) task += `\n\n(Starwright: ${run.bridge.problems.join('; ')}.)`
  }

  const messages: Message[] = [
    { role: 'system', content: systemFor(run) },
    { role: 'user', content: task }
  ]
  let lastCall = ''
  let repeats = 0
  /** The tool it got stuck calling over and over, once it has been asked to stop and report. */
  let stuckOn: string | undefined
  let nudged = false
  let reads = new ReadTracker()
  const maxFixes = run.fixRounds ?? MAX_FIX_ROUNDS
  /** The files it has changed with its tools, for the checks. */
  const changed = new Set<string>()
  /** The project's tests just before its first change: a failure from before isn't held against it. */
  let testsBefore: Awaited<ReturnType<typeof projectTestsNow>> | undefined
  let fixes = 0
  /** It has changed or run something since its work was last sent back. */
  let acted = false
  /** Asked to stop and report: it ran command after command without changing the project, or its time or steps are nearly up. */
  let wrapUp: WrapUp | undefined
  let stepsNoted = false
  /** run_command calls since it last changed a project file (scratch files don't count; nor do commands on another machine). */
  let probes = 0
  /**
   * The model says it's done: the checks on what it changed. Either its report is accepted (with a
   * note for Claude, when there's one) or what failed comes back.
   */
  const checkWork = async (): Promise<{ accept: true; note?: string } | { accept: false; failed: string }> => {
    if (maxFixes <= 0 || ![...changed].some((f) => CODE_FILE.test(f))) return { accept: true }
    const failedBefore = testsBefore === 'failed'
    const sentBack = `${fixes} time${fixes === 1 ? '' : 's'}`
    // Sent back and did nothing about it: with tests that failed before it started, that's its answer.
    if (fixes && !acted && failedBefore) return { accept: true, note: "The project's tests fail, as they did before this task; the local model was asked and left them." }
    emit({ step: 'run', text: "Checking the local model's work…" }, false)
    const verdict = await offTheClock(() =>
      // Tests that couldn't be run or didn't finish before the change say nothing about the change.
      verifyChanges(run.cwd, [...changed], { tailChars: FIX_TAIL_CHARS, tests: testsBefore !== 'unknown', signal: run.signal })
    ).catch(() => ({ ok: null as boolean | null, summary: '' }))
    if (verdict.ok !== false) {
      if (fixes) emit({ step: 'run', text: 'The checks pass now', detail: verdict.summary, ok: true })
      return { accept: true, note: fixes ? `The checks failed at first, so Starwright sent the work back ${sentBack}; they pass now.` : undefined }
    }
    if (failedBefore && fixes >= maxFixes) return { accept: true, note: `The project's tests failed before this task and still do, after Starwright sent the work back ${sentBack}.` }
    return { accept: false, failed: verdict.summary }
  }
  /**
   * Its report after being asked to wrap up. Nothing changed: the task isn't done, and its findings
   * go to the next agent. Changes that pass the checks are kept, with a note for Claude; ones that
   * don't fail, with its report. No sending back: there's no time or leeway left for it.
   */
  const wrappedUp = async (said: string, step: number): Promise<LocalAgentResult> => {
    // Only looking: what it found is the answer, however it got there.
    if (run.readOnly) return { ok: true, text: said, model, steps: step, usage: { ...usage, model }, blocked, fixRounds: fixes, ...(api ? { costUsd } : {}) }
    const why = wrapUp === 'time' ? 'its time was nearly up' : wrapUp === 'steps' ? `it had used nearly all of its ${maxSteps} steps` : `it ran ${PROBES_TO_WRAP_UP} commands in a row without changing the project`
    const kept = [...changed].filter((f) => !looksLeftOver(f))
    if (!kept.length) return fail(`The local model didn't finish: Starwright asked for its report because ${why}.`, step, model, said)
    const verdict = [...changed].some((f) => CODE_FILE.test(f))
      ? await offTheClock(() => verifyChanges(run.cwd, [...changed], { tailChars: FIX_TAIL_CHARS, tests: testsBefore !== 'unknown' && testsBefore !== 'failed', signal: run.signal })).catch(() => ({ ok: null as boolean | null, summary: '' }))
      : { ok: null as boolean | null, summary: '' }
    if (verdict.ok === false) return fail(`The local model didn't finish (asked for its report because ${why}), and its changes fail the checks: ${verdict.summary.replace(/^checks FAILED: /, '').slice(-600)}`, step, model, said)
    return {
      ok: true,
      text: `${accepted ? `${accepted.text}\n\n` : ''}${said}\n[Starwright asked the local model for this report because ${why}: check what it says is left.]`,
      model,
      steps: step,
      usage: { ...usage, model },
      blocked,
      fixRounds: fixes,
      ...(api ? { costUsd } : {})
    }
  }
  /** What each tool result was, for the note that replaces it when it's trimmed. */
  const labels = new Map<string, string>()
  /** Which part of which file each read_file call read, to tell the tracker when its output is trimmed. */
  const readOf = new Map<string, { path: unknown; startLine: unknown }>()
  const onTrim = (id: string): void => {
    const part = readOf.get(id)
    if (part) reads.dropped(part.path, part.startLine)
  }

  const slowLimit = run.slowStepMs ?? SLOW_STEP_MS
  const progressAfter = run.progressAfterMs ?? PROGRESS_AFTER_MS
  const slowMessage = (readMs: number, full: number): string =>
    `The local model got slow reading its context (${Math.round(readMs / 1000)} s before it wrote anything, on more than one step, with its ${context!.toLocaleString()} tokens of context ${Math.round(full * 100)}% full): the task needs more than it can work through in time. Hand it to another agent, or split it into smaller tasks.`
  /** How full the context was at the last request. */
  let lastFull = 0
  /** Steps in a row that read for longer than slowLimit. */
  let slowReads = 0
  /** The conversation was trimmed after the last step, so this one reads all of it again. */
  let trimmedBefore = false
  /** The conversation's size at the last request, to estimate what's new to read. */
  let lastChars = 0
  /** Tokens a second it reads at, from earlier steps, for the "about N%" while it reads. */
  let readRate = 0

  /** Replies in a row that were cut off before their end. */
  let cutOff = 0
  const cutOffFailed = (step: number, said: string): LocalAgentResult =>
    fail(`The local model's replies kept getting cut off (${cutOff} in a row): each was too long, or its ${context.toLocaleString()} tokens of context were full. Hand the task to another agent, or split it into smaller tasks.`, step, model, said.slice(0, 2000))

  /** Times in a row the service said "too many requests". */
  let rateLimited = 0
  for (let step = 1; step <= maxSteps; step++) {
    if (run.signal?.aborted) return fail('The local model run was cancelled.', step - 1, model)
    const left = run.deadline! - Date.now()
    if (left <= 0) return outOfTime(step - 1, model)
    // Nearly out of time: a report now beats running out with nothing for the next agent.
    if (!wrapUp && !stuckOn && step > 1 && left < (run.deadline! - run.startedAt!) * WRAP_UP_TIME_SHARE) {
      wrapUp = 'time'
      emit({ step: 'tool', text: 'Time is nearly up: asked the local model for its report', ok: false })
      messages.push({ role: 'user', content: wrapUpPrompt('time', Math.max(1, Math.round(left / 60_000))) })
    }
    // Nearly out of steps: first a word, then its report, with one step to spare for an empty reply.
    if (!wrapUp && !stuckOn && step > 1 && step >= maxSteps - 1) {
      wrapUp = 'steps'
      emit({ step: 'tool', text: 'Its steps are nearly used up: asked the local model for its report', ok: false })
      messages.push({ role: 'user', content: wrapUpPrompt('steps') })
    } else if (!wrapUp && !stuckOn && !stepsNoted && maxSteps >= STEPS_LEFT_NOTED * 3 && step > maxSteps - STEPS_LEFT_NOTED) {
      stepsNoted = true
      messages.push({ role: 'user', content: `(Starwright: about ${STEPS_LEFT_NOTED} steps are left for this task. Finish what matters most, check it, and write your report.)` })
    }
    // Only a later step with the context more than half full, and nothing trimmed since, is held to the limit.
    const watched = step > 1 && lastFull > 0.5 && !trimmedBefore
    const chars = JSON.stringify(messages).length
    const toRead = Math.round((trimmedBefore ? chars : Math.max(0, chars - lastChars)) / 3.5)
    lastChars = chars
    const liveId = `local-live-${step}`
    let live = false
    let streamed: StreamedReply
    // An API service gets the plain request: the services differ on temperature and thinking settings
    // (OpenAI's reasoning models refuse a temperature), and OpenRouter is asked for each step's cost.
    // Room for the reply, on a rough count of the prompt: some servers refuse a limit that doesn't fit.
    const room = context - Math.round((chars + JSON.stringify(tools).length) / 3)
    const maxReply = contextKnown ? Math.max(1024, Math.min(MAX_REPLY_TOKENS, Math.floor(context / 2), room)) : MAX_REPLY_TOKENS
    const body = api
      ? { model, messages, tools, ...(apiProviderOf(settings).id === 'openrouter' ? { usage: { include: true } } : {}) }
      : { model, messages, tools, temperature: 0.2, max_tokens: maxReply, ...(run.thinking || (fixes > 0 && run.thinkWhenFixing) ? {} : { reasoning_effort: 'none' }) }
    try {
      streamed = await streamChat(
        endpoint.url,
        body,
        {
          headers: endpoint.headers,
          signal: run.signal ? AbortSignal.any([run.signal, AbortSignal.timeout(left)]) : AbortSignal.timeout(left),
          // The step that would make it slow twice in a row ends as soon as it's clear, rather than reading on.
          readLimitMs: watched && slowReads + 1 >= SLOW_READS_TO_HAND_OVER ? slowLimit : undefined,
          stallMs: run.stallMs ?? STALL_MS,
          progressEveryMs: Math.max(10, Math.min(2000, progressAfter)),
          onProgress: (p) => {
            run.onTokens?.({ read: usage.fresh + usage.cached + Math.round(chars / 3.5), written: usage.output + p.pieces, steps: step })
            if (p.elapsedMs < progressAfter) return
            live = true
            run.onActivity?.({ id: liveId, step: 'tool', done: false, text: progressText(p, readRate ? { tokens: toRead, perSecond: readRate } : undefined) })
          }
        }
      )
    } catch (err) {
      const end = (text: string): void => {
        if (live) run.onActivity?.({ id: liveId, step: 'tool', done: true, ok: false, text })
      }
      if (err instanceof StreamStopped) {
        end(err.why === 'slow-read' ? `Local model still reading after ${Math.round(err.afterMs / 1000)} s` : `Local model stopped writing for ${Math.round(err.afterMs / 1000)} s`)
        if (err.why === 'slow-read') return fail(slowMessage(err.afterMs, lastFull), step, model)
        return fail(
          `The local model stopped responding (nothing for ${Math.round(err.afterMs / 1000)} s part-way through a reply). Hand it to another agent, or try again.`,
          step,
          model
        )
      }
      end('Local model step ended')
      if (run.signal?.aborted) return fail('The local model run was cancelled.', step - 1, model)
      if ((err as Error).name === 'TimeoutError') return outOfTime(step - 1, model)
      return fail(`Couldn't reach ${name} (${(err as Error).message}).`, step - 1, model)
    }
    // Too many requests: wait as the service asks (or longer each time), then send the same step again.
    if (streamed.status === 429 && rateLimited < RATE_LIMIT_TRIES) {
      rateLimited++
      const waitMs = Math.min(60_000, (streamed.retryAfter ?? 5 * 2 ** (rateLimited - 1)) * 1000)
      if (Date.now() + waitMs < run.deadline!) {
        emit({ step: 'tool', text: `${name} says too many requests: waiting ${Math.round(waitMs / 1000)} s and trying again`, ok: false })
        await new Promise((r) => setTimeout(r, waitMs))
        step--
        continue
      }
    }
    rateLimited = 0
    if (streamed.status === 401 || streamed.status === 403) return fail(`${name} turned the API key down (HTTP ${streamed.status}). Check the key in Settings → Models.`, step - 1, model)
    if (streamed.status === 402) return fail(`${name} says the account is out of credit (HTTP 402). Add credit there, or switch the API model off.`, step - 1, model)
    const { reply, firstTokenMs, totalMs } = streamed
    const counts = countsFromChatUsage(reply.usage)
    usage.fresh += counts.fresh
    usage.cached += counts.cached
    usage.output += counts.output
    usage.steps = step
    if (api) {
      const cost = stepCost({ ...counts, cost: reportedCost(reply.usage) }, endpoint.prices)
      costUsd += cost
      addSpend(cost)
      if (run.spend) run.spend.usd += cost
      const spent = run.spend?.usd ?? costUsd
      if (taskLimit > 0 && spent >= taskLimit) {
        return fail(`The API model reached the spending limit for one task (${dollars(spent)}${run.spend ? ', hand-offs included,' : ''} of ${dollars(taskLimit)}; change it in Settings → Models).`, step, model)
      }
      if (spent >= monthLeft) return fail(`The API model reached this month's spending limit (${dollars(settings.apiMonthlyLimit)}; change it in Settings → Models).`, step, model)
    }
    run.onTokens?.({ read: usage.fresh + usage.cached, written: usage.output, steps: step })
    if (live) run.onActivity?.({ id: liveId, step: 'tool', done: true, ok: true, text: stepSummary(firstTokenMs, totalMs, counts.output, toRead) })
    if (reply.error) {
      const message = typeof reply.error === 'string' ? reply.error : (reply.error.message ?? 'unknown error')
      return fail(`${name} refused the request: ${message.slice(0, 300)}`, step, model)
    }
    const choice = reply.choices?.[0]
    const said = (choice?.message?.content ?? '').trim()
    const calls = choice?.message?.tool_calls ?? []
    // Stopped by a limit, not because it had said what it wanted to. A server that doesn't say so is
    // caught by the count: the context is full.
    const cut = choice?.finish_reason === 'length' || (!api && contextKnown && counts.fresh + counts.cached + counts.output >= context - 16)
    cutOff = cut ? cutOff + 1 : 0
    if (cut) emit({ step: 'tool', text: `The local model's reply was cut off after ${counts.output.toLocaleString()} tokens`, ok: false })
    // The reading time: until the first token when it streamed, the whole step otherwise.
    const readMs = firstTokenMs ?? totalMs
    if (firstTokenMs !== undefined && readMs >= 1000 && toRead >= 200) {
      const rate = toRead / (readMs / 1000)
      readRate = readRate ? (readRate + rate) / 2 : rate
    }
    // The writing speed, after the first token (the same figure the step's line shows).
    const writeMs = firstTokenMs === undefined ? 0 : totalMs - firstTokenMs
    if (counts.output >= MIN_MEASURED_TOKENS && writeMs >= MIN_MEASURED_MS) {
      const rate = counts.output / (writeMs / 1000)
      const averaged = writeRate ? (writeRate + rate) / 2 : rate
      writeRates.set(model, averaged)
      setSpeed(averaged)
    }
    const full = (counts.fresh + counts.cached) / context
    if (watched) slowReads = readMs > slowLimit ? slowReads + 1 : 0
    if (calls.length && slowReads >= SLOW_READS_TO_HAND_OVER) return fail(slowMessage(readMs, full), step, model)
    lastFull = full

    // Half a reply is no report: it's asked to go on, in small steps. (Once it has been asked to stop
    // and report, half a report is still better than none.)
    if (cut && cutOff >= MAX_CUT_OFF && !(wrapUp && said && !calls.length)) return cutOffFailed(step, said)
    // LM Studio leaves out a call that was cut off, so this may have been one: a whole file, say.
    if (cut && !calls.length && !wrapUp && !stuckOn) {
      if (said) messages.push({ role: 'assistant', content: said.length > CUT_KEPT_CHARS ? `${said.slice(0, CUT_KEPT_CHARS)}…` : said })
      messages.push({
        role: 'user',
        content: run.readOnly
          ? '(Starwright: your last reply was too long and was cut off, so it was not used. Give your answer again, much shorter. Or, if you still need to look at something, call the tool now.)'
          : '(Starwright: your last reply was too long and was cut off, so it was not used. Don\'t plan at length and don\'t rewrite a whole long file: if there is work left, call the tool for the next small step now, such as one small edit_file. Write a long new file as a first part with write_file, then add the rest with edit_file. If everything is done, reply with a short final report.)'
      })
      // Its next reply needs the room.
      trimmedBefore = full > 0.5 && trimConversation(messages, 2, labels, onTrim) > 0
      continue
    }

    if (!calls.length) {
      if (said) {
        emit({ step: 'say', text: said.split('\n')[0].slice(0, 160) })
        if (wrapUp) return wrappedUp(said, step)
        // Stopped after repeating itself: its report is taken as it is, for Claude to finish.
        // Nothing changed while it went back over the request: the checks still hold.
        const work = stuckOn ? { accept: true as const } : accepted && !editedSince ? { accept: true as const, note: accepted.note } : await checkWork()
        if (run.signal?.aborted) return fail('The local model run was cancelled.', step, model)
        if (!work.accept) {
          emit({ step: 'run', text: fixes < maxFixes && (!fixes || acted) ? `The checks failed: sent back to the local model (${fixes + 1} of ${maxFixes})` : 'The checks still fail', detail: work.failed, ok: false })
          if (fixes >= maxFixes || (fixes && !acted)) {
            return {
              ...fail(`The local model couldn't get its change past the checks (sent back ${fixes} time${fixes === 1 ? '' : 's'}): ${work.failed.replace(/^checks FAILED: /, '').slice(-600)}`, step, model, said),
              fixRounds: fixes
            }
          }
          fixes++
          acted = false
          nudged = false
          lastCall = ''
          repeats = 0
          // Going back over the files to find what's wrong isn't going round in circles.
          reads = new ReadTracker()
          if (accepted) accepted.text += `\n\n${said}`
          messages.push({ role: 'assistant', content: said }, { role: 'user', content: fixPrompt(work.failed, testsBefore === 'failed') })
          continue
        }
        const note = 'note' in work ? work.note : undefined
        if (run.requestCheck && !accepted && !stuckOn && changed.size) {
          accepted = { text: said, note }
          editedSince = false
          acted = false
          nudged = false
          lastCall = ''
          repeats = 0
          probes = 0
          reads = new ReadTracker()
          emit({ step: 'run', text: 'Checking the work against your request, point by point' })
          messages.push({ role: 'assistant', content: said }, { role: 'user', content: run.requestCheck })
          continue
        }
        const all = accepted ? `${accepted.text}\n\n${said}` : said
        const text = stuckOn ? `${all}\n[Starwright stopped the local model repeating ${stuckOn} and asked for this report: check what it says is left.]` : note ? `${all}\n[${note}]` : all
        return { ok: true, text, model, steps: step, usage: { ...usage, model }, blocked, fixRounds: fixes, ...(api ? { costUsd } : {}) }
      }
      if (nudged) return fail('The local model stopped without a report.', step, model)
      nudged = true
      messages.push({ role: 'user', content: run.readOnly ? 'Reply with your answer now, without calling a tool.' : 'Reply with your final report now: what you changed, file by file, and how the checks went.' })
      continue
    }

    // Asked to wrap up after getting stuck, and still calling tools: it really is stuck.
    if (stuckOn) return fail(`The local model got stuck repeating ${stuckOn}.`, step, model)
    // Asked for its report and still working: its time or its leeway has gone.
    if (wrapUp) {
      return fail(
        wrapUp === 'time'
          ? `The local model ran out of time (it kept working when asked for its report).`
          : wrapUp === 'steps'
            ? `The local model used all ${maxSteps} steps without finishing (it kept working when asked for its report).`
            : `The local model kept running commands without changing the project, and didn't stop when asked for its report.`,
        step,
        model,
        said
      )
    }

    messages.push({
      role: 'assistant',
      content: said,
      // Half a call isn't kept: it can be long, and some servers can't read it back.
      tool_calls: cut ? calls.map((c) => (isJson(c.function.arguments) ? c : { ...c, function: { ...c.function, arguments: '{}' } })) : calls
    })
    for (const call of calls) {
      // Stuck earlier in this reply: its remaining calls aren't run (each still needs an answer).
      if (stuckOn) {
        messages.push({ role: 'tool', tool_call_id: call.id, content: 'Not run: you were asked to stop and report.' })
        continue
      }
      let args: Record<string, unknown> = {}
      try {
        args = JSON.parse(call.function.arguments || '{}') as Record<string, unknown>
      } catch {
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: cut
            ? 'Not run: your reply was too long and was cut off in the middle of this call. Do it in smaller pieces: change a file with several small edit_file calls, and write a long new file as a first part with write_file, then add the rest with edit_file.'
            : 'The arguments were not valid JSON. Call the tool again with valid JSON.'
        })
        continue
      }
      // The same call again and again: it's stuck.
      const key = `${call.function.name}:${call.function.arguments}`
      repeats = key === lastCall ? repeats + 1 : 0
      lastCall = key
      // Stuck on one call (on Lazarus, a browser check it had no tools for, after the change itself was
      // done): it isn't run again, and the model is asked for its report rather than failed, so work
      // that's done isn't undone with it.
      if (repeats >= 3) {
        stuckOn = call.function.name
        emit({ step: 'tool', text: `The local model was repeating ${stuckOn}: asked for its report`, ok: false })
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: `Not run: you have made this exact call four times and it won't get you further.`
        })
        continue
      }
      emit({ step: call.function.name === 'run_command' ? 'run' : call.function.name.endsWith('_file') && call.function.name !== 'read_file' ? 'edit' : 'tool', text: `${call.function.name}…` }, false)
      const edits = call.function.name === 'edit_file' || call.function.name === 'write_file'
      const handsOff = call.function.name === 'run_subtask'
      if ((handsOff || (edits && CODE_FILE.test(String(args.path ?? '')))) && maxFixes > 0 && testsBefore === undefined) {
        if (!projectTestScript(run.cwd)) testsBefore = 'none'
        else {
          emit({ step: 'run', text: "Running the project's tests before the first change…" }, false)
          testsBefore = await offTheClock(() => projectTestsNow(run.cwd, run.signal)).catch(() => 'unknown' as const)
          if (testsBefore === 'failed') emit({ step: 'run', text: "The project's tests were already failing before this task", ok: true })
        }
        if (run.signal?.aborted) return fail('The local model run was cancelled.', step, model)
      }
      // Another agent's time isn't this one's.
      const outcome = handsOff ? await offTheClock(() => runTool(call.function.name, args, run)) : await runTool(call.function.name, args, run)
      if (run.signal?.aborted) return fail('The local model run was cancelled.', step, model)
      if (handsOff) {
        for (const file of outcome.files ?? []) {
          changed.add(file)
          editedSince = true
          reads.changed(file)
        }
        probes = 0
        acted = true
        labels.set(call.id, `the result of a hand-off (${String(args.prompt ?? '').split('\n')[0].slice(0, 80)})`)
      }
      /** A command that counts towards being asked to wrap up. */
      let counted = false
      if (outcome.activity.ok && edits) {
        const full = projectPath(run.cwd, args.path)
        const rel = full ? relative(run.cwd, full).replace(/\\/g, '/') : ''
        if (rel) changed.add(rel)
        editedSince = true
        if (rel && !looksLeftOver(rel)) probes = 0
        acted = true
      } else if (call.function.name === 'run_command') {
        acted = true
        counted = !run.commandJob && !runsElsewhere(String(args.command ?? ''))
        if (counted) probes++
      }
      if (outcome.blocked) blocked.push(outcome.blocked)
      emit(outcome.activity)
      let note = repeats === 2 ? '\n(You have made this exact call three times. Try something different.)' : ''
      if (counted && probes === PROBES_NOTED && !wrapUp) {
        note += `\n(Starwright: that's ${PROBES_NOTED} commands in a row without a change to the project. If you know the fix, make it now. If you don't, stop and write your report: what you found and your best explanation, so the next agent can carry on.)`
      }
      const name = call.function.name
      if (name === 'read_file' && outcome.activity.ok) {
        const seen = reads.read(args.path, args.start_line)
        if (seen.stop) {
          return fail(
            `The local model kept reading the same files again (${reads.mostRead()}) instead of making the change: the task needs more than fits in its ${context.toLocaleString()} tokens of context. Hand it to another agent, or split it into smaller tasks.`,
            step,
            model
          )
        }
        if (seen.times === MAX_READS_OF_A_PART) note += `\n(You have now read this ${seen.times} times. Don't read it again: write down in your next reply what you need from it, then make the change.)`
        readOf.set(call.id, { path: args.path, startLine: args.start_line })
        labels.set(call.id, `read_file ${String(args.path)}${Number(args.start_line) > 1 ? ` from line ${Math.floor(Number(args.start_line))}` : ''}`)
      } else if ((name === 'edit_file' || name === 'write_file') && outcome.activity.ok) {
        reads.changed(args.path)
      } else if (name === 'run_command') {
        labels.set(call.id, `the output of run_command ${String(args.command ?? '').split('\n')[0].slice(0, 80)}`)
      } else if (name === 'search' || name === 'list_files') {
        labels.set(call.id, `${name} ${String(args.query ?? args.path ?? '.').slice(0, 80)}`)
      }
      messages.push({ role: 'tool', tool_call_id: call.id, content: `${outcome.text}${note}` })
    }
    if (!stuckOn && !wrapUp && probes >= PROBES_TO_WRAP_UP) {
      wrapUp = 'probing'
      emit({ step: 'tool', text: `The local model ran ${probes} commands without changing the project: asked for its report`, ok: false })
      messages.push({ role: 'user', content: wrapUpPrompt('probing') })
    }
    if (stuckOn) {
      messages.push({
        role: 'user',
        content: `Stop here, without calling any more tools. Reply with your final report: what you changed, file by file, which checks passed, and what you couldn't do or check (the step you were repeating ${stuckOn} on), so Claude can finish it.`
      })
    }

    // Keep the conversation inside the model's context.
    if (!contextKnown && step === 1) {
      // The server loaded it for the first request: now it can say with how much.
      const now = (await lmStudioStatus(base, localServerOf(settings)).catch(() => null))?.models.find((m) => m.id === model)
      if (now?.loaded && now.contextLength) context = now.contextLength
    }
    const prompt = counts.fresh + counts.cached
    trimmedBefore = false
    if (prompt > context * 0.6) trimmedBefore = trimConversation(messages, 6, labels, onTrim) > 0
    if (prompt > context * 0.9) {
      const more = trimConversation(messages, 2, labels, onTrim)
      if (!more) return fail('The task outgrew the local model\'s context. Load the model with a longer context, or hand over a smaller task.', step, model)
      trimmedBefore = true
    }
  }
  return fail(`The local model used all ${maxSteps} steps without finishing.`, maxSteps, model)
}
