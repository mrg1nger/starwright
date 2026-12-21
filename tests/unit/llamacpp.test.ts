import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { modelLabel, localServerModel, localServerUrl } from '../../shared/localServer'
import { contextFromArgs, setLlamaCppPollForTests } from '../../src/main/cli/llamaCpp'
import { checkLmStudio, ensureModelLoaded, forgetLmStudioStatus, lmStudioAvailable, lmStudioStatus, runLmStudio, unloadIdleModels } from '../../src/main/cli/lmStudio'
import { runLocalAgent } from '../../src/main/local/localAgent'
import { talkIdentity } from '../../src/main/chat/talk'
import { updateSettings } from '../../src/main/settings/store'

// A stand-in llama-server, answering as the real one did (b1-59b7165, checked 2026-12-21): one model
// started with -m (named by its file path), or router mode (--models-dir) with models loaded on request.

const ORNITH_PATH = 'D:\\llm_models\\ornith-ai\\Ornith-1.5-35B-A3B-GGUF\\Ornith-1.5-35B-Q4_K_M.gguf'
const ORNITH = 'Ornith-1.5-35B-A3B-GGUF'
const FLINT = 'flint-GGUF'

const fake = {
  router: false,
  /** Router mode: each model's state. */
  state: {} as Record<string, 'unloaded' | 'loading' | 'loaded'>,
  /** Router mode: a load that fails (back to unloaded after loading). */
  failLoad: false,
  loads: [] as string[],
  unloads: [] as string[],
  chats: [] as { model?: string; reasoning_effort?: string; stream?: boolean; messages: { role: string; content: string }[] }[],
  /** The model's turns, for the local agent: tool calls, then a report. */
  script: [] as { calls?: [string, Record<string, unknown>][]; say?: string }[]
}
const args = (id: string): string[] => ['llama-server.exe', '--host', '127.0.0.1', '--port', '0', '--alias', id, '--ctx-size', '16384', '--model', `D:\\llm_models\\x\\${id}\\${id}.gguf`]

const server = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', () => {
    const url = new URL(req.url ?? '/', 'http://x')
    const json = (body: unknown, status = 200): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (url.pathname === '/props') {
      if (fake.router) return json({ role: 'router', max_instances: 1, models_autoload: false, model_path: 'none', default_generation_settings: { params: null, n_ctx: 0 } })
      return json({ model_path: ORNITH_PATH, total_slots: 4, default_generation_settings: { n_ctx: 16384 } })
    }
    if (url.pathname === '/slots') {
      const model = url.searchParams.get('model')
      if (fake.router && (!model || fake.state[model] !== 'loaded')) return json({ error: { code: 400, message: 'model name is missing from the request' } }, 400)
      return json([0, 1, 2, 3].map((id) => ({ id, n_ctx: 16384 })))
    }
    if (url.pathname === '/models' && fake.router) {
      return json({
        object: 'list',
        data: Object.entries(fake.state).map(([id, value]) => ({ id, object: 'model', owned_by: 'llamacpp', status: { value, args: args(id) }, context_length: 262144 }))
      })
    }
    if (url.pathname === '/models/load' && req.method === 'POST') {
      const { model } = JSON.parse(raw) as { model: string }
      if (!(model in fake.state)) return json({ error: { code: 400, message: 'model is not found' } }, 400)
      fake.loads.push(model)
      fake.state[model] = 'loading'
      // Loads in the background, as the router does.
      setTimeout(() => (fake.state[model] = fake.failLoad ? 'unloaded' : 'loaded'), 60)
      return json({ success: true })
    }
    if (url.pathname === '/models/unload' && req.method === 'POST') {
      const { model } = JSON.parse(raw) as { model: string }
      fake.unloads.push(model)
      fake.state[model] = 'unloaded'
      return json({ success: true })
    }
    if (url.pathname === '/v1/models') {
      if (fake.router) return json({ object: 'list', data: Object.keys(fake.state).map((id) => ({ id, object: 'model' })) })
      return json({ object: 'list', data: [{ id: ORNITH_PATH, object: 'model', owned_by: 'llamacpp' }] })
    }
    // LM Studio's own endpoints aren't there.
    if (url.pathname.startsWith('/api/')) return json({ error: { code: 404, message: 'File Not Found' } }, 404)
    if (url.pathname === '/v1/chat/completions') {
      const body = JSON.parse(raw)
      fake.chats.push(body)
      if (fake.router && !(body.model in fake.state)) return json({ error: { code: 400, message: `model '${body.model}' not found` } }, 400)
      const turn = fake.script.shift() ?? { say: 'READY' }
      const usage = { completion_tokens: 5, prompt_tokens: 200, total_tokens: 205, prompt_tokens_details: { cached_tokens: 0 } }
      const model = fake.router ? body.model : ORNITH_PATH
      if (!body.stream) {
        return json({ model, choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: turn.say ?? '' } }], usage })
      }
      // Streamed as llama-server does: reasoning first (unless turned off), the call's name, its arguments in pieces, then usage.
      const deltas: unknown[] = []
      if (body.reasoning_effort !== 'none') deltas.push({ reasoning_content: 'Thinking it over.' })
      if (turn.calls) {
        turn.calls.forEach(([name, a], i) => {
          const text = JSON.stringify(a)
          deltas.push({ tool_calls: [{ index: i, id: `call${fake.chats.length}${i}`, type: 'function', function: { name, arguments: '' } }] })
          for (let at = 0; at < text.length; at += 5) deltas.push({ tool_calls: [{ index: i, function: { arguments: text.slice(at, at + 5) } }] })
        })
      } else {
        for (const word of (turn.say ?? '').split(/(?= )/)) deltas.push({ content: word })
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      deltas.forEach((delta, i) => res.write(`data: ${JSON.stringify({ model, object: 'chat.completion.chunk', choices: [{ index: 0, delta: i === 0 ? { role: 'assistant', ...(delta as object) } : delta, finish_reason: null }] })}\n\n`))
      res.write(`data: ${JSON.stringify({ model, choices: [{ index: 0, delta: {}, finish_reason: turn.calls ? 'tool_calls' : 'stop' }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ model, choices: [], usage })}\n\n`)
      return void res.end('data: [DONE]\n\n')
    }
    json({ error: { code: 404, message: 'File Not Found' } }, 404)
  })
})

let base = ''
const temps: string[] = []
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  setLlamaCppPollForTests(20)
})
after(async () => {
  server.close()
  // Back to LM Studio for the other test files.
  updateSettings({ localServer: 'lmstudio', llamaCppModel: null })
  await Promise.all(temps.map((t) => rm(t, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })))
})
beforeEach(() => {
  Object.assign(fake, { router: false, state: {}, failLoad: false, loads: [], unloads: [], chats: [], script: [] })
  updateSettings({ localServer: 'llamacpp', llamaCppUrl: base, llamaCppModel: null, lmStudioUrl: 'http://127.0.0.1:9', lmStudioUnloadMinutes: 60, localHandoffs: true })
  forgetLmStudioStatus()
})

test("names, addresses and the model each server keeps", () => {
  assert.equal(modelLabel(ORNITH_PATH), 'Ornith-1.5-35B-Q4_K_M')
  assert.equal(modelLabel('/models/qwen/Qwen3-8B-Q8_0.gguf'), 'Qwen3-8B-Q8_0')
  assert.equal(modelLabel('lmstudio-community/qwen3-8b'), 'lmstudio-community/qwen3-8b', "LM Studio's keys stay as they are")
  assert.equal(contextFromArgs(['--alias', 'x', '--ctx-size', '16384']), 16384)
  assert.equal(contextFromArgs(['-c', '8192']), 8192)
  assert.equal(contextFromArgs(['--model', 'x.gguf']), undefined)

  const both = { lmStudioUrl: 'http://a:1234', lmStudioModel: 'lm-model', llamaCppUrl: '', llamaCppModel: 'gguf-model' }
  assert.equal(localServerUrl({ ...both, localServer: 'lmstudio' }), 'http://a:1234')
  assert.equal(localServerUrl({ ...both, localServer: 'llamacpp' }), 'http://localhost:8080', "llama-server's own default port")
  assert.equal(localServerModel({ ...both, localServer: 'llamacpp' }), 'gguf-model')
  assert.equal(localServerModel({ ...both }), 'lm-model', 'LM Studio unless llama.cpp is chosen')
  assert.match(talkIdentity('local', ORNITH_PATH, 'llama.cpp'), /You are the local model: Ornith-1\.5-35B-Q4_K_M, running in llama\.cpp/)
})

test('one model (-m): always loaded, its context from the slots, named by its file', async () => {
  const status = await lmStudioStatus()
  assert.equal(status.running, true)
  assert.equal(status.server, 'llamacpp')
  assert.equal(status.router, false)
  assert.deepEqual(status.models, [{ id: ORNITH_PATH, loaded: true, contextLength: 16384, label: 'Ornith-1.5-35B-Q4_K_M' }])
  assert.equal(await lmStudioAvailable(), true)
  const ready = await ensureModelLoaded(ORNITH_PATH)
  assert.deepEqual(ready, { loadedNow: false, contextLength: 16384 })
  assert.deepEqual(fake.loads, [], 'nothing to load')
})

test('background jobs and the Test button work on llama.cpp, thinking off', async () => {
  fake.script.push({ say: '{"ok": true}' })
  const result = await runLmStudio({ system: 'Answer in JSON.', prompt: 'Is it ok?' })
  assert.equal(result.text, '{"ok": true}')
  assert.equal(fake.chats[0].reasoning_effort, 'none')
  const check = await checkLmStudio()
  assert.equal(check.ok, true)
  assert.match(check.message, /^llama\.cpp answered in [\d.]+ s \(Ornith-1\.5-35B-Q4_K_M\)\.$/)
})

test("llama.cpp not answering: said by name, and LM Studio's address isn't asked", async () => {
  updateSettings({ llamaCppUrl: 'http://127.0.0.1:9' })
  forgetLmStudioStatus()
  const status = await lmStudioStatus()
  assert.equal(status.running, false)
  assert.match(status.error ?? '', /^llama\.cpp's server isn't answering at http:\/\/127\.0\.0\.1:9/)
  assert.equal(await lmStudioAvailable(), false)
})

test('router mode: lists models with the context they would get, loads the chosen one and waits for it', async () => {
  fake.router = true
  fake.state = { [ORNITH]: 'unloaded', [FLINT]: 'unloaded' }
  const status = await lmStudioStatus()
  assert.equal(status.router, true)
  assert.deepEqual(
    status.models.map((m) => [m.id, m.loaded, m.contextLength]),
    [
      [FLINT, false, 16384],
      [ORNITH, false, 16384]
    ],
    'loaded first, then by name'
  )
  const told: number[] = []
  const ready = await ensureModelLoaded(ORNITH, (size) => told.push(size))
  assert.equal(ready.loadedNow, true)
  assert.equal(ready.contextLength, 16384, "the loaded copy's slot size")
  assert.deepEqual(told, [16384])
  assert.deepEqual(fake.loads, [ORNITH])
  // Loaded now: used as it is.
  assert.equal((await ensureModelLoaded(ORNITH)).loadedNow, false)
  assert.deepEqual(fake.loads, [ORNITH], 'never loaded twice')
})

test('router mode: a model Starwright loaded is unloaded when idle; one loaded by hand never', async () => {
  fake.router = true
  fake.state = { [ORNITH]: 'unloaded', [FLINT]: 'loaded' }
  await ensureModelLoaded(ORNITH)
  await ensureModelLoaded(FLINT)
  assert.deepEqual(await unloadIdleModels(Date.now() + 30 * 60_000), [], 'not yet')
  assert.deepEqual(await unloadIdleModels(Date.now() + 61 * 60_000), [ORNITH])
  assert.deepEqual(fake.unloads, [ORNITH], 'flint was loaded by hand')
  assert.equal(fake.state[FLINT], 'loaded')
})

test("router mode: a load that fails says so, and an unknown model isn't loaded", async () => {
  fake.router = true
  fake.state = { [ORNITH]: 'unloaded' }
  fake.failLoad = true
  await assert.rejects(ensureModelLoaded(ORNITH), /llama\.cpp couldn't load Ornith-1\.5-35B-A3B-GGUF \(it stopped while loading/)
  assert.deepEqual(await ensureModelLoaded('not-there'), { loadedNow: false })
})

test('a coding hand-off runs on llama.cpp end to end, fitted to its context', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vibeapp-unit-llamacpp-'))
  temps.push(dir)
  writeFileSync(join(dir, 'greet.js'), "module.exports = () => 'hi'\n")
  fake.script.push(
    { calls: [['read_file', { path: 'greet.js' }]] },
    { calls: [['edit_file', { path: 'greet.js', old_text: "'hi'", new_text: "'hello'" }]] },
    { say: "Changed greet.js to say hello. Worth knowing next time: nothing" }
  )
  const activity: string[] = []
  const result = await runLocalAgent({ task: 'Make greet say hello.', cwd: dir, timeoutMs: 60_000, onActivity: (a) => activity.push(a.text) })
  assert.equal(result.ok, true, result.text)
  assert.equal(readFileSync(join(dir, 'greet.js'), 'utf-8'), "module.exports = () => 'hello'\n")
  assert.ok(fake.chats.every((c) => c.stream && c.model === ORNITH_PATH))
  assert.ok(!activity.some((t) => /LM Studio/.test(t)), activity.join('\n'))
})
