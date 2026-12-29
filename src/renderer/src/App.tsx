import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppSettings, CliName, CliStatus, ProjectRecord, ThemeDefinition } from '@shared/types'
import { ownAgentSetUp } from '@shared/balance'
import { findLeader } from '@shared/leader'
import AccountsView from './views/AccountsView'
import DashboardView from './views/DashboardView'
import ProjectPickerView from './views/ProjectPickerView'
import ChatView from './views/ChatView'
import HistoryView from './views/HistoryView'
import MemoryView from './views/MemoryView'
import SettingsView, { type SettingsTab } from './views/SettingsView'
import ExtensionsView from './views/ExtensionsView'
import TalkView from './views/TalkView'
import ToastHost from './components/ToastHost'
import UsageMeters from './components/UsageMeters'
import Equalizer from './components/Equalizer'
import UpdateBanner from './components/UpdateBanner'
import ToolUpdateBanner from './components/ToolUpdateBanner'
import { AppFooter, BrandTitle } from './components/Brand'
import { useToasts } from './lib/useToasts'
import { useCompactWhenCrowded } from './lib/useCompactWhenCrowded'
import { usePhone } from './lib/usePhone'
import { applyTheme } from './lib/theme'

type Screen = 'dashboard' | 'projects' | 'chat' | 'history' | 'memory' | 'globalMemory' | 'extensions' | 'talk' | 'settings'

// Logins and installs re-check right away (AccountsView), so this only catches
// changes made outside the app.
const STATUS_POLL_INTERVAL_MS = 60_000

function App() {
  const [screen, setScreen] = useState<Screen>('dashboard')
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('general')
  const showSettings = useCallback((tab: SettingsTab) => {
    setSettingsTab(tab)
    setScreen('settings')
  }, [])
  const [activeProject, setActiveProject] = useState<ProjectRecord | null>(null)
  const [statuses, setStatuses] = useState<Record<CliName, CliStatus>>({
    claude: { cli: 'claude', status: 'checking' },
    codex: { cli: 'codex', status: 'checking' }
  })
  const { toasts, pushToast, dismissToast } = useToasts()
  const showError = useCallback((message: string) => pushToast(message, 'error'), [pushToast])

  const refreshStatus = useCallback((cli: CliName) => {
    window.vibe.auth.check(cli).then((status) => {
      // A check that timed out on a busy machine says nothing new; keep what
      // we knew instead of flipping to "logged out" mid-session.
      setStatuses((prev) =>
        status.inconclusive && prev[cli].status !== 'checking' ? prev : { ...prev, [cli]: status }
      )
    })
  }, [])

  useEffect(() => {
    refreshStatus('claude')
    refreshStatus('codex')
    const interval = setInterval(() => {
      refreshStatus('claude')
      refreshStatus('codex')
    }, STATUS_POLL_INTERVAL_MS)
    return () => clearInterval(interval)
  }, [refreshStatus])

  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [themes, setThemes] = useState<ThemeDefinition[]>([])

  const reloadThemes = useCallback(async () => {
    setThemes(await window.vibe.themes.list())
  }, [])

  useEffect(() => {
    window.vibe.settings.get().then(setSettings)
    reloadThemes()
    // Changed in another window (or on another device): show it here too.
    return window.vibe.settings.onChanged(setSettings)
  }, [reloadThemes])

  // Remote access indicator (desktop): on, and how many browsers or tools are connected.
  const [remoteOnline, setRemoteOnline] = useState<number | null>(null)
  useEffect(() => {
    if (window.vibe.host === 'browser') return
    const check = (): void => {
      window.vibe.remote
        .status()
        .then((s) => setRemoteOnline(s.running ? s.devices.filter((d) => d.online).length : null))
        .catch(() => undefined)
    }
    check()
    const timer = setInterval(check, 5000)
    return () => clearInterval(timer)
  }, [settings?.remoteAccess])

  const activeTheme = themes.find((t) => t.id === settings?.themeId) ?? themes[0]
  useEffect(() => {
    if (activeTheme) applyTheme(activeTheme)
  }, [activeTheme])

  const changeSettings = useCallback(
    async (patch: Partial<AppSettings>) => {
      try {
        setSettings(await window.vibe.settings.update(patch))
      } catch (err) {
        showError(`Couldn't save settings: ${(err as Error).message}`)
        throw err
      }
    },
    [showError]
  )

  // Too much for one line (an iPad, a narrow window, a wide font): the meters go to a row of small tiles.
  const navRef = useRef<HTMLDivElement>(null)
  const phone = usePhone()
  const navCompact = useCompactWhenCrowded(navRef, !phone) || phone

  const claudeReady = statuses.claude.status === 'logged_in'
  // Without Claude, whoever else is set up leads the requests, so the projects open all the same.
  const canWork = claudeReady || statuses.codex.status === 'logged_in' || (!!settings && (ownAgentSetUp(settings) || !!findLeader(settings, settings.leader)?.member))
  const checking = statuses.claude.status === 'checking' || statuses.codex.status === 'checking'

  return (
    <div className="app">
      <div className={`app-nav${navCompact ? ' compact' : ''}`} ref={navRef}>
        <BrandTitle />
        <div className="app-nav-tabs" data-scroll-x>
          <button
            className={screen === 'dashboard' ? 'active' : ''}
            onClick={() => setScreen('dashboard')}
          >
            Dashboard
          </button>
          <button
            className={screen === 'projects' || screen === 'chat' || screen === 'history' || screen === 'memory' ? 'active' : ''}
            onClick={() => setScreen('projects')}
          >
            Projects
          </button>
          <button className={screen === 'talk' ? 'active' : ''} onClick={() => setScreen('talk')}>
            Chat
          </button>
          <button
            className={screen === 'globalMemory' ? 'active' : ''}
            onClick={() => setScreen('globalMemory')}
            title="What's remembered for every project (each project's own memory is under 🧠 Memory in its chat)"
          >
            Global memory
          </button>
          <button className={screen === 'extensions' ? 'active' : ''} onClick={() => setScreen('extensions')}>
            Extensions
          </button>
          <button
            className={screen === 'settings' ? 'active' : ''}
            onClick={() => showSettings('general')}
          >
            Settings
          </button>
        </div>
        {window.vibe.host === 'browser' ? (
          <span className="remote-indicator" title="You're using Starwright through Remote access">📡 Remote</span>
        ) : (
          remoteOnline !== null && (
            <button
              className="remote-indicator"
              onClick={() => showSettings('general')}
              title="Remote access is on (Settings, Remote access)"
            >
              📡 Remote{remoteOnline ? ` · ${remoteOnline} connected` : ''}
            </button>
          )
        )}
        <UsageMeters statuses={statuses}>
          {settings && canWork && (
            <Equalizer
              settings={settings}
              statuses={statuses}
              onChange={changeSettings}
              // In a project, the equalizer can be set for that project alone.
              project={screen === 'chat' || screen === 'history' || screen === 'memory' ? activeProject : null}
              onProjectChange={(updated) => setActiveProject((current) => (current?.id === updated.id ? updated : current))}
            />
          )}
        </UsageMeters>
      </div>

      {settings && <UpdateBanner settings={settings} onSettingsChange={changeSettings} />}
      {settings && <ToolUpdateBanner settings={settings} onSettingsChange={changeSettings} />}

      <div className="app-main">
        {screen === 'dashboard' && settings && (
          <DashboardView
            settings={settings}
            claude={statuses.claude}
            canWork={canWork}
            onSettingsChange={changeSettings}
            onOpenProject={(project) => {
              setActiveProject(project)
              setScreen('chat')
            }}
            onShowProjects={() => setScreen('projects')}
            onShowSettings={showSettings}
          />
        )}

        {screen === 'projects' && canWork && (
          <ProjectPickerView
            onOpen={(project) => {
              setActiveProject(project)
              setScreen('chat')
            }}
            onError={showError}
            onRemoved={(projectId) => setActiveProject((current) => (current?.id === projectId ? null : current))}
          />
        )}
        {screen === 'projects' && !canWork && !checking && (
          <div className="empty-state">
            <h2>Set up an agent first</h2>
            <p>
              Starwright needs at least one agent to work on your projects: sign in to Claude Code or Codex, or set up an API model or a
              local model.
            </p>
            <button onClick={() => showSettings('accounts')}>Sign in to Claude or Codex</button>{' '}
            <button onClick={() => showSettings('models')}>Set up a model</button>
          </div>
        )}

        {screen === 'chat' && activeProject && (
          <ChatView
            project={activeProject}
            onBack={() => setScreen('projects')}
            onOpenHistory={() => setScreen('history')}
            onOpenMemory={() => setScreen('memory')}
            onError={showError}
            thinkingLabel={activeTheme?.thinkingLabel ?? 'Claude is working…'}
          />
        )}
        {screen === 'history' && activeProject && (
          <HistoryView
            project={activeProject}
            onBack={() => setScreen('chat')}
            onError={showError}
          />
        )}
        {screen === 'memory' && activeProject && (
          <MemoryView
            scope="project"
            project={activeProject}
            onBack={() => setScreen('chat')}
            onOpenGlobal={() => setScreen('globalMemory')}
            onError={showError}
          />
        )}
        {screen === 'globalMemory' && <MemoryView scope="global" onError={showError} />}
        {screen === 'talk' && <TalkView onError={showError} />}
        {screen === 'extensions' && <ExtensionsView onError={showError} />}
        {screen === 'settings' && settings && (
          <SettingsView
            tab={settingsTab}
            onTab={setSettingsTab}
            accounts={<AccountsView statuses={statuses} onRefresh={refreshStatus} />}
            settings={settings}
            themes={themes}
            onSettingsChange={changeSettings}
            onThemesChange={reloadThemes}
            onError={showError}
          />
        )}
      </div>

      <AppFooter />
      <ToastHost toasts={toasts} onDismiss={dismissToast} />
    </div>
  )
}

export default App
