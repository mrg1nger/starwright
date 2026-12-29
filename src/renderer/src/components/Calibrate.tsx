import { useEffect, useState } from 'react'
import { AGENT_NAMES, scoreRuns, suggestFaders, type CalibrateAgent, type CalibrateState } from '@shared/calibrate'
import { FADER_LABELS, type WorkFaders } from '@shared/balance'
import type { TeamAgent } from '@shared/team'
import type { WorkRoute } from '@shared/types'

const AGENTS: CalibrateAgent[] = ['claude', 'codex', 'api', 'local']
const ROUTES: WorkRoute[] = ['claude', 'codex', 'api', 'local']

interface CalibrateProps {
  faders: WorkFaders
  /** The user's own agents: each can be run too. */
  team: TeamAgent[]
  /** Puts the suggested faders on (Manual). */
  onApply: (faders: WorkFaders) => void
}

const secs = (s: number): string => (s >= 90 ? `${Math.round(s / 60)} min` : `${Math.round(s)} s`)
const when = (iso?: string): string => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '')

/**
 * The equalizer's Calibrate: the standard coding tasks on the chosen agents (each as its hand-off
 * runs it), pass rate, time and usage, then suggested fader positions. Only on demand: it spends
 * real plan usage, and a small set of tasks is noisy.
 */
function Calibrate({ faders, team, onApply }: CalibrateProps) {
  const [state, setState] = useState<CalibrateState | null>(null)
  const [setup, setSetup] = useState(false)
  const [agents, setAgents] = useState<Set<CalibrateAgent>>(new Set(['codex', 'local']))
  const [members, setMembers] = useState<Set<string>>(new Set())
  const [full, setFull] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    window.vibe.calibrate
      .state()
      .then(setState)
      .catch(() => setState(null))
    return window.vibe.calibrate.onChanged(setState)
  }, [])

  const running = state?.status === 'running' || state?.status === 'stopping'

  const picked = team.filter((a) => members.has(a.id))
  const start = (): void => {
    setError(null)
    window.vibe.calibrate
      .start({ agents: AGENTS.filter((a) => agents.has(a)), team: picked.map((a) => a.id), full })
      .then((s) => {
        setState(s)
        setSetup(false)
      })
      .catch((err: Error) => setError(err.message))
  }

  if (running && state) {
    const share = state.total ? state.done / state.total : 0
    return (
      <div className="eq-cal">
        <div className="eq-cal-head">
          <strong>Calibrating</strong>
          <button className="eq-cal-btn" disabled={state.status === 'stopping'} onClick={() => window.vibe.calibrate.stop().then(setState).catch(() => undefined)}>
            {state.status === 'stopping' ? 'Stopping…' : 'Stop'}
          </button>
        </div>
        <span className="eq-meter" role="progressbar" aria-label="Calibration progress" aria-valuemin={0} aria-valuemax={state.total} aria-valuenow={state.done}>
          <span style={{ width: `${share * 100}%` }} />
        </span>
        <p className="eq-hint">
          {state.done} of {state.total} runs done{state.current ? ` · now: ${state.current}` : ''}. It carries on if you close this.
        </p>
        <Results state={state} />
      </div>
    )
  }

  if (setup) {
    return (
      <div className="eq-cal">
        <div className="eq-cal-head">
          <strong>Calibrate</strong>
          <button className="eq-cal-btn" onClick={() => setSetup(false)}>
            Cancel
          </button>
        </div>
        <p className="eq-hint">Gives each agent the same standard coding tasks in a throwaway folder, the way its hand-offs run, and checks the results with tests it never sees.</p>
        <div className="eq-cal-agents" role="group" aria-label="Agents to calibrate">
          {AGENTS.map((a) => (
            <label key={a}>
              <input
                type="checkbox"
                checked={agents.has(a)}
                onChange={(e) => {
                  const next = new Set(agents)
                  if (e.target.checked) next.add(a)
                  else next.delete(a)
                  setAgents(next)
                }}
              />
              {AGENT_NAMES[a]}
            </label>
          ))}
          {team.map((a) => (
            <label key={a.id} title={a.model ?? undefined}>
              <input
                type="checkbox"
                checked={members.has(a.id)}
                onChange={(e) => {
                  const next = new Set(members)
                  if (e.target.checked) next.add(a.id)
                  else next.delete(a.id)
                  setMembers(next)
                }}
              />
              {a.name}
            </label>
          ))}
        </div>
        <div className="eq-mode eq-cal-size" role="radiogroup" aria-label="How much">
          <button role="radio" aria-checked={!full} className={!full ? 'on' : ''} onClick={() => setFull(false)}>
            Quick
          </button>
          <button role="radio" aria-checked={full} className={full ? 'on' : ''} onClick={() => setFull(true)}>
            Full
          </button>
        </div>
        <p className="eq-hint">
          {full
            ? 'Full: 5 small and 5 real-size tasks (a 22-file project), twice each. About an hour or more, mostly the local model.'
            : 'Quick: the 5 small tasks once. A few minutes per agent.'}{' '}
          {[...agents].some((a) => a !== 'local') || picked.some((a) => a.via === 'api')
            ? `It uses real plan usage${agents.has('claude') ? ', Claude included (Claude is only the reference: its fader is about your plan, not quality)' : ''}.`
            : 'The local model is free.'}
        </p>
        {error && (
          <p className="eq-problem" role="alert">
            {error}
          </p>
        )}
        <button className="eq-cal-btn eq-cal-go" disabled={!agents.size && !picked.length} onClick={start}>
          Start
        </button>
      </div>
    )
  }

  return (
    <div className="eq-cal">
      <div className="eq-cal-head">
        <span className="eq-hint eq-cal-last">
          {state && state.status !== 'idle' ? `Last calibrated ${when(state.finishedAt ?? state.startedAt)}${state.options?.full ? ' (full)' : ' (quick)'}${state.status === 'stopped' ? ', stopped part-way' : state.status === 'failed' ? ', failed' : ''}` : 'Not calibrated yet'}
        </span>
        <button className="eq-cal-btn" title="Run standard coding tasks on each agent and suggest fader positions (uses plan usage)" onClick={() => setSetup(true)}>
          Calibrate…
        </button>
      </div>
      {state && state.status !== 'idle' && <Results state={state} faders={faders} onApply={onApply} />}
    </div>
  )
}

function Results({ state, faders, onApply }: { state: CalibrateState; faders?: WorkFaders; onApply?: (faders: WorkFaders) => void }) {
  const scores = scoreRuns(state.runs)
  // One row per agent: the ones from Settings, then the team's.
  const names = [...new Set(scores.flatMap((s) => (s.member ? [s.member] : [])))]
  const agents: { agent: CalibrateAgent; member?: string }[] = [
    ...AGENTS.filter((a) => scores.some((s) => s.agent === a && !s.member)).map((agent) => ({ agent })),
    ...names.map((member) => ({ agent: scores.find((s) => s.member === member)!.agent, member }))
  ]
  const suggestion = faders && state.runs.length ? suggestFaders(state.runs, faders) : null
  const same = suggestion && ROUTES.every((r) => suggestion.faders[r] === faders?.[r])
  return (
    <>
      {state.error && <p className="eq-problem">{state.error}</p>}
      {state.skipped.map((s) => (
        <p key={s} className="eq-hint">
          Skipped {s}.
        </p>
      ))}
      {agents.length > 0 && (
        <table className="eq-cal-table">
          <thead>
            <tr>
              <th scope="col">Agent</th>
              <th scope="col">Small</th>
              <th scope="col">Real</th>
              <th scope="col">Median</th>
            </tr>
          </thead>
          <tbody>
            {agents.map(({ agent: a, member }) => {
              const small = scores.find((s) => s.agent === a && s.member === member && s.size === 'small')
              const real = scores.find((s) => s.agent === a && s.member === member && s.size === 'real')
              const name = member ?? AGENT_NAMES[a]
              const model = (small ?? real)?.model
              const all = state.runs.filter((r) => r.agent === a && r.member === member).map((r) => r.seconds).sort((x, y) => x - y)
              const timedOut = (small?.timedOut ?? 0) + (real?.timedOut ?? 0)
              return (
                <tr key={`${a} ${member ?? ''}`} title={model ? `${name} on ${model}` : undefined}>
                  <th scope="row">{name}</th>
                  <td>{small ? `${small.passed}/${small.total}` : '-'}</td>
                  <td>{real ? `${real.passed}/${real.total}` : '-'}</td>
                  <td>
                    {all.length ? secs(all[Math.floor((all.length - 1) / 2)]) : '-'}
                    {timedOut ? ` · ${timedOut} ran out of time` : ''}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      {suggestion && onApply && (
        <div className="eq-cal-suggest">
          <strong>Suggested</strong>
          <ul>
            {ROUTES.map((r) => (
              <li key={r}>
                <b>
                  {AGENT_NAMES[r]}: {FADER_LABELS[suggestion.faders[r]]}
                </b>{' '}
                <span>{suggestion.why[r]}</span>
              </li>
            ))}
          </ul>
          <button className="eq-cal-btn eq-cal-go" disabled={!!same} onClick={() => onApply(suggestion.faders)}>
            {same ? 'The faders are already there' : 'Use these faders'}
          </button>
        </div>
      )}
    </>
  )
}

export default Calibrate
