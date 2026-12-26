import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setApiKey } from '../../src/main/api/apiKey'
import { apiChat, apiModels, apiStatus } from '../../src/main/api/apiService'
import { runLocalAgent } from '../../src/main/local/localAgent'
import { updateSettings } from '../../src/main/settings/store'
import type { ApiProviderId } from '@shared/apiProviders'
import { makeProject } from '../support/fixtures'

// The API model against a real OpenAI-style service: the model list, a background job, and a real
// coding task done through Starwright's own agent. Costs a little on a paid service.
//
//   VIBEAPP_API_KEY=sk-... VIBEAPP_API_MODEL=moonshotai/kimi-k2 npm run smoke -- api-model     (OpenRouter)
//   VIBEAPP_API_PROVIDER=deepseek VIBEAPP_API_KEY=... VIBEAPP_API_MODEL=deepseek-chat npm run smoke -- api-model
//   VIBEAPP_API_URL=http://127.0.0.1:8089/v1 VIBEAPP_API_MODEL=x npm run smoke -- api-model   (any OpenAI-style server, e.g. llama-server)

const url = process.env.VIBEAPP_API_URL
const provider = (url ? 'custom' : (process.env.VIBEAPP_API_PROVIDER ?? 'openrouter')) as ApiProviderId
const key = process.env.VIBEAPP_API_KEY ?? (url ? 'not-needed' : undefined)
const model = process.env.VIBEAPP_API_MODEL
const skip = !key || !model ? 'set VIBEAPP_API_KEY and VIBEAPP_API_MODEL (or VIBEAPP_API_URL and VIBEAPP_API_MODEL)' : false

if (!skip) {
  updateSettings({ apiProvider: provider, apiUrl: url ?? null, apiModel: model!, apiHandoffs: true, apiMonthlyLimit: 2, apiTaskLimit: 0.5, apiContext: url ? 32_768 : null })
  setApiKey(provider, key!)
}
after(() => {
  if (!skip) setApiKey(provider, null)
})

test('the service lists its models, and the chosen one is among them', { skip }, async () => {
  const models = await apiModels(undefined, true)
  console.log(`  ${models.length} models; ${model}: ${JSON.stringify(models.find((m) => m.id === model) ?? 'not listed')}`)
  assert.ok(models.length > 0)
  assert.equal(apiStatus().ready, true, apiStatus().reason)
})

test('a background job: one short answer', { skip, timeout: 180_000 }, async () => {
  const result = await apiChat({ system: 'Reply with exactly the word asked for.', prompt: 'Reply with the single word READY.' })
  console.log(`  "${result.text}" · ${result.usage.fresh + result.usage.cached} in, ${result.usage.output} out · $${result.costUsd.toFixed(5)}`)
  assert.match(result.text, /READY/i)
})

test('a coding task through Starwright\'s own agent: it edits the file and reports', { skip, timeout: 600_000 }, async () => {
  const dir = makeProject({ 'greet.js': "export function greet(name) {\n  return 'Hello ' + name\n}\n" })
  const steps: string[] = []
  const result = await runLocalAgent({
    task: "In greet.js, make greet(name) return 'Hello, ' + name + '!' (a comma after Hello and an exclamation mark at the end). Then report what you changed.",
    via: 'api',
    cwd: dir,
    timeoutMs: 8 * 60_000,
    onActivity: (a) => a.done && steps.push(a.text)
  })
  console.log(`  ${result.ok ? 'done' : `FAILED: ${result.error}`} · ${result.steps} steps · $${(result.costUsd ?? 0).toFixed(5)}\n  ${steps.slice(0, 8).join(' | ')}\n  report: ${result.text.slice(0, 200)}`)
  assert.ok(result.ok, result.error)
  assert.match(readFileSync(join(dir, 'greet.js'), 'utf-8'), /'Hello, ' \+ name \+ '!'/)
})
