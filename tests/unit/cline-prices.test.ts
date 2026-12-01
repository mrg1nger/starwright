import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clineModelLabel, clinePassPrices, clinePriceText } from '@shared/clineModels'

const catalog = [
  { id: 'moonshotai/kimi-k3.1-pro', pricing: { prompt: '0.000000253', completion: '0.0000088', input_cache_read: '0.00000018' } },
  { id: 'moonshotai/kimi-k3.1-pro:batch', pricing: { prompt: '0.0000001', completion: '0.000004' } },
  { id: '~moonshotai/kimi-latest', pricing: { prompt: '0.000001', completion: '0.00001' } },
  { id: 'qwen/qwen3.8-max-0902', pricing: { prompt: '0.000001', completion: '0.000005' } },
  { id: 'z-ai/glm-5.3', pricing: { prompt: 'n/a', completion: '0.0000014' } }
]

test('ClinePass models get the price of the same model under its maker, per million tokens', () => {
  const prices = clinePassPrices(['cline-pass/kimi-k3.1-pro', 'cline-pass/qwen3.8-max', 'cline-pass/glm-5.3'], catalog)
  assert.deepEqual(prices['cline-pass/kimi-k3.1-pro'], { input: 0.25, output: 8.8, cached: 0.18 })
  assert.equal(prices['cline-pass/qwen3.8-max'], undefined, 'only a dated variant: no guess')
  assert.equal(prices['cline-pass/glm-5.3'], undefined, 'an unreadable price: none')
})

test('the menu line carries the price', () => {
  const price = { input: 0.25, output: 8.8 }
  assert.equal(clinePriceText(price), '$0.25 in / $8.80 out per M')
  assert.equal(clineModelLabel('cline-pass/kimi-k3.1-pro', 'Kimi K3.1 Pro', 'handoff', price), 'Kimi K3.1 Pro (recommended · coding 3/3, ~19 s · $0.25 in / $8.80 out per M)')
  assert.equal(clinePriceText({ input: 12, output: 16 }), '$12 in / $16 out per M')
})
