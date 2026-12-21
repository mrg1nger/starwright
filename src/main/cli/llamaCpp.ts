import type { LmStudioModel } from '@shared/types'
import { modelLabel } from '@shared/localServer'

// llama.cpp's llama-server, as the local model's server instead of LM Studio. Chat goes through the
// same OpenAI-style /v1/chat/completions (tools, streaming, reasoning_content, usage and
// reasoning_effort "none" all work as they do on LM Studio). Only listing, loading and unloading
// models differ. Checked against llama-server b1-59b7165 (LM Studio's bundled build, 2026-12-21):
//
// - One model (started with -m): GET /props has no "role"; GET /v1/models lists that one model,
//   named by its file path; it's always loaded. GET /slots gives each slot's n_ctx (with several
//   slots and the shared KV pool, every slot reports the full context).
// - Router mode (--models-dir / --models-preset): GET /props says role "router". GET /models lists
//   each model by its folder or file name with status.value "unloaded" | "loading" | "loaded" and
//   status.args, the command line it's (or would be) started with, --ctx-size included.
//   POST /models/load {model} answers at once and loads in the background; POST /models/unload
//   {model} unloads. GET /slots?model=<id> once it's loaded. Only finds models one folder deep.

/** A 20 GB model from a slow disk can take minutes. */
const LOAD_TIMEOUT_MS = 10 * 60_000

/** How often a router load is checked on (tests make it quick). */
let loadPollMs = 2_000
export function setLlamaCppPollForTests(ms: number): void {
  loadPollMs = ms
}

interface Props {
  role?: string
  default_generation_settings?: { n_ctx?: number }
}

interface RouterModel {
  id: string
  status?: { value?: string; args?: string[] }
  context_length?: number
}

async function getJson(url: string, timeoutMs: number): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
  return res.json()
}

/** The context a model is started with, from its command line (--ctx-size N or -c N). */
export function contextFromArgs(args: string[] | undefined): number | undefined {
  if (!args) return undefined
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] === '--ctx-size' || args[i] === '-c') {
      const n = Number(args[i + 1])
      if (Number.isFinite(n) && n > 0) return n
    }
  }
  return undefined
}

/** What one slot holds (each request gets a slot), or undefined when the server doesn't say. */
async function slotContext(base: string, model?: string): Promise<number | undefined> {
  try {
    const slots = (await getJson(`${base}/slots${model ? `?model=${encodeURIComponent(model)}` : ''}`, 3000)) as { n_ctx?: number }[]
    const sizes = Array.isArray(slots) ? slots.map((s) => s.n_ctx ?? 0).filter((n) => n > 0) : []
    return sizes.length ? Math.min(...sizes) : undefined
  } catch {
    return undefined // --no-slots, or not loaded
  }
}

export interface LlamaCppList {
  models: LmStudioModel[]
  router: boolean
}

function fromRouter(m: RouterModel): LmStudioModel {
  const loaded = m.status?.value === 'loaded'
  // Unloaded, the context it would get is the one on its command line (the model's own maximum otherwise).
  return { id: m.id, loaded, contextLength: contextFromArgs(m.status?.args) ?? m.context_length, label: modelLabel(m.id) }
}

/** The server's models, which are loaded and with what context. Throws when the server doesn't answer. */
export async function llamaCppModels(base: string): Promise<LlamaCppList> {
  let props: Props | undefined
  try {
    props = (await getJson(`${base}/props`, 3000)) as Props
  } catch {
    // Not llama-server (or an old one): another OpenAI-style server still lists its models.
  }
  if (props?.role === 'router') {
    const list = ((await getJson(`${base}/models`, 3000)) as { data?: RouterModel[] }).data ?? []
    const models = list.filter((m) => !/embed/i.test(m.id)).map(fromRouter)
    // A loaded one's real context is its slot size.
    await Promise.all(
      models.filter((m) => m.loaded).map(async (m) => {
        const size = await slotContext(base, m.id)
        if (size) m.contextLength = size
      })
    )
    return { models, router: true }
  }
  const list = ((await getJson(`${base}/v1/models`, 3000)) as { data?: { id: string }[] }).data ?? []
  const context = props ? ((await slotContext(base)) ?? props.default_generation_settings?.n_ctx) : undefined
  // It serves the model it was started with: always loaded.
  const models = list.map((m) => ({ id: m.id, loaded: !!props, contextLength: context || undefined, label: modelLabel(m.id) }))
  return { models, router: false }
}

export interface LlamaCppReady {
  contextLength?: number
  loadedNow: boolean
  seconds?: number
}

/**
 * Makes sure the model is loaded. One model: it already is (its context is reported). Router mode:
 * asks the router to load it and waits until it has. Throws when the router can't load it.
 */
export async function llamaCppEnsureLoaded(base: string, model: string, onLoading?: (contextLength: number) => void, pollMs = loadPollMs): Promise<LlamaCppReady> {
  let list: LlamaCppList
  try {
    list = await llamaCppModels(base)
  } catch {
    return { loadedNow: false } // the request itself will say what's wrong
  }
  const entry = list.models.find((m) => m.id === model)
  if (!list.router) return { loadedNow: false, contextLength: (entry ?? list.models[0])?.contextLength }
  if (!entry) return { loadedNow: false }
  if (entry.loaded) return { loadedNow: false, contextLength: entry.contextLength }

  const started = Date.now()
  onLoading?.(entry.contextLength ?? 0)
  let res: Response
  try {
    res = await fetch(`${base}/models/load`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(60_000)
    })
  } catch (err) {
    throw new Error(`Couldn't reach llama.cpp to load ${model} (${(err as Error).message}).`)
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    let reason = text.slice(0, 300)
    try {
      const json = JSON.parse(text) as { error?: string | { message?: string } }
      reason = typeof json.error === 'string' ? json.error : (json.error?.message ?? reason)
    } catch {
      // not JSON
    }
    throw new Error(`llama.cpp couldn't load ${model}: ${reason || `HTTP ${res.status}`}.`)
  }
  // The router loads it in the background: wait until it says loaded.
  let sawLoading = false
  for (;;) {
    await new Promise((r) => setTimeout(r, pollMs))
    const waited = Date.now() - started
    let now: LmStudioModel | undefined
    let value: string | undefined
    try {
      const raw = ((await getJson(`${base}/models`, 5000)) as { data?: RouterModel[] }).data ?? []
      const found = raw.find((m) => m.id === model)
      value = found?.status?.value
      now = found ? fromRouter(found) : undefined
    } catch {
      // the router is busy: ask again
    }
    if (value === 'loaded') {
      const size = (await slotContext(base, model)) ?? now?.contextLength
      return { loadedNow: true, contextLength: size, seconds: Math.round(waited / 1000) }
    }
    if (value === 'loading') sawLoading = true
    // Back to unloaded (or failed) after loading, or never started: the copy it started has exited.
    if (value && value !== 'loading' && (sawLoading || waited > 3 * pollMs + 10_000)) {
      throw new Error(`llama.cpp couldn't load ${model} (it stopped while loading; its log says why, often not enough memory for the context it's started with).`)
    }
    if (waited > LOAD_TIMEOUT_MS) throw new Error(`llama.cpp took more than 10 minutes to load ${model}.`)
  }
}

/** Whether the router has this model loaded now (undefined: couldn't tell). */
export async function llamaCppLoaded(base: string, model: string): Promise<boolean | undefined> {
  try {
    const raw = ((await getJson(`${base}/models`, 5000)) as { data?: RouterModel[] }).data ?? []
    return raw.find((m) => m.id === model)?.status?.value === 'loaded'
  } catch {
    return undefined
  }
}

/** Asks the router to unload a model. True when it did. */
export async function llamaCppUnload(base: string, model: string): Promise<boolean> {
  try {
    const res = await fetch(`${base}/models/unload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(60_000)
    })
    return res.ok
  } catch {
    return false
  }
}
