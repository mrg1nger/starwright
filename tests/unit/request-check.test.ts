import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'fs'
import { createServer } from 'http'
import type { AddressInfo } from 'net'
import { join } from 'path'
import { requestCheckPrompt, worthChecking } from '@shared/requestCheck'
import type { VibeEvent } from '@shared/types'
import { forgetLmStudioStatus } from '../../src/main/cli/lmStudio'
import { takeSnapshot } from '../../src/main/git/snapshots'
import { runLocalAgent } from '../../src/main/local/localAgent'
import { beginTurn, handleSessionEvent } from '../../src/main/review/reviewFlow'
import { updateSettings } from '../../src/main/settings/store'
import { makeProject } from '../support/fixtures'

// Before a request counts as done, whoever led it goes back over it point by point.

test('only requests with something to miss are worth it', () => {
  for (const yes of [
    'Make the header blue and move the logo to the left',
    'Fix the crash when I open settings. It says undefined is not a function.',
    '- a dark theme\n- a bigger font for the title\n- remember the choice',
    'yes, make the three changes',
    'x'.repeat(201)
  ])
    assert.equal(worthChecking(yes), true, yes)
  for (const no of ['Change the potion price to 30 in shop.js', 'make the header blue', 'Make potions cost 30 gold.', 'ooh, fix that typo']) assert.equal(worthChecking(no), false, no)
})

test('the note carries the request, and keeps outward things from happening twice', () => {
  const note = requestCheckPrompt('Add A. Add B.', true)
  assert.match(note, /<request>\nAdd A\. Add B\.\n<\/request>/)
  assert.match(note, /don't repeat anything that already went out/)
  assert.match(note, /earlier in this conversation/)
  assert.doesNotMatch(requestCheckPrompt('Add A. Add B.', false), /earlier in this conversation/)
})

const ASK = 'Make potions cost 30 gold and add a shield that costs 80 gold'

/** Claude's side, with a stand-in session: ends Claude's turn and waits for what comes of it. */
async function claudeRun(id: string, options: { request?: string; asked?: string; skipReview?: boolean } = {}) {
  updateSettings({ codexReview: false, checkClaude: true })
  const dir = makeProject({ 'shop.js': 'module.exports = { potion: 25 }\n' })
  const events: VibeEvent[] = []
  const sent: string[] = []
  const session = { isDead: () => false, send: (t: string) => void sent.push(t) }
  beginTurn(id, { projectPath: dir, request: options.request ?? ASK, asked: options.asked, snapshot: await takeSnapshot(dir, 'before'), skipReview: !!options.skipReview })
  const send = (e: VibeEvent): void => handleSessionEvent(id, session as never, e, (x) => void events.push(x))
  const endTurn = async (): Promise<void> => {
    const had = sent.length
    send({ type: 'turn_complete' })
    for (let i = 0; i < 400 && sent.length === had && events.at(-1)?.type !== 'turn_complete'; i++) await new Promise((r) => setTimeout(r, 50))
  }
  const edit = (text: string): void => {
    send({ type: 'tool_call', toolUseId: 't', name: 'Edit', input: {}, friendlyLabel: 'Edit' })
    writeFileSync(join(dir, 'shop.js'), text)
  }
  return { events, sent, send, endTurn, edit, types: () => events.map((e) => e.type) }
}

test('Claude is asked once, before the automatic checks, and the request is held back meanwhile', async () => {
  const run = await claudeRun('rc-1')
  run.edit('module.exports = { potion: 30 }\n')
  await run.endTurn()
  assert.equal(run.sent.length, 1)
  assert.match(run.sent[0], /add a shield that costs 80 gold/)
  assert.deepEqual(run.types().filter((t) => t !== 'tool_call'), ['request_check'], 'no checks yet, not finished yet')
  run.edit('module.exports = { potion: 30, shield: 80 }\n')
  await run.endTurn()
  assert.equal(run.sent.length, 1, 'not asked twice')
  assert.deepEqual(run.types().filter((t) => t !== 'tool_call'), ['request_check', 'checks', 'checks', 'turn_complete'])
})

test('not asked: nothing changed, one small thing, a quick edit, stopped, or switched off', async () => {
  const unchanged = await claudeRun('rc-2')
  await unchanged.endTurn()
  assert.deepEqual([unchanged.sent, unchanged.types()], [[], ['turn_complete']])
  for (const [id, options] of [['rc-3', { request: 'Make potions cost 30 gold.' }], ['rc-4', { skipReview: true }]] as const) {
    const run = await claudeRun(id, options)
    run.edit('module.exports = { potion: 30 }\n')
    await run.endTurn()
    assert.equal(run.sent.length, 0, id)
    assert.equal(run.events.at(-1)?.type, 'turn_complete')
  }
  const stopped = await claudeRun('rc-5')
  stopped.edit('module.exports = { potion: 30 }\n')
  stopped.send({ type: 'stopped' })
  await stopped.endTurn()
  assert.equal(stopped.sent.length, 0)
  updateSettings({ checkRequest: false })
  const off = await claudeRun('rc-6')
  off.edit('module.exports = { potion: 30 }\n')
  await off.endTurn()
  updateSettings({ checkRequest: true })
  assert.equal(off.sent.length, 0)
})

test("building an approved plan is checked against the plan, not the 'Approved' message", async () => {
  const run = await claudeRun('rc-7', { request: 'Approved the plan. Go ahead and build it.', asked: 'Build this approved plan:\n1. (Claude) Potions at 30\n2. (Claude) A shield at 80' })
  run.edit('module.exports = { potion: 30 }\n')
  await run.endTurn()
  assert.match(run.sent[0], /2\. \(Claude\) A shield at 80/)
})

// ---- the local and API models leading ----

type Turn = { say?: string; calls?: [string, Record<string, unknown>][]; status?: number }
let script: Turn[] = []
let asked: { messages: { role: string; content: string }[] }[] = []
const server = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', () => {
    const json = (o: unknown, status = 200): void => void (res.writeHead(status, { 'Content-Type': 'application/json' }), res.end(JSON.stringify(o)))
    if (req.url === '/api/v0/models') return json({ data: [{ id: 'coder', type: 'llm', state: 'loaded', loaded_context_length: 32000 }] })
    if (req.url === '/api/v1/models') return json({ models: [{ type: 'llm', key: 'coder', loaded_instances: [{ id: 'coder', config: { context_length: 32000 } }] }] })
    asked.push(JSON.parse(raw))
    const turn = script.shift() ?? { say: 'Done.' }
    if (turn.status) return json({ error: { message: 'broken' } }, turn.status)
    const message = turn.calls
      ? { content: '', tool_calls: turn.calls.map(([name, args], i) => ({ id: `c${asked.length}-${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) }
      : { content: turn.say }
    json({ model: 'coder', choices: [{ message, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10 } })
  })
})
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  updateSettings({ lmStudioUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, lmStudioModel: null })
  forgetLmStudioStatus()
})
after(() => void server.close())

const write = (content: string): Turn => ({ calls: [['write_file', { path: 'shop.js', content }]] })
async function lead(turns: Turn[]) {
  script = turns
  asked = []
  const cwd = makeProject({ 'shop.js': 'module.exports = { potion: 25 }\n' })
  const result = await runLocalAgent({ task: ASK, cwd, lead: true, requestCheck: requestCheckPrompt(ASK, false) })
  return { result, shop: readFileSync(join(cwd, 'shop.js'), 'utf-8') }
}

test('another leader goes back over it too, and its report ends with the list', async () => {
  const { result, shop } = await lead([write('module.exports = { potion: 30 }\n'), { say: 'Potions cost 30.' }, write('module.exports = { potion: 30, shield: 80 }\n'), { say: '✅ potions\n🔧 shield added' }])
  assert.equal(result.ok, true, result.error)
  assert.match(shop, /shield: 80/)
  assert.equal(result.text, 'Potions cost 30.\n\n✅ potions\n🔧 shield added')
  assert.match(asked[2].messages.at(-1)!.content, /check the work against what the user asked for/)
})

test("what it adds is checked as well, and sent back if it breaks something", async () => {
  const { result } = await lead([write('module.exports = { potion: 30 }\n'), { say: 'First.' }, write('module.exports = { potion: 30, shield: \n'), { say: 'List.' }, write('module.exports = { potion: 30, shield: 80 }\n'), { say: 'Fixed.' }])
  assert.equal(result.ok, true, result.error)
  assert.equal(result.fixRounds, 1)
  assert.match(result.text, /^First\.\n\nList\.\n\nFixed\./)
})

test('finished work survives the look back going wrong; nothing changed means no look back', async () => {
  const broken = await lead([write('module.exports = { potion: 30 }\n'), { say: 'First.' }, { status: 400 }, { status: 400 }, { status: 400 }, { status: 400 }])
  assert.equal(broken.result.ok, true, broken.result.error)
  assert.match(broken.result.text, /^First\.\n\n\(It didn't finish checking this against your request/)
  const none = await lead([{ say: 'Nothing to do.' }])
  assert.equal(none.result.text, 'Nothing to do.')
  assert.equal(asked.length, 1)
})
