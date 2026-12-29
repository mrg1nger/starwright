import { useCallback, useEffect, useState } from 'react'
import type { AppSettings, CliStatus, DashboardCard, DashboardCardId, DashboardStats, ProjectRecord, Schedule, UpdateState } from '@shared/types'
import { DASHBOARD_CARDS, cardInfo, dashboardCards, dropCard, moveCard } from '@shared/dashboard'
import { describeAction } from '@shared/schedule'
import { isNewer } from '@shared/update'
import TokensChart, { compact } from '../components/TokensChart'
import WorkMeters from '../components/WorkMeters'
import { TOOL_NAMES, useToolVersions } from '../components/ToolUpdateBanner'
import { openedText } from '../lib/projectTags'

interface DashboardViewProps {
  settings: AppSettings
  claude: CliStatus
  /** Some agent can take requests (Claude or another). */
  canWork: boolean
  onSettingsChange: (patch: Partial<AppSettings>) => Promise<void>
  onOpenProject: (project: ProjectRecord) => void
  onShowProjects: () => void
  onShowSettings: (tab: 'general' | 'accounts') => void
}

const REFRESH_MS = 30_000
const RECENT = 6
const DAYS_KEY = 'starwright:dashboard-days'
const OUTCOMES: Record<string, string> = { done: 'Done', stopped: 'Stopped', error: 'Failed' }

function workedFor(seconds: number): string {
  const minutes = Math.round(seconds / 60)
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

function soon(iso: string): string {
  const d = new Date(iso)
  const time: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }
  return d.toLocaleString([], d.toDateString() === new Date().toDateString() ? time : { weekday: 'short', day: 'numeric', month: 'short', ...time })
}

/** What Starwright has been doing, on cards the user picks and arranges. */
function DashboardView({ settings, claude, canWork, onSettingsChange, onOpenProject, onShowProjects, onShowSettings }: DashboardViewProps) {
  const [days, setDays] = useState(() => (localStorage.getItem(DAYS_KEY) === '30' ? 30 : 7))
  const [stats, setStats] = useState<DashboardStats | null>(null)
  const [failed, setFailed] = useState(false)
  const [projects, setProjects] = useState<ProjectRecord[] | null>(null)
  const [editing, setEditing] = useState(false)
  const [cards, setCards] = useState(() => dashboardCards(settings.dashboard))
  const [dragged, setDragged] = useState<DashboardCardId | null>(null)

  // Changed on another device: follow it, but not under the user's hands.
  useEffect(() => {
    if (!editing) setCards(dashboardCards(settings.dashboard))
  }, [settings.dashboard, editing])

  useEffect(() => {
    let current = true
    const load = (): void => {
      window.vibe.dashboard
        .stats(days)
        .then((s) => {
          if (!current) return
          setStats(s)
          setFailed(false)
        })
        .catch(() => current && setFailed(true))
      window.vibe.project
        .list()
        .then((list) => current && setProjects(list))
        .catch(() => undefined)
    }
    load()
    const timer = setInterval(load, REFRESH_MS)
    window.addEventListener('focus', load)
    return () => {
      current = false
      clearInterval(timer)
      window.removeEventListener('focus', load)
    }
  }, [days])

  const pickDays = (span: number): void => {
    localStorage.setItem(DAYS_KEY, String(span))
    setDays(span)
  }

  const save = useCallback(
    (next: DashboardCard[] | null) => {
      setCards(dashboardCards(next))
      // The app says why when it can't be saved; show what's really kept.
      onSettingsChange({ dashboard: next }).catch(() => setCards(dashboardCards(settings.dashboard)))
    },
    [onSettingsChange, settings.dashboard]
  )

  const openProject = (id: string): void => {
    const project = projects?.find((p) => p.id === id)
    // A project whose folder isn't here is sorted out on the Projects screen.
    if (project && !project.missing) onOpenProject(project)
    else onShowProjects()
  }

  const body = (id: DashboardCardId) => {
    switch (id) {
      case 'projects':
        return <RecentProjects projects={projects} working={stats?.working ?? []} ready={canWork} onOpen={openProject} onAll={onShowProjects} />
      case 'versions':
        return <Versions onSettings={() => onShowSettings('general')} />
      case 'schedules':
        return <ComingUp paused={settings.schedulesPaused} />
      case 'work':
        return <WorkMeters days={days} />
      case 'backup':
        return <Backups settings={settings} />
    }
    if (!stats) return <p className="memory-hint">{failed ? "Couldn't load this. It tries again by itself." : 'Loading…'}</p>
    switch (id) {
      case 'stats':
        return <Stats stats={stats} />
      case 'tokens':
        return <TokensChart stats={stats} />
      case 'activity':
        return stats.latest.length ? (
          <ul className="dash-list">
            {stats.latest.map((r) => (
              <li key={r.at + r.projectId}>
                <button className="dash-row" disabled={!canWork} onClick={() => openProject(r.projectId)} title={r.text}>
                  <span className="dash-row-main">{r.text || '(no text)'}</span>
                  <small>
                    {r.projectName} · {openedText(r.at)} · {OUTCOMES[r.outcome] ?? r.outcome} · {workedFor(r.seconds)}
                  </small>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="memory-hint">Nothing asked yet.</p>
        )
      case 'todos':
        return stats.openTodos.count ? (
          <>
            <ul className="dash-list">
              {stats.openTodos.first.map((t, i) => (
                <li key={i}>
                  <button className="dash-row" disabled={!canWork} onClick={() => openProject(t.projectId)} title={t.text}>
                    <span className="dash-row-main">{t.text}</span>
                    <small>{t.projectName}</small>
                  </button>
                </li>
              ))}
            </ul>
            {stats.openTodos.count > stats.openTodos.first.length && (
              <p className="dash-note">and {stats.openTodos.count - stats.openTodos.first.length} more</p>
            )}
          </>
        ) : (
          <p className="memory-hint">Nothing left to do.</p>
        )
    }
  }

  const spare = DASHBOARD_CARDS.filter((c) => !cards.some((k) => k.id === c.id))

  return (
    <div className="dashboard-view">
      <div className="dash-head">
        <h2>Dashboard</h2>
        <div className="dash-period" role="group" aria-label="Period">
          {[7, 30].map((span) => (
            <button key={span} className={days === span ? 'active' : ''} aria-pressed={days === span} onClick={() => pickDays(span)}>
              {span} days
            </button>
          ))}
        </div>
        <span className="dash-head-gap" />
        {editing && settings.dashboard && <button onClick={() => save(null)}>Reset</button>}
        <button className={editing ? 'dash-done' : ''} title={editing ? undefined : 'Add, remove and rearrange the cards'} onClick={() => setEditing(!editing)}>
          {editing ? 'Done' : 'Edit'}
        </button>
      </div>

      {(claude.status === 'not_installed' || claude.status === 'logged_out') && (
        <div className="dash-setup">
          <span>
            <strong>{canWork ? 'Working without Claude.' : 'Finish setting up.'}</strong>{' '}
            {claude.status === 'not_installed' ? "Claude Code isn't installed yet." : "You're not logged in to Claude Code yet."}{' '}
            {canWork ? 'Your other agents lead every request until you do.' : 'Sign in to it or Codex, or set up a model in Settings → Models.'}
          </span>
          <button onClick={() => onShowSettings('accounts')}>Open Accounts</button>
        </div>
      )}

      {editing && <p className="dash-note">Drag cards to rearrange them, or use their buttons. Changes are saved as you make them.</p>}
      {!cards.length && !editing && <p className="memory-hint">No cards. Press Edit to add some.</p>}

      <div className={`dash-grid${editing ? ' editing' : ''}`}>
        {cards.map((card, i) => {
          const { title } = cardInfo(card.id)
          return (
            <section
              key={card.id}
              data-card={card.id}
              className={`dash-card${card.wide ? ' wide' : ''}${dragged === card.id ? ' dragged' : ''}`}
              draggable={editing}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move'
                e.dataTransfer.setData('text/plain', card.id)
                setDragged(card.id)
              }}
              onDragEnd={() => setDragged(null)}
              onDragOver={(e) => dragged && e.preventDefault()}
              onDrop={(e) => {
                if (!dragged) return
                e.preventDefault()
                if (dragged !== card.id) save(dropCard(cards, dragged, card.id))
                setDragged(null)
              }}
            >
              <div className="dash-card-head">
                <h3>{title}</h3>
                {editing && (
                  <div className="dash-card-tools">
                    <button disabled={i === 0} aria-label={`Move ${title} earlier`} title="Move earlier" onClick={() => save(moveCard(cards, card.id, -1))}>
                      ←
                    </button>
                    <button disabled={i === cards.length - 1} aria-label={`Move ${title} later`} title="Move later" onClick={() => save(moveCard(cards, card.id, 1))}>
                      →
                    </button>
                    <button
                      className="dash-width"
                      aria-label={`Make ${title} ${card.wide ? 'narrow' : 'wide'}`}
                      onClick={() => save(cards.map((c) => (c.id === card.id ? { id: c.id, ...(c.wide ? {} : { wide: true }) } : c)))}
                    >
                      {card.wide ? 'Narrow' : 'Wide'}
                    </button>
                    <button aria-label={`Remove ${title}`} title="Remove" onClick={() => save(cards.filter((c) => c.id !== card.id))}>
                      ✕
                    </button>
                  </div>
                )}
              </div>
              {/* While arranging, a click on a card's content shouldn't open things. */}
              <div className="dash-card-body" inert={editing}>
                {body(card.id)}
              </div>
            </section>
          )
        })}
      </div>

      {editing && spare.length > 0 && (
        <div className="dash-add">
          <h3>Add a card</h3>
          <ul>
            {spare.map((c) => (
              <li key={c.id}>
                <button onClick={() => save([...cards, { id: c.id }])}>
                  <strong>+ {c.title}</strong>
                  <small>{c.about}</small>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

function Stats({ stats }: { stats: DashboardStats }) {
  const tiles: [string, string, string?][] = [
    ['Projects', stats.projects.toLocaleString(), `${stats.activeProjects} worked on`],
    ['Requests', compact(stats.requests)],
    ['Hand-offs', compact(stats.handoffs)],
    ['Tokens', compact(stats.tokens.fresh + stats.tokens.output), 'new and written'],
    ['Time working', workedFor(stats.seconds)]
  ]
  return (
    <dl className="dash-stats">
      {tiles.map(([label, value, note]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
          {note && <small>{note}</small>}
        </div>
      ))}
    </dl>
  )
}

interface RecentProjectsProps {
  projects: ProjectRecord[] | null
  working: string[]
  ready: boolean
  onOpen: (id: string) => void
  onAll: () => void
}

function RecentProjects({ projects, working, ready, onOpen, onAll }: RecentProjectsProps) {
  if (!projects) return <p className="memory-hint">Loading…</p>
  const recent = [...projects].sort((a, b) => b.lastOpened.localeCompare(a.lastOpened)).slice(0, RECENT)
  return (
    <>
      {recent.length ? (
        <ul className="dash-list">
          {recent.map((p) => (
            <li key={p.id}>
              <button className="dash-row" disabled={!ready} title={ready ? p.path : 'Set up an agent first'} onClick={() => onOpen(p.id)}>
                <span className="dash-row-main">
                  {p.name}
                  {working.includes(p.id) && <span className="status-pill status-logged_in">Working</span>}
                </span>
                <small>{p.missing ? "Its folder isn't on this computer" : `Opened ${openedText(p.lastOpened)}`}</small>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="memory-hint">No projects yet.</p>
      )}
      <button className="dash-link" disabled={!ready} onClick={onAll}>
        {recent.length ? 'See them all' : 'Start one'}
      </button>
    </>
  )
}

function Versions({ onSettings }: { onSettings: () => void }) {
  const [update, setUpdate] = useState<UpdateState | null>(null)
  const [tools] = useToolVersions()
  useEffect(() => {
    window.vibe.update.state().then(setUpdate).catch(() => undefined)
    return window.vibe.update.onChanged(setUpdate)
  }, [])

  const current = update?.current ?? __APP_VERSION__
  const newer = update?.version && isNewer(update.version, current) ? update.version : null
  const rows = [
    { name: 'Starwright', version: current, state: newer ? `${newer} is out` : update?.checkedAt ? 'Newest' : 'Not checked yet', out: !!newer },
    ...(tools?.tools ?? []).map((t) => ({
      name: TOOL_NAMES[t.tool],
      version: t.installed ?? (t.bundled ? 'unknown' : 'not installed'),
      state: !t.installed ? '' : t.newer ? `${t.latest} is out${t.bundled ? ' (comes with Starwright)' : ''}` : t.latest ? 'Newest' : 'Not checked yet',
      out: t.newer
    }))
  ]
  return (
    <>
      <ul className="dash-versions">
        {rows.map((r) => (
          <li key={r.name}>
            <span>{r.name}</span>
            <strong>{r.version}</strong>
            <small className={r.out ? 'settings-warn' : ''}>{r.state}</small>
          </li>
        ))}
      </ul>
      <button className="dash-link" onClick={onSettings}>
        Updates in Settings
      </button>
    </>
  )
}

function ComingUp({ paused }: { paused: boolean }) {
  const [list, setList] = useState<(Schedule & { projectName: string })[] | null>(null)
  useEffect(() => {
    const load = (): void => void window.vibe.schedules.all().then(setList).catch(() => undefined)
    load()
    return window.vibe.schedules.onChanged(load)
  }, [])
  if (!list) return <p className="memory-hint">Loading…</p>
  if (paused) return <p className="memory-hint">All schedules are paused (Settings, Schedules).</p>
  const next = list
    .filter((s) => s.enabled && s.confirmed && s.nextAt)
    .sort((a, b) => Date.parse(a.nextAt!) - Date.parse(b.nextAt!))
    .slice(0, 5)
  if (!next.length) return <p className="memory-hint">Nothing scheduled. Add schedules from a project's ⏰ Schedules button.</p>
  return (
    <ul className="dash-list">
      {next.map((s) => (
        <li key={s.id} className="dash-row">
          <span className="dash-row-main">{s.name}</span>
          <small>
            {soon(s.nextAt!)} · {s.projectName} · {describeAction(s.action)}
          </small>
        </li>
      ))}
    </ul>
  )
}

function Backups({ settings }: { settings: AppSettings }) {
  return (
    <>
      <p className="dash-big">{settings.backupLastAt ? new Date(settings.backupLastAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'No backup yet'}</p>
      <p className="dash-note">{settings.backupDaily ? `Backed up once a day; the last ${settings.backupKeep} are kept.` : 'Daily backups are off (Settings, Backups).'}</p>
      {settings.backupLastError && <p className="settings-warn">The last try failed: {settings.backupLastError}</p>}
    </>
  )
}

export default DashboardView
