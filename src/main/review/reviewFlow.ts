import type { VibeEvent } from '@shared/types'
import type { ClaudeSession } from '../orchestrator/session'
import { changeStats, takeSnapshot } from '../git/snapshots'
import { CODE_FILE, verifyChanges } from './checks'
import { getSettings } from '../settings/store'
import { requestCheckPrompt, worthChecking } from '@shared/requestCheck'
import { peekUsage, percentLeft } from '../usage/usage'
import { changesBetween, fixPrompt, reviewChanges } from './codexReview'
import { scanDiff } from '../secrets/leakScan'
import { secretValues } from '../secrets/vault'
import { memoryDb } from '../memory/paths'
import { settleRedone } from '../delegation/redone'
import { handoffAgentsSince, recordReview, routeOf, setReviewFixResult, type WorkRoute, handoffModelsSince } from '../memory/store'

/** Below this share of Codex plan left, skip reviews to save it for real work. */
const CODEX_REVIEW_MIN_LEFT = 15

interface TurnContext {
  projectPath: string
  request: string
  /** What was asked for in full, when the message alone doesn't say it (an approved plan). */
  asked?: string
  /** Claude was asked to check the work against the request. */
  requestChecked?: boolean
  /** Files as they were before the user's message. */
  snapshot?: string
  /** Why there's no snapshot, when taking it failed. */
  snapshotError?: string
  skipReview: boolean
  phase: 'main' | 'checking' | 'reviewing' | 'fixing'
  /** The automatic checks ran on Claude's own changes (and failed, so Claude had a go at fixing them; and ran again after). */
  checked?: boolean
  checksFailed?: boolean
  rechecked?: boolean
  /** The files the first checks looked at (the fix may have put some back as they were). */
  checkedFiles?: string[]
  hadError: boolean
  /** Claude edited files itself (with its own editing tools). */
  claudeEdited: boolean
  /** When the request started: its hand-offs are the ones recorded since. */
  startedAt: string
  /** The review of this request, so the fix round can record whether the fixes held. */
  reviewId?: number
  abort?: AbortController
  /** Emits the held-back turn_complete (used by "Skip review"). */
  finishNow?: () => void
}

const turns = new Map<string, TurnContext>()

/** Starwright's note to Claude when the checks fail after its own changes. */
export function checksFixPrompt(failed: string): string {
  return `[Starwright note: this message is automatic, not from the user. Starwright ran its automatic checks after your changes and they failed:
${failed.replace(/^checks FAILED: /, '')}

Fix what your changes broke. If a failure was already there before this request and has nothing to do with it, don't fix it: say so in one line. Then briefly tell the user what you changed.]`
}

/**
 * The automatic checks (script syntax, JSON, the project's npm test) on what a request changed, when
 * a code file is among them. Says it's running, then how it went. Returns the failure to hand Claude,
 * or null.
 */
async function checkClaudesWork(
  turn: TurnContext,
  forward: (event: VibeEvent) => void,
  canFix: boolean
): Promise<string | null> {
  const after = await takeSnapshot(turn.projectPath, `checks: ${turn.request}`)
  const changed = (await changeStats(turn.projectPath, turn.snapshot!, after)).map((c) => c.path)
  const files = [...new Set([...(turn.checkedFiles ?? []), ...changed])]
  if (!files.some((f) => CODE_FILE.test(f))) return null
  turn.checkedFiles = files
  forward({ type: 'checks', phase: 'running' })
  const verdict = await verifyChanges(turn.projectPath, files).catch(() => ({ ok: null as boolean | null, summary: '' }))
  const fixing = verdict.ok === false && canFix
  forward({ type: 'checks', phase: 'done', ok: verdict.ok, summary: verdict.summary, fixing, afterFix: !!turn.checksFailed })
  return fixing ? verdict.summary : null
}

/** Claude's own file-editing tools (as opposed to work done through a Codex hand-off). */
const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])

export function beginTurn(
  projectId: string,
  context: Pick<TurnContext, 'projectPath' | 'request' | 'asked' | 'snapshot' | 'snapshotError' | 'skipReview'>
): void {
  turns.get(projectId)?.abort?.abort()
  turns.set(projectId, { ...context, phase: 'main', hadError: false, claudeEdited: false, startedAt: new Date().toISOString() })
}

/** Whether each request was reviewed, or why not (read once by the request log when the request ends). */
const reviewNotes = new Map<string, string>()

/** Reviewed, or why not, for the request that just ended (once). */
export function takeReviewNote(projectId: string): string | null {
  const note = reviewNotes.get(projectId) ?? null
  reviewNotes.delete(projectId)
  return note
}

/** Who built a request's changes: Claude for its own edits, and the agents of its hand-offs (from their records). */
function buildersOf(projectId: string, turn: TurnContext): WorkRoute[] {
  const out = new Set<WorkRoute>(turn.claudeEdited ? ['claude'] : [])
  try {
    for (const agent of Object.keys(handoffAgentsSince(memoryDb(), projectId, turn.startedAt))) {
      const route = routeOf(agent)
      if (route) out.add(route)
    }
  } catch {
    // no records: Claude's own edits are all we know
  }
  return [...out]
}

/** The models of the request's hand-offs ("cline:model-x"), from their records. */
function modelsOf(projectId: string, turn: TurnContext): string[] {
  try {
    return handoffModelsSince(memoryDb(), projectId, turn.startedAt)
  } catch {
    return []
  }
}

/**
 * The request is over (after any review and its fixes): its hand-offs whose added lines were since
 * removed or rewritten, by Claude or a later hand-off, are marked redone.
 */
function settle(projectId: string, turn: TurnContext): void {
  void settleRedone(turn.projectPath, projectId, turn.startedAt).catch(() => {
    // bookkeeping only
  })
}

/** Why Codex can't review right now, or null when it can. */
export function reviewBlocked(): string | null {
  if (!getSettings().codexReview) return 'skipped: reviews switched off'
  const codex = peekUsage('codex')
  if (codex?.status === 'error') return "skipped: Codex not available" // not installed or not logged in
  const left = percentLeft(codex)
  return left === undefined || left >= CODEX_REVIEW_MIN_LEFT ? null : 'skipped: Codex plan nearly used up'
}

/**
 * Sits between a Claude session's events and the UI. When Claude finishes a
 * request that changed code, the turn_complete is held back while Codex
 * reviews the change; if Codex finds real problems, Claude is asked to fix
 * them in the same turn, so the user sees one finished result.
 */
export function handleSessionEvent(
  projectId: string,
  session: ClaudeSession,
  event: VibeEvent,
  forward: (event: VibeEvent) => void
): void {
  const turn = turns.get(projectId)
  // An error or a Stop leaves a half-finished change: not worth reviewing.
  if (turn && (event.type === 'error' || event.type === 'stopped')) turn.hadError = true
  // Plan mode was left with the user's OK: what's built from here gets the usual review.
  if (turn && event.type === 'plan_left') turn.skipReview = false
  if (turn && event.type === 'tool_call' && !event.parentToolUseId && EDIT_TOOLS.has(event.name)) {
    turn.claudeEdited = true
  }

  if (event.type !== 'turn_complete' || !turn || turn.phase === 'reviewing' || turn.phase === 'checking') {
    forward(event)
    return
  }
  if (!turn.snapshot) {
    turns.delete(projectId)
    settle(projectId, turn)
    reviewNotes.set(projectId, turn.snapshotError ? `skipped: no snapshot (${turn.snapshotError})` : 'skipped: no snapshot')
    forward(event)
    return
  }
  // Something changed: Claude goes back over the request, point by point, before anything else, so
  // what it adds is covered by the automatic checks and the review below.
  const asked = turn.asked ?? turn.request
  if (
    turn.phase === 'main' &&
    !turn.requestChecked &&
    !turn.skipReview &&
    !turn.hadError &&
    !session.isDead() &&
    getSettings().checkRequest !== false &&
    worthChecking(asked)
  ) {
    turn.requestChecked = true
    turn.phase = 'checking'
    void (async () => {
      const now = await takeSnapshot(turn.projectPath, `request check: ${turn.request}`)
      return (await changeStats(turn.projectPath, turn.snapshot!, now)).length > 0
    })()
      .catch(() => false)
      .then((changed) => {
        if (turns.get(projectId) !== turn) return
        turn.phase = 'main'
        if (changed && !turn.hadError && !session.isDead()) {
          forward({ type: 'request_check' })
          session.send(requestCheckPrompt(asked, true))
        } else handleSessionEvent(projectId, session, event, forward)
      })
    return
  }
  // Claude changed code itself: the automatic checks run, as they do after every hand-off. A failure
  // goes back to Claude once (in the same turn, before the review); after that fix they run again and
  // just report.
  const recheck = turn.checksFailed && !turn.rechecked
  if (
    turn.phase === 'main' &&
    turn.claudeEdited &&
    (!turn.checked || recheck) &&
    !turn.hadError &&
    !session.isDead() &&
    getSettings().checkClaude !== false
  ) {
    turn.checked = true
    if (recheck) turn.rechecked = true
    turn.phase = 'checking'
    let done = false
    const carryOn = (failed: string | null): void => {
      if (done || turns.get(projectId) !== turn) return
      done = true
      turn.phase = 'main'
      turn.finishNow = undefined
      if (failed && !session.isDead()) {
        turn.checksFailed = true
        session.send(checksFixPrompt(failed))
        return
      }
      handleSessionEvent(projectId, session, event, forward)
    }
    // "Skip review" while the checks run: finish now, without the checks or a review.
    turn.finishNow = () => {
      if (done) return
      done = true
      if (turns.get(projectId) === turn) turns.delete(projectId)
      settle(projectId, turn)
      reviewNotes.set(projectId, 'skipped by the user')
      forward({ type: 'checks', phase: 'done', ok: null })
      forward({ type: 'turn_complete' })
    }
    void checkClaudesWork(turn, forward, !recheck)
      .then(carryOn)
      .catch(() => carryOn(null))
    return
  }
  // Codex built it all (Claude changed nothing itself, nobody else helped): Codex reviewing its
  // own work wouldn't be independent. Claude has already reviewed the diff and the automatic
  // checks have run, so save the Codex plan. Cline's and the local model's work is reviewed.
  const builders = buildersOf(projectId, turn)
  const codexBuiltIt = builders.length === 1 && builders[0] === 'codex'
  const skipped =
    turn.phase !== 'main'
      ? null
      : turn.skipReview
        ? 'skipped: quick edit or plan'
        : turn.hadError
          ? 'skipped: error or stopped'
          : codexBuiltIt
            ? 'skipped: Codex built it'
            : session.isDead()
              ? 'skipped: session ended'
              : reviewBlocked()
  const wantReview = turn.phase === 'main' && !skipped
  if (skipped) reviewNotes.set(projectId, skipped)
  const fixRound = turn.phase === 'fixing'

  turn.phase = 'reviewing'
  const abort = new AbortController()
  turn.abort = abort
  let finished = false
  const finish = (): void => {
    if (finished) return
    finished = true
    if (turns.get(projectId) === turn) turns.delete(projectId)
    settle(projectId, turn)
    forward({ type: 'turn_complete' })
  }
  turn.finishNow = () => {
    abort.abort()
    if (reviewStarted) {
      reviewNotes.set(projectId, 'skipped by the user')
      forward({ type: 'review_result', ok: false, summary: 'Review skipped.', findings: [], fixing: false })
    }
    finish()
  }

  let reviewStarted = false
  void (async () => {
    try {
      const after = await takeSnapshot(turn.projectPath, `after: ${turn.request}`)
      const diff = await changesBetween(turn.projectPath, turn.snapshot!, after)
      const leaks = scanDiff(diff, secretValues(projectId))
      if (leaks.length) forward({ type: 'secret_leak', leaks })
      // After a review's fixes: do the automatic checks pass on the fixed code? (Did the fixes hold?)
      if (fixRound && turn.reviewId !== undefined && !abort.signal.aborted) {
        const reviewId = turn.reviewId
        const files = (await changeStats(turn.projectPath, turn.snapshot!, after).catch(() => [])).map((c) => c.path)
        if (files.length) {
          const verdict = await verifyChanges(turn.projectPath, files).catch(() => ({ ok: null as boolean | null }))
          if (verdict.ok !== null) {
            try {
              setReviewFixResult(memoryDb(), reviewId, verdict.ok)
            } catch {
              // bookkeeping only
            }
          }
        }
      }
      if (wantReview && !diff.trim()) reviewNotes.set(projectId, 'no changes')
      if (!wantReview || !diff.trim() || abort.signal.aborted) return finish()

      reviewStarted = true
      forward({ type: 'review_started' })
      const review = await reviewChanges(turn.projectPath, diff, turn.asked ?? turn.request, abort.signal, projectId)
      if (finished || abort.signal.aborted) return

      const serious = review.findings.filter((f) => f.severity !== 'low')
      reviewNotes.set(projectId, 'reviewed')
      try {
        turn.reviewId = recordReview(memoryDb(), {
          projectId,
          reviewer: 'codex',
          builtBy: builders.length ? builders : ['claude'],
          builtModels: modelsOf(projectId, turn),
          findings: review.findings
        })
      } catch (err) {
        console.warn('Recording the review failed:', (err as Error).message)
      }
      const fixing = serious.length > 0 && !session.isDead()
      forward({ type: 'review_result', ok: true, summary: review.summary, findings: review.findings, fixing })
      if (!fixing) return finish()

      // Claude's fix turn ends with its own turn_complete; in the 'fixing'
      // phase that gets the leak check but no second review.
      turn.phase = 'fixing'
      turn.finishNow = undefined
      session.send(fixPrompt(serious))
    } catch (err) {
      if (finished || abort.signal.aborted) return
      if (!reviewStarted) return finish() // only the leak check failed; nothing to report
      reviewNotes.set(projectId, 'review failed')
      forward({
        type: 'review_result',
        ok: false,
        summary: `Codex couldn't review this change: ${(err as Error).message}`,
        findings: [],
        fixing: false
      })
      finish()
    }
  })()
}

/** The user chose not to wait for the review. Returns false if no review was running. */
export function skipReview(projectId: string): boolean {
  const finishNow = turns.get(projectId)?.finishNow
  finishNow?.()
  return !!finishNow
}
