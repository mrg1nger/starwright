import { createHash } from 'crypto'
import { readFile } from 'fs/promises'
import { join } from 'path'
import { memoryDb } from '../memory/paths'
import { markRedone, redoneCandidates } from '../memory/store'

// Whether a hand-off's work was redone: decided when the request ends, from whether the lines it
// added are still there. It used to be "someone changed the same file later in the request", and
// on Lazarus (2026-12-17) that marked 44 of Codex's 81 hand-offs redone, nearly all of them plan
// steps that went on to build on the same file (asciirunner is one 22,000-line file). The track
// record counts redone as bad, so Codex was moved down for bugfixes, features and tests although
// it failed 2 of 81, and the work went to agents that failed more often. Building on a hand-off
// adds lines; redoing it removes or rewrites the ones it added.

/** Lines shorter than this (braces, `End If`, `return`) say nothing about whose work it is. */
const MIN_CHARS = 8
/** At most this many lines are remembered for one file, and for one hand-off. */
const PER_FILE = 300
const PER_HANDOFF = 1000
/** Redone when at least this share of what it added is gone by the end of the request… */
export const REDONE_SHARE = 0.3
/** …and at least this many lines (or all of them, for a smaller hand-off). */
export const REDONE_LINES = 2

const normal = (line: string): string => line.trim().replace(/\s+/g, ' ')
const fingerprint = (line: string): string => createHash('sha1').update(line).digest('hex').slice(0, 12)
const meaningful = (line: string): boolean => line.length >= MIN_CHARS && /[A-Za-z0-9]/.test(line)

/** The path a `+++` line of a unified diff names, or null for a deleted file. */
function diffPath(header: string): string | null {
  let path = header.slice(4).trim()
  if (path === '/dev/null') return null
  if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1)
  return path.replace(/^b\//, '')
}

/**
 * Fingerprints of the meaningful lines a hand-off added, by file, from its diff. Only fingerprints
 * are kept: the hand-off records live in memory, which is backed up, and the code needn't be.
 */
export function addedLinesOf(diff: string): Record<string, string[]> {
  const out: Record<string, Set<string>> = {}
  let file: string | null = null
  let kept = 0
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) {
      file = diffPath(line)
      continue
    }
    if (!file || !line.startsWith('+') || kept >= PER_HANDOFF) continue
    const text = normal(line.slice(1))
    if (!meaningful(text)) continue
    const set = (out[file] ??= new Set())
    if (set.size >= PER_FILE || set.has(fingerprint(text))) continue
    set.add(fingerprint(text))
    kept++
  }
  return Object.fromEntries(Object.entries(out).map(([path, set]) => [path, [...set]]))
}

/** How many of a hand-off's added lines are no longer in the project's files. */
export async function missingLines(projectPath: string, added: Record<string, string[]>): Promise<{ total: number; missing: number }> {
  let total = 0
  let missing = 0
  for (const [path, prints] of Object.entries(added)) {
    const text = await readFile(join(projectPath, path), 'utf8').catch(() => '')
    const now = new Set(text.split(/\r?\n/).map(normal).filter(meaningful).map(fingerprint))
    total += prints.length
    missing += prints.filter((p) => !now.has(p)).length
  }
  return { total, missing }
}

export function isRedone({ total, missing }: { total: number; missing: number }): boolean {
  return total > 0 && missing >= Math.min(REDONE_LINES, total) && missing / total >= REDONE_SHARE
}

/** At the end of a request: marks its finished hand-offs whose work was since removed or rewritten. */
export async function settleRedone(projectPath: string, projectId: string, sinceIso: string): Promise<number> {
  const db = memoryDb()
  let marked = 0
  for (const candidate of redoneCandidates(db, projectId, sinceIso)) {
    if (isRedone(await missingLines(projectPath, candidate.added))) {
      markRedone(db, candidate.id)
      marked++
    }
  }
  return marked
}
