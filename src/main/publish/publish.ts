import { execFile } from 'child_process'
import { promisify } from 'util'
import type { PublishStatus } from '@shared/types'
import { isCliOnPath } from '../cli/execCli'
import { checkpoint, hasUncommittedChanges } from '../git/repo'
import { setGitHubAutoBackup } from '../projects/store'
import { uploadToGitHub } from '../github/github'
import { describeLeaks, scanDiff, scanProject } from '../secrets/leakScan'
import { secretValues } from '../secrets/vault'
import type { PtySessionOptions } from '../pty/ptySession'

const execFileAsync = promisify(execFile)

async function run(file: string, args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync(file, args, {
    cwd,
    windowsHide: true,
    timeout: 120_000,
    maxBuffer: 64 * 1024 * 1024
  })
  return stdout.trim()
}

async function githubRemote(projectPath: string): Promise<string | null> {
  try {
    // As configured (get-url would apply any insteadOf rewriting).
    const url = await run('git', ['config', '--get', 'remote.origin.url'], projectPath)
    return url.replace(/\.git$/, '').replace(/^git@github\.com:/, 'https://github.com/') || null
  } catch {
    return null
  }
}

async function ghLoggedIn(): Promise<boolean> {
  try {
    await run('gh', ['auth', 'status', '--hostname', 'github.com'], process.cwd())
    return true
  } catch {
    return false
  }
}

export async function publishStatus(projectId: string, projectPath: string): Promise<PublishStatus> {
  const [gh, githubUrl, leaks] = await Promise.all([
    isCliOnPath('gh').then(async (installed) => ({ installed, loggedIn: installed && (await ghLoggedIn()) })),
    githubRemote(projectPath),
    scanProject(projectPath, secretValues(projectId))
  ])
  return { ghInstalled: gh.installed, ghLoggedIn: gh.loggedIn, githubUrl, leaks }
}

async function assertNoLeaks(projectId: string, projectPath: string): Promise<void> {
  const leaks = await scanProject(projectPath, secretValues(projectId))
  if (leaks.length) {
    throw new Error(
      `Backup stopped: these files contain secret keys that would be uploaded:\n${describeLeaks(leaks)}\nMove them to Secrets first.`
    )
  }
}

export function ghLoginSessionOptions(): PtySessionOptions {
  return {
    file: 'gh',
    args: ['auth', 'login', '--web', '--git-protocol', 'https', '--hostname', 'github.com', '--skip-ssh-key']
  }
}

/** Pushes the project to GitHub, creating the repository the first time. Returns its URL. */
export async function publishToGitHub(
  projectId: string,
  projectPath: string,
  options: { name: string; visibility: 'private' | 'public' }
): Promise<string> {
  const existing = await githubRemote(projectPath)
  if (existing) {
    await uploadToGitHub(projectId, projectPath, 'Checkpoint before backing up')
    return existing
  }

  await assertNoLeaks(projectId, projectPath)
  // Lets plain `git push` use the GitHub login.
  await run('gh', ['auth', 'setup-git', '--hostname', 'github.com'], projectPath)
  if (await hasUncommittedChanges(projectPath)) {
    await checkpoint(projectPath, 'Checkpoint before backing up')
  }
  // Pushing uploads past checkpoints too, and a key that was committed once
  // and deleted later is still in them.
  const history = await run('git', ['log', '-p', '--no-color', 'HEAD'], projectPath).catch(() => '')
  const historyLeaks = scanDiff(history, secretValues(projectId))
  if (historyLeaks.length) {
    throw new Error(
      `Backup stopped: an earlier checkpoint contains a secret key, and backing up would upload it:\n${describeLeaks(historyLeaks)}\nAsk Claude to remove it from the project's git history, then back up again.`
    )
  }

  const name = options.name.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  if (!name) throw new Error('Pick a name for the repository.')
  await run(
    'gh',
    ['repo', 'create', name, `--${options.visibility}`, '--source', '.', '--remote', 'origin', '--push'],
    projectPath
  )
  // From now on it backs itself up after each request (switchable in the GitHub window).
  setGitHubAutoBackup(projectId, true)
  return (await githubRemote(projectPath)) ?? `https://github.com/${name}`
}
