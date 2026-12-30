import { useState } from 'react'
import Markdown from './Markdown'
import type { PlanStep } from '@shared/plan'
import type { TaskDifficulty } from '@shared/types'

interface PlanCardProps {
  plan: string
  steps: PlanStep[]
  status: 'pending' | 'approved' | 'revised' | 'cancelled'
  progress: Record<number, 'doing' | 'done'>
  /** Who each hand-off step went to, once it has (by step number). */
  agents?: Record<number, string>
  /** Who a hand-off of this difficulty would likely go to under the user's equalizer. */
  likely?: (difficulty: TaskDifficulty) => string | null
  /** Codex made it (Claude was out). */
  by?: 'claude' | 'codex' | 'api' | 'local'
  finished?: { total: number; tracked: number; stopped: boolean }
  busy: boolean
  onApprove: () => void
  onRevise: (feedback: string) => void
  onCancel: () => void
}

/** "Claude", or for a hand-off "Hand off · simple → Local model" (who got it, or who likely will). */
function whoLabel(step: PlanStep, gotIt: string | undefined, likely?: (d: TaskDifficulty) => string | null): string {
  if (step.who === 'claude') return 'Claude'
  const to = gotIt ?? likely?.(step.difficulty ?? 'moderate')
  return `Hand off${step.difficulty ? ` · ${step.difficulty}` : ''}${to ? ` → ${to}` : ''}`
}

function whoTitle(step: PlanStep, gotIt: string | undefined): string {
  if (step.who === 'claude') return 'Claude does this step itself.'
  return gotIt
    ? `Starwright gave this step to ${gotIt}.`
    : 'Starwright picks who does this step when it is built, from your equalizer settings and how hard it is. The name shown is its likely pick.'
}

const STATUS_LABEL: Record<PlanCardProps['status'], string> = {
  pending: 'Waiting for you',
  approved: 'Approved',
  revised: 'Changes asked for',
  cancelled: 'Cancelled'
}

/** A plan Claude proposed in Plan mode: approve it to build, ask for changes, or cancel. */
function PlanCard({ plan, steps, status, progress, agents, likely, by, finished, busy, onApprove, onRevise, onCancel }: PlanCardProps) {
  const [changing, setChanging] = useState(false)
  const [feedback, setFeedback] = useState('')
  // The steps are listed above; the full text is there for anyone who wants it.
  const [showAll, setShowAll] = useState(steps.length === 0)
  // Cards from before 0.62.3 could come up blank: nothing to approve there.
  const blank = !plan.trim()
  const done = Object.values(progress).filter((p) => p === 'done').length

  return (
    <div className={`plan-card plan-card-${status}`}>
      <div className="plan-card-header">
        <span>📋 Plan{by && by !== 'claude' ? ` · by ${{ codex: 'Codex', api: 'the API model', local: 'the local model' }[by]}` : ''}</span>
        <span className="plan-card-status">
          {STATUS_LABEL[status]}
          {status === 'approved' && finished
            ? finished.stopped
              ? ' · stopped before the end'
              : finished.tracked < finished.total
                ? ` · finished (${finished.total - finished.tracked} of ${finished.total} steps weren't reported step by step)`
                : ' · finished'
            : status === 'approved' && steps.length > 0
              ? ` · ${done} of ${steps.length} done`
              : ''}
        </span>
      </div>

      {steps.length > 0 && (
        <ol className="plan-steps">
          {steps.map((s, i) => {
            const state = progress[i + 1]
            return (
              <li key={i} className={`plan-step${state ? ` plan-step-${state}` : ''}`}>
                <span className="plan-step-mark" aria-hidden>
                  {state === 'done' ? '✓' : state === 'doing' ? '▶' : '○'}
                </span>
                <span className="plan-step-text">
                  {s.who && <span className={`plan-who plan-who-${s.who}`} title={whoTitle(s, agents?.[i + 1])}>{whoLabel(s, agents?.[i + 1], likely)}</span>}
                  {s.text}
                </span>
              </li>
            )
          })}
        </ol>
      )}

      <details className="plan-full" open={showAll || steps.length === 0} onToggle={(e) => setShowAll((e.target as HTMLDetailsElement).open)}>
        <summary>The whole plan</summary>
        <Markdown text={blank ? 'This plan came through blank, so there is nothing to approve. Press Cancel, then ask for the plan again.' : plan} />
      </details>

      {status === 'pending' && !changing && (
        <div className="plan-actions">
          <button className="plan-approve" disabled={busy || blank} onClick={onApprove}>
            ✅ Approve and build
          </button>
          <button disabled={busy} onClick={() => setChanging(true)}>
            ✏️ Change it
          </button>
          <button disabled={busy} onClick={onCancel}>
            Cancel
          </button>
        </div>
      )}

      {status === 'pending' && changing && (
        <div className="plan-change">
          <textarea
            autoFocus
            rows={3}
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            placeholder="What should be different? e.g. keep the old menu, and let Codex do the tests"
          />
          <div className="plan-actions">
            <button
              className="plan-approve"
              disabled={busy || !feedback.trim()}
              onClick={() => {
                onRevise(feedback.trim())
                setChanging(false)
                setFeedback('')
              }}
            >
              Revise the plan
            </button>
            <button onClick={() => setChanging(false)}>Back</button>
          </div>
        </div>
      )}
    </div>
  )
}

export default PlanCard
