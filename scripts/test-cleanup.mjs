// Cleaning up after the tests.
//
// Tests make throwaway folders under the temp folder with dozens of different names, and Codex
// adds a "trusted project" entry to ~/.codex/config.toml for each test project it runs in. Both
// used to pile up (506 folders and 1.2 GB once filled the disk). So:
//
//   useTempRoot(kind)   called first thing by a test script: points TEMP/TMP (and so os.tmpdir(),
//                       for the script and everything it starts) at one fresh folder, removed
//                       again with removeTempRoot() when the run ends
//   pruneCodexTrust()   drops trusted-project entries for folders in the temp folder that no
//                       longer exist (nothing else in the file is touched)
//
//   npm run clean-tests clears what earlier runs left: test folders older than a few hours
//                       (never the folders a running Starwright uses) and the stale Codex entries

import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The real temp folder, read before useTempRoot() changes it. */
export const systemTemp = tmpdir()

/** Points this process's temp folder (and its children's) at a fresh one; returns its path. */
export function useTempRoot(kind) {
  const dir = mkdtempSync(join(systemTemp, `vibeapp-run-${kind}-`))
  process.env.TEMP = dir
  process.env.TMP = dir
  process.env.TMPDIR = dir
  return dir
}

/** Removes a run's temp folder, waiting out files a just-stopped process still holds. */
export async function removeTempRoot(dir) {
  try {
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
    return true
  } catch {
    return false
  }
}

function codexConfigPath() {
  return join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml')
}

/** Drops [projects.'<temp folder>\…'] entries whose folder is gone. Returns how many. */
export function pruneCodexTrust(configPath = codexConfigPath(), temp = systemTemp) {
  if (!existsSync(configPath)) return 0
  const text = readFileSync(configPath, 'utf8')
  const tempLower = resolve(temp).toLowerCase() + sep
  const lines = text.split(/\r?\n/)
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const kept = []
  let removed = 0
  for (let i = 0; i < lines.length; i++) {
    const header = /^\[projects\.(?:'([^']+)'|"((?:[^"\\]|\\.)+)")\]\s*$/.exec(lines[i])
    const path = header && (header[1] ?? header[2].replace(/\\\\/g, '\\'))
    if (path && resolve(path).toLowerCase().startsWith(tempLower) && !existsSync(path)) {
      // The entry: its header and key lines, up to the next table or blank line, and one blank after.
      let j = i + 1
      while (j < lines.length && lines[j].trim() !== '' && !lines[j].startsWith('[')) j++
      if (j < lines.length && lines[j].trim() === '') j++
      i = j - 1
      removed++
      continue
    }
    kept.push(lines[i])
  }
  if (removed) {
    const tmp = configPath + '.vibeapp-tmp'
    writeFileSync(tmp, kept.join(eol))
    renameSync(tmp, configPath)
  }
  return removed
}

// Folders a running Starwright (or a test in progress) may be using: never swept.
const IN_USE = /^(vibeapp-(chat|cline|codex|router|theme)|starwright-(helpers|picture))/
const TEST_FOLDER = /^(vibeapp-|vibe-|starwright-(try|e2e))/

/** Removes leftover test folders in the temp folder older than maxAgeMs. */
export async function sweepTemp(maxAgeMs = 6 * 3600_000, temp = systemTemp) {
  let removed = 0
  let bytes = 0
  for (const name of readdirSync(temp)) {
    if (!TEST_FOLDER.test(name) || IN_USE.test(name)) continue
    const full = join(temp, name)
    let stat
    try {
      stat = statSync(full)
    } catch {
      continue
    }
    if (!stat.isDirectory() || Date.now() - stat.mtimeMs < maxAgeMs) continue
    const size = folderSize(full)
    if (await removeTempRoot(full)) {
      removed++
      bytes += size
    }
  }
  return { removed, bytes }
}

function folderSize(dir) {
  let total = 0
  try {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) total += folderSize(p)
      else if (e.isFile()) total += statSync(p).size
    }
  } catch {
    // unreadable: counted as nothing
  }
  return total
}

// Run directly (npm run clean-tests); import.meta.url is missing when a unit test bundles this.
if (import.meta.url && process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  sweepTemp().then(({ removed, bytes }) => {
    const entries = pruneCodexTrust()
    console.log(`Removed ${removed} leftover test folder(s) (${(bytes / 1048576).toFixed(0)} MB) and ${entries} stale Codex trusted-project entr${entries === 1 ? 'y' : 'ies'}.`)
  })
}
