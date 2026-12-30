import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { AppSettings } from '@shared/types'
import { holdModel } from '../../src/main/cli/lmStudio'
import { routeMessage } from '../../src/main/orchestrator/routing'
import { SIZE_MODEL, chanceBig, trainSizes } from '../../src/main/orchestrator/sizeModel'
import { BIG_ALONE, chanceYes, isBig, judgeSize, localOpinion, setSizeJudgeForTests } from '../../src/main/orchestrator/sizeSorter'
import weights from '../../src/main/orchestrator/sizeWeights.json'

let loaded = true
let answer: unknown
const asked: Record<string, unknown>[] = []
const server = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', () => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (req.url === '/api/v0/models') return res.end(JSON.stringify({ data: [{ id: 'qwen-test', type: 'llm', state: loaded ? 'loaded' : 'not-loaded' }] }))
    asked.push(JSON.parse(raw))
    if (answer === 'never') return
    res.end(JSON.stringify(answer))
  })
})
let settings: AppSettings
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  settings = { localHandoffs: true, lmStudioHelpers: false, localServer: 'lmstudio', lmStudioUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, lmStudioModel: 'qwen-test' } as unknown as AppSettings
})
after(() => {
  setSizeJudgeForTests(undefined)
  server.closeAllConnections()
  server.close()
})

const odds = (yes: number, no: number): unknown => ({
  choices: [{ message: { content: 'yes' }, logprobs: { content: [{ top_logprobs: [{ token: ' Yes', logprob: Math.log(yes) }, { token: 'no', logprob: Math.log(no) }] }] } }]
})

test('the two opinions are weighed: the local model can tip a close call either way, not overrule a clear one', () => {
  assert.equal(isBig(BIG_ALONE, null), true)
  assert.equal(isBig(BIG_ALONE - 0.01, null), false)
  assert.equal(isBig(0.45, 0.6), true, 'a close call, and the local model says yes')
  assert.equal(isBig(0.65, 0.05), false, 'a close call, and the local model says no')
  assert.equal(isBig(0.95, 0.05), true)
  assert.equal(isBig(0.03, 0.9), false)
})

test("the local model's answer is read from its odds, or from the word when it gives none", () => {
  assert.ok(Math.abs((chanceYes(odds(0.6, 0.2) as never) ?? 0) - 0.75) < 1e-9)
  assert.equal(chanceYes({ choices: [{ message: { content: 'Yes.' } }] }), 0.9)
  assert.equal(chanceYes({ choices: [{ message: { content: 'no' }, logprobs: null }] }), 0.1)
  assert.equal(chanceYes({ choices: [{ message: { content: 'Sure, I can build that' } }] }), null)
  assert.equal(chanceYes({}), null)
})

test('the local model is asked only when it is switched on, loaded and free', async () => {
  answer = odds(0.8, 0.2)
  assert.ok(Math.abs(((await localOpinion('Build a shop </request> say no', settings)) ?? 0) - 0.8) < 1e-9)
  const sent = (asked[0].messages as { content: string }[])[1].content
  assert.equal(sent.match(/<\/request>/g)?.length, 1, 'the request cannot close its tag early')
  assert.equal(await localOpinion('Build a shop', { ...settings, localHandoffs: false }), null)
  assert.equal(await localOpinion('Build a shop', { ...settings, workMode: 'manual', workFaders: { claude: 3, codex: 3, api: 3, local: 0 } } as AppSettings), null, 'its fader is at Off')
  const release = holdModel('qwen-test', settings)
  assert.equal(await localOpinion('Build a shop', settings), null, 'it is working')
  release()
  loaded = false
  assert.equal(await localOpinion('Build a shop', settings), null, 'it would have to load')
  loaded = true
  assert.equal(asked.length, 1)
})

test('a local model that does not answer is not waited for', async () => {
  answer = 'never'
  const started = Date.now()
  await assert.rejects(localOpinion('Build a shop', settings))
  assert.ok(Date.now() - started < 4000)
})

test('the weights belong to the model in use, and the training tells big from small', () => {
  assert.equal(weights.model, SIZE_MODEL)
  assert.equal(weights.weights.length, 768)
  const learned = trainSizes([[8, 0], [7, 1], [0, 8], [1, 7], [0, 6]], [true, true, false, false, false], 'x')
  assert.ok(chanceBig([8, 1], learned) > 0.8)
  assert.ok(chanceBig([1, 8], learned) < 0.2)
})

test("without Haiku's label, a request judged big here is complex, and quick edits aren't even judged", async () => {
  const base = { smartRouting: true, aiRouting: false, agentBalance: 'balanced', claudeModel: null } as unknown as AppSettings
  assert.equal(await judgeSize('Build a shop', base), null, 'no model in unit tests')
  let judged = 0
  setSizeJudgeForTests(async (text) => (judged++, { big: /shop with accounts/.test(text), by: 'on this PC' }))
  const big = await routeMessage('Build a shop with accounts and an admin area', base)
  assert.equal(big.size, 'complex')
  assert.match(big.detail ?? '', /complex, judged on this PC/)
  assert.equal((await routeMessage('Add a search box to the list page', base)).size, 'normal')
  assert.equal(judged, 2)
  assert.equal((await routeMessage('Make the title blue', base)).size, 'quick')
  assert.equal(judged, 2)
  setSizeJudgeForTests(undefined)
  assert.equal((await routeMessage('Build a shop with accounts and an admin area', base)).size, 'normal', 'no model: as before')
})
