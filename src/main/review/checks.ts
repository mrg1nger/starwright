import { execFile, spawn } from 'child_process'
import { existsSync, readFileSync, statSync } from 'fs'
import { extname, join } from 'path'
import { promisify } from 'util'
import { trackChild } from '../cli/codexExec'
import { helperTempEnv } from '../delegation/helperTemp'

const execFileAsync = promisify(execFile)

const TEST_TIMEOUT_MS = 90_000
const MAX_SYNTAX_FILES = 25
const MAX_FILE_BYTES = 500_000

/** Files the automatic checks are worth running for: code and config, not docs or pictures. */
export const CODE_FILE = /\.(m?[jt]sx?|c[jt]s|json|vue|svelte|astro|py|go|rs|java|kt|cs|c|cc|cpp|h|hpp|rb|php|swift|dart|lua|sh|ps1|html?|css|scss|sass|less|toml|ya?ml)$/i

/** How much of a failing test run is passed on, by default. */
const TAIL_CHARS = 700

export interface CheckOptions {
  /** Passes on this much of a failing test run (its end, where test runners list the failures). */
  tailChars?: number
  /** false: only the syntax and JSON checks. */
  tests?: boolean
  /** Ends the test run when aborted. */
  signal?: AbortSignal
}

export interface CheckOutcome {
  /** true: everything checked passed; false: something failed; null: nothing applicable to check. */
  ok: boolean | null
  /** One short line per thing checked, ready to show an agent. */
  summary: string
}

// Node reports a project script written as an ES module (import/export) as a
// syntax error when it's checked as a plain script; that's not a real error.
const LOOKS_LIKE_MODULE = /Cannot use import statement|Unexpected token 'export'|Cannot use 'import.meta'|await is only valid/i

async function checkScriptSyntax(projectPath: string, rel: string): Promise<string | null> {
  const full = join(projectPath, rel)
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  try {
    await execFileAsync(process.execPath, ['--check', full], { env, windowsHide: true, timeout: 15_000 })
    return null
  } catch (err) {
    const message = String((err as { stderr?: string }).stderr ?? (err as Error).message)
    if (LOOKS_LIKE_MODULE.test(message)) {
      // Try again as a module, from stdin.
      try {
        await new Promise<void>((resolve, reject) => {
          const child = spawn(process.execPath, ['--input-type=module', '--check'], { env, windowsHide: true })
          let stderr = ''
          child.stderr.on('data', (c: Buffer) => (stderr += c.toString()))
          child.on('error', reject)
          child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(stderr))))
          child.stdin.end(readFileSync(full))
        })
        return null
      } catch (moduleErr) {
        return `${rel}${errorPlace(String((moduleErr as Error).message))}: ${firstErrorLine(String((moduleErr as Error).message))}`
      }
    }
    return `${rel}${errorPlace(message)}: ${firstErrorLine(message)}`
  }
}

/** " line 12" from Node's "C:\\project\\a.js:12" or "[stdin]:12" (the first line of a syntax error), or ''. */
function errorPlace(message: string): string {
  const at = message.match(/^(?:.*\.[cm]?js|\[stdin\]|file:.*):(\d+)\s*$/m)
  return at ? ` line ${at[1]}` : ''
}

/** What stops one script or JSON file from being read at all, or null (also for files this can't check). */
export async function syntaxProblem(projectPath: string, rel: string): Promise<string | null> {
  const type = extname(rel).toLowerCase()
  try {
    if (statSync(join(projectPath, rel)).size > MAX_FILE_BYTES) return null
  } catch {
    return null
  }
  if (type === '.json') return checkJson(projectPath, rel)
  return ['.js', '.mjs', '.cjs'].includes(type) ? checkScriptSyntax(projectPath, rel) : null
}

function firstErrorLine(message: string): string {
  const lines = message.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  return (lines.find((l) => /Error/.test(l)) ?? lines[0] ?? 'syntax error').slice(0, 200)
}

function checkJson(projectPath: string, rel: string): string | null {
  try {
    JSON.parse(readFileSync(join(projectPath, rel), 'utf-8'))
    return null
  } catch (err) {
    return `${rel}: invalid JSON (${(err as Error).message.slice(0, 120)})`
  }
}

/** The project's own test command, if it has one, and why it can't be run when it can't. */
export function projectTestScript(projectPath: string): { command: string; blockedReason?: string } | null {
  const pkgPath = join(projectPath, 'package.json')
  if (!existsSync(pkgPath)) return null
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as {
      scripts?: Record<string, string>
      dependencies?: object
      devDependencies?: object
    }
    const script = pkg.scripts?.test
    // npm's default placeholder isn't a test.
    if (!script || /no test specified/i.test(script)) return null
    const hasDeps = Object.keys(pkg.dependencies ?? {}).length + Object.keys(pkg.devDependencies ?? {}).length > 0
    if (hasDeps && !existsSync(join(projectPath, 'node_modules'))) {
      return { command: 'npm test', blockedReason: 'dependencies are not installed yet' }
    }
    return { command: 'npm test' }
  } catch {
    return null
  }
}

/**
 * The end of a test run's output, without the test runner's own stack lines: they come last, and
 * with them in, what was kept was often only them and not the failure (found on the calibration,
 * 2026-12-13).
 */
export function testTail(output: string, chars = TAIL_CHARS): string {
  return output
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split(/\r?\n/)
    .filter((line) => !/^\s*(at |async ).*(node:internal|[\\/]node_modules[\\/])/.test(line))
    .join('\n')
    .trim()
    .slice(-chars)
}

/** The project's tests as they are now: 'unknown' when they can't be run or don't finish. */
export async function projectTestsNow(projectPath: string, signal?: AbortSignal): Promise<'passed' | 'failed' | 'none' | 'unknown'> {
  const test = projectTestScript(projectPath)
  if (!test) return 'none'
  if (test.blockedReason) return 'unknown'
  const run = await runProjectTests(projectPath, { signal })
  return run.timedOut ? 'unknown' : run.passed ? 'passed' : 'failed'
}

function runProjectTests(projectPath: string, options: CheckOptions = {}): Promise<{ passed: boolean; tail: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32'
    // A fixed command line, never built from project or user text.
    const child = trackChild(
      spawn(isWin ? 'cmd.exe' : 'sh', isWin ? ['/d', '/s', '/c', 'npm test'] : ['-c', 'npm test'], {
        cwd: projectPath,
        windowsHide: true,
        // NODE_TEST_CONTEXT (set when VibeApp itself runs under a test runner) makes a
        // project's `node --test` report to that runner and exit 0 even when tests fail.
        // A private temp folder: a test's clean-up can't empty the real one (see helperTemp).
        env: { ...process.env, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1', NODE_TEST_CONTEXT: undefined, ...helperTempEnv(projectPath) }
      })
    )
    let output = ''
    let done = false
    const finish = (passed: boolean, timedOut: boolean): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', stop)
      resolve({ passed, tail: testTail(output, options.tailChars), timedOut })
    }
    const append = (chunk: Buffer): void => {
      output = (output + chunk.toString('utf-8')).slice(-20_000)
    }
    child.stdout.on('data', append)
    child.stderr.on('data', append)
    child.on('error', () => finish(false, false))
    child.on('exit', (code) => finish(code === 0, false))
    const stop = (): void => {
      if (child.pid) {
        if (isWin) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
        else child.kill()
      }
      finish(false, true)
    }
    const timer = setTimeout(stop, TEST_TIMEOUT_MS)
    if (options.signal?.aborted) stop()
    else options.signal?.addEventListener('abort', stop, { once: true })
  })
}

/**
 * Quick, local checks on files an agent just changed: script syntax, JSON
 * validity, and the project's own `npm test` if it has one. Cheap for
 * VibeApp to run and much cheaper than an agent spending turns reading the
 * files back to be sure.
 */
export async function verifyChanges(projectPath: string, changed: string[], options: CheckOptions = {}): Promise<CheckOutcome> {
  const passes: string[] = []
  const failures: string[] = []

  const scripts = changed
    .filter((p) => ['.js', '.mjs', '.cjs'].includes(extname(p).toLowerCase()))
    .filter((p) => {
      try {
        return statSync(join(projectPath, p)).size <= MAX_FILE_BYTES
      } catch {
        return false // deleted
      }
    })
    .slice(0, MAX_SYNTAX_FILES)
  if (scripts.length) {
    const results = await Promise.all(scripts.map((p) => checkScriptSyntax(projectPath, p)))
    const bad = results.filter((r): r is string => r !== null)
    failures.push(...bad.map((b) => `syntax error in ${b}`))
    if (scripts.length > bad.length) passes.push(`syntax OK in ${scripts.length - bad.length} script file${scripts.length - bad.length === 1 ? '' : 's'}`)
  }

  const jsonFiles = changed.filter((p) => extname(p).toLowerCase() === '.json' && existsSync(join(projectPath, p)))
  for (const p of jsonFiles.slice(0, 10)) {
    const problem = checkJson(projectPath, p)
    if (problem) failures.push(problem)
  }
  if (jsonFiles.length && !failures.some((f) => f.includes('invalid JSON'))) passes.push(`${jsonFiles.length} JSON file${jsonFiles.length === 1 ? '' : 's'} valid`)

  // Don't run the project's tests on top of a syntax error: it would only repeat it.
  if (!failures.length && changed.length && options.tests !== false) {
    const test = projectTestScript(projectPath)
    if (test?.blockedReason) {
      passes.push(`npm test skipped (${test.blockedReason})`)
    } else if (test) {
      const run = await runProjectTests(projectPath, options)
      if (run.timedOut) failures.push(`npm test did not finish within ${TEST_TIMEOUT_MS / 1000}s`)
      else if (!run.passed) failures.push(`npm test failed:\n${run.tail}`)
      else passes.push('npm test passed')
    }
  }

  if (failures.length) return { ok: false, summary: `checks FAILED: ${failures.join('; ')}` }
  if (passes.length) return { ok: true, summary: `checks passed: ${passes.join(', ')}` }
  return { ok: null, summary: '' }
}
