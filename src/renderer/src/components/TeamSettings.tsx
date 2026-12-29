import { useCallback, useEffect, useState } from 'react'
import type { ApiModel, AppSettings, LmStudioModel, TaskDifficulty, TeamStatus } from '@shared/types'
import { API_PROVIDERS, apiProviderOf, dollars, type ApiProviderId } from '@shared/apiProviders'
import { LOCAL_SERVER_NAMES, localServerOf, modelLabel, type LocalServerKind } from '@shared/localServer'
import { MAX_TEAM, TASK_KINDS, cleanName, nameProblem, takesText, teamOf, type TeamAgent } from '@shared/team'
import { modelFacts } from './ApiSettings'
import { USAGE_CHANGED_EVENT } from './UsageMeters'

interface TeamSettingsProps {
  settings: AppSettings
  onSettingsChange: (patch: Partial<AppSettings>) => Promise<void>
}

const plain = (err: unknown): string => (err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const amount = (text: string): number | null => {
  const n = Number(text.replace(/[$,\s]/g, ''))
  return text.trim() && Number.isFinite(n) && n >= 0 ? n : null
}

/** The user's team: more agents, each on a model of its own, that take hand-offs next to the API model and the local model. */
function TeamSettings({ settings, onSettingsChange }: TeamSettingsProps) {
  const team = teamOf(settings)
  const [status, setStatus] = useState<Record<string, TeamStatus>>({})
  const [editing, setEditing] = useState<TeamAgent | null>(null)
  const [tests, setTests] = useState<Record<string, { busy?: boolean; ok?: boolean; text?: string }>>({})
  const [error, setError] = useState<string | null>(null)
  const saved = JSON.stringify(settings.team)

  const look = useCallback(() => {
    window.vibe.team
      .status()
      .then((list) => setStatus(Object.fromEntries(list.map((s) => [s.id, s]))))
      .catch(() => undefined)
  }, [])
  useEffect(look, [look, saved, settings.apiUrl, settings.apiMonthlyLimit, settings.localServer, settings.lmStudioUrl, settings.llamaCppUrl])

  const save = async (next: TeamAgent[]): Promise<boolean> => {
    setError(null)
    try {
      await onSettingsChange({ team: next })
      window.dispatchEvent(new Event(USAGE_CHANGED_EVENT))
      return true
    } catch (err) {
      setError(plain(err))
      return false
    }
  }

  const add = (via: 'api' | 'local'): void =>
    setEditing({
      id: `a${Date.now().toString(36)}`,
      name: '',
      on: true,
      via,
      provider: apiProviderOf(settings).id,
      model: null,
      url: null,
      server: localServerOf(settings),
      context: null,
      prices: null,
      taskLimit: null,
      kinds: [],
      hardest: via === 'api' ? 'moderate' : 'simple',
      about: ''
    })

  const test = async (id: string): Promise<void> => {
    setTests((t) => ({ ...t, [id]: { busy: true } }))
    const r = await window.vibe.team.check(id).catch((err) => ({ ok: false, message: plain(err), seconds: 0, costUsd: undefined }))
    setTests((t) => ({ ...t, [id]: { ok: r.ok, text: r.ok ? `It answered in ${r.seconds.toFixed(1)} s${r.costUsd ? ` (cost ${dollars(r.costUsd)})` : ''}.` : r.message } }))
    look()
  }

  const isNew = editing && !team.some((a) => a.id === editing.id)
  const form = editing && (
    <AgentForm
      key={editing.id}
      agent={editing}
      others={team.filter((a) => a.id !== editing.id)}
      settings={settings}
      onCancel={() => setEditing(null)}
      onSave={async (agent) => {
        if (await save(isNew ? [...team, agent] : team.map((a) => (a.id === agent.id ? agent : a)))) setEditing(null)
      }}
    />
  )

  return (
    <section className="settings-section team-settings">
      <h3>Your team</h3>
      <p className="settings-hint">
        More agents, each on a model of its own. When Claude hands work off, Starwright picks the one that takes that kind of
        task, or you can ask for one by name. The equalizer's API fader covers every API agent and its local fader every local one, the
        monthly spending limit covers them all together, and they work one at a time. The API model and the local model on this page stay
        as the all-rounders, and they alone lead requests, answer questions and do background work.
      </p>
      {team.length > 0 && (
        <ul className="team-list">
          {team.map((a) => {
            const s = status[a.id]
            const t = tests[a.id]
            const off = a.via === 'api' ? !settings.apiHandoffs : !settings.localHandoffs
            return (
              <li key={a.id} className={`team-agent${a.on ? '' : ' off'}`}>
                {editing?.id === a.id ? (
                  form
                ) : (
                  <>
                    <label className="team-agent-main">
                      <input
                        type="checkbox"
                        checked={a.on}
                        aria-label={`${a.name} takes hand-offs`}
                        onChange={(e) => void save(team.map((x) => (x.id === a.id ? { ...x, on: e.target.checked } : x)))}
                      />
                      <span>
                        <strong>{a.name}</strong> <span className="team-model">{a.model ? modelLabel(a.model) : 'the model loaded now'}</span>
                        <small>
                          {s?.where ?? '…'} · {takesText(a)}
                        </small>
                        {a.about && <small>{a.about}</small>}
                        {s && !s.ready && <small className="settings-warn">Not ready: {s.reason}.</small>}
                        {off && <small className="settings-warn">Hand-offs to the {a.via === 'api' ? 'API model' : 'local model'} are switched off on this page, so it gets no work.</small>}
                        {t?.text && <small className={t.ok ? 'settings-ok' : 'settings-warn'}>{t.text}</small>}
                      </span>
                    </label>
                    <span className="team-agent-actions">
                      <button type="button" disabled={t?.busy || !s?.ready} onClick={() => void test(a.id)}>
                        {t?.busy ? 'Testing…' : 'Test'}
                      </button>
                      <button type="button" onClick={() => setEditing(a)}>
                        Edit
                      </button>
                      <button type="button" onClick={() => window.confirm(`Remove ${a.name} from your team?`) && void save(team.filter((x) => x.id !== a.id))}>
                        Remove
                      </button>
                    </span>
                  </>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {isNew && <div className="team-agent">{form}</div>}
      {error && <p className="settings-warn">{error}</p>}
      {!editing && team.length < MAX_TEAM && (
        <div className="settings-row">
          <button type="button" onClick={() => add('api')}>
            Add an API agent
          </button>
          <button type="button" onClick={() => add('local')}>
            Add a local agent
          </button>
        </div>
      )}
      {team.length > 0 && <p className="settings-hint">To see how each one codes before relying on it, use Calibrate in the equalizer (top of the window).</p>}
    </section>
  )
}

interface AgentFormProps {
  agent: TeamAgent
  others: TeamAgent[]
  settings: AppSettings
  onSave: (agent: TeamAgent) => Promise<void>
  onCancel: () => void
}

function AgentForm({ agent, others, settings, onSave, onCancel }: AgentFormProps) {
  const [draft, setDraft] = useState(agent)
  const set = (patch: Partial<TeamAgent>): void => setDraft((d) => ({ ...d, ...patch }))
  const api = draft.via === 'api'
  const provider = API_PROVIDERS.find((p) => p.id === draft.provider) ?? API_PROVIDERS[0]
  const [models, setModels] = useState<ApiModel[] | null>(null)
  const [localModels, setLocalModels] = useState<LmStudioModel[]>([])
  const [modelsError, setModelsError] = useState<string | null>(null)
  const [keySaved, setKeySaved] = useState<boolean | null>(null)
  const [keyText, setKeyText] = useState('')
  const [busy, setBusy] = useState(false)
  const [limitText, setLimitText] = useState(agent.taskLimit === null ? '' : String(agent.taskLimit))
  const [contextText, setContextText] = useState(agent.context ? String(agent.context) : '')
  const [inText, setInText] = useState(agent.prices ? String(agent.prices.input) : '')
  const [outText, setOutText] = useState(agent.prices ? String(agent.prices.output) : '')

  // What the service offers (its own saved key), or a local server's models.
  useEffect(() => {
    let live = true
    setModels(null)
    setModelsError(null)
    setKeySaved(null)
    if (!api) {
      // Only an address already saved is looked at: the main local server's, or this agent's own.
      const own = draft.url && draft.url === agent.url && draft.server === agent.server
      const from = own ? window.vibe.team.localModels(agent.id) : !draft.url ? window.vibe.lmStudio.status() : null
      setLocalModels([])
      from?.then((s) => live && setLocalModels(s.models)).catch(() => undefined)
      return () => {
        live = false
      }
    }
    window.vibe.api
      .keyStatus(draft.provider)
      .then(async (k) => {
        if (!live) return
        setKeySaved(k.saved)
        if (!k.saved) return
        const list = await window.vibe.api.models(false, draft.provider)
        if (live) setModels(list)
      })
      .catch((err) => live && setModelsError(plain(err)))
    return () => {
      live = false
    }
  }, [api, draft.provider, draft.url, draft.server, agent])

  const saveKey = async (): Promise<void> => {
    setBusy(true)
    setModelsError(null)
    try {
      await window.vibe.api.setKey(draft.provider, keyText.trim())
      setKeyText('')
      setKeySaved(true)
      setModels(await window.vibe.api.models(true, draft.provider))
    } catch (err) {
      setModelsError(plain(err))
    } finally {
      setBusy(false)
    }
  }

  const chosen = models?.find((m) => m.id === draft.model)
  const listed = !!models && models.length > 0
  const problem = nameProblem(draft.name, others) ?? (api && !draft.model?.trim() ? 'Pick a model.' : null)
  const input = amount(inText)
  const output = amount(outText)

  const submit = async (): Promise<void> => {
    if (problem) return
    const context = Math.round(Number(contextText.replace(/[,\s_]/g, '')))
    setBusy(true)
    await onSave({
      ...draft,
      name: cleanName(draft.name),
      model: draft.model?.trim() || null,
      url: draft.url?.trim() || null,
      taskLimit: amount(limitText),
      context: context >= 2048 ? context : null,
      prices: input !== null && output !== null && !chosen?.prices ? { input, output } : null
    })
    setBusy(false)
  }

  return (
    <form
      className="team-form"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <label className="settings-field">
        <span>Name</span>
        <input className="team-name" value={draft.name} maxLength={24} placeholder={api ? 'e.g. Builder' : 'e.g. Tester'} onChange={(e) => set({ name: e.target.value })} />
      </label>

      {api ? (
        <>
          <label className="settings-field">
            <span>Service</span>
            <select className="team-service" value={draft.provider} onChange={(e) => set({ provider: e.target.value as ApiProviderId, model: null })}>
              {API_PROVIDERS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            {provider.id === 'custom' && <small>Uses the Custom address and key set under API model.</small>}
          </label>
          {keySaved === false && (
            <div className="settings-field api-key">
              <span>API key for {provider.name}</span>
              <div className="settings-row">
                <input type="password" autoComplete="off" value={keyText} placeholder="Paste the key here" onChange={(e) => setKeyText(e.target.value)} />
                <button type="button" disabled={busy || !keyText.trim()} onClick={() => void saveKey()}>
                  {busy ? 'Checking…' : 'Save key'}
                </button>
              </div>
              <small>One key covers every agent on this service.</small>
            </div>
          )}
          <label className="settings-field">
            <span>Model</span>
            {listed ? (
              <select className="team-model-pick" value={draft.model ?? ''} onChange={(e) => set({ model: e.target.value || null })}>
                <option value="">Pick a model</option>
                {draft.model && !chosen && <option value={draft.model}>{draft.model} (not listed)</option>}
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {[m.id, modelFacts(m), m.tools === false ? "can't call tools" : ''].filter(Boolean).join(' · ')}
                  </option>
                ))}
              </select>
            ) : (
              <input value={draft.model ?? ''} placeholder={provider.suggested ?? 'model id'} onChange={(e) => set({ model: e.target.value })} />
            )}
            {chosen?.tools === false && <small className="settings-warn">{provider.name} says this model can't call tools, which an agent needs. Pick another.</small>}
            {modelsError && <small className="settings-warn">{modelsError}</small>}
          </label>
          {draft.model && !chosen?.prices && (
            <div className="api-grid">
              <label className="settings-field">
                <span>Price per million input tokens ($)</span>
                <input inputMode="decimal" value={inText} onChange={(e) => setInText(e.target.value)} />
              </label>
              <label className="settings-field">
                <span>Price per million output tokens ($)</span>
                <input inputMode="decimal" value={outText} onChange={(e) => setOutText(e.target.value)} />
              </label>
              <small className="settings-hint">{provider.name} doesn't list this model's price. Without it, spending can't be counted and the limits can't work.</small>
            </div>
          )}
          <label className="settings-field">
            <span>Spending limit for one task (US dollars)</span>
            <input inputMode="decimal" value={limitText} placeholder={`Same as the API model (${settings.apiTaskLimit})`} onChange={(e) => setLimitText(e.target.value)} />
          </label>
        </>
      ) : (
        <>
          <label className="settings-field">
            <span>Server address</span>
            <input value={draft.url ?? ''} placeholder="Same as the local model" onChange={(e) => set({ url: e.target.value || null })} />
            <small>Leave empty to use the local model's server. Another computer's gets the task and the files it reads.</small>
          </label>
          {draft.url && (
            <label className="settings-field">
              <span>What runs there</span>
              <select value={draft.server} onChange={(e) => set({ server: e.target.value as LocalServerKind })}>
                {(['lmstudio', 'llamacpp'] as const).map((k) => (
                  <option key={k} value={k}>
                    {LOCAL_SERVER_NAMES[k]}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="settings-field">
            <span>Model</span>
            {localModels.length ? (
              <select value={draft.model ?? ''} onChange={(e) => set({ model: e.target.value || null })}>
                <option value="">The one loaded now</option>
                {draft.model && !localModels.some((m) => m.id === draft.model) && <option value={draft.model}>{modelLabel(draft.model)} (not there now)</option>}
                {localModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {modelLabel(m.id)}
                    {m.loaded ? ' (loaded)' : ''}
                  </option>
                ))}
              </select>
            ) : (
              <input value={draft.model ?? ''} placeholder="The one loaded now" onChange={(e) => set({ model: e.target.value })} />
            )}
            <small>Two different models on one computer need the memory for both. If they don't fit, switching between them can fail or be slow.</small>
          </label>
        </>
      )}

      {(!api || (draft.model && !chosen?.contextLength)) && (
        <label className="settings-field">
          <span>Context (tokens)</span>
          <input inputMode="numeric" value={contextText} placeholder={api ? '128000' : `Same as the local model (${settings.lmStudioContextLength})`} onChange={(e) => setContextText(e.target.value)} />
        </label>
      )}

      <fieldset className="team-kinds">
        <legend>Takes (nothing ticked: any kind of task)</legend>
        {TASK_KINDS.map((k) => (
          <label key={k.id}>
            <input
              type="checkbox"
              checked={draft.kinds.includes(k.id)}
              onChange={(e) => set({ kinds: e.target.checked ? [...draft.kinds, k.id] : draft.kinds.filter((x) => x !== k.id) })}
            />
            {k.label}
          </label>
        ))}
      </fieldset>
      <label className="settings-field">
        <span>Hardest work it takes</span>
        <select className="team-hardest" value={draft.hardest} onChange={(e) => set({ hardest: e.target.value as TaskDifficulty })}>
          <option value="simple">Simple</option>
          <option value="moderate">Moderate</option>
          {api && <option value="hard">Hard</option>}
        </select>
        {!api && <small>Local models only get moderate work when nobody else can take it, and never hard work.</small>}
      </label>
      <label className="settings-field">
        <span>Its role, in your words (optional)</span>
        <input value={draft.about} maxLength={300} placeholder="e.g. Careful with database code; always adds tests" onChange={(e) => set({ about: e.target.value })} />
        <small>The agent is told this with each task.</small>
      </label>
      <div className="settings-row">
        <button type="submit" disabled={busy || !!problem}>
          Save agent
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        {problem && draft.name && <span className="settings-warn">{problem}</span>}
      </div>
    </form>
  )
}

export default TeamSettings
