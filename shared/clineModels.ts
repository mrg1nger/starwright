// What VibeApp's own tests found for each ClinePass model, shown next to it in Settings.
// Memory: `VIBEAPP_EVAL_HELPERS=all npm run eval -- helpers` (6 memory-saving cases).
// Coding: `npm run eval -- cline-coding` (3 small tasks scored by the project's tests).

export const CLINE_TESTED_ON = '2026-11-10'

export interface ClineModelNote {
  /** Memory test score, e.g. "6/6". */
  memory?: string
  /** Coding test score, e.g. "3/3". */
  coding?: string
  /** Seconds per coding task. */
  seconds?: number
  /** ClinePass listed it but refused to run it when tested. */
  refused?: boolean
}

// Every model ClinePass runs got the three coding tasks right, so speed tells them apart there.
// Every model ClinePass runs also got all six memory cases right (rerun for 0.5.5: the earlier
// 4/5 scores came from the test, which let one model's saved rule count as known to the next).
export const CLINE_MODEL_NOTES: Record<string, ClineModelNote> = {
  'cline-pass/kimi-k3.1-pro': { coding: '3/3', seconds: 19, memory: '18/18 over 3 runs' },
  'cline-pass/deepseek-v4.1-flash-1017': { coding: '3/3', seconds: 16, memory: '6/6' },
  'cline-pass/deepseek-v4-pro': { coding: '3/3', seconds: 24, memory: '6/6' },
  'cline-pass/qwen3.8-max': { coding: '3/3', seconds: 25, memory: '6/6' },
  'cline-pass/glm-5.3': { coding: '3/3', seconds: 34, memory: '6/6' },
  'cline-pass/deepseek-v4.1-flash': { coding: '3/3', seconds: 40, memory: '6/6' },
  'cline-pass/muse-spark-1.3-contributor': { coding: '3/3', seconds: 40, memory: '6/6' },
  'cline-pass/kimi-k3': { coding: '3/3', seconds: 43, memory: '6/6' },
  'cline-pass/glm-5.3-flash': { coding: '3/3', seconds: 51, memory: '6/6' },
  'cline-pass/minimax-m3.1-flash': { coding: '3/3', seconds: 57, memory: '18/18 over 3 runs' },
  'cline-pass/minimax-m3': { refused: true },
  'cline-pass/mimo-v2.6-flash': { refused: true },
  'cline-pass/mimo-v2.6-pro': { refused: true },
  'cline-pass/qwen3.7-plus': { refused: true },
  'cline-pass/qwen3.7-max': { refused: true }
}

/** The picks, from the tests: Kimi K3.1 Pro (also ClinePass's own default) for both. */
export const CLINE_RECOMMENDED = {
  handoff: 'cline-pass/kimi-k3.1-pro' as string | undefined,
  helper: 'cline-pass/kimi-k3.1-pro' as string | undefined
}

/**
 * A model's pay-as-you-go price on Cline, in dollars per million tokens, from Cline's public model
 * catalog. ClinePass itself is flat-rate: Cline doesn't say how each model's tokens count against
 * its 5-hour, weekly and monthly limits, so this is a guide to how costly a model is, not a bill.
 */
export interface ClineModelPrice {
  input: number
  output: number
  /** Reading input already in the cache (most of an agent's input). */
  cached?: number
}

/** One entry of Cline's catalog (api.cline.bot/api/v1/ai/cline/models): prices per token, as text. */
export interface ClineCatalogEntry {
  id: string
  pricing?: { prompt?: string | number; completion?: string | number; input_cache_read?: string | number }
}

const perMillion = (value: string | number | undefined): number | undefined => {
  const n = Number(value)
  return value === undefined || value === '' || !Number.isFinite(n) || n < 0 ? undefined : Math.round(n * 1e6 * 100) / 100
}

/**
 * Prices for ClinePass models from the catalog. A ClinePass id (cline-pass/kimi-k3.1-pro) matches
 * the catalog entry with the same model name under its maker (moonshotai/kimi-k3.1-pro); one with
 * no exact match (only dated or "-prime" variants) gets no price rather than a guess.
 */
export function clinePassPrices(passIds: string[], catalog: ClineCatalogEntry[]): Record<string, ClineModelPrice> {
  const prices: Record<string, ClineModelPrice> = {}
  for (const id of passIds) {
    const name = id.replace(/^cline-pass\//, '')
    const entry = catalog.find((e) => typeof e?.id === 'string' && !e.id.startsWith('~') && e.id.split('/').slice(1).join('/') === name)
    const input = perMillion(entry?.pricing?.prompt)
    const output = perMillion(entry?.pricing?.completion)
    if (input === undefined || output === undefined) continue
    prices[id] = { input, output, cached: perMillion(entry?.pricing?.input_cache_read) }
  }
  return prices
}

const dollars = (n: number): string => '$' + (n < 10 ? n.toFixed(2) : n.toFixed(0))

/** "$0.25 in / $8.80 out per M" */
export function clinePriceText(price: ClineModelPrice): string {
  return `${dollars(price.input)} in / ${dollars(price.output)} out per M`
}

/** A model's line in the menu: its name, the test results, whether it's the pick, and its price. */
export function clineModelLabel(id: string, name: string, use: 'handoff' | 'helper', price?: ClineModelPrice): string {
  const note = CLINE_MODEL_NOTES[id]
  const parts: string[] = []
  if (CLINE_RECOMMENDED[use] === id) parts.push('recommended')
  if (note?.refused) parts.push('refused when tested')
  else if (use === 'handoff' && note?.coding) parts.push(`coding ${note.coding}${note.seconds ? `, ~${Math.round(note.seconds)} s` : ''}`)
  else if (use === 'helper' && note?.memory) parts.push(`memory ${note.memory}`)
  if (price) parts.push(clinePriceText(price))
  return parts.length ? `${name} (${parts.join(' · ')})` : name
}
