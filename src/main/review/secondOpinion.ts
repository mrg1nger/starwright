import type { VibeEvent, WorkRoute } from '@shared/types'
import { startName } from '@shared/leader'
import { worthChecking } from '@shared/requestCheck'
import { changeStats, takeSnapshot, type FileChange } from '../git/snapshots'
import { memoryDb } from '../memory/paths'
import { handoffAgentsSince, handoffModelsSince, recordReview, routeOf, setReviewFixResult } from '../memory/store'
import { maskProjectSecrets } from '../secrets/vault'
import { verifyChanges } from './checks'
import { changesBetween, fixPrompt } from './codexReview'
import { noteReview, onSkipReview } from './reviewFlow'
import { agentName, pickReviewer, runReview, seriousOf, type Agent } from './reviewer'

// The second opinion when an agent other than Claude led the request (reviewFlow.ts does it for
// Claude, whose session it sits in front of). The leader has reported and its work is in the project:
// another agent reviews the changes, and what's serious goes back to the leader once.

/** One small thing asked for and this few lines changed: not worth a review, as Claude's quick edits aren't. */
const SMALL_CHANGE_LINES = 20

export interface SecondOpinionJob {
  projectId: string
  projectPath: string
  request: string
  leader: Agent
  /** The project before the leader started. */
  before: string
  startedAt: string
  signal: AbortSignal
  emit: (event: VibeEvent) => void
  /** Has the leader deal with the findings. False when it couldn't. */
  fix: (prompt: string) => Promise<boolean>
  /** Stand-ins for tests. */
  pick?: typeof pickReviewer
  review?: typeof runReview
}

/** Never throws: the work is done, and a review that can't be had doesn't change that. Returns the files changed in the end, when a fix ran. */
export async function secondOpinion(job: SecondOpinionJob): Promise<FileChange[] | null> {
  const { projectId, projectPath, request, leader, before, signal, emit } = job
  const of = agentName(leader)
  let by = ''
  const skip = new AbortController()
  const stop = (): void => skip.abort()
  let unregister = (): void => undefined
  try {
    const after = await takeSnapshot(projectPath, `after: ${request}`)
    const changes = await changeStats(projectPath, before, after)
    if (!changes.length) return done('no changes')
    if (!worthChecking(request) && changes.reduce((n, c) => n + c.added + c.removed, 0) <= SMALL_CHANGE_LINES) return done('skipped: small change')
    const reviewer = await (job.pick ?? pickReviewer)(projectId, leader)
    if ('skipped' in reviewer) return done(reviewer.skipped)
    if (signal.aborted) return done('skipped: error or stopped')

    by = reviewer.name
    signal.addEventListener('abort', stop, { once: true })
    unregister = onSkipReview(projectId, stop)
    emit({ type: 'review_started', by, of })
    const review = await Promise.race([
      (job.review ?? runReview)(reviewer, { projectId, projectPath, diff: await changesBetween(projectPath, before, after), request, by: of, signal: skip.signal }),
      new Promise<never>((_, reject) => skip.signal.addEventListener('abort', () => reject(new Error('skipped')), { once: true }))
    ])
    unregister()
    const serious = seriousOf(review.findings)
    noteReview(projectId, 'reviewed')
    let reviewId: number | undefined
    try {
      const db = memoryDb()
      const helpers = Object.keys(handoffAgentsSince(db, projectId, job.startedAt)).map(routeOf).filter((r): r is WorkRoute => !!r)
      reviewId = recordReview(db, {
        projectId,
        reviewer: reviewer.route,
        builtBy: [leader.route, ...helpers],
        builtModels: handoffModelsSince(db, projectId, job.startedAt),
        findings: maskProjectSecrets(projectId, review.findings)
      })
    } catch (err) {
      console.warn('Recording the review failed:', (err as Error).message)
    }
    emit({ type: 'review_result', ok: true, by, of, summary: review.summary, findings: review.findings, fixing: serious.length > 0 })
    if (!serious.length) return null

    const fixed = await job.fix(fixPrompt(serious, by))
    const now = await changeStats(projectPath, before, await takeSnapshot(projectPath, `after review: ${request}`))
    if (fixed && !signal.aborted && now.length) {
      const verdict = await verifyChanges(projectPath, now.map((c) => c.path)).catch(() => ({ ok: null as boolean | null, summary: '' }))
      if (verdict.ok !== null && reviewId !== undefined) setReviewFixResult(memoryDb(), reviewId, verdict.ok)
      if (verdict.ok === false) emit({ type: 'assistant_text', text: `After fixing what ${by} found, the automatic checks report a problem: ${verdict.summary}`, partial: false })
    }
    return now
  } catch (err) {
    unregister()
    const skipped = skip.signal.aborted
    noteReview(projectId, skipped ? 'skipped by the user' : 'review failed')
    if (by) emit({ type: 'review_result', ok: false, by, of, summary: skipped ? 'Review skipped.' : `${startName(by)} couldn't review this change: ${(err as Error).message}`, findings: [], fixing: false })
    else console.warn('The second opinion failed:', (err as Error).message)
    return null
  } finally {
    signal.removeEventListener('abort', stop)
  }

  function done(note: string): null {
    noteReview(projectId, note)
    return null
  }
}
