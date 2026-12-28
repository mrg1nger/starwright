import { useCallback, useEffect, useState } from 'react'
import type { GitHubSync, ProjectRecord, PublishStatus } from '@shared/types'
import Modal from './Modal'
import LoginTerminal from './LoginTerminal'

interface PublishDialogProps {
  project: ProjectRecord
  onClose: () => void
  onError: (message: string) => void
  /** Ask Claude to move leaked secrets out of the files. */
  onFixLeaks: (message: string) => void
}

type Terminal = { sessionId: string; purpose: 'gh-install' | 'gh-login' }

function repoNameFor(project: ProjectRecord): string {
  return project.name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'my-app'
}

function PublishDialog({ project, onClose, onError, onFixLeaks }: PublishDialogProps) {
  const [status, setStatus] = useState<PublishStatus | null>(null)
  const [terminal, setTerminal] = useState<Terminal | null>(null)
  const [repoName, setRepoName] = useState(repoNameFor(project))
  const [visibility, setVisibility] = useState<'private' | 'public'>('private')
  const [pushing, setPushing] = useState(false)
  const [justPublished, setJustPublished] = useState<string | null>(null)

  const [sync, setSync] = useState<GitHubSync | null>(null)

  const refresh = useCallback(() => {
    window.vibe.publish
      .status(project.id, project.path)
      .then(setStatus)
      .catch((err: Error) => onError(err.message))
    window.vibe.github
      .status(project.id, project.path, false)
      .then(setSync)
      .catch(() => undefined)
  }, [project.id, project.path, onError])

  useEffect(() => {
    refresh()
  }, [refresh])

  const startTerminal = useCallback(
    async (purpose: Terminal['purpose'], start: () => Promise<string>) => {
      try {
        setTerminal({ sessionId: await start(), purpose })
      } catch (err) {
        onError((err as Error).message)
      }
    },
    [onError]
  )

  const handleTerminalExit = useCallback(() => {
    setTerminal(null)
    refresh()
  }, [refresh])

  const handleGitHub = useCallback(async () => {
    setPushing(true)
    try {
      const url = await window.vibe.publish.github(project.id, project.path, { name: repoName, visibility })
      setJustPublished(url)
      refresh()
    } catch (err) {
      onError((err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      setPushing(false)
    }
  }, [project.id, project.path, repoName, visibility, refresh, onError])

  const leaks = status?.leaks ?? []
  const blocked = leaks.length > 0
  const githubUrl = justPublished ?? status?.githubUrl ?? null

  return (
    <Modal title="GitHub" onClose={onClose} wide>
      {!status && <p className="modal-muted">Checking your project…</p>}

      {blocked && (
        <div className="publish-blocked">
          <strong>🔑 Found secret keys in your files.</strong> Backing up would upload them, so it’s turned off
          until they’re moved into Secrets.
          <pre>{leaks.slice(0, 8).map((l) => `${l.file}:${l.line}  (${l.what})`).join('\n')}</pre>
          <button
            onClick={() =>
              onFixLeaks(
                `Secret keys are written into project files:\n${leaks
                  .slice(0, 20)
                  .map((l) => `- ${l.file}:${l.line} (${l.what})`)
                  .join('\n')}\nMove them out: read each from an environment variable instead and delete the value from the file. Tell me the names so I can add any that aren't in Starwright's Secrets panel yet.`
              )
            }
          >
            Ask Claude to fix it
          </button>
        </div>
      )}

      {terminal && (
        <div className="publish-terminal">
          <p className="modal-muted">
            {terminal.purpose === 'gh-login'
              ? 'Signing in to GitHub: press Enter to open your browser, then enter the code shown.'
              : 'Installing the GitHub app…'}
          </p>
          <LoginTerminal sessionId={terminal.sessionId} onExit={handleTerminalExit} api={window.vibe.install} />
        </div>
      )}

      {status && !terminal && (
        <section className="publish-card">
          <h4>💾 Back up to GitHub</h4>
          <p className="modal-muted">
            Saves your project and all its checkpoints to your GitHub account, so it’s safe off this computer.
          </p>
          {githubUrl && (
            <p className="publish-link">
              Backed up to{' '}
              <a href={githubUrl} target="_blank" rel="noreferrer">
                {githubUrl.replace('https://github.com/', '')}
              </a>
            </p>
          )}
          {!status.ghInstalled ? (
            <button
              className="publish-primary"
              onClick={() => startTerminal('gh-install', window.vibe.publish.ghInstall)}
            >
              Install GitHub app
            </button>
          ) : !status.ghLoggedIn ? (
            <button className="publish-primary" onClick={() => startTerminal('gh-login', window.vibe.publish.ghLogin)}>
              Sign in to GitHub
            </button>
          ) : (
            <>
              {!githubUrl && (
                <div className="publish-fields">
                  <input value={repoName} onChange={(e) => setRepoName(e.target.value)} placeholder="Repository name" />
                  <select value={visibility} onChange={(e) => setVisibility(e.target.value as 'private' | 'public')}>
                    <option value="private">Private (only you)</option>
                    <option value="public">Public (anyone can see the code)</option>
                  </select>
                </div>
              )}
              <button className="publish-primary" disabled={blocked || pushing} onClick={handleGitHub}>
                {pushing ? 'Backing up…' : githubUrl ? 'Back up latest changes' : 'Create repository & back up'}
              </button>
            </>
          )}
          {githubUrl && sync?.linked && (
            <>
              <label className="publish-check">
                <input
                  type="checkbox"
                  checked={sync.autoBackup}
                  onChange={async (e) => {
                    const next = await window.vibe.github.setAutoBackup(project.id, e.target.checked).catch(() => null)
                    if (next) setSync(next)
                  }}
                />
                <span>
                  Back up automatically after each request
                  <small>
                    Uploads when Claude or Codex finishes, so GitHub always has the latest. It also keeps your other
                    computer in step: open the project there and Starwright offers the newer work.
                  </small>
                </span>
              </label>
              {(sync.problem || sync.lastBackupAt) && (
                <p className="github-sync-line">
                  {sync.problem
                    ? `Last backup didn't go: ${sync.problem}`
                    : `Last backed up at ${new Date(sync.lastBackupAt!).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`}
                </p>
              )}
            </>
          )}
        </section>
      )}
    </Modal>
  )
}

export default PublishDialog
