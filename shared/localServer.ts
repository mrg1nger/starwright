// The local model's server: LM Studio, or llama.cpp's llama-server. Both speak the OpenAI chat API,
// which is all the local agent, Talk and the background jobs use; they differ in how models are
// listed, loaded and unloaded (see src/main/cli/lmStudio.ts and src/main/cli/llamaCpp.ts).

export type LocalServerKind = 'lmstudio' | 'llamacpp'

export const LOCAL_SERVER_NAMES: Record<LocalServerKind, string> = { lmstudio: 'LM Studio', llamacpp: 'llama.cpp' }

export const LM_STUDIO_DEFAULT_URL = 'http://localhost:1234'
/** llama-server's own default port (LM Studio's bundled copy uses another, but people start the upstream one). */
export const LLAMA_CPP_DEFAULT_URL = 'http://localhost:8080'

interface ServerSettings {
  localServer?: LocalServerKind | null
  lmStudioUrl?: string | null
  lmStudioModel?: string | null
  llamaCppUrl?: string | null
  llamaCppModel?: string | null
}

export function localServerOf(settings: ServerSettings): LocalServerKind {
  return settings.localServer === 'llamacpp' ? 'llamacpp' : 'lmstudio'
}

export function localServerName(settings: ServerSettings): string {
  return LOCAL_SERVER_NAMES[localServerOf(settings)]
}

/** The address set for the chosen server (as typed; see serverBase for the tidy form). */
export function localServerUrl(settings: ServerSettings): string {
  return localServerOf(settings) === 'llamacpp'
    ? (settings.llamaCppUrl ?? '').trim() || LLAMA_CPP_DEFAULT_URL
    : (settings.lmStudioUrl ?? '').trim() || LM_STUDIO_DEFAULT_URL
}

/** The model chosen for the chosen server; null = the one loaded now. */
export function localServerModel(settings: ServerSettings): string | null {
  return (localServerOf(settings) === 'llamacpp' ? settings.llamaCppModel : settings.lmStudioModel) ?? null
}

/** The address without a trailing slash, /v1 or /api/v0 (people paste any of them). */
export function serverBase(url: string | null | undefined, fallback = LM_STUDIO_DEFAULT_URL): string {
  const raw = (url ?? '').trim() || fallback
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`
  return withScheme.replace(/\/+$/, '').replace(/\/v1$/i, '').replace(/\/api\/v0$/i, '')
}

/**
 * A model's name for people: llama.cpp calls a model started with -m by its file path
 * ("D:\models\Ornith-1.5-35B-Q4_K_M.gguf" becomes "Ornith-1.5-35B-Q4_K_M").
 */
export function modelLabel(id: string): string {
  // Only file paths: LM Studio's keys ("lmstudio-community/qwen3-8b") stay as they are.
  if (!/\.gguf$/i.test(id)) return id
  const file = id.split(/[\\/]/).filter(Boolean).pop() ?? id
  return file.replace(/\.gguf$/i, '')
}
