import { execFile } from 'child_process'
import { rmSync } from 'fs'
import { isAbsolute, join } from 'path'
import { randomUUID } from 'crypto'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

// Dependency folders are huge, regenerable, and not something "undo" should
// ever touch -- even in a project whose .gitignore forgot them.
// As glob pathspecs: the plain `:(exclude)node_modules` made `git add` stop with "paths are ignored
// by one of your .gitignore files" (exit 1) in any project whose .gitignore lists node_modules too,
// so after a project's first npm install every snapshot failed (no Undo, no Codex review).
const EXCLUDES = ['node_modules', '.venv', 'venv', '__pycache__']
export const EXCLUDE_PATHSPECS = EXCLUDES.map((d) => `:(exclude,glob)**/${d}/**`)

// Snapshots are commits outside any branch, so they need no configured identity.
const IDENTITY_ENV = {
  GIT_AUTHOR_NAME: 'Starwright',
  GIT_AUTHOR_EMAIL: 'vibeapp@local',
  GIT_COMMITTER_NAME: 'Starwright',
  GIT_COMMITTER_EMAIL: 'vibeapp@local'
}

async function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  // Snapshots must hold files byte for byte. With core.autocrlf on (the usual
  // Windows setup) git would store LF and write CRLF back on restore, so Undo
  // turned every Unix-style file it touched into a Windows-style one (breaking
  // shell scripts deployed to Linux, and making git show whole-file changes).
  const { stdout } = await execFileAsync('git', ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', ...args], {
    cwd,
    env: env ? { ...process.env, ...env } : process.env,
    windowsHide: true,
    timeout: 60_000,
    maxBuffer: 16 * 1024 * 1024
  })
  return stdout.trim()
}

/**
 * Records the project's current files (everything git would see, tracked or
 * not, minus ignored files) as a commit that isn't on any branch, so taking
 * one before every chat message doesn't clutter the checkpoint history. The
 * user's real index and working tree are never touched: the commit is built
 * from a throwaway index file. A ref under refs/vibeapp keeps it from being
 * garbage-collected.
 */
export async function takeSnapshot(projectPath: string, label: string): Promise<string> {
  let gitDir = await git(projectPath, ['rev-parse', '--git-dir'])
  if (!isAbsolute(gitDir)) gitDir = join(projectPath, gitDir)
  // A fresh index, so every file is read as it is on disk. Starting from the
  // real index was quicker (git reuses its cached entries), but with
  // core.autocrlf on those entries hold the committed, LF-normalised version
  // of an unchanged file, and Undo then wrote a Windows-style file back with
  // Unix line endings.
  const tempIndex = join(gitDir, `vibeapp-index-${randomUUID()}`)
  const env = { GIT_INDEX_FILE: tempIndex, ...IDENTITY_ENV }
  try {
    await git(projectPath, ['add', '-A', '--', '.', ...EXCLUDE_PATHSPECS], env)
    const tree = await git(projectPath, ['write-tree'], env)
    const head = await git(projectPath, ['rev-parse', '--verify', '-q', 'HEAD']).catch(() => '')
    const commit = await git(
      projectPath,
      ['commit-tree', tree, ...(head ? ['-p', head] : []), '-m', `VibeApp snapshot: ${label.slice(0, 200)}`],
      env
    )
    await git(projectPath, ['update-ref', `refs/vibeapp/snapshots/${commit}`, commit])
    return commit
  } finally {
    rmSync(tempIndex, { force: true })
  }
}

// Generated files that bloat a diff without saying anything about the change.
const NOISY_FILES = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', '*.min.js', '*.map']

/** Paths that differ between two snapshots (lockfiles and generated files left out). */
export async function changedFiles(projectPath: string, from: string, to: string): Promise<string[]> {
  const out = await git(projectPath, [
    'diff',
    '--name-only',
    from,
    to,
    '--',
    '.',
    ...NOISY_FILES.flatMap((f) => [`:(exclude)${f}`, `:(exclude)**/${f}`])
  ])
  return out ? out.split('\n').filter(Boolean) : []
}

export interface FileChange {
  path: string
  added: number
  removed: number
}

/** Files that differ between two snapshots, with lines added and removed (binary files count as 0). */
export async function changeStats(projectPath: string, from: string, to: string): Promise<FileChange[]> {
  const out = await git(projectPath, [
    'diff',
    '--numstat',
    from,
    to,
    '--',
    '.',
    ...NOISY_FILES.flatMap((f) => [`:(exclude)${f}`, `:(exclude)**/${f}`])
  ])
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [added, removed, ...rest] = line.split('\t')
      return { path: rest.join('\t'), added: Number(added) || 0, removed: Number(removed) || 0 }
    })
}

/** Files in the second snapshot that weren't in the first. */
export async function addedFiles(projectPath: string, from: string, to: string): Promise<string[]> {
  const out = await git(projectPath, ['diff', '--name-only', '--diff-filter=A', from, to, '--', '.'])
  return out.split('\n').filter(Boolean)
}

/**
 * What changed in the project since a snapshot, without recording a new one: lines added and
 * removed per file, and the files deleted. Built from a throwaway index, like takeSnapshot.
 */
export async function changesSince(
  projectPath: string,
  snapshot: string
): Promise<{ changes: FileChange[]; gone: string[]; takenAt: string }> {
  if (!/^[0-9a-f]{40,64}$/.test(snapshot)) throw new Error('Invalid snapshot id.')
  let gitDir = await git(projectPath, ['rev-parse', '--git-dir'])
  if (!isAbsolute(gitDir)) gitDir = join(projectPath, gitDir)
  const tempIndex = join(gitDir, `vibeapp-index-${randomUUID()}`)
  const env = { GIT_INDEX_FILE: tempIndex, ...IDENTITY_ENV }
  try {
    await git(projectPath, ['add', '-A', '--', '.', ...EXCLUDE_PATHSPECS], env)
    const tree = await git(projectPath, ['write-tree'], env)
    const noisy = NOISY_FILES.flatMap((f) => [`:(exclude)${f}`, `:(exclude)**/${f}`])
    const numstat = await git(projectPath, ['diff', '--numstat', '--no-renames', snapshot, tree, '--', '.', ...noisy])
    const deleted = await git(projectPath, ['diff', '--name-only', '--no-renames', '--diff-filter=D', snapshot, tree, '--', '.', ...noisy])
    const changes = numstat
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [added, removed, ...rest] = line.split('\t')
        return { path: rest.join('\t'), added: Number(added) || 0, removed: Number(removed) || 0 }
      })
    // When the snapshot was taken: the request's start.
    const takenAt = new Date(await git(projectPath, ['show', '-s', '--format=%cI', snapshot])).toISOString()
    return { changes, gone: deleted ? deleted.split('\n').filter(Boolean) : [], takenAt }
  } finally {
    rmSync(tempIndex, { force: true })
  }
}

/** The code change between two snapshots, as a unified diff (lockfiles left out). */
export async function diffSnapshots(projectPath: string, from: string, to: string): Promise<string> {
  return git(projectPath, [
    'diff',
    '--no-color',
    '--unified=3',
    from,
    to,
    '--',
    '.',
    ...NOISY_FILES.flatMap((f) => [`:(exclude)${f}`, `:(exclude)**/${f}`])
  ])
}

export interface RestoreResult {
  /** Snapshot of the files just before restoring, so the restore can be undone too. */
  redoSnapshot: string
  changedFiles: string[]
}

/**
 * Puts the project's files back exactly as they were in a snapshot: changed
 * files are restored, deleted ones come back, and files created since are
 * removed. Ignored files (and dependency folders) are left alone. Takes a
 * snapshot first, so every restore can itself be reversed.
 */
export async function restoreSnapshot(projectPath: string, snapshot: string): Promise<RestoreResult> {
  if (!/^[0-9a-f]{40,64}$/.test(snapshot)) throw new Error('Invalid snapshot id.')
  const redoSnapshot = await takeSnapshot(projectPath, 'before undo')
  const changed = await git(projectPath, ['diff', '--name-only', snapshot, redoSnapshot])
  const changedFiles = changed ? changed.split('\n') : []
  if (changedFiles.length === 0) return { redoSnapshot, changedFiles }

  // Make both the index and working tree match the snapshot (this also
  // deletes tracked files that aren't in it)...
  await git(projectPath, ['restore', `--source=${snapshot}`, '--staged', '--worktree', '--', ':/'])
  // ...then remove files created since, which are now untracked. Everything
  // that existed at snapshot time is in the index, so clean can't touch it.
  await git(projectPath, ['clean', '-fdq', ...EXCLUDES.flatMap((d) => ['-e', d]), '--', ':/'])
  // Leave the index matching the last real commit again, as the user had it.
  await git(projectPath, ['reset', '-q']).catch(() => undefined)
  return { redoSnapshot, changedFiles }
}

/**
 * Undoes one change between two snapshots (before -> after) file by file, leaving the rest of the
 * project alone: a file that changed again since `after` (Claude carried on with it, the user edited
 * it) is kept as it is now and listed. A file the change created is removed; one it deleted comes back.
 * Swapping the two snapshots puts the change back the same way.
 */
export async function undoChange(
  projectPath: string,
  before: string,
  after: string
): Promise<{ undone: string[]; kept: string[] }> {
  for (const id of [before, after]) if (!/^[0-9a-f]{40,64}$/.test(id)) throw new Error('Invalid snapshot id.')
  const list = async (args: string[]): Promise<string[]> => (await git(projectPath, args)).split('\n').filter(Boolean)
  const files = await list(['diff', '--name-only', '--no-renames', before, after, '--', '.'])
  if (!files.length) return { undone: [], kept: [] }
  const now = await takeSnapshot(projectPath, 'before undoing a change')
  const since = new Set(await list(['diff', '--name-only', '--no-renames', after, now, '--', '.']))
  const kept = files.filter((f) => since.has(f))
  const undone = files.filter((f) => !since.has(f))
  const created = new Set(await list(['diff', '--name-only', '--no-renames', '--diff-filter=A', before, after, '--', '.']))
  const back = undone.filter((f) => !created.has(f))
  for (let i = 0; i < back.length; i += 100) {
    const chunk = back.slice(i, i + 100).map((f) => `:(literal)${f}`)
    await git(projectPath, ['restore', `--source=${before}`, '--worktree', '--', ...chunk])
  }
  for (const f of undone.filter((f) => created.has(f))) rmSync(join(projectPath, f), { force: true })
  return { undone, kept }
}

/** The project's files as they are now, as a git tree id: the same id means nothing changed. */
export async function snapshotTree(projectPath: string): Promise<string> {
  const commit = await takeSnapshot(projectPath, 'run view')
  return git(projectPath, ['rev-parse', `${commit}^{tree}`])
}
