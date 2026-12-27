// The AI services the API helper can use: any service with an OpenAI-style chat endpoint
// (POST {base}/chat/completions with tools, GET {base}/models), reached with the user's own key.
// Starwright's own agent (src/main/local/localAgent.ts) does the work; the service only answers.

export type ApiProviderId =
  | 'openrouter'
  | 'opencode-go'
  | 'openai'
  | 'deepseek'
  | 'moonshot'
  | 'zai'
  | 'groq'
  | 'mistral'
  | 'xai'
  | 'gemini'
  | 'together'
  | 'fireworks'
  | 'custom'

export interface ApiProvider {
  id: ApiProviderId
  name: string
  /** The OpenAI-style base address, ending before /chat/completions ('' for Custom: the user gives it). */
  base: string
  /** Where the user makes a key. */
  keysUrl?: string
  /** A model to suggest when none is chosen yet. */
  suggested?: string
  /** Where its model list is, when not at {base}/models. */
  modelsUrl?: string
  /** A header it requires on every request, holding one stable id per conversation. */
  sessionHeader?: string
}

export const API_PROVIDERS: ApiProvider[] = [
  { id: 'openrouter', name: 'OpenRouter', base: 'https://openrouter.ai/api/v1', keysUrl: 'https://openrouter.ai/keys', suggested: 'moonshotai/kimi-k2' },
  // OpenCode Go (a monthly subscription for open models): only the models it serves over Chat Completions are offered.
  {
    id: 'opencode-go',
    name: 'OpenCode Go',
    base: 'https://opencode.ai/inference/go/openai/v1',
    modelsUrl: 'https://opencode.ai/inference/go/v1/models',
    sessionHeader: 'x-opencode-session',
    keysUrl: 'https://opencode.ai/console',
    suggested: 'kimi-k3'
  },
  { id: 'deepseek', name: 'DeepSeek', base: 'https://api.deepseek.com/v1', keysUrl: 'https://platform.deepseek.com/api_keys', suggested: 'deepseek-chat' },
  { id: 'moonshot', name: 'Moonshot (Kimi)', base: 'https://api.moonshot.ai/v1', keysUrl: 'https://platform.moonshot.ai/console/api-keys' },
  { id: 'zai', name: 'Z.ai (GLM)', base: 'https://api.z.ai/api/paas/v4', keysUrl: 'https://z.ai/manage-apikey/apikey-list' },
  { id: 'openai', name: 'OpenAI', base: 'https://api.openai.com/v1', keysUrl: 'https://platform.openai.com/api-keys' },
  { id: 'gemini', name: 'Google Gemini', base: 'https://generativelanguage.googleapis.com/v1beta/openai', keysUrl: 'https://aistudio.google.com/apikey' },
  { id: 'xai', name: 'xAI (Grok)', base: 'https://api.x.ai/v1', keysUrl: 'https://console.x.ai' },
  { id: 'mistral', name: 'Mistral', base: 'https://api.mistral.ai/v1', keysUrl: 'https://console.mistral.ai/api-keys' },
  { id: 'groq', name: 'Groq', base: 'https://api.groq.com/openai/v1', keysUrl: 'https://console.groq.com/keys' },
  { id: 'together', name: 'Together AI', base: 'https://api.together.xyz/v1', keysUrl: 'https://api.together.ai/settings/api-keys' },
  { id: 'fireworks', name: 'Fireworks AI', base: 'https://api.fireworks.ai/inference/v1', keysUrl: 'https://fireworks.ai/account/api-keys' },
  { id: 'custom', name: 'Custom', base: '' }
]

/** The helper's name wherever the user sees it (the fader, hand-off cards, the chat). */
export const API_NAME = 'API model'

export interface ApiSettingsLike {
  apiProvider?: ApiProviderId | null
  apiUrl?: string | null
  apiModel?: string | null
}

export function apiProviderOf(settings: ApiSettingsLike): ApiProvider {
  return API_PROVIDERS.find((p) => p.id === settings.apiProvider) ?? API_PROVIDERS[0]
}

/** The base address in use, without a trailing slash ('' when Custom has none yet). */
export function apiBase(settings: ApiSettingsLike): string {
  const provider = apiProviderOf(settings)
  const base = provider.id === 'custom' ? (settings.apiUrl ?? '').trim() : provider.base
  return base.replace(/\/+$/, '').replace(/\/chat\/completions$/, '')
}

/** A plain US-dollar amount: $0.0042, $0.31, $12.50. */
export function dollars(usd: number): string {
  if (usd > 0 && usd < 0.01) return `$${usd.toFixed(4)}`
  return `$${usd.toFixed(2)}`
}

/** Prices per million tokens, in US dollars. */
export interface ApiPrices {
  input: number
  output: number
  /** Cached input, when the service charges less for it. */
  cached?: number
}

/**
 * What the service says a reply cost. OpenCode Go says 0 for everything inside the plan's allowance and
 * gives the price in `opencode.list_cost`, which is what the spending figure and limits go by.
 */
export function reportedCost(usage: { cost?: number; opencode?: { list_cost?: number } } | null | undefined): number | undefined {
  const listed = usage?.opencode?.list_cost
  return typeof listed === 'number' && Number.isFinite(listed) ? listed : usage?.cost
}

/** What a step cost: the service's own figure when it gives one, else tokens × prices (0 when neither is known). */
export function stepCost(usage: { fresh: number; cached: number; output: number; cost?: number }, prices?: ApiPrices | null): number {
  if (typeof usage.cost === 'number' && Number.isFinite(usage.cost)) return usage.cost
  if (!prices) return 0
  return (usage.fresh * prices.input + usage.cached * (prices.cached ?? prices.input) + usage.output * prices.output) / 1_000_000
}

