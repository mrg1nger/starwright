import { useEffect, useRef, useState } from 'react'
import { teamOf } from '@shared/team'
import { chosenLeader, findLeader, leaderChoices, startName, withLeader, type LeaderId } from '@shared/leader'
import type { AppSettings, CliName, CliStatus, ProjectRecord, RouteWork, WorkRoute } from '@shared/types'
import {
  FADER_HELP,
  FADER_LABELS,
  FADER_MAX,
  FADER_PRESETS,
  faderProblem,
  fadersOf,
  leadersInOrder,
  localOnly,
  presetOf,
  projectWorkOf,
  withProjectWork,
  withoutClaude,
  workModeOf,
  type ProjectWork,
  type WorkFaders,
  type WorkMode
} from '@shared/balance'
import Calibrate from './Calibrate'

const ROUTES: { id: WorkRoute; label: string }[] = [
  { id: 'claude', label: 'Claude' },
  { id: 'codex', label: 'Codex' },
  { id: 'api', label: 'API' },
  { id: 'local', label: 'Local' }
]

const LEADER_WORDS = { codex: 'Codex', api: 'the API model', local: 'the local model' }

interface EqualizerProps {
  settings: AppSettings
  statuses: Record<CliName, CliStatus>
  onChange: (patch: Partial<AppSettings>) => Promise<void>
  /** The project open now, if any: the equalizer can be set for it alone. */
  project?: ProjectRecord | null
  /** The open project with its own settings saved (or removed). */
  onProjectChange?: (project: ProjectRecord) => void
}

/** Why a route can't take work whatever its fader says (it isn't set up), or null. */
function notReady(route: WorkRoute, settings: AppSettings, statuses: Record<CliName, CliStatus>): string | null {
  if (route === 'claude') return statuses.claude.status === 'logged_in' ? null : 'not signed in'
  if (route === 'codex') return statuses.codex.status === 'logged_in' ? null : 'not signed in'
  if (route === 'api') return !settings.apiHandoffs ? 'hand-offs off in Settings' : !settings.apiModel && !teamOf(settings).some((a) => a.on && a.via === 'api') ? 'not set up (Settings → Models)' : null
  return settings.localHandoffs ? null : 'hand-offs off in Settings'
}

/**
 * The work equalizer: a fader per route (Claude, Codex, the API model, the local model) with a meter beside
 * each showing what it actually did this week, Auto or Manual, and presets. Opens from the top bar.
 */
function Equalizer({ settings, statuses, onChange, project, onProjectChange }: EqualizerProps) {
  const [open, setOpen] = useState(false)
  const [work, setWork] = useState<Record<WorkRoute, RouteWork> | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  // The open project's own settings, when it has them; otherwise the global ones.
  const own = project ? projectWorkOf(project.work) : null
  const effective = withProjectWork(settings, own)
  const mode = workModeOf(effective)
  const faders = fadersOf(effective)
  const preset = presetOf(faders)
  // Not signed in, Claude counts as Off whatever its fader says: who leads instead.
  const noClaude = statuses.claude.status === 'logged_out' || statuses.claude.status === 'not_installed'
  const without = withoutClaude(effective)
  // Who the user picked to lead instead of Claude; else, with Claude at Off, the highest fader does.
  const chosen = chosenLeader(effective)
  const leading: LeaderId = chosen?.id ?? (mode === 'manual' && faders.claude === 0 ? leadersInOrder(faders)[0] : 'claude')
  const stoodIn = leadersInOrder(fadersOf(without)).filter((r) => !notReady(r, settings, statuses))

  useEffect(() => {
    if (!open) return
    window.vibe.usage
      .work(7)
      .then(setWork)
      .catch(() => setWork(null))
    const away = (e: MouseEvent): void => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', away)
    window.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', away)
      window.removeEventListener('keydown', esc)
    }
  }, [open])

  const saveOwn = (work: ProjectWork | null): void => {
    if (!project) return
    window.vibe.project
      .setWork(project.id, work)
      .then((saved) => {
        const next = { ...project }
        if (saved) next.work = saved
        else delete next.work
        onProjectChange?.(next)
      })
      .catch((err: Error) => setProblem(err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')))
  }

  const save = (next: WorkFaders, nextMode: WorkMode = 'manual'): void => {
    const why = faderProblem(next)
    setProblem(why)
    if (why) return
    if (own) saveOwn({ ...own, mode: nextMode, faders: next })
    else onChange({ workFaders: next, workMode: nextMode }).catch(() => undefined)
  }

  const setAuto = (): void => {
    if (own) saveOwn({ ...own, mode: 'auto', faders })
    else onChange({ workMode: 'auto' }).catch(() => undefined)
  }

  /** Picks who leads. One at Off couldn't work, so its fader comes up with it. */
  const setLeader = (id: LeaderId): void => {
    const route = id === 'claude' ? 'claude' : findLeader(settings, id)?.route
    if (!route) return
    setProblem(null)
    const next = mode === 'manual' && faders[route] === 0 ? { ...faders, [route]: 3 } : faders
    if (own) saveOwn({ mode, faders: next, leader: id })
    else onChange({ leader: id, ...(mode === 'manual' ? { workFaders: next } : {}) }).catch(() => undefined)
  }

  // This project only: starts from the global settings as they are now. All projects: back to them.
  const setScope = (alone: boolean): void => {
    setProblem(null)
    if (alone && !own) saveOwn({ mode: workModeOf(settings), faders: fadersOf(settings), leader: settings.leader ?? 'claude' })
    else if (!alone && own) saveOwn(null)
  }

  const builds = work ? ROUTES.reduce((n, r) => n + work[r.id].build, 0) : 0
  const label = chosen ? `${startName(chosen.name)} leads` : mode === 'auto' ? 'Auto' : preset?.label ?? 'Custom'
  const leaderMissing = chosen && !chosen.member ? notReady(chosen.route, settings, statuses) : null
  const whose = own ? ` for ${project?.name ?? 'this project'} only` : project ? ' (all projects)' : ''

  return (
    <div className="eq" ref={box}>
      <button
        className={`eq-toggle${open ? ' on' : ''}${own ? ' eq-own' : ''}`}
        aria-expanded={open}
        title={`Who does the work${whose}: ${label}${mode === 'manual' ? ` (Claude ${faders.claude}, Codex ${faders.codex}, API ${faders.api}, local ${faders.local})` : ''}. Click to change.`}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="eq-bars" aria-hidden>
          {ROUTES.map((r) => (
            <span key={r.id} style={{ height: `${mode === 'auto' ? 50 : 15 + (faders[r.id] / FADER_MAX) * 85}%` }} />
          ))}
        </span>
        <span className="eq-label">{label}</span>
        {own && (
          <span className="eq-own-mark" aria-label="this project's own settings">
            ●
          </span>
        )}
      </button>

      {open && (
        <div className="eq-panel" role="dialog" aria-label="Work equalizer">
          <div className="eq-head">
            <strong>Who does the work</strong>
            <div className="eq-mode" role="radiogroup" aria-label="Mode">
              {(['auto', 'manual'] as const).map((m) => (
                <button
                  key={m}
                  role="radio"
                  aria-checked={mode === m}
                  className={mode === m ? 'on' : ''}
                  onClick={() => (m === 'manual' ? save(faders) : setAuto())}
                >
                  {m === 'auto' ? 'Auto' : 'Manual'}
                </button>
              ))}
            </div>
          </div>
          {project && (
            <div className="eq-scope" role="radiogroup" aria-label="Which projects these settings are for">
              <button role="radio" aria-checked={!own} className={!own ? 'on' : ''} onClick={() => setScope(false)} title="Use the global equalizer, the same for every project">
                All projects
              </button>
              <button
                role="radio"
                aria-checked={!!own}
                className={own ? 'on' : ''}
                onClick={() => setScope(true)}
                title={`Give ${project.name} its own settings (they start as a copy of the global ones)`}
              >
                Only {project.name}
              </button>
            </div>
          )}
          {own && <p className="eq-hint">These settings are only for {project?.name}. Other projects keep the global ones; choose All projects to go back to them.</p>}
          <label className="eq-leader">
            <span>Who leads</span>
            <select value={leading} onChange={(e) => setLeader(e.target.value as LeaderId)} aria-label="Who leads">
              {leaderChoices(settings).map((c) => {
                const missing = c.id.includes(':') ? null : notReady(c.id as WorkRoute, settings, statuses)
                return (
                  <option key={c.id} value={c.id} disabled={!!missing && c.id !== leading}>
                    {c.label}
                    {missing ? ' - not set up' : ''}
                  </option>
                )
              })}
            </select>
          </label>
          {chosen && (
            <p className="eq-hint eq-chosen">
              {leaderMissing
                ? `${startName(chosen.name)} can't lead yet: ${leaderMissing}. Another agent leads until then.`
                : localOnly(withLeader(effective))
                  ? `${startName(chosen.name)} plans, builds and answers every request by itself.`
                  : `${startName(chosen.name)} plans, builds and answers every request, and hands pieces of bigger ones to the agents turned up below. The API spending limit for one task covers them all together. If it can't lead, another agent does, Claude last.`}
            </p>
          )}
          {chosen && !noClaude && (
            <p className="eq-hint eq-claude-too">
              {mode === 'manual' && faders.claude === 0
                ? 'Claude is at Off: no request or background job uses your Claude plan.'
                : 'Claude can be handed pieces too, the hard ones first, and may do small background jobs, so your Claude plan is still used. To use none, turn its fader to Off.'}
            </p>
          )}
          <p className="eq-hint">
            {mode === 'auto'
              ? 'Auto: Starwright leans toward whichever plan has more left, and gives simple parts to the cheaper agents first. Move a fader or pick a preset to set it yourself.'
              : 'Manual: the faders decide. Higher means more of the work; Off means never. The bar under each shows what it actually built in the last 7 days.'}
          </p>

          <div className={`eq-faders${mode === 'auto' ? ' eq-faders-auto' : ''}`}>
            {ROUTES.map(({ id, label: name }) => {
              const level = faders[id]
              const missing = notReady(id, settings, statuses)
              const share = work && builds ? work[id].build / builds : 0
              return (
                <div key={id} className={`eq-channel${missing ? ' eq-channel-missing' : ''}`} title={`${FADER_HELP[id]}${missing ? `\n(${name}: ${missing})` : ''}`}>
                  <span className="eq-level">{FADER_LABELS[level]}</span>
                  <input
                    type="range"
                    min={0}
                    max={FADER_MAX}
                    step={1}
                    value={level}
                    aria-label={`${name}: how much of the work`}
                    aria-valuetext={FADER_LABELS[level]}
                    onChange={(e) => save({ ...faders, [id]: Number(e.target.value) })}
                  />
                  <span className="eq-name">{name}</span>
                  <span className="eq-meter" role="meter" aria-label={`${name}'s share of the building, last 7 days`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}>
                    <span style={{ width: `${share * 100}%` }} />
                  </span>
                  <small className="eq-share">{work ? (builds ? `${Math.round(share * 100)}%` : '-') : '…'}</small>
                  {missing && <small className="eq-missing">{missing}</small>}
                </div>
              )
            })}
          </div>

          {problem && <p className="eq-problem" role="alert">{problem}</p>}
          {noClaude && !chosen && !(mode === 'manual' && faders.claude === 0) && (
            <p className="eq-hint eq-no-claude">
              {localOnly(without) || stoodIn.length
                ? `Claude isn't signed in, so it counts as Off: ${stoodIn.length ? LEADER_WORDS[stoodIn[0]] : 'the local model'} leads each request.`
                : "Claude isn't signed in, and none of the agents turned up here is set up. Sign in, or set up a model, in Settings."}
            </p>
          )}
          {!chosen && mode === 'manual' && faders.claude === 0 && !problem && (
            <p className="eq-hint">
              {localOnly({ workMode: mode, workFaders: faders })
                ? "Local only: the local model plans, builds and answers every request, and does the background jobs. Nothing uses Claude, Codex or the API model, and if the local model can't do something, nothing else takes over."
                : `Claude is at Off: ${LEADER_WORDS[leadersInOrder(faders)[0]]} plans, builds and answers every request${leadersInOrder(faders).length > 1 ? ` (${leadersInOrder(faders).slice(1).map((r) => LEADER_WORDS[r]).join(', then ')} when it isn't available)` : ''}, and nothing uses your Claude plan.`}
            </p>
          )}

          <div className="eq-presets">
            {FADER_PRESETS.map((p) => (
              <button
                key={p.id}
                className={mode === 'manual' && preset?.id === p.id ? 'on' : ''}
                title={p.help}
                onClick={() => save({ ...p.faders })}
              >
                {p.label}
              </button>
            ))}
          </div>

          <Calibrate team={teamOf(settings)} faders={faders} onApply={(next) => save(next)} />
        </div>
      )}
    </div>
  )
}

export default Equalizer
