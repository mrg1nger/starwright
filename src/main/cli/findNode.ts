import { execFile } from 'child_process'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

let nodePath: string | null | undefined

/** The Node on the PATH (Codex's hook runs with "node"), or null. */
export async function findNode(): Promise<string | null> {
  if (nodePath !== undefined) return nodePath
  try {
    const { stdout } = await execFileAsync(process.platform === 'win32' ? 'where' : 'which', ['node'], { timeout: 5_000, windowsHide: true })
    nodePath = stdout.split(/\r?\n/).map((l) => l.trim()).find((l) => l && (process.platform !== 'win32' || l.toLowerCase().endsWith('.exe'))) ?? null
  } catch {
    nodePath = null
  }
  return nodePath
}
