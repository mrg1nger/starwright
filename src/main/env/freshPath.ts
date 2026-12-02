import { execFileSync } from 'child_process'
import { join } from 'path'

// A program keeps the PATH it was started with. When an agent installs a tool (winget, an installer,
// setx, pip --user) or the user adds a folder to PATH, Windows saves the new PATH in the registry, but
// Starwright, and everything it starts, kept looking in the old folders: the tool was "not
// recognized" until Starwright restarted, and the next request installed it again. Before each
// request (and a terminal or a Deploy) the folders added to the saved PATH since are added here.

const MACHINE_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'
const USER_KEY = 'HKCU\\Environment'
const MIN_GAP_MS = 10_000

let lastCheck = 0

/** %USERPROFILE%\bin → C:\Users\me\bin, from these variables (unknown ones are left as they are). */
export function expandVars(value: string, env: Record<string, string | undefined>): string {
  const lower = new Map(Object.entries(env).map(([k, v]) => [k.toLowerCase(), v]))
  return value.replace(/%([^%]+)%/g, (whole, name: string) => lower.get(name.toLowerCase()) ?? whole)
}

const norm = (dir: string): string => dir.trim().replace(/[\\/]+$/, '').toLowerCase()

/**
 * The current PATH with the saved folders it lacks added at the end (machine first, then the
 * user's, as Windows orders them). Nothing is removed or reordered; undefined when nothing is new.
 */
export function mergePath(current: string, saved: string[], env: Record<string, string | undefined>): string | undefined {
  const have = new Set(current.split(';').filter(Boolean).map(norm))
  const added: string[] = []
  for (const list of saved) {
    for (const raw of list.split(';')) {
      const dir = expandVars(raw.trim(), env)
      if (!dir || dir.includes('%') || have.has(norm(dir))) continue
      have.add(norm(dir))
      added.push(dir)
    }
  }
  if (!added.length) return undefined
  return [current.replace(/;+$/, ''), ...added].filter(Boolean).join(';')
}

/** The Path value saved under a registry key, or '' if there's none. */
export function parseRegQuery(output: string): string {
  const line = output.split(/\r?\n/).find((l) => /^\s+Path\s+REG_(EXPAND_)?SZ\s/i.test(l))
  return line ? line.replace(/^\s+Path\s+REG_(EXPAND_)?SZ\s+/i, '').trim() : ''
}

function savedPath(key: string): string {
  try {
    // By its full path: this is repairing PATH, so it can't rely on it.
    const reg = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe')
    return parseRegQuery(execFileSync(reg, ['query', key, '/v', 'Path'], { encoding: 'utf-8', windowsHide: true, timeout: 5000 }))
  } catch {
    return ''
  }
}

/**
 * Adds folders that were put on the saved PATH since Starwright started to its own PATH, so what it
 * starts from now on finds newly installed tools. Windows only; checked at most every few seconds.
 * Returns whether the PATH changed.
 */
export function refreshPath(force = false): boolean {
  if (process.platform !== 'win32') return false
  if (!force && Date.now() - lastCheck < MIN_GAP_MS) return false
  lastCheck = Date.now()
  const merged = mergePath(process.env.PATH ?? '', [savedPath(MACHINE_KEY), savedPath(USER_KEY)], process.env)
  if (!merged) return false
  process.env.PATH = merged
  return true
}
