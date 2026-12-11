import { execFileSync } from 'child_process'
import { randomUUID } from 'crypto'
import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { RunRecipe, RunResult, RunState } from '@shared/types'
import { PtySession } from '../pty/ptySession'
import { secretEnv } from '../secrets/vault'
import { trimBacklog } from '../pty/projectTerminal'

// The Run view: for projects that aren't web pages (command-line apps and scripts), the preview runs
// the program in a terminal instead. Each project keeps a few saved runs (a command, and optionally
// what to type into it); the chosen one can run again by itself after each request that changes files,
// like a web preview reloading. The end of each run's output is kept, so the next one can say what
// changed and the user can hand it to Claude.

/** A run started by itself (after a request) is stopped after this long: it may be waiting for input. */
export const AUTO_RUN_TIMEOUT_MS = 60_000
/** The end of a run's output kept as plain text (for Claude and for "what changed"). */
const OUTPUT_CHARS = 20_000
const MAX_RUNS = 12
const MAX_COMMAND = 2000
const MAX_INPUT = 4000

interface Stored {
  runs: RunRecipe[]
  selected?: string
  last: Record<string, RunResult>
  /** A run was made from the guess once: not again (the user may have removed it). */
  guessed?: boolean
}

const dir = (): string => {
  const d = join(app.getPath('userData'), 'runs')
  if (!existsSync(d)) mkdirSync(d, { recursive: true })
  return d
}
const file = (projectId: string): string => join(dir(), `${projectId.replace(/[^A-Za-z0-9_-]/g, '_')}.json`)

function load(projectId: string): Stored {
  try {
    const data = JSON.parse(readFileSync(file(projectId), 'utf-8')) as Partial<Stored>
    return { runs: Array.isArray(data.runs) ? data.runs : [], selected: data.selected, last: data.last ?? {}, guessed: data.guessed }
  } catch {
    return { runs: [], last: {} }
  }
}

function save(projectId: string, stored: Stored): void {
  writeFileSync(file(projectId), JSON.stringify(stored, null, 2), 'utf-8')
}

// ---- what to run --------------------------------------------------------------------------

const PY_MAIN = ['main.py', 'app.py', 'cli.py', 'run.py', '__main__.py']
const JS_MAIN = ['index.js', 'main.js', 'cli.js', 'app.js', 'index.mjs', 'main.mjs', 'cli.mjs']

/** A command that likely runs the project, from the files in its folder; null when there's no good guess. */
export function guessRunCommand(projectPath: string): string | null {
  const has = (name: string): boolean => existsSync(join(projectPath, name))
  let names: string[] = []
  try {
    names = readdirSync(projectPath)
  } catch {
    return null
  }
  const ext = (e: string): string[] => names.filter((n) => n.toLowerCase().endsWith(e))
  const quote = (name: string): string => (/^[\w.\-/]+$/.test(name) ? name : `"${name}"`)

  if (has('package.json')) {
    try {
      const pkg = JSON.parse(readFileSync(join(projectPath, 'package.json'), 'utf-8')) as {
        bin?: string | Record<string, string>
        main?: string
        scripts?: Record<string, string>
      }
      const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin ? Object.values(pkg.bin)[0] : undefined
      if (bin && has(bin)) return `node ${quote(bin)}`
      if (pkg.scripts?.start) return 'npm start'
      if (pkg.main && has(pkg.main)) return `node ${quote(pkg.main)}`
    } catch {
      // fall through to the files
    }
  }
  if (has('Cargo.toml')) return 'cargo run'
  if (has('go.mod')) return 'go run .'
  if (ext('.csproj').length || ext('.fsproj').length) return 'dotnet run'
  const py = PY_MAIN.find(has)
  if (py) return `python ${py}`
  if (has('pyproject.toml')) {
    // [project.scripts] name = "pkg.module:main": run the module.
    const toml = readFileSync(join(projectPath, 'pyproject.toml'), 'utf-8')
    const script = /\[project\.scripts\][^[]*?\n\s*[\w-]+\s*=\s*"([\w.]+):/m.exec(toml)?.[1]
    if (script) return `python -m ${script}`
  }
  const js = JS_MAIN.find(has)
  if (js) return `node ${js}`
  const pys = ext('.py').filter((n) => !/^(test_|setup\.py$|conftest\.py$)/i.test(n))
  if (pys.length === 1) return `python ${quote(pys[0])}`
  const ps = ext('.ps1')
  if (ps.length === 1) return `powershell -NoProfile -ExecutionPolicy Bypass -File ${quote(ps[0])}`
  const sh = ext('.sh')
  if (sh.length === 1) return `bash ${quote(sh[0])}`
  const bat = [...ext('.bat'), ...ext('.cmd')]
  if (bat.length === 1) return `cmd /c ${quote(bat[0])}`
  return null
}

// ---- saved runs ---------------------------------------------------------------------------

/** The project's runs. With none saved yet, one is made from the guess (if there is one). */
export function getRuns(projectId: string, projectPath: string): RunState {
  const stored = load(projectId)
  if (!stored.runs.length && !stored.guessed) {
    const guess = guessRunCommand(projectPath)
    if (guess) {
      const run: RunRecipe = { id: randomUUID(), name: 'Run', command: guess, auto: true, guessed: true }
      stored.runs = [run]
      stored.selected = run.id
      stored.guessed = true
      save(projectId, stored)
    }
  }
  const active = byProject.get(projectId)
  return {
    runs: stored.runs,
    selected: stored.runs.some((r) => r.id === stored.selected) ? stored.selected : stored.runs[0]?.id,
    last: stored.last,
    active: active && !active.exited ? { id: active.id, runId: active.runId, startedAt: active.startedAt, auto: active.auto } : null
  }
}

/** Checks and saves a run (new when it has no id or an unknown one). Throws a plain-words error. */
export function saveRun(projectId: string, projectPath: string, input: Partial<RunRecipe>): RunState {
  const command = String(input.command ?? '').trim()
  if (!command) throw new Error('Type the command that runs your program.')
  if (command.length > MAX_COMMAND) throw new Error('That command is too long.')
  if (/[\r\n]/.test(command)) throw new Error('Put the command on one line (use the typed input for what it asks).')
  const stored = load(projectId)
  const existing = stored.runs.find((r) => r.id === input.id)
  if (!existing && stored.runs.length >= MAX_RUNS) throw new Error(`Up to ${MAX_RUNS} saved runs; remove one first.`)
  const run: RunRecipe = {
    id: existing?.id ?? randomUUID(),
    name: String(input.name ?? '').trim().slice(0, 60) || 'Run',
    command,
    input: String(input.input ?? '').slice(0, MAX_INPUT) || undefined,
    auto: input.auto !== false
  }
  stored.runs = existing ? stored.runs.map((r) => (r.id === run.id ? run : r)) : [...stored.runs, run]
  // The command changed: the old output says nothing about this one.
  if (existing && existing.command !== run.command) delete stored.last[run.id]
  stored.selected = run.id
  save(projectId, stored)
  return getRuns(projectId, projectPath)
}

export function deleteRun(projectId: string, projectPath: string, runId: string): RunState {
  const stored = load(projectId)
  stored.runs = stored.runs.filter((r) => r.id !== runId)
  delete stored.last[runId]
  if (stored.selected === runId) stored.selected = stored.runs[0]?.id
  save(projectId, stored)
  return getRuns(projectId, projectPath)
}

export function selectRun(projectId: string, runId: string): void {
  const stored = load(projectId)
  if (stored.runs.some((r) => r.id === runId)) {
    stored.selected = runId
    save(projectId, stored)
  }
}

// ---- running ------------------------------------------------------------------------------

interface ActiveRun {
  id: string
  projectId: string
  runId: string
  command: string
  session: PtySession
  startedAt: string
  auto: boolean
  backlog: string
  plain: string
  exited: boolean
  stopped: boolean
  timedOut: boolean
  timer?: ReturnType<typeof setTimeout>
}

const byProject = new Map<string, ActiveRun>()
/** The project's files at each run's last start (a tree id), by project, run and what it runs. */
const lastTree = new Map<string, string>()
const byId = new Map<string, ActiveRun>()

export interface RunEvents {
  data: (id: string, data: string) => void
  /** A run ended: its result (with what changed since the run before). */
  exit: (projectId: string, id: string, result: RunResult) => void
}

/** Terminal output as plain text: no colours or cursor moves, one kind of line break. */
export function plainOutput(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '')
      // A cursor moved forward stands for spaces ("Which item?", a step right, then what's typed).
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\[(\d*)C/g, (_m, n: string) => ' '.repeat(Math.min(200, Number(n) || 1)))
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b[=>()][0-9A-Za-z]?/g, '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
      .replace(/\n{3,}/g, '\n\n')
  )
}

/**
 * How a run's output differs from the run before: lines that are new, and lines that are gone.
 * Distinct lines only: the terminal redraws its screen when it's resized, which repeats lines.
 */
export function outputChange(before: string, after: string): { added: number; removed: number } {
  const lines = (text: string): Set<string> => new Set(text.split('\n').map((l) => l.trim()).filter(Boolean))
  const a = lines(before)
  const b = lines(after)
  return { added: [...b].filter((l) => !a.has(l)).length, removed: [...a].filter((l) => !b.has(l)).length }
}

function shellFor(command: string): { file: string; args: string[] } {
  // PowerShell's -Command ends with 1 for any failure; the program's own exit code is what's worth showing.
  // On its own line, so a comment at the end of the command can't swallow it.
  if (process.platform === 'win32') {
    const keepCode = '$ok = $?; if ($LASTEXITCODE) { exit $LASTEXITCODE } elseif (-not $ok) { exit 1 } else { exit 0 }'
    return { file: 'powershell.exe', args: ['-NoLogo', '-NoProfile', '-Command', `${command}\n${keepCode}`] }
  }
  return { file: process.env.SHELL && existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/bash', args: ['-lc', command] }
}

/** Runs a saved run in the project folder (stopping one already running). Returns the terminal's id. */
export function startRun(
  projectId: string,
  projectPath: string,
  runId: string,
  events: RunEvents,
  /** tree: the project's files now (a snapshot's tree), so a run going by itself can skip when nothing changed. */
  options: { cols?: number; rows?: number; auto?: boolean; tree?: string } = {}
): { id: string | null } {
  const run = load(projectId).runs.find((r) => r.id === runId)
  if (!run) throw new Error('That run is no longer saved.')
  const key = `${projectId}:${runId}:${run.command}:${run.input ?? ''}`
  // After a question, or anything else that changed no files: the same program, the same output.
  if (options.auto && options.tree && lastTree.get(key) === options.tree) return { id: null }
  if (options.tree) lastTree.set(key, options.tree)
  stopRun(projectId)
  selectRun(projectId, runId)

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...secretEnv(projectId),
    TERM: 'xterm-256color',
    // Python holds its output back when it isn't a console it recognises; show it as it comes.
    PYTHONUNBUFFERED: '1',
    PYTHONIOENCODING: 'utf-8'
  }
  delete env.ELECTRON_RUN_AS_NODE
  const id = randomUUID()
  const { file: shell, args } = shellFor(run.command)
  const session = new PtySession(id, { file: shell, args, cwd: projectPath, env, direct: true, cols: options.cols ?? 100, rows: options.rows ?? 24 })
  const active: ActiveRun = {
    id,
    projectId,
    runId,
    command: run.command,
    session,
    startedAt: new Date().toISOString(),
    auto: !!options.auto,
    backlog: '',
    plain: '',
    exited: false,
    stopped: false,
    timedOut: false
  }
  byProject.set(projectId, active)
  byId.set(id, active)
  session.on('data', (data: string) => {
    active.backlog = trimBacklog(active.backlog + data, 200_000)
    active.plain = (active.plain + data).slice(-OUTPUT_CHARS * 3)
    events.data(id, data)
  })
  session.on('exit', (exitCode: number) => {
    active.exited = true
    if (active.timer) clearTimeout(active.timer)
    // Let go of the terminal itself (on Windows its console otherwise stays open).
    setTimeout(() => {
      try {
        session.dispose()
      } catch {
        // already gone
      }
    }, 100)
    byId.delete(id)
    if (byProject.get(projectId) === active) byProject.delete(projectId)
    const output = plainOutput(active.plain).trim().slice(-OUTPUT_CHARS)
    const stored = load(projectId)
    const previous = stored.last[runId]
    const result: RunResult = {
      runId,
      command: active.command,
      exitCode: active.stopped || active.timedOut ? null : exitCode,
      startedAt: active.startedAt,
      durationMs: Date.now() - Date.parse(active.startedAt),
      output,
      ...(active.stopped ? { stopped: true } : {}),
      ...(active.timedOut ? { timedOut: true } : {}),
      ...(active.auto ? { auto: true } : {}),
      // Compared only with a run of the same command that finished on its own.
      ...(previous && previous.command === active.command ? { previousOutput: previous.output, changed: outputChange(previous.output, output) } : {})
    }
    // A stopped run is kept for showing, but the next one is compared with the last complete one.
    if (!active.stopped && !active.timedOut) {
      stored.last[runId] = { ...result, previousOutput: undefined, changed: undefined }
      if (stored.runs.some((r) => r.id === runId)) save(projectId, stored)
    }
    events.exit(projectId, id, result)
  })
  // What the user saved to type into it, a line at a time, once it has started.
  if (run.input) {
    const lines = run.input.replace(/\r\n/g, '\n').split('\n')
    if (lines[lines.length - 1] === '') lines.pop()
    setTimeout(() => {
      for (const line of lines) if (!active.exited) session.write(`${line}\r`)
    }, 400)
  }
  if (active.auto) {
    active.timer = setTimeout(() => {
      active.timedOut = true
      kill(active)
    }, AUTO_RUN_TIMEOUT_MS)
  }
  return { id }
}

function kill(active: ActiveRun): void {
  if (active.exited) return
  if (process.platform === 'win32' && active.session.pid) {
    try {
      execFileSync('taskkill', ['/pid', String(active.session.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 10_000 })
    } catch {
      // already gone
    }
  }
  try {
    active.session.dispose()
  } catch {
    // already gone
  }
}

/** Stops the project's run, if one is running (its result is reported as stopped). */
export function stopRun(projectId: string): void {
  const active = byProject.get(projectId)
  if (!active || active.exited) return
  active.stopped = true
  kill(active)
}

/** The running run's output so far, for a screen that opens the Run view while it runs. */
export function runBacklog(id: string): string {
  return byId.get(id)?.backlog ?? ''
}

export function writeRun(id: string, data: string): void {
  const active = byId.get(id)
  if (active && !active.exited) active.session.write(data)
}

export function resizeRun(id: string, cols: number, rows: number): void {
  const active = byId.get(id)
  if (!active || active.exited) return
  const c = Math.max(10, Math.min(500, Math.floor(cols)))
  const r = Math.max(2, Math.min(200, Math.floor(rows)))
  if (Number.isFinite(c) && Number.isFinite(r)) active.session.resize(c, r)
}

/** On quit: nothing keeps running after Starwright is closed. */
export function stopAllRuns(): void {
  for (const active of [...byId.values()]) {
    active.stopped = true
    kill(active)
  }
}
