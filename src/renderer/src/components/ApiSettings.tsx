import { useCallback, useEffect, useState } from 'react'
import type { ApiModel, ApiStatus, AppSettings } from '@shared/types'
import { API_PROVIDERS, apiProviderOf, dollars, type ApiProviderId } from '@shared/apiProviders'
import { USAGE_CHANGED_EVENT } from './UsageMeters'

interface ApiSettingsProps {
  settings: AppSettings
  onSettingsChange: (patch: Partial<AppSettings>) => Promise<void>
}

const perMillion = (n: number): string => (n === 0 ? 'free' : n < 0.1 ? `$${n.toFixed(3)}` : `$${n.toFixed(2)}`)

/** What a model costs and holds, in a few words: "$0.60 / $2.50 per million tokens · 131k context". */
const OTHER_MODEL = '__other__'

export function modelFacts(m: ApiModel | undefined): string {
  if (!m) return ''
  const parts = [
    m.prices ? `${perMillion(m.prices.input)} in / ${perMillion(m.prices.output)} out per million tokens` : '',
    m.contextLength ? `${Math.round(m.contextLength / 1000)}k context` : ''
  ].filter(Boolean)
  return parts.join(' · ')
}

const money = (text: string): number | null => {
  const n = Number(text.replace(/[$,\s]/g, ''))
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null
}

/** The API model: Starwright's own agent on any AI service with an OpenAI-style API, with the user's key. */
function ApiSettings({ settings, onSettingsChange }: ApiSettingsProps) {
  const provider = apiProviderOf(settings)
  const [status, setStatus] = useState<ApiStatus | null>(null)
  const [keyState, setKeyState] = useState<{ saved: boolean; hint?: string } | null>(null)
  const [keyText, setKeyText] = useState('')
  const [keyBusy, setKeyBusy] = useState(false)
  const [keyMessage, setKeyMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [models, setModels] = useState<ApiModel[] | null>(null)
  const [modelsError, setModelsError] = useState<string | null>(null)
  const [modelText, setModelText] = useState(settings.apiModel ?? '')
  // Type a model id by hand instead of picking from the service's list.
  const [typingModel, setTypingModel] = useState(false)
  const [url, setUrl] = useState(settings.apiUrl ?? '')
  const [monthText, setMonthText] = useState(String(settings.apiMonthlyLimit))
  const [taskText, setTaskText] = useState(String(settings.apiTaskLimit))
  const [contextText, setContextText] = useState(settings.apiContext ? String(settings.apiContext) : '')
  const [inText, setInText] = useState(settings.apiPrices ? String(settings.apiPrices.input) : '')
  const [outText, setOutText] = useState(settings.apiPrices ? String(settings.apiPrices.output) : '')
  const [checking, setChecking] = useState(false)
  const [check, setCheck] = useState<{ ok: boolean; message: string; costUsd?: number } | null>(null)

  // Follow changes made elsewhere (another window, a phone).
  useEffect(() => setModelText(settings.apiModel ?? ''), [settings.apiModel])
  useEffect(() => setUrl(settings.apiUrl ?? ''), [settings.apiUrl])
  useEffect(() => setMonthText(String(settings.apiMonthlyLimit)), [settings.apiMonthlyLimit])
  useEffect(() => setTaskText(String(settings.apiTaskLimit)), [settings.apiTaskLimit])
  useEffect(() => setContextText(settings.apiContext ? String(settings.apiContext) : ''), [settings.apiContext])
  useEffect(() => {
    setInText(settings.apiPrices ? String(settings.apiPrices.input) : '')
    setOutText(settings.apiPrices ? String(settings.apiPrices.output) : '')
  }, [settings.apiPrices])

  const changed = (): void => {
    window.dispatchEvent(new Event(USAGE_CHANGED_EVENT))
    window.vibe.api.status().then(setStatus).catch(() => undefined)
  }

  const loadModels = useCallback(async (refresh = false) => {
    setModelsError(null)
    try {
      setModels(await window.vibe.api.models(refresh))
    } catch (err) {
      setModels(null)
      setModelsError((err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
  }, [])

  useEffect(() => {
    let live = true
    setKeyMessage(null)
    setCheck(null)
    setModels(null)
    setTypingModel(false)
    Promise.all([window.vibe.api.keyStatus(provider.id), window.vibe.api.status()])
      .then(([key, st]) => {
        if (!live) return
        setKeyState(key)
        setStatus(st)
        if (key.saved) loadModels().catch(() => undefined)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [provider.id, settings.apiUrl, loadModels])

  useEffect(() => {
    window.vibe.api.status().then(setStatus).catch(() => undefined)
  }, [settings.apiModel, settings.apiMonthlyLimit, settings.apiTaskLimit])

  const setProvider = (id: ApiProviderId): void => {
    if (id === provider.id) return
    const next = API_PROVIDERS.find((p) => p.id === id)
    // A model id belongs to its service: start from the suggested one there.
    onSettingsChange({ apiProvider: id, apiModel: next?.suggested ?? null, apiContext: null, apiPrices: null })
      .then(changed)
      .catch(() => undefined)
  }

  const saveKey = async (value: string | null): Promise<void> => {
    setKeyBusy(true)
    setKeyMessage(null)
    try {
      const result = await window.vibe.api.setKey(provider.id, value)
      setKeyState(result)
      setKeyText('')
      setKeyMessage(
        value ? { ok: true, text: `Saved. ${provider.name} accepted it${result.models ? ` and offers ${result.models} model${result.models === 1 ? '' : 's'}` : ''}.` } : { ok: true, text: 'Removed.' }
      )
      if (value) await loadModels(true)
      else setModels(null)
      changed()
    } catch (err) {
      setKeyMessage({ ok: false, text: (err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') })
    } finally {
      setKeyBusy(false)
    }
  }

  const saveModel = (): void => {
    const next = modelText.trim() || null
    if (next !== settings.apiModel) onSettingsChange({ apiModel: next }).then(changed).catch(() => undefined)
  }

  const saveUrl = (): void => {
    const next = url.trim() || null
    if (next !== settings.apiUrl) onSettingsChange({ apiUrl: next }).then(changed).catch(() => undefined)
  }

  const saveLimit = (key: 'apiMonthlyLimit' | 'apiTaskLimit', text: string, reset: (t: string) => void): void => {
    const n = money(text)
    if (n === null) return reset(String(settings[key]))
    if (n !== settings[key]) onSettingsChange({ [key]: n }).then(changed).catch(() => undefined)
  }

  const saveContext = (): void => {
    const raw = contextText.replace(/[,\s_]/g, '')
    const n = raw ? Math.round(Number(raw)) : null
    if (n !== null && (!Number.isFinite(n) || n < 4096)) return setContextText(settings.apiContext ? String(settings.apiContext) : '')
    if (n !== settings.apiContext) onSettingsChange({ apiContext: n }).catch(() => undefined)
  }

  const savePrices = (): void => {
    const input = inText.trim() ? money(inText) : null
    const output = outText.trim() ? money(outText) : null
    const next = input !== null && output !== null ? { input, output } : null
    if (JSON.stringify(next) !== JSON.stringify(settings.apiPrices)) onSettingsChange({ apiPrices: next }).catch(() => undefined)
  }

  const runCheck = async (): Promise<void> => {
    setChecking(true)
    setCheck(null)
    try {
      setCheck(await window.vibe.api.check())
      changed()
    } catch (err) {
      setCheck({ ok: false, message: (err as Error).message })
    } finally {
      setChecking(false)
    }
  }

  const chosen = models?.find((m) => m.id === settings.apiModel)
  // A dropdown of what the service lists. (A suggestion list on a text box
  // only shows ids matching what's already typed, which hid most models.)
  const sortedModels = [...(models ?? [])].sort((a, b) => a.id.localeCompare(b.id))
  const pickFromList = !!models && models.length > 0 && !typingModel && (!settings.apiModel || !!chosen)
  const listedPrices = !!chosen?.prices
  const custom = provider.id === 'custom'

  return (
    <section className="settings-section api-settings">
      <h3>API model (any AI service, with your own key)</h3>
      <p className="settings-hint">
        Starwright's own coding agent, on a model at an AI service you pay for by use: OpenRouter (one key for hundreds of
        models, including Kimi, DeepSeek, GLM and Qwen), or a service's own API. It takes hand-offs and can lead requests
        like Codex, with the same rules as the local model: only inside the project, nothing destructive, no pushing.
        Your key is encrypted on this computer and only ever sent to the service.
      </p>

      <p className={`settings-hint api-status${status?.ready ? ' ready' : ''}`}>
        {status === null
          ? 'Looking…'
          : status.ready
            ? `Ready: ${status.model} on ${status.providerName}. ${dollars(status.spent)} spent this month${status.monthlyLimit > 0 ? ` of ${dollars(status.monthlyLimit)}` : ''}.`
            : `Not ready: ${status.reason}.${status.spent > 0 ? ` ${dollars(status.spent)} spent this month.` : ''}`}
      </p>

      <label className="settings-field">
        <span>Service</span>
        <select value={provider.id} onChange={(e) => setProvider(e.target.value as ApiProviderId)}>
          {API_PROVIDERS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>

      {custom && (
        <label className="settings-field">
          <span>Address (OpenAI-style, ending in /v1)</span>
          <input value={url} placeholder="https://example.com/v1" onChange={(e) => setUrl(e.target.value)} onBlur={saveUrl} />
          <small className="settings-hint">Any service that answers POST /chat/completions with tool calls and lists GET /models.</small>
        </label>
      )}

      <div className="settings-field api-key">
        <span>API key</span>
        <div className="settings-row">
          <input
            type="password"
            autoComplete="off"
            value={keyText}
            placeholder={keyState?.saved ? `Saved (${keyState.hint})` : 'Paste the key here'}
            onChange={(e) => setKeyText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && keyText.trim() && saveKey(keyText.trim())}
          />
          <button type="button" disabled={keyBusy || !keyText.trim()} onClick={() => saveKey(keyText.trim())}>
            {keyBusy ? 'Checking…' : 'Save'}
          </button>
          {keyState?.saved && (
            <button type="button" disabled={keyBusy} onClick={() => saveKey(null)}>
              Remove
            </button>
          )}
        </div>
        {keyMessage && <small className={keyMessage.ok ? 'settings-hint' : 'settings-warn'}>{keyMessage.text}</small>}
        {provider.keysUrl && (
          <small className="settings-hint">
            Make one at{' '}
            <a href={provider.keysUrl} target="_blank" rel="noreferrer">
              {provider.keysUrl.replace(/^https:\/\//, '')}
            </a>
            . Each service keeps its own key here, so switching back loses nothing.
          </small>
        )}
      </div>

      <label className="settings-field">
        <span>Model</span>
        {pickFromList ? (
          <select
            className="api-model"
            value={settings.apiModel ?? ''}
            onChange={(e) => {
              if (e.target.value === OTHER_MODEL) {
                setModelText(settings.apiModel ?? '')
                setTypingModel(true)
              } else if (e.target.value !== settings.apiModel) {
                onSettingsChange({ apiModel: e.target.value || null }).then(changed).catch(() => undefined)
              }
            }}
          >
            {!settings.apiModel && <option value="">Pick a model</option>}
            {sortedModels.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id}
                {[modelFacts(m), m.tools === false ? "can't call tools" : ''].filter(Boolean).map((t) => ` · ${t}`).join('')}
              </option>
            ))}
            <option value={OTHER_MODEL}>Other model…</option>
          </select>
        ) : (
          <span className="api-model-row">
            <input
              className="api-model"
              value={modelText}
              placeholder={provider.suggested ?? 'model id'}
              onChange={(e) => setModelText(e.target.value)}
              onBlur={saveModel}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
            {models && models.length > 0 && (
              <button type="button" className="link-button" onClick={() => setTypingModel(false)}>
                Pick from the list
              </button>
            )}
          </span>
        )}
        {chosen && <small className="settings-hint">{[chosen.name, modelFacts(chosen)].filter(Boolean).join(' · ')}</small>}
        {chosen?.tools === false && <small className="settings-warn">{provider.name} says this model can't call tools, which the agent needs. Pick another.</small>}
        {models && settings.apiModel && !chosen && <small className="settings-warn">{provider.name} doesn't list {settings.apiModel}; check the name.</small>}
        {modelsError && keyState?.saved && <small className="settings-warn">Couldn't read the model list: {modelsError}</small>}
        {models && (
          <small className="settings-hint">
            {models.length} model{models.length === 1 ? '' : 's'} offered.{' '}
            <button type="button" className="link-button" onClick={() => loadModels(true)}>
              Refresh
            </button>
          </small>
        )}
      </label>

      <label className="settings-toggle">
        <input type="checkbox" checked={settings.apiHandoffs} onChange={(e) => onSettingsChange({ apiHandoffs: e.target.checked }).then(changed).catch(() => undefined)} />
        <span>
          Claude can hand coding work to the API model
          <small>
            Its fader in the equalizer says how much. With Claude's fader at Off and this one highest ("API leads"), it plans,
            builds and answers every request itself.
          </small>
        </span>
      </label>

      <label className="settings-toggle">
        <input type="checkbox" checked={settings.apiHelpers} onChange={(e) => onSettingsChange({ apiHelpers: e.target.checked }).catch(() => undefined)} />
        <span>
          Background jobs on the API model
          <small>
            Saving memory, the tidy-up, the project brief and summaries go to the API model when the local model can't do them,
            before Haiku. Off by default: they're small, but they add up, and they send conversation text to the service.
          </small>
        </span>
      </label>

      <div className="api-grid">
        <label className="settings-field">
          <span>Spending limit a month (US dollars)</span>
          <input
            inputMode="decimal"
            value={monthText}
            onChange={(e) => setMonthText(e.target.value)}
            onBlur={() => saveLimit('apiMonthlyLimit', monthText, setMonthText)}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
          <small className="settings-hint">Once reached, the API model takes no more work until next month. 0: no limit.</small>
        </label>
        <label className="settings-field">
          <span>Spending limit for one task (US dollars)</span>
          <input
            inputMode="decimal"
            value={taskText}
            onChange={(e) => setTaskText(e.target.value)}
            onBlur={() => saveLimit('apiTaskLimit', taskText, setTaskText)}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
          <small className="settings-hint">A hand-off, a question or a whole request stops when it has cost this much. 0: no limit.</small>
        </label>
      </div>

      {!listedPrices && (
        <div className="api-grid">
          <label className="settings-field">
            <span>Price per million input tokens ($)</span>
            <input inputMode="decimal" value={inText} placeholder="e.g. 0.60" onChange={(e) => setInText(e.target.value)} onBlur={savePrices} />
          </label>
          <label className="settings-field">
            <span>Price per million output tokens ($)</span>
            <input inputMode="decimal" value={outText} placeholder="e.g. 2.50" onChange={(e) => setOutText(e.target.value)} onBlur={savePrices} />
          </label>
          <small className="settings-hint">
            {provider.name} doesn't list prices, so Starwright can only count spending (and keep to the limits) with the prices from
            the service's price page here. Without them, the limits can't work.
          </small>
        </div>
      )}

      {!chosen?.contextLength && (
        <label className="settings-field">
          <span>Model context (tokens)</span>
          <input
            inputMode="numeric"
            value={contextText}
            placeholder="128000"
            onChange={(e) => setContextText(e.target.value)}
            onBlur={saveContext}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
          <small className="settings-hint">How much the model can read at once, from the service's model page. Empty: 128,000.</small>
        </label>
      )}

      <div className="settings-row">
        <button type="button" onClick={runCheck} disabled={checking || !status?.ready}>
          {checking ? 'Checking…' : 'Test the API model'}
        </button>
        {check && (
          <span className={check.ok ? 'settings-ok' : 'settings-warn'}>
            {check.ok ? `It answered${check.costUsd ? ` (cost ${dollars(check.costUsd)})` : ''}.` : check.message}
          </span>
        )}
      </div>
    </section>
  )
}

export default ApiSettings
