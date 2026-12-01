import { clinePassPrices, type ClineCatalogEntry, type ClineModelPrice } from '@shared/clineModels'

// What each ClinePass model would cost pay-as-you-go, for the Settings menus: from Cline's public
// model catalog (the one Cline itself reads; no key or account is sent). ClinePass is flat-rate,
// so this is a guide to how costly a model is, not what the user pays.

export const CLINE_CATALOG_URL = 'https://api.cline.bot/api/v1/ai/cline/models'
const CACHE_MS = 24 * 60 * 60_000
const TIMEOUT_MS = 10_000

let cached: { at: number; catalog: ClineCatalogEntry[] } | undefined

async function catalog(): Promise<ClineCatalogEntry[]> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.catalog
  const response = await fetch(CLINE_CATALOG_URL, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!response.ok) throw new Error(`Cline's model catalog answered ${response.status}`)
  const body = (await response.json()) as unknown
  const list = Array.isArray(body) ? body : (body as { data?: unknown })?.data
  if (!Array.isArray(list)) throw new Error("Cline's model catalog wasn't a list")
  cached = { at: Date.now(), catalog: list as ClineCatalogEntry[] }
  return cached.catalog
}

/** Prices for these ClinePass models; none (not an error) when the catalog can't be read. */
export async function clineModelPrices(ids: string[]): Promise<Record<string, ClineModelPrice>> {
  try {
    return clinePassPrices(ids, await catalog())
  } catch (err) {
    console.warn('Reading Cline prices failed:', (err as Error).message)
    return {}
  }
}
