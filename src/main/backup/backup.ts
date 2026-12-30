import { app } from 'electron'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { hostname } from 'os'
import { join } from 'path'
import type { BackupInfo, BackupSecrets } from '@shared/types'
import { memoryDb, memoryDbPath } from '../memory/paths'
import { getSettings, updateSettings } from '../settings/store'
import { runCopy } from './copyWorker'
import { fitSecretsToThisComputer, inspectSecrets, unlockBackupSecrets, writeLockedSecrets } from './lockedSecrets'

// Backups of VibeApp's own data: the projects' memory, chat history, notes
// and to-dos, settings, secrets, deploy recipes, extensions and themes. The
// code is in git; this is what would be lost with the computer's disk. Each
// backup is a plain folder (easy to copy to a USB stick or another PC), made
// nightly, the newest few kept.

const PREFIX = 'Starwright backup '
/**
 * What's copied (when present). Remote access pairings and its certificate stay with this computer,
 * and so does the backup password (backup-key.bin): see lockedSecrets.ts.
 */
const FILES = ['settings.json', 'projects.json', 'extensions.json', 'memory-global.json', 'schedules.json']
const FOLDERS = ['transcripts', 'secrets', 'talk', 'themes', 'deploy', 'extensions', 'attachments', 'memory-projects']

const userData = (): string => app.getPath('userData')

export function defaultBackupDir(): string {
  // A test copy of VibeApp (its own data folder) keeps its backups there too, never in the user's Documents.
  if (process.env.VIBEAPP_USER_DATA) return join(userData(), 'backups')
  // Backups made before the rename (0.11.0) are in "VibeApp Backups": keep using it while it's the one there.
  const now = join(app.getPath('documents'), 'Starwright Backups')
  const before = join(app.getPath('documents'), 'VibeApp Backups')
  return !existsSync(now) && existsSync(before) ? before : now
}

export function backupDir(): string {
  return getSettings().backupDir || defaultBackupDir()
}

function stamp(d = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())}`
}

/** In a backup's folder until it's finished, so one cut short (the app closed meanwhile) can be cleared away. */
const UNFINISHED = 'unfinished'

let backingUp = false

/**
 * Makes a backup now, into `into` (a folder chosen for an export) or the backup folder.
 * The slow work is done on a thread of its own (copyWorker.ts), so the app stays usable.
 */
export async function backupNow(reason: 'nightly' | 'manual' | 'before restore' | 'export', into?: string): Promise<BackupInfo> {
  if (backingUp) throw new Error('A backup is already being made.')
  backingUp = true
  const parent = into || backupDir()
  const base = join(parent, `${PREFIX}${stamp()}${reason === 'before restore' ? ' (before restore)' : ''}`)
  // Two in the same second (an export just after another) don't share a folder.
  let dest = base
  for (let n = 2; existsSync(dest); n++) dest = `${base} (${n})`
  try {
    const cutShort = unfinishedIn(parent)
    mkdirSync(dest, { recursive: true })
    writeFileSync(join(dest, UNFINISHED), '')
    // Small, and rewritten whole while the app runs: copied here, so never caught half-written.
    for (const name of FILES) {
      const from = join(userData(), name)
      if (existsSync(from)) cpSync(from, join(dest, name))
    }
    memoryDb() // made, if this is the first use of it
    const { bytes, parts } = await runCopy([
      { do: 'database', from: memoryDbPath(), to: join(dest, 'memory.db') },
      ...FOLDERS.filter((name) => existsSync(join(userData(), name))).map((name) => ({ do: 'copy' as const, name, from: join(userData(), name), to: join(dest, name) })),
      { do: 'size', path: dest }
    ])
    // With a backup password, the secrets also go in locked with it, so another computer can open them.
    let secretsLocked = false
    try {
      secretsLocked = writeLockedSecrets(dest)
    } catch (err) {
      console.warn("The backup's password-locked secrets couldn't be made:", (err as Error).message)
    }
    const info: BackupInfo = {
      path: dest,
      createdAt: new Date().toISOString(),
      reason,
      bytes,
      computer: hostname(),
      appVersion: app.getVersion(),
      secretsLocked,
      parts
    }
    rmSync(join(dest, UNFINISHED), { force: true })
    writeFileSync(join(dest, 'backup.json'), JSON.stringify(info, null, 2), 'utf-8')
    if (!into) updateSettings({ backupLastAt: info.createdAt, backupLastError: null })
    // The backup is made: an old one that can't be deleted (a file open somewhere) doesn't undo that.
    await runCopy([...cutShort, ...(into ? [] : tooMany(parent))].map((path) => ({ do: 'remove', path }))).catch((err: Error) =>
      console.warn("Old backups couldn't be cleared away:", err.message)
    )
    return info
  } catch (err) {
    await runCopy([{ do: 'remove', path: dest }]).catch(() => undefined)
    if (!into) updateSettings({ backupLastError: `${new Date().toLocaleString()}: ${(err as Error).message}` })
    throw err
  } finally {
    backingUp = false
  }
}

/** Backups that were cut short, in a folder. */
function unfinishedIn(parent: string): string[] {
  if (!existsSync(parent)) return []
  return readdirSync(parent)
    .filter((name) => name.startsWith(PREFIX) && existsSync(join(parent, name, UNFINISHED)))
    .map((name) => join(parent, name))
}

/** The backups past the number kept, oldest ones (the "before restore" ones are kept too, until they're the oldest). */
function tooMany(parent: string): string[] {
  return listBackups(parent)
    .slice(Math.max(1, getSettings().backupKeep || 7))
    .map((b) => b.path)
}

/** The backups in a folder, newest first. */
export function listBackups(parent = backupDir()): BackupInfo[] {
  if (!existsSync(parent)) return []
  const out: BackupInfo[] = []
  for (const name of readdirSync(parent)) {
    const path = join(parent, name)
    try {
      const info = JSON.parse(readFileSync(join(path, 'backup.json'), 'utf-8')) as BackupInfo
      out.push({ ...info, path })
    } catch {
      // not a backup
    }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

const pendingDir = (): string => join(userData(), 'restore-pending')

function readManifest(path: string): BackupInfo {
  const manifest = join(path, 'backup.json')
  if (!existsSync(manifest) || !existsSync(join(path, 'memory.db'))) throw new Error("That folder isn't a Starwright backup.")
  return { ...(JSON.parse(readFileSync(manifest, 'utf-8')) as BackupInfo), path }
}

/** What restoring a backup would bring back here, the secrets above all (asked before restoring). */
export function inspectBackup(path: string): { info: BackupInfo; secrets: BackupSecrets } {
  return { info: readManifest(path), secrets: inspectSecrets(path) }
}

/**
 * Restoring replaces the data VibeApp has open (its database above all), so
 * it's staged here and applied at the next start, before anything opens it.
 * The current data is backed up first, so a restore can itself be undone.
 * password: the backup password, for secrets made on another computer (without it they're left out).
 */
export async function stageRestore(path: string, password?: string): Promise<BackupInfo> {
  const info = readManifest(path)
  const secrets = inspectSecrets(path)
  // A wrong password stops here, before anything is changed.
  const unlocked = secrets === 'locked' && password ? unlockBackupSecrets(path, password) : null
  await backupNow('before restore')
  // backup.json is what says a restore is waiting: gone first and put in last, so closing the app
  // halfway through never leaves half a backup to be restored.
  const manifest = join(pendingDir(), 'backup.json')
  rmSync(manifest, { force: true })
  await runCopy([
    { do: 'remove', path: pendingDir() },
    { do: 'copy', name: 'restore', from: path, to: pendingDir(), skip: ['backup.json'] }
  ])
  fitSecretsToThisComputer(pendingDir(), unlocked)
  cpSync(join(path, 'backup.json'), manifest)
  return info
}

/** At startup: puts a staged restore in place. Runs before the database or anything else is opened. */
export function applyPendingRestore(): void {
  const pending = pendingDir()
  if (!existsSync(join(pending, 'backup.json'))) return
  // The database first: if it can't be replaced (still open somewhere), nothing else is touched
  // and the restore stays waiting for the next start, so the data is never half old, half new.
  const names = readdirSync(pending).filter((n) => n !== 'backup.json')
  names.sort((a, b) => (a === 'memory.db' ? -1 : b === 'memory.db' ? 1 : 0))
  const failed: string[] = []
  for (const name of names) {
    const target = join(userData(), name)
    try {
      if (name === 'memory.db') {
        rmSync(target, { force: true })
        rmSync(`${target}-wal`, { force: true })
        rmSync(`${target}-shm`, { force: true })
      } else {
        rmSync(target, { recursive: true, force: true })
      }
      renameSync(join(pending, name), target)
    } catch (err) {
      console.warn(`Restoring ${name} failed:`, (err as Error).message)
      if (name === 'memory.db') return
      failed.push(name)
    }
  }
  if (!failed.length) rmSync(pending, { recursive: true, force: true })
  console.log(failed.length ? `Restored Starwright data, except ${failed.join(', ')} (tried again next start).` : 'Restored Starwright data from a backup.')
}

/** Nightly backups: checked hourly (and soon after starting); one is made once a day has passed. */
export function scheduleBackups(): void {
  const check = (): void => {
    const s = getSettings()
    if (!s.backupDaily) return
    const last = s.backupLastAt ? Date.parse(s.backupLastAt) : 0
    if (Date.now() - last < 23 * 60 * 60 * 1000) return
    backupNow('nightly').catch((err: Error) => console.warn('Nightly backup failed:', err.message))
  }
  setTimeout(check, 2 * 60_000).unref()
  setInterval(check, 60 * 60_000).unref()
}
