import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { checkLmStudio, ensureModelLoaded, forgetLmStudioStatus, lmStudioStatus, pickModel } from '../../src/main/cli/lmStudio'
import { runLocalAgent } from '../../src/main/local/localAgent'
import { updateSettings } from '../../src/main/settings/store'
import { makeProject } from '../support/fixtures'

// The local model on a real llama.cpp server (llama-server): its status, a background-job style
// request, and a small coding hand-off by Starwright's own agent. No Claude or Codex usage.
// Skipped unless VIBEAPP_LLAMACPP_URL says where it is, e.g.
//   VIBEAPP_LLAMACPP_URL=http://192.168.1.20:8080 npm run smoke -- llamacpp
// One model (-m) or router mode (--models-dir; VIBEAPP_LLAMACPP_MODEL picks which, else the first).

const MINUTES = 60_000
const url = process.env.VIBEAPP_LLAMACPP_URL

after(() => updateSettings({ localServer: 'lmstudio', llamaCppModel: null }))

test('llama.cpp: status, a job, and a small hand-off', { timeout: 20 * MINUTES }, async (t) => {
  if (!url) return t.skip('VIBEAPP_LLAMACPP_URL is not set')
  updateSettings({ localServer: 'llamacpp', llamaCppUrl: url, llamaCppModel: process.env.VIBEAPP_LLAMACPP_MODEL ?? null, localHandoffs: true })
  forgetLmStudioStatus()

  const status = await lmStudioStatus()
  assert.equal(status.running, true, status.error)
  assert.equal(status.server, 'llamacpp')
  assert.ok(status.models.length, 'it lists a model')
  const model = pickModel(status.models, process.env.VIBEAPP_LLAMACPP_MODEL ?? null)!
  t.diagnostic(`${status.router ? 'router mode' : 'one model'}: ${status.models.map((m) => `${m.label ?? m.id}${m.loaded ? ' (loaded)' : ''} ${m.contextLength ?? '?'}`).join(', ')}`)

  const ready = await ensureModelLoaded(model)
  t.diagnostic(`ready: ${JSON.stringify(ready)}`)
  assert.ok(ready.contextLength && ready.contextLength >= 2048, 'its context is known')

  const check = await checkLmStudio()
  t.diagnostic(check.message)
  assert.equal(check.ok, true, check.message)

  const dir = makeProject()
  writeFileSync(join(dir, 'greet.js'), "module.exports = function greet() {\n  return 'hi'\n}\n")
  const result = await runLocalAgent({
    task: "In greet.js, change the returned text from 'hi' to 'hello'. Change nothing else. Then report what you changed.",
    cwd: dir,
    timeoutMs: 15 * MINUTES,
    onActivity: (a) => a.done && t.diagnostic(a.text)
  })
  t.diagnostic(`report: ${result.text.slice(0, 400)}`)
  assert.equal(result.ok, true, result.text)
  assert.match(readFileSync(join(dir, 'greet.js'), 'utf-8'), /return 'hello'/)
})
