import { execFile } from 'child_process'
import { randomUUID } from 'crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, symlinkSync, unlinkSync } from 'fs'
import { join } from 'path'
import { promisify } from 'util'
import { changeStats, restoreSnapshot, takeSnapshot } from '../git/snapshots'
import type { BackgroundAgent, BackgroundChoice, BackgroundJob, VibeEvent } from '@shared/types'

// Background to-dos: a to-do handed to Codex or the API model to do in a copy of the project (a git worktree at
// a snapshot of the project as it was), while the user carries on with Claude in the real one. When the
// helper is done and the project is free, its work is merged with whatever changed in the meantime
// (git's three-way merge-tree, on snapshots, so nothing is committed to the user's branches) and comes
// in as one message with its own Undo. If both changed the same lines, the user chooses.
//
// One per project at a time. Kept in memory only: a background to-do running when Starwright closes is
// lost (its copy is removed at the next start), and the to-do stays on the list.

const execFileAsync = promisify(execFile)

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', ...args], {
    cwd,
    windowsHide: true,
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024
  })
  return stdout.trim()
}

export interface HelperRun {
  projectId: string
  /** The real project (for memory and secrets). */
  projectPath: string
  /** The copy the helper works in. */
  folder: string
  text: string
  agent: BackgroundAgent
  signal: AbortSignal
}

export interface BackgroundDeps {
  /** A request (or a deploy) is running in the project: its files mustn't change under it. */
  busy: (projectId: string) => boolean
  /** Who takes it (the equalizer's pick of Codex and the API model), or why nobody can. */
  chooseAgent: (projectId: string) => Promise<BackgroundAgent | string>
  /** Runs the helper in the copy. */
  run: (job: HelperRun) => Promise<{ ok: boolean; report: string }>
  /**
   * Reviews the finished work (the diff from where it started): what to say about it, and what the helper
   * should fix first when the review found real problems. Left out: not reviewed.
   */
  review?: (job: HelperRun, diff: string) => Promise<{ note: string; fix?: string }>
  chatEvent: (projectId: string, event: VibeEvent) => void
  /** Saves the message the result comes in as, with its Undo point. */
  userMessage: (projectId: string, text: string, snapshot: string) => void
  changed: (projectId: string, job: BackgroundJob | null) => void
  todoDone: (projectId: string, todoId: string) => void
  /** Where the copies go. */
  root: string
  /** How often to look whether the project is free, to bring a finished one in (ms). */
  pollMs?: number
}

interface Job extends BackgroundJob {
  projectPath: string
  folder: string
  base: string
  after?: string
  report?: string
  /** What the review said, for the message it comes in with. */
  review?: string
  abort: AbortController
}

let deps: BackgroundDeps | undefined
const jobs = new Map<string, Job>()
let poller: ReturnType<typeof setInterval> | undefined

/** Removes copies left by a Starwright that closed with a background to-do running. */
export function initBackground(d: BackgroundDeps): void {
  deps = d
  jobs.clear()
  if (poller) clearInterval(poller)
  poller = undefined
  if (!existsSync(d.root)) return
  for (const name of readdirSync(d.root)) removeFolder(join(d.root, name))
}

/** A finished background to-do is being merged into the project's files: nothing else should start now. */
export function backgroundBringingIn(projectId: string): boolean {
  return jobs.get(projectId)?.status === 'bringing'
}

export function getBackground(projectId: string): BackgroundJob | null {
  const job = jobs.get(projectId)
  return job ? view(job) : null
}

function view(job: Job): BackgroundJob {
  const { id, projectId, text, todoId, agent, status, startedAt, clash } = job
  return { id, projectId, text, agent, status, startedAt, ...(todoId ? { todoId } : {}), ...(clash ? { clash } : {}) }
}

function changed(job: Job, gone = false): void {
  deps?.changed(job.projectId, gone ? null : view(job))
}

export async function startBackground(projectId: string, projectPath: string, input: { text: string; todoId?: string }): Promise<BackgroundJob> {
  if (!deps) throw new Error('Background to-dos are not ready yet.')
  const text = String(input?.text ?? '').trim()
  if (!text) throw new Error('There is nothing to do.')
  if (jobs.has(projectId)) throw new Error('A background to-do is already running in this project. One at a time for now.')
  if (!existsSync(projectPath)) throw new Error("This project's folder isn't on this computer.")
  await git(projectPath, ['rev-parse', '--verify', '-q', 'HEAD']).catch(() => {
    throw new Error('Background to-dos need the project to have at least one git commit (Checkpoint or a GitHub backup makes one).')
  })
  const agent = await deps.chooseAgent(projectId)
  if (agent !== 'codex' && agent !== 'api') throw new Error(agent)

  const id = randomUUID()
  const folder = join(deps.root, `${projectId.replace(/[^\w-]/g, '_').slice(0, 40)}-${id.slice(0, 8)}`)
  const job: Job = {
    id,
    projectId,
    projectPath,
    text,
    todoId: input.todoId ? String(input.todoId) : undefined,
    agent,
    status: 'working',
    startedAt: new Date().toISOString(),
    folder,
    base: '',
    abort: new AbortController()
  }
  jobs.set(projectId, job)
  try {
    // The project as it is now, unsaved work included, is what the helper starts from.
    job.base = await takeSnapshot(projectPath, `background: ${text}`)
    mkdirSync(deps.root, { recursive: true })
    await git(projectPath, ['worktree', 'prune']).catch(() => undefined)
    await git(projectPath, ['worktree', 'add', '--detach', folder, job.base])
    // Installed packages are shared, not copied (they're large); the helper is told not to install any.
    const modules = join(projectPath, 'node_modules')
    if (existsSync(modules)) symlinkSync(modules, join(folder, 'node_modules'), 'junction')
  } catch (err) {
    jobs.delete(projectId)
    await removeCopy(job)
    throw new Error(`Couldn't make a copy of the project to work in: ${(err as Error).message}`)
  }
  changed(job)
  deps.chatEvent(projectId, { type: 'background', phase: 'started', id, text, agent })
  void work(job)
  return view(job)
}

async function work(job: Job): Promise<void> {
  if (!deps) return
  let result: { ok: boolean; report: string }
  try {
    result = await deps.run({ projectId: job.projectId, projectPath: job.projectPath, folder: job.folder, text: job.text, agent: job.agent, signal: job.abort.signal })
  } catch (err) {
    result = { ok: false, report: (err as Error).message }
  }
  if (jobs.get(job.projectId) !== job) return // stopped meanwhile
  if (job.abort.signal.aborted) return finish(job, { phase: 'stopped' })
  job.report = result.report
  try {
    job.after = await takeSnapshot(job.folder, `background done: ${job.text}`)
  } catch (err) {
    return finish(job, { phase: 'failed', report: result.report, message: `Its work couldn't be read: ${(err as Error).message}` })
  }
  const changedAny = (await git(job.projectPath, ['diff', '--name-only', job.base, job.after]).catch(() => '')) !== ''
  if (!changedAny) return finish(job, { phase: result.ok ? 'nothing' : 'failed', report: result.report })
  if (!result.ok) {
    // Half-done work isn't brought in: the to-do stays on the list for another go.
    return finish(job, { phase: 'failed', report: result.report, message: 'It changed some files but did not finish, so none of it was brought in.' })
  }
  if (deps.review) {
    const reviewed = await reviewFirst(job)
    if (reviewed === 'stopped') return finish(job, { phase: 'stopped' })
  }
  job.status = 'ready'
  changed(job)
  await tryBringIn(job)
}

/** The review, in the copy, before the work comes in; real problems go back to the helper for one round. */
async function reviewFirst(job: Job): Promise<'stopped' | void> {
  if (!deps?.review || !job.after) return
  job.status = 'reviewing'
  changed(job)
  const helper = (text: string): HelperRun => ({
    projectId: job.projectId,
    projectPath: job.projectPath,
    folder: job.folder,
    text,
    agent: job.agent,
    signal: job.abort.signal
  })
  const diff = await git(job.projectPath, ['diff', '--no-color', job.base, job.after]).catch(() => '')
  const verdict = await deps.review(helper(job.text), diff).catch((err: Error) => ({ note: `Not reviewed: ${err.message}`, fix: undefined }))
  if (jobs.get(job.projectId) !== job || job.abort.signal.aborted) return 'stopped'
  job.review = verdict.note
  if (!verdict.fix) return
  const who = job.agent === 'api' ? 'The API model' : 'Codex'
  job.status = 'fixing'
  changed(job)
  let again: { ok: boolean; report: string }
  try {
    again = await deps.run(helper(verdict.fix))
  } catch (err) {
    again = { ok: false, report: (err as Error).message }
  }
  if (jobs.get(job.projectId) !== job || job.abort.signal.aborted) return 'stopped'
  job.after = await takeSnapshot(job.folder, `background fixed: ${job.text}`).catch(() => job.after)
  job.review += again.ok ? ` ${who} fixed them before it came in.` : ` ${who} couldn't fix them, so check its work (or Undo).`
  job.report = `${job.report ?? ''}\n\nAfter the review:\n${again.report}`.trim()
}

/** Brings a finished job's work in once the project is free (checked again every few seconds). */
async function tryBringIn(job: Job, choice?: 'theirs' | 'ours'): Promise<void> {
  if (!deps || jobs.get(job.projectId) !== job || !job.after) return
  if (deps.busy(job.projectId)) {
    ensurePoller()
    return
  }
  job.status = 'bringing'
  changed(job)
  try {
    const ours = await takeSnapshot(job.projectPath, `before background: ${job.text}`)
    const merged = await mergeTrees(job.projectPath, job.base, ours, job.after, choice)
    if (merged.clash) {
      job.status = 'clash'
      job.clash = merged.clash
      changed(job)
      if (choice) throw new Error(`Even so, ${merged.clash.join(', ')} couldn't be merged (a file one side deleted and the other changed).`)
      deps.chatEvent(job.projectId, { type: 'background', phase: 'clash', id: job.id, text: job.text, agent: job.agent, clash: merged.clash, report: job.report, review: job.review })
      return
    }
    const oursTree = await git(job.projectPath, ['rev-parse', `${ours}^{tree}`])
    if (merged.tree === oursTree) return finish(job, { phase: 'nothing', report: job.report, message: 'Your project already had all of it.' })
    // A snapshot of the merged files, put in place the way Undo puts files back.
    const commit = await git(job.projectPath, ['commit-tree', merged.tree, '-p', ours, '-m', `VibeApp snapshot: background merged: ${job.text.slice(0, 200)}`])
    await git(job.projectPath, ['update-ref', `refs/vibeapp/snapshots/${commit}`, commit])
    // The project may have become busy while merging: not under a running request.
    if (deps.busy(job.projectId)) {
      job.status = 'ready'
      changed(job)
      ensurePoller()
      return
    }
    const message = `🌙 ${job.text}`
    deps.userMessage(job.projectId, message, ours)
    await restoreSnapshot(job.projectPath, commit)
    const files = await changeStats(job.projectPath, ours, commit).catch(() => [])
    if (job.todoId) deps.todoDone(job.projectId, job.todoId)
    finish(job, { phase: 'applied', snapshot: ours, files, report: job.report, review: job.review, message })
  } catch (err) {
    if (jobs.get(job.projectId) !== job) return
    if (job.status === 'bringing') {
      job.status = 'ready'
      changed(job)
    }
    if (choice) throw err
    deps.chatEvent(job.projectId, { type: 'note', text: `🌙 The background to-do's work couldn't be brought in yet: ${(err as Error).message}` })
  }
}

/** git merge-tree: the merged tree, or the files both sides changed in ways that clash. */
async function mergeTrees(
  cwd: string,
  base: string,
  ours: string,
  theirs: string,
  choice?: 'theirs' | 'ours'
): Promise<{ tree: string; clash?: undefined } | { tree?: undefined; clash: string[] }> {
  const args = ['merge-tree', '--write-tree', '--name-only', '--no-messages', `--merge-base=${base}`, ...(choice ? ['-X', choice] : []), ours, theirs]
  try {
    return { tree: (await git(cwd, args)).split('\n')[0] }
  } catch (err) {
    const e = err as { code?: number; stdout?: string }
    if (e.code === 1 && e.stdout) {
      const [, ...files] = e.stdout.trim().split('\n')
      return { clash: [...new Set(files.filter(Boolean))] }
    }
    throw err
  }
}

/** The user's answer to a clash: the background version wins the clashing lines, theirs do, or it's dropped. */
export async function resolveBackground(projectId: string, id: string, choice: BackgroundChoice): Promise<void> {
  const job = jobs.get(projectId)
  if (!job || job.id !== id) throw new Error('That background to-do has already been dealt with.')
  if (choice === 'discard') return finish(job, { phase: 'discarded', report: job.report })
  if (job.status !== 'clash') throw new Error('It is not waiting for a choice.')
  if (deps?.busy(projectId)) throw new Error('A request is running: choose again when it has finished.')
  await tryBringIn(job, choice === 'mine' ? 'ours' : 'theirs')
}

/** Stops a running background to-do (its copy and work are dropped), or drops one waiting to come in. */
export function stopBackground(projectId: string): void {
  const job = jobs.get(projectId)
  if (!job) return
  job.abort.abort()
  finish(job, { phase: 'stopped' })
}

function finish(job: Job, outcome: { phase: 'applied' | 'nothing' | 'failed' | 'stopped' | 'discarded'; report?: string; review?: string; message?: string; snapshot?: string; files?: { path: string; added: number; removed: number }[] }): void {
  if (jobs.get(job.projectId) !== job) return
  jobs.delete(job.projectId)
  changed(job, true)
  deps?.chatEvent(job.projectId, { type: 'background', id: job.id, text: job.text, agent: job.agent, ...outcome })
  void removeCopy(job)
}

function ensurePoller(): void {
  if (poller) return
  poller = setInterval(() => {
    const waiting = [...jobs.values()].filter((j) => j.status === 'ready')
    if (!waiting.length) {
      clearInterval(poller)
      poller = undefined
      return
    }
    for (const job of waiting) void tryBringIn(job)
  }, deps?.pollMs ?? 3000)
  poller.unref?.()
}

async function removeCopy(job: Job): Promise<void> {
  removeFolder(job.folder)
  await git(job.projectPath, ['worktree', 'prune']).catch(() => undefined)
}

/** Deletes a copy, unlinking the shared packages folder first so nothing in the real one is touched. */
function removeFolder(folder: string): void {
  const link = join(folder, 'node_modules')
  let isLink = false
  try {
    isLink = lstatSync(link).isSymbolicLink()
  } catch {
    // no node_modules in the copy
  }
  try {
    if (isLink) unlinkSync(link)
  } catch (err) {
    // Never delete through the link into the real project's packages.
    console.warn("A background to-do's copy was left in place (its packages link couldn't be removed):", (err as Error).message)
    return
  }
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 })
  } catch (err) {
    console.warn("A background to-do's copy couldn't be removed:", (err as Error).message)
  }
}
