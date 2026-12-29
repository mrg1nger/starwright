import { app } from 'electron'
import { randomUUID } from 'crypto'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { apiBase, apiProviderOf, dollars, reportedCost, stepCost, type ApiPrices } from '@shared/apiProviders'
import type { ApiModel, ApiStatus, AppSettings, UsageSnapshot } from '@shared/types'
import { settingsForAgent, teamOf } from '@shared/team'
import { getSettings } from '../settings/store'
import { apiKey } from './apiKey'
import { countsFromChatUsage } from '../cli/lmStudio'
import type { TokenCounts } from '../usage/tokens'

// The API helper's service: its models (with context size and prices when the service lists them,
// as OpenRouter does), whether it can take work now, and what it has spent this month. Spending is
// counted by Starwright from each step's cost, so the limits work for any service.

const TIMEOUT_MS = 20_000
const MODELS_FOR_MS = 10 * 60_000
const DEFAULT_CONTEXT = 128_000

const modelCache = new Map<string, { at: number; models: ApiModel[] }>()

/**
 * The request headers for the service: its key, OpenRouter's app name, and the session id a service
 * requires (OpenCode Go: one stable id per conversation, so a run passes its own).
 */
export function apiHeaders(settings: AppSettings, key: string, session?: string): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${key}` }
  const provider = apiProviderOf(settings)
  if (provider.sessionHeader) headers[provider.sessionHeader] = session ?? randomUUID()
  if (provider.id === 'openrouter') {
    headers['HTTP-Referer'] = 'https://redastralabs.com'
    headers['X-Title'] = 'Starwright'
  }
  return headers
}

const perMillion = (v: unknown): number | undefined => {
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1_000_000 * 1e6) / 1e6 : undefined
}

const price = (v: unknown): number | undefined => {
  const n = Number(v)
  return v !== undefined && v !== null && Number.isFinite(n) && n >= 0 ? n : undefined
}

/**
 * One entry of GET /models, read from OpenAI's shape, OpenRouter's (prices per token) and OpenCode's
 * (prices per million, the APIs each model is served over). Null for a model Starwright's agent can't
 * talk to: one OpenCode serves only over Anthropic Messages or Responses, not Chat Completions.
 */
export function parseApiModel(raw: unknown): ApiModel | null {
  const m = raw as {
    id?: unknown
    name?: unknown
    context_length?: unknown
    context_window?: unknown
    pricing?: { prompt?: unknown; completion?: unknown; input_cache_read?: unknown }
    supported_parameters?: unknown
    top_provider?: { context_length?: unknown }
    limit?: { context?: unknown }
    cost?: { text?: { input?: { price?: unknown; cache?: { read?: unknown } }; output?: { price?: unknown } } }
    capabilities?: { tools?: { supported?: unknown } }
    api?: Record<string, unknown>
  } | null
  if (!m || typeof m.id !== 'string' || !m.id) return null
  if (m.api && typeof m.api === 'object' && !('chat-completions' in m.api)) return null
  const context = Number(m.context_length ?? m.top_provider?.context_length ?? m.context_window ?? m.limit?.context)
  const input = perMillion(m.pricing?.prompt) ?? price(m.cost?.text?.input?.price)
  const output = perMillion(m.pricing?.completion) ?? price(m.cost?.text?.output?.price)
  const cached = perMillion(m.pricing?.input_cache_read) ?? price(m.cost?.text?.input?.cache?.read)
  const supported = m.capabilities?.tools?.supported
  const params = Array.isArray(m.supported_parameters) ? (m.supported_parameters as unknown[]) : typeof supported === 'boolean' ? (supported ? ['tools'] : []) : undefined
  return {
    id: m.id,
    ...(typeof m.name === 'string' && m.name !== m.id ? { name: m.name } : {}),
    ...(Number.isFinite(context) && context > 0 ? { contextLength: context } : {}),
    ...(input !== undefined && output !== undefined ? { prices: { input, output, ...(cached !== undefined ? { cached } : {}) } } : {}),
    ...(params ? { tools: params.includes('tools') } : {})
  }
}

/** The service's models (cached for a few minutes). Throws with a plain reason when it can't be read. */
export async function apiModels(settings: AppSettings = getSettings(), fresh = false): Promise<ApiModel[]> {
  const base = apiBase(settings)
  if (!base) throw new Error('Give the address of the service first.')
  const key = apiKey(apiProviderOf(settings).id)
  if (!key) throw new Error('Save an API key first.')
  const cached = modelCache.get(base)
  if (!fresh && cached && Date.now() - cached.at < MODELS_FOR_MS) return cached.models
  let res: Response
  try {
    res = await fetch(apiProviderOf(settings).modelsUrl ?? `${base}/models`, { headers: apiHeaders(settings, key), signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (err) {
    throw new Error(`Couldn't reach ${apiProviderOf(settings).name} (${(err as Error).message}).`)
  }
  if (res.status === 401 || res.status === 403) throw new Error(`${apiProviderOf(settings).name} turned the API key down.`)
  if (!res.ok) throw new Error(`${apiProviderOf(settings).name} answered ${res.status} when asked for its models.`)
  const body = (await res.json().catch(() => null)) as { data?: unknown[] } | unknown[] | null
  const list = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : []
  const models = list
    .map(parseApiModel)
    .filter((m): m is ApiModel => !!m)
    .sort((a, b) => a.id.localeCompare(b.id))
  modelCache.set(base, { at: Date.now(), models })
  return models
}

/** The chosen model's context and prices: the user's own figures first, then the service's list. */
export async function apiModelInfo(settings: AppSettings = getSettings()): Promise<{ contextLength: number; prices?: ApiPrices }> {
  const listed = settings.apiModel ? (await apiModels(settings).catch(() => [] as ApiModel[])).find((m) => m.id === settings.apiModel) : undefined
  return {
    contextLength: settings.apiContext || listed?.contextLength || DEFAULT_CONTEXT,
    prices: settings.apiPrices ?? listed?.prices
  }
}

// ---- Spending ----

interface SpendFile {
  month: string
  usd: number
}

const monthNow = (): string => new Date().toISOString().slice(0, 7)

function spendFile(): string {
  return join(app.getPath('userData'), 'api-spend.json')
}

/** What the API helper has spent this calendar month, in US dollars. */
export function monthSpend(): number {
  const file = spendFile()
  if (!existsSync(file)) return 0
  try {
    const saved = JSON.parse(readFileSync(file, 'utf-8')) as SpendFile
    return saved.month === monthNow() && Number.isFinite(saved.usd) ? saved.usd : 0
  } catch {
    return 0
  }
}

export function addSpend(usd: number): void {
  if (!(usd > 0)) return
  writeFileSync(spendFile(), JSON.stringify({ month: monthNow(), usd: monthSpend() + usd } satisfies SpendFile))
}

/** Whether the API helper can take work now, and why not. */
export function apiStatus(settings: AppSettings = getSettings()): ApiStatus {
  const provider = apiProviderOf(settings)
  const spent = monthSpend()
  const limit = settings.apiMonthlyLimit
  const base = {
    provider: provider.id,
    providerName: provider.name,
    model: settings.apiModel ?? undefined,
    spent,
    monthlyLimit: limit,
    taskLimit: settings.apiTaskLimit
  }
  const reason = !apiBase(settings)
    ? 'no address for the service'
    : !apiKey(provider.id)
      ? 'no API key saved'
      : !settings.apiModel
        ? 'no model chosen'
        : limit > 0 && spent >= limit
          ? `this month's spending limit (${dollars(limit)}) is reached`
          : undefined
  return reason ? { ...base, ready: false, reason } : { ...base, ready: true }
}

/** The API model from Settings: ready and switched on for hand-offs. */
export function apiReadyForHandoffs(settings: AppSettings = getSettings()): boolean {
  return settings.apiHandoffs && apiStatus(settings).ready
}

/** Some API agent can take hand-offs: the API model from Settings, or one of the team's. */
export function anyApiReadyForHandoffs(settings: AppSettings = getSettings()): boolean {
  return apiReadyForHandoffs(settings) || teamOf(settings).some((a) => a.on && a.via === 'api' && apiReadyForHandoffs(settingsForAgent(settings, a)))
}

/** Below this share of the monthly limit left, the API model only gets work nobody else can take. */
export const API_LOW = 15

/** The top bar's meter: this month's spending against the monthly limit (no limit: shown as spent only). */
export function apiUsageSnapshot(settings: AppSettings = getSettings()): UsageSnapshot {
  const status = apiStatus(settings)
  const now = new Date()
  const nextMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)
  const main = !!apiBase(settings) && !!apiKey(apiProviderOf(settings).id) && !!settings.apiModel
  // Only the team uses API models: the meter is theirs (every agent's spending is in the one figure).
  const others = main ? [] : teamOf(settings).filter((a) => a.on && a.via === 'api' && a.model && apiKey(a.provider))
  if (!main && !others.length) {
    return { cli: 'api', status: 'unavailable', windows: [], message: 'No API model set up (Settings → Models).', fetchedAt: Date.now() }
  }
  const limit = settings.apiMonthlyLimit
  return {
    cli: 'api',
    status: 'ok',
    plan: main ? `${status.providerName} · ${settings.apiModel}` : `API team · ${others.map((a) => a.name).join(', ')}`,
    service: main ? status.providerName : 'API team',
    model: main ? settings.apiModel! : `${others.length} agent${others.length === 1 ? '' : 's'}`,
    windows: [{ label: 'Month', usedPercent: limit > 0 ? Math.min(100, Math.round((status.spent / limit) * 1000) / 10) : 0, resetsAt: nextMonth }],
    message: `${dollars(status.spent)} spent this month${limit > 0 ? ` of ${dollars(limit)}` : ' (no limit set)'}`,
    fetchedAt: Date.now()
  }
}

/** The monthly spending nearly used up (only with a limit set). */
export function apiLowNow(settings: AppSettings = getSettings()): { low: boolean; left?: number } {
  const limit = settings.apiMonthlyLimit
  if (!(limit > 0)) return { low: false }
  const left = Math.max(0, 100 - (monthSpend() / limit) * 100)
  return { low: left < API_LOW, left }
}

/**
 * One short request with no tools (a background job): the answer, its tokens and its cost (counted
 * in this month's spending). Throws with a plain reason.
 */
export async function apiChat(input: { system: string; prompt: string; timeoutMs?: number; signal?: AbortSignal; temperature?: number }, settings: AppSettings = getSettings()): Promise<{ text: string; usage: TokenCounts; costUsd: number }> {
  const status = apiStatus(settings)
  if (!status.ready) throw new Error(`The API model can't be used: ${status.reason}.`)
  const provider = apiProviderOf(settings)
  const key = apiKey(provider.id)!
  const res = await fetch(`${apiBase(settings)}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...apiHeaders(settings, key) },
    body: JSON.stringify({
      model: settings.apiModel,
      messages: [
        { role: 'system', content: input.system },
        { role: 'user', content: input.prompt }
      ],
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      ...(provider.id === 'openrouter' ? { usage: { include: true } } : {})
    }),
    signal: input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(input.timeoutMs ?? 4 * 60_000)]) : AbortSignal.timeout(input.timeoutMs ?? 4 * 60_000)
  })
  const body = (await res.json().catch(() => null)) as {
    choices?: { message?: { content?: string | null } }[]
    usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number }; cost?: number; opencode?: { list_cost?: number } }
    error?: { message?: string } | string
  } | null
  const counts = countsFromChatUsage(body?.usage)
  const costUsd = stepCost({ ...counts, cost: reportedCost(body?.usage) }, (await apiModelInfo(settings)).prices)
  addSpend(costUsd)
  if (!res.ok || body?.error) {
    const said = typeof body?.error === 'string' ? body.error : (body?.error?.message ?? `HTTP ${res.status}`)
    throw new Error(`${provider.name} refused the request: ${said.slice(0, 300)}`)
  }
  return { text: (body?.choices?.[0]?.message?.content ?? '').trim(), usage: { ...counts, steps: 1, model: settings.apiModel ?? undefined }, costUsd }
}
