import { useCallback, useEffect, useState } from 'react'
import type { AppSettings, LmStudioStatus } from '@shared/types'
import { LLAMA_CPP_DEFAULT_URL, LM_STUDIO_DEFAULT_URL, LOCAL_SERVER_NAMES, localServerModel, localServerOf, localServerUrl, modelLabel, type LocalServerKind } from '@shared/localServer'

interface LmStudioSettingsProps {
  settings: AppSettings
  onSettingsChange: (patch: Partial<AppSettings>) => Promise<void>
}

/** Background jobs often send a long conversation or several files; less context than this fails them. */
const SMALL_CONTEXT = 16_000

const isLocal = (url: string): boolean => /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(url.trim())

/** The local model, on LM Studio or llama.cpp: background jobs, Talk and coding hand-offs for free. */
function LmStudioSettings({ settings, onSettingsChange }: LmStudioSettingsProps) {
  const server = localServerOf(settings)
  const name = LOCAL_SERVER_NAMES[server]
  const llama = server === 'llamacpp'
  const savedUrl = localServerUrl(settings)
  const [status, setStatus] = useState<LmStudioStatus | null>(null)
  const [looking, setLooking] = useState(false)
  const [checking, setChecking] = useState(false)
  const [check, setCheck] = useState<{ ok: boolean; message: string } | null>(null)
  const [url, setUrl] = useState(savedUrl)
  const [contextText, setContextText] = useState(String(settings.lmStudioContextLength))
  // Follow changes made elsewhere (another window, a phone).
  useEffect(() => setUrl(savedUrl), [savedUrl])
  useEffect(() => setContextText(String(settings.lmStudioContextLength)), [settings.lmStudioContextLength])
  const [unloadText, setUnloadText] = useState(String(settings.lmStudioUnloadMinutes))
  useEffect(() => setUnloadText(String(settings.lmStudioUnloadMinutes)), [settings.lmStudioUnloadMinutes])

  const saveUnload = (): void => {
    const n = Math.round(Number(unloadText.trim()))
    if (!Number.isFinite(n) || n < 0) {
      setUnloadText(String(settings.lmStudioUnloadMinutes))
      return
    }
    if (n !== settings.lmStudioUnloadMinutes) onSettingsChange({ lmStudioUnloadMinutes: n }).catch(() => undefined)
  }

  const saveContext = (): void => {
    const n = Math.round(Number(contextText.replace(/[,\s_]/g, '')))
    if (!Number.isFinite(n) || n < 2048) {
      setContextText(String(settings.lmStudioContextLength))
      return
    }
    if (n !== settings.lmStudioContextLength) onSettingsChange({ lmStudioContextLength: n }).catch(() => undefined)
  }

  const look = useCallback(async () => {
    setLooking(true)
    try {
      setStatus(await window.vibe.lmStudio.status())
    } catch (err) {
      setStatus({ running: false, url: savedUrl, models: [], server, error: (err as Error).message })
    } finally {
      setLooking(false)
    }
  }, [savedUrl, server])

  useEffect(() => {
    look().catch(() => undefined)
  }, [look])

  const runCheck = useCallback(async () => {
    setChecking(true)
    setCheck(null)
    try {
      setCheck(await window.vibe.lmStudio.check())
    } catch (err) {
      setCheck({ ok: false, message: (err as Error).message })
    } finally {
      setChecking(false)
    }
  }, [])

  const saveUrl = (): void => {
    const next = url.trim() || (llama ? LLAMA_CPP_DEFAULT_URL : LM_STUDIO_DEFAULT_URL)
    if (next === savedUrl) return
    onSettingsChange(llama ? { llamaCppUrl: next } : { lmStudioUrl: next }).catch(() => undefined)
  }

  const setServer = (next: LocalServerKind): void => {
    if (next === server) return
    setStatus(null)
    setCheck(null)
    onSettingsChange({ localServer: next }).catch(() => undefined)
  }

  const setModel = (next: string | null): void => {
    if (next !== chosen) onSettingsChange(llama ? { llamaCppModel: next } : { lmStudioModel: next }).catch(() => undefined)
  }

  // The status shown is for the server chosen now (a look started before switching is ignored).
  const current = status && (status.server ?? 'lmstudio') === server ? status : null
  const models = current?.models ?? []
  const loaded = models.find((m) => m.loaded)
  const chosen = localServerModel(settings)
  // llama.cpp started with one model serves only that one: nothing to choose.
  const choosable = !llama || !!current?.router
  const inUse = models.find((m) => m.id === (chosen ?? loaded?.id))
  const offered = !chosen || models.some((m) => m.id === chosen)

  return (
    <section className="settings-section lmstudio-settings">
      <h3>Local model (on this computer or one you reach)</h3>

      <div className="local-server-choice" role="radiogroup" aria-label="Which server runs the local model">
        {(['lmstudio', 'llamacpp'] as const).map((k) => (
          <label key={k} className="settings-radio">
            <input type="radio" name="local-server" checked={server === k} onChange={() => setServer(k)} />
            <span>{LOCAL_SERVER_NAMES[k]}</span>
          </label>
        ))}
      </div>

      <p className="settings-hint">
        {current === null
          ? `Looking for ${name}…`
          : current.running
            ? models.length
              ? llama && !current.router
                ? `llama.cpp is running at ${current.url} with ${modelLabel(models[0].id)}${models[0].contextLength ? ` (${models[0].contextLength.toLocaleString()} tokens of context)` : ''}.`
                : `${name} is running at ${current.url} with ${models.length} chat model${models.length === 1 ? '' : 's'}${loaded ? ` (${modelLabel(loaded.id)} is loaded)` : ', none loaded yet'}.`
              : llama
                ? `llama.cpp is running at ${current.url}, but lists no model. Start llama-server with -m and a .gguf file, or with --models-dir and a folder of models.`
                : `LM Studio is running at ${current.url}, but has no chat model. Download one in LM Studio first.`
            : llama
              ? `${current.error ?? "llama.cpp isn't answering."} To use it: start llama-server with a model, e.g. llama-server -m model.gguf -c 32768 --jinja (add --host 0.0.0.0 to reach it from another computer), or with --models-dir for several.`
              : `${current.error ?? "LM Studio isn't answering."} To use it: install LM Studio, download a model, then open Developer and start the server (or run lms server start).`}
      </p>

      <label className="settings-toggle">
        <input
          type="checkbox"
          checked={settings.lmStudioHelpers}
          onChange={(e) => onSettingsChange({ lmStudioHelpers: e.target.checked }).catch(() => undefined)}
        />
        <span>
          Background jobs on the local model
          <small>
            Saving memory, the memory tidy-up, the project brief, file summaries and chat summaries run on your own
            computer for free, before the API model or Claude are asked. The text never leaves this computer. If {name} is
            closed or can't do a job, the API model (if you let it) or Haiku does it as before. A model of about 8B or larger with at least
            16k of context works best; smaller ones save less reliably.
          </small>
        </span>
      </label>

      <label className="settings-toggle">
        <input
          type="checkbox"
          checked={settings.localHandoffs}
          onChange={(e) => onSettingsChange({ localHandoffs: e.target.checked }).catch(() => undefined)}
        />
        <span>
          Claude can hand coding work to the local model
          <small>
            Straightforward, well-specified work can go to Starwright's own coding agent on this model, for free, instead
            of Codex or the API model. The model can only list, read, search, edit and write files and run commands, and Starwright
            carries out each one itself, only inside the project: deleting folders, pushing and anything outside it are
            refused. Another agent reviews what it changed. It's slower than Codex; give the model 32k or more of context.
          </small>
        </span>
      </label>

      <label className="settings-field">
        <span>Server address</span>
        <input value={url} placeholder={llama ? LLAMA_CPP_DEFAULT_URL : LM_STUDIO_DEFAULT_URL} onChange={(e) => setUrl(e.target.value)} onBlur={saveUrl} />
        {!isLocal(url) && (
          <small className="settings-warn">
            This is another computer: background jobs would send the conversation and file excerpts there.
          </small>
        )}
      </label>

      {current?.running && models.length > 0 && choosable && (
        <label className="settings-field">
          <span>Model</span>
          <select value={chosen ?? ''} onChange={(e) => setModel(e.target.value || null)}>
            <option value="">The one loaded now{loaded ? ` (${modelLabel(loaded.id)})` : ''}</option>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {modelLabel(m.id)}
                {m.loaded ? ' (loaded)' : ''}
              </option>
            ))}
            {!offered && chosen && <option value={chosen}>{modelLabel(chosen)} (not in {name} now)</option>}
          </select>
          {!offered && <small className="settings-warn">{name} doesn't have {modelLabel(chosen!)} now; pick another.</small>}
          {inUse && !inUse.loaded && (
            <small className="settings-hint">Not loaded yet: Starwright loads it for the first job, which can take a minute.</small>
          )}
          {inUse?.loaded && inUse.contextLength !== undefined && inUse.contextLength < SMALL_CONTEXT && (
            <small className="settings-warn">
              It's loaded with {Math.round(inUse.contextLength / 1000)}k of context; long jobs won't fit. {llama ? 'Start it with -c 16384 or more.' : 'Load it with 16k or more.'}
            </small>
          )}
        </label>
      )}

      {llama && current?.running && !current.router && models[0]?.contextLength !== undefined && models[0].contextLength < SMALL_CONTEXT && (
        <small className="settings-warn">
          It runs with {Math.round(models[0].contextLength / 1000)}k of context; long jobs won't fit. Start llama-server with -c 16384 or more (32768 for hand-offs).
        </small>
      )}

      {llama ? (
        <p className="settings-hint">
          The context comes from how llama-server was started (-c), and Starwright fits each job to it. With --models-dir
          (router mode), Starwright loads the chosen model when a job needs it.
        </p>
      ) : (
      <label className="settings-field">
        <span>Context to load the model with</span>
        <input
          className="lmstudio-context"
          inputMode="numeric"
          value={contextText}
          onChange={(e) => setContextText(e.target.value)}
          onBlur={saveContext}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        <small className="settings-hint">
          Tokens. When the model isn't loaded, Starwright loads it with this much context (or the most it supports)
          instead of LM Studio's default, which is often far smaller. More context fits longer hand-offs but needs more
          memory; 32,768 suits most work. A model you loaded yourself is used as it is.
        </small>
      </label>
      )}

      {(!llama || current?.router) && (
      <label className="settings-field">
        <span>Unload it after (minutes unused)</span>
        <input
          className="lmstudio-unload"
          inputMode="numeric"
          value={unloadText}
          onChange={(e) => setUnloadText(e.target.value)}
          onBlur={saveUnload}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        <small className="settings-hint">
          A model Starwright loaded is unloaded once nothing has used it for this long, to give the memory back; the next
          job loads it again (which takes a minute). 0 keeps it loaded. Never while a job is using it, and never a model
          you loaded yourself.
        </small>
      </label>
      )}

      <div className="settings-row">
        <button type="button" onClick={() => look().catch(() => undefined)} disabled={looking}>
          {looking ? 'Looking…' : 'Look again'}
        </button>
        {current?.running && models.length > 0 && (
          <button type="button" onClick={runCheck} disabled={checking}>
            {checking ? 'Checking…' : `Test ${name}`}
          </button>
        )}
        {check && <span className={check.ok ? 'settings-ok' : 'settings-warn'}>{check.message}</span>}
      </div>
    </section>
  )
}

export default LmStudioSettings
