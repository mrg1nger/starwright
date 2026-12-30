import { useCallback, useEffect, useState } from 'react'
import type { AppSettings, CodexModelList, ModelOption } from '@shared/types'
import ApiSettings from './ApiSettings'
import LmStudioSettings from './LmStudioSettings'
import TeamSettings from './TeamSettings'

interface ModelSettingsProps {
  settings: AppSettings
  onSettingsChange: (patch: Partial<AppSettings>) => Promise<void>
}

/** Settings' Models tab: which model each agent runs, switching between them, and the team. */
function ModelSettings({ settings, onSettingsChange }: ModelSettingsProps) {
  const [models, setModels] = useState<ModelOption[] | null>(null)
  const [modelsError, setModelsError] = useState(false)
  const [codexModel, setCodexModel] = useState(settings.codexModel ?? '')
  const [codexList, setCodexList] = useState<CodexModelList | null>(null)
  const [codexListError, setCodexListError] = useState(false)

  useEffect(() => {
    window.vibe.models
      .claude()
      .then(setModels)
      .catch(() => setModelsError(true))
    window.vibe.models
      .codex()
      .then(setCodexList)
      .catch(() => setCodexListError(true))
  }, [])

  const saveCodexModel = useCallback(() => {
    const value = codexModel.trim() || null
    if (value !== settings.codexModel) onSettingsChange({ codexModel: value }).catch(() => undefined)
  }, [codexModel, settings.codexModel, onSettingsChange])

  // Keep a saved model visible even if it's no longer in the account's list.
  const claudeOptions =
    models && settings.claudeModel && !models.some((m) => m.value === settings.claudeModel)
      ? [...models, { value: settings.claudeModel, displayName: settings.claudeModel, description: '' }]
      : (models ?? [])

  // Same for Codex; the efforts offered are the ones the model in use supports.
  const codexOptions =
    codexList && settings.codexModel && !codexList.models.some((m) => m.value === settings.codexModel)
      ? [...codexList.models, { value: settings.codexModel, displayName: settings.codexModel, description: '', efforts: [] }]
      : (codexList?.models ?? [])
  const codexInUse = codexOptions.find((m) => m.value === (settings.codexModel ?? codexList?.defaultModel))
  const effortOptions = codexInUse?.efforts.length
    ? codexInUse.efforts
    : ['low', 'medium', 'high', 'xhigh'].map((value) => ({ value, description: '' }))
  const effortChoices =
    settings.codexEffort && !effortOptions.some((e) => e.value === settings.codexEffort)
      ? [...effortOptions, { value: settings.codexEffort, description: "(not listed for this model)" }]
      : effortOptions
  const defaultModelName = codexList?.defaultModel
    ? (codexOptions.find((m) => m.value === codexList.defaultModel)?.displayName ?? codexList.defaultModel)
    : undefined
  const defaultEffort = codexList?.defaultEffort ?? codexInUse?.defaultEffort

  return (
    <>
      <section className="settings-section">
        <h3>Claude and Codex</h3>
        <label className="settings-field">
          <span>Claude (runs your chats)</span>
          <select
            value={settings.claudeModel ?? ''}
            onChange={(e) => onSettingsChange({ claudeModel: e.target.value || null }).catch(() => undefined)}
            disabled={!models && !modelsError}
          >
            <option value="">Account default</option>
            {claudeOptions.map((m) => (
              <option key={m.value} value={m.value}>
                {m.displayName}
                {m.description ? ` — ${m.description}` : ''}
              </option>
            ))}
          </select>
          {!models && !modelsError && <small>Loading models…</small>}
          {modelsError && <small>Couldn't load the model list. Is Claude Code logged in?</small>}
          <small>Changes apply to open chats right away.</small>
        </label>

        <label className="settings-field">
          <span>Codex (helper for delegated tasks)</span>
          {codexListError ? (
            <>
              <input
                value={codexModel}
                onChange={(e) => setCodexModel(e.target.value)}
                onBlur={saveCodexModel}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') saveCodexModel()
                }}
                placeholder="Default (from your Codex config)"
              />
              <small>Couldn't load Codex's model list, so type a model name. Leave blank for Codex's default.</small>
            </>
          ) : (
            <select
              value={settings.codexModel ?? ''}
              onChange={(e) => {
                const value = e.target.value || null
                // An effort the new model doesn't support goes back to Codex's default.
                const efforts = codexOptions.find((m) => m.value === (value ?? codexList?.defaultModel))?.efforts
                const keepEffort = !settings.codexEffort || !efforts?.length || efforts.some((x) => x.value === settings.codexEffort)
                onSettingsChange(keepEffort ? { codexModel: value } : { codexModel: value, codexEffort: null }).catch(() => undefined)
              }}
              disabled={!codexList}
            >
              <option value="">Codex's default{defaultModelName ? ` (${defaultModelName})` : ''}</option>
              {codexOptions.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.displayName}
                  {m.description ? ` — ${m.description}` : ''}
                </option>
              ))}
            </select>
          )}
          {!codexList && !codexListError && <small>Loading models…</small>}
          <small>Used for hand-offs, reviews, and whenever Codex takes over.</small>
        </label>

        <label className="settings-field">
          <span>Codex thinking effort</span>
          <select
            value={settings.codexEffort ?? ''}
            onChange={(e) => onSettingsChange({ codexEffort: e.target.value || null }).catch(() => undefined)}
          >
            <option value="">Codex's default{defaultEffort ? ` (${defaultEffort})` : ''}</option>
            {effortChoices.map((e) => (
              <option key={e.value} value={e.value}>
                {e.value}
                {e.description ? ` — ${e.description}` : ''}
              </option>
            ))}
          </select>
          <small>Higher thinks harder: better on tricky work, but slower and uses more of your Codex plan.</small>
        </label>

        <label className="settings-toggle">
          <input
            type="checkbox"
            checked={settings.smartRouting}
            onChange={(e) => onSettingsChange({ smartRouting: e.target.checked }).catch(() => undefined)}
          />
          <span>
            Smart model switching
            <small>
              Never goes above the model you chose. Uses Haiku for quick edits, switches to Sonnet when your
              Claude plan runs low, and hands suitable work to Codex (less when Codex is running low). Chats
              show a ⚡ badge when it steps in; hover it to see why.
            </small>
          </span>
        </label>

        <label className="settings-toggle settings-subtoggle">
          <input
            type="checkbox"
            checked={settings.stepUpForComplex}
            disabled={!settings.smartRouting}
            onChange={(e) => onSettingsChange({ stepUpForComplex: e.target.checked }).catch(() => undefined)}
          />
          <span>
            Step up to Opus for complex requests
            <small>
              Only matters if you chose a lighter model (Sonnet or Haiku-class): complex requests use Opus
              instead. Uses more of your Claude plan. Off: your chosen model is the most that's ever used.
            </small>
          </span>
        </label>

        <label className="settings-toggle settings-subtoggle">
          <input
            type="checkbox"
            checked={settings.aiRouting}
            disabled={!settings.smartRouting}
            onChange={(e) => onSettingsChange({ aiRouting: e.target.checked }).catch(() => undefined)}
          />
          <span>
            Let Haiku judge each request
            <small>
              Haiku reads each message (about a second, a sliver of Claude usage) to decide how big it is and
              how much suits Codex. Off: a small model on this PC
              judges the size instead. It misses more big requests, and doesn't say how much suits Codex.
            </small>
          </span>
        </label>

        <label className="settings-toggle">
          <span>
            When Claude's plan runs out or its service is down
            <small>
              Another agent takes your request, so you keep working until Claude is back: Codex, or the API model, or the
              local model if it's all that's left. Ask first shows a button instead; Do nothing just reports it.
            </small>
          </span>
          <select
            value={settings.limitTakeover}
            onChange={(e) =>
              onSettingsChange({ limitTakeover: e.target.value as typeof settings.limitTakeover }).catch(() => undefined)
            }
          >
            <option value="auto">Switch automatically</option>
            <option value="ask">Ask me first</option>
            <option value="off">Do nothing</option>
          </select>
        </label>
      </section>

      <ApiSettings settings={settings} onSettingsChange={onSettingsChange} />

      <TeamSettings settings={settings} onSettingsChange={onSettingsChange} />

      <LmStudioSettings settings={settings} onSettingsChange={onSettingsChange} />
    </>
  )
}

export default ModelSettings
