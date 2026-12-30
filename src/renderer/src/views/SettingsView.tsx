import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { AppSettings, ThemeDefinition, UsageSummaryRow } from '@shared/types'
import UsageReport from '../components/UsageReport'
import WorkMeters from '../components/WorkMeters'
import RemoteAccessSettings from '../components/RemoteAccessSettings'
import BackupSettings from '../components/BackupSettings'
import ScheduleSettings from '../components/ScheduleSettings'
import PhoneAlertSettings from '../components/PhoneAlertSettings'
import ModelSettings from '../components/ModelSettings'
import UpdateSettings from '../components/UpdateSettings'

interface GeneralSettingsProps {
  settings: AppSettings
  themes: ThemeDefinition[]
  onSettingsChange: (patch: Partial<AppSettings>) => Promise<void>
  onThemesChange: () => Promise<void>
  onError: (message: string) => void
}

export type SettingsTab = 'general' | 'models' | 'accounts'
const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'models', label: 'Models' },
  { id: 'accounts', label: 'Accounts' }
]

interface SettingsViewProps extends GeneralSettingsProps {
  tab: SettingsTab
  onTab: (tab: SettingsTab) => void
  /** What the Accounts tab shows. */
  accounts: ReactNode
}

function SettingsView({ tab, onTab, accounts, ...general }: SettingsViewProps) {
  return (
    <div className="settings-view">
      <h2>Settings</h2>
      <div className="settings-tabs" role="tablist" aria-label="Settings">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'active' : ''} onClick={() => onTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'accounts' ? (
        accounts
      ) : tab === 'models' ? (
        <ModelSettings settings={general.settings} onSettingsChange={general.onSettingsChange} />
      ) : (
        <GeneralSettings {...general} />
      )}
    </div>
  )
}

const SWATCH_VARS = ['bg', 'surface', 'accent', 'text', 'success-text', 'delegation-text'] as const

function GeneralSettings({ settings, themes, onSettingsChange, onThemesChange, onError }: GeneralSettingsProps) {
  const [themePrompt, setThemePrompt] = useState('')
  const [themePicture, setThemePicture] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [usageRows, setUsageRows] = useState<UsageSummaryRow[] | null>(null)

  useEffect(() => {
    window.vibe.usage
      .summary(7)
      .then(setUsageRows)
      .catch(() => setUsageRows([]))
  }, [])

  const handleGenerate = useCallback(async () => {
    const description = themePrompt.trim()
    if (!description) return
    setGenerating(true)
    try {
      const theme = await window.vibe.themes.generate(description, themePicture)
      await onThemesChange()
      await onSettingsChange({ themeId: theme.id })
      setThemePrompt('')
      if (theme.pictureError) onError(`The theme was made with colors only: ${theme.pictureError}`)
    } catch (err) {
      onError(`Couldn't generate that theme: ${(err as Error).message}`)
    } finally {
      setGenerating(false)
    }
  }, [themePrompt, themePicture, onThemesChange, onSettingsChange, onError])

  const handleDelete = useCallback(
    async (theme: ThemeDefinition) => {
      try {
        if (settings.themeId === theme.id) await onSettingsChange({ themeId: 'midnight' })
        await window.vibe.themes.delete(theme.id)
        await onThemesChange()
      } catch (err) {
        onError((err as Error).message)
      }
    },
    [settings.themeId, onSettingsChange, onThemesChange, onError]
  )

  return (
    <>
      <UpdateSettings settings={settings} onSettingsChange={onSettingsChange} />

      <section className="settings-section">
        <h3>How requests are handled</h3>
        <label className="settings-toggle">
          <span>
            Big requests
            <small>
              When a request sent in Build looks big, Starwright can ask whether to plan it first: whoever leads looks
              around and shows a plan to approve before anything changes. When Haiku doesn't sort the request, a small
              model on this PC judges its size (with your local model, if it's loaded and free).
            </small>
          </span>
          <select
            value={settings.planBigRequests}
            onChange={(e) =>
              onSettingsChange({ planBigRequests: e.target.value as typeof settings.planBigRequests }).catch(() => undefined)
            }
          >
            <option value="ask">Ask me to plan first</option>
            <option value="always">Always plan them first</option>
            <option value="off">Just build</option>
          </select>
        </label>

        <label className="settings-toggle">
          <input
            type="checkbox"
            checked={settings.autoAsk}
            onChange={(e) => onSettingsChange({ autoAsk: e.target.checked }).catch(() => undefined)}
          />
          <span>
            Answer plain questions the cheap way
            <small>
              A message that is only a question ("which file handles X?", "how many realms are there?") is answered
              in Ask mode even when you're in Build, so it doesn't re-read the whole coding conversation. The reply
              has a button to send it to Build instead.
            </small>
          </span>
        </label>

        <label className="settings-toggle">
          <input
            type="checkbox"
            checked={settings.autoMemory}
            onChange={(e) => onSettingsChange({ autoMemory: e.target.checked }).catch(() => undefined)}
          />
          <span>
            Save memory automatically
            <small>
              After each request a quick background pass (the local model, or the API model if you let it, otherwise Haiku) decides what's worth remembering, so Claude and Codex don't
              each spend a step on it. Applies to new chats. Saved facts are labelled "Saved automatically" on
              the Memory screen.
            </small>
          </span>
        </label>

        <label className="settings-toggle">
          <input
            type="checkbox"
            checked={settings.webSearch}
            onChange={(e) => onSettingsChange({ webSearch: e.target.checked }).catch(() => undefined)}
          />
          <span>
            Search the web when needed
            <small>
              Claude and Codex look things up online on their own when an answer depends on something current or
              that they aren't sure of (the latest version of something, docs, an unfamiliar error), and say where it
              came from. The API model and the local model can't search. Applies to new chats and questions.
            </small>
          </span>
        </label>

        <label className="settings-toggle">
          <input
            type="checkbox"
            checked={settings.autoCompact}
            onChange={(e) => onSettingsChange({ autoCompact: e.target.checked }).catch(() => undefined)}
          />
          <span>
            Compact long conversations automatically
            <small>
              A long conversation is re-read on every step. Once it passes the size below, Starwright first saves the
              rules, procedures and project brief to memory, then has Claude summarise the conversation in place
              and carry on in the same session. Details can still be lost, so keep important rules in Memory.
              You can also compact from the chat at any time.
            </small>
          </span>
        </label>

        <label className="settings-toggle settings-subtoggle">
          <span>
            Compact at about
            <small>Lower saves more usage but summarises sooner.</small>
          </span>
          <select
            value={settings.rotateAtTokens}
            disabled={!settings.autoCompact}
            onChange={(e) => onSettingsChange({ rotateAtTokens: Number(e.target.value) }).catch(() => undefined)}
          >
            {[60_000, 90_000, 120_000, 160_000, 200_000].map((n) => (
              <option key={n} value={n}>
                {n / 1000}k tokens
              </option>
            ))}
          </select>
        </label>

        <label className="settings-toggle">
          <input
            type="checkbox"
            checked={settings.exportAgentsFile}
            onChange={(e) => onSettingsChange({ exportAgentsFile: e.target.checked }).catch(() => undefined)}
          />
          <span>
            Share key facts with other tools (AGENTS.md)
            <small>
              Off by default. Keeps a block of this project's key facts in an AGENTS.md file in the project
              folder, so other AI tools opened there see them too. If Starwright creates the file it's added to
              .gitignore, so it isn't published with your code. Facts that look like secrets are left out.
            </small>
          </span>
        </label>

        <label className="settings-toggle">
          <input
            type="checkbox"
            checked={settings.codeMap}
            onChange={(e) => onSettingsChange({ codeMap: e.target.checked }).catch(() => undefined)}
          />
          <span>
            Keep a map of your code
            <small>
              A one-line summary of each source file (only for files that changed), so Claude and Codex can find
              where things live with one search instead of exploring the project. Written in the background after
              requests, by the local model (or the API model if you let it), otherwise by Haiku (a little Claude usage).
            </small>
          </span>
        </label>

        <label className="settings-toggle">
          <input
            type="checkbox"
            checked={settings.codexReview}
            onChange={(e) => onSettingsChange({ codexReview: e.target.checked }).catch(() => undefined)}
          />
          <span>
            Get a second opinion on changes
            <small>
              Whoever leads, another agent reviews what changed for bugs, security problems and anything you asked
              for that's missing, and the leader fixes what's real before it's done. Codex reviews first, then Claude,
              then an API model (that costs a little). It's skipped for small edits, when no other agent is available, and
              for agents at Off in the equalizer or low on plan. Adds up to a minute to bigger requests.
            </small>
          </span>
        </label>

        {settings.codexReview && (
          <label className="settings-toggle">
            <input
              type="checkbox"
              checked={settings.reviewLocal}
              onChange={(e) => onSettingsChange({ reviewLocal: e.target.checked }).catch(() => undefined)}
            />
            <span>
              Let the local model give it when nobody else can
              <small>
                Free and private, but slower: about half a minute for a small change, 4 minutes at most. It's never asked
                about its own work.
              </small>
            </span>
          </label>
        )}

        <label className="settings-toggle">
          <input
            type="checkbox"
            checked={settings.checkClaude !== false}
            onChange={(e) => onSettingsChange({ checkClaude: e.target.checked }).catch(() => undefined)}
          />
          <span>
            Check Claude's changes
            <small>
              After Claude changes code itself, Starwright runs the same quick checks it runs after a hand-off (script
              syntax, JSON, the project's npm test). If they fail, Claude fixes it once before it's done. No AI plan is
              used; a slow test suite adds its time (up to 90 seconds).
            </small>
          </span>
        </label>

        <label className="settings-toggle">
          <input
            type="checkbox"
            checked={settings.checkRequest !== false}
            onChange={(e) => onSettingsChange({ checkRequest: e.target.checked }).catch(() => undefined)}
          />
          <span>
            Check the work against your request
            <small>
              Before a request counts as done, whoever led it goes back over what you asked for, point by point, does
              anything that was missed, and lists the result. Requests with one small thing in them skip it. Uses a
              little more of the leader's plan (or credit) each time.
            </small>
          </span>
        </label>
      </section>

      <section className="settings-section">
        <h3>Running in the background</h3>
        <label className="settings-toggle">
          <input
            type="checkbox"
            checked={settings.trayMode}
            onChange={(e) => onSettingsChange({ trayMode: e.target.checked }).catch(() => undefined)}
          />
          <span>
            Keep running in the tray when the window is closed
            <small>
              Closing the window frees its memory, but Starwright keeps working: requests carry on, and browsers and
              phones stay connected. Open it again, copy the pairing code or quit from the tray icon (bottom right of
              the taskbar). Windows notifications say when something is waiting for you.
            </small>
          </span>
        </label>
        <label className="settings-toggle">
          <input
            type="checkbox"
            checked={settings.startWithWindows}
            onChange={(e) => onSettingsChange({ startWithWindows: e.target.checked }).catch(() => undefined)}
          />
          <span>
            Start with Windows, in the tray
            <small>
              Starwright starts when you sign in, with no window, ready for your browsers and phone. (Only for the
              installed app.)
            </small>
          </span>
        </label>
        {(settings.trayMode || settings.startWithWindows) && settings.remoteAccess === 'off' && (
          <p className="chat-error">
            Remote access is off, so with no window open the only way in is the tray icon. Turn it on below to use
            Starwright from a browser or your phone.
          </p>
        )}
      </section>

      <section className="settings-section">
        <h3>Schedules</h3>
        <ScheduleSettings settings={settings} onSettingsChange={onSettingsChange} />
      </section>

      <section className="settings-section">
        <h3>Backups</h3>
        <BackupSettings settings={settings} onSettingsChange={onSettingsChange} onError={onError} />
      </section>

      <section className="settings-section">
        <h3>Phone alerts</h3>
        <PhoneAlertSettings settings={settings} onSettingsChange={onSettingsChange} onError={onError} />
      </section>

      <section className="settings-section">
        <h3>Remote access</h3>
        <RemoteAccessSettings settings={settings} onSettingsChange={onSettingsChange} onError={onError} />
      </section>

      <section className="settings-section">
        <h3>Where your usage goes (last 7 days)</h3>
        <WorkMeters />
        {usageRows === null ? (
          <p className="memory-hint">Loading…</p>
        ) : usageRows.length === 0 ? (
          <p className="memory-hint">Nothing recorded yet. Usage is logged as you work.</p>
        ) : (
          <table className="usage-table">
            <thead>
              <tr>
                <th>What</th>
                <th>Runs</th>
                <th title="Input processed fresh (not served from cache)">New</th>
                <th title="Input reused from the prompt cache (cheap)">Cached</th>
                <th>Written</th>
              </tr>
            </thead>
            <tbody>
              {usageRows.map((r) => (
                <tr key={r.kind}>
                  <td>{r.kind}</td>
                  <td>{r.runs}</td>
                  <td>{r.fresh.toLocaleString()}</td>
                  <td>{r.cached.toLocaleString()}</td>
                  <td>{r.output.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <small className="memory-hint">
          Token counts from Starwright's own log. "request" is Claude working on what you asked; "route", "scribe",
          "tidy", "codemap" and "summary" are the small Haiku helpers; "handoff" and "review" are Codex.
        </small>
        <UsageReport />
      </section>

      <section className="settings-section">
        <div className="settings-section-header">
          <h3>Themes</h3>
          <button onClick={() => window.vibe.themes.openFolder()}>Open themes folder</button>
        </div>

        <div className="theme-grid">
          {themes.map((theme) => (
            <div
              key={theme.id}
              className={`theme-card${settings.themeId === theme.id ? ' active' : ''}`}
              style={{
                background: theme.imagePreview
                  ? `linear-gradient(color-mix(in srgb, ${theme.vars.bg} ${Math.round((theme.imageDim ?? 0.4) * 100)}%, transparent), color-mix(in srgb, ${theme.vars.bg} ${Math.round((theme.imageDim ?? 0.4) * 100)}%, transparent)), url("${theme.imagePreview}") center / cover no-repeat, ${theme.vars.bg}`
                  : `${theme.vars['bg-image']}, ${theme.vars.bg}`,
                color: theme.vars.text,
                fontFamily: theme.vars.font
              }}
            >
              <div className="theme-card-name">{theme.name}</div>
              <div className="theme-swatches">
                {SWATCH_VARS.map((v) => (
                  <span key={v} style={{ background: theme.vars[v] }} />
                ))}
              </div>
              {theme.description && <p className="theme-card-desc">{theme.description}</p>}
              <div className="theme-card-actions">
                <span className="theme-source">{theme.source === 'built-in' ? 'Built-in' : theme.source === 'generated' ? 'Generated' : 'Extension'}</span>
                {settings.themeId === theme.id ? (
                  <span className="theme-applied">Applied</span>
                ) : (
                  <button onClick={() => onSettingsChange({ themeId: theme.id }).catch(() => undefined)}>
                    Apply
                  </button>
                )}
                {theme.source !== 'built-in' && <button onClick={() => handleDelete(theme)}>Delete</button>}
              </div>
            </div>
          ))}
        </div>

        <div className="theme-generate">
          <h4>Generate a theme</h4>
          <p className="memory-hint">
            Describe a vibe and Claude will design a theme for it. It's saved as a theme extension you can reuse.
          </p>
          <label className="settings-toggle theme-picture-toggle">
            <input type="checkbox" checked={themePicture} disabled={generating} onChange={(e) => setThemePicture(e.target.checked)} />
            <span>
              Draw a background picture with Codex
              <small>
                Codex paints a detailed picture of it for the background (about a minute, from your Codex plan's usage), and
                the colors are picked to match it. If Codex can't, the theme is made with colors only.
              </small>
            </span>
          </label>
          <div className="memory-add-row">
            <input
              value={themePrompt}
              onChange={(e) => setThemePrompt(e.target.value)}
              placeholder="e.g. cozy Studio Ghibli forest at dusk, or 90s cyberpunk terminal"
              disabled={generating}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleGenerate()
              }}
            />
            <button onClick={handleGenerate} disabled={generating || !themePrompt.trim()}>
              {generating ? (themePicture ? 'Painting and designing…' : 'Designing…') : 'Generate'}
            </button>
          </div>
        </div>
      </section>
    </>
  )
}

export default SettingsView
