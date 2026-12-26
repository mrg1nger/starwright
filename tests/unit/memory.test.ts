import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'path'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { grounded } from '../../src/main/memory/scribe'
import {
  codeSummariesFor,
  eraseProjectFromMemory,
  getPlan,
  keyFactsBlock,
  listFacts,
  movePlanFacts,
  openMemory,
  recentPlans,
  rememberFact,
  rememberPlan,
  saveCodeSummaries
} from '../../src/main/memory/store'
import { conventionsFor } from '../../src/main/memory/meaning'
import { addTalkMessage, historyText } from '../../src/main/chat/talkStore'
import {
  activeExtensions,
  addExtension,
  listExtensions,
  removeExtension,
  setExtensionEnv
} from '../../src/main/extensions/store'

const db = openMemory(join(mkdtempSync(join(tmpdir(), 'vibeapp-unit-')), 'memory.db'))

test('facts may only state numbers the exchange actually contained', () => {
  const evidence = 'The server runs on port 3000 behind nginx.'
  assert.equal(grounded('The server runs on port 3000.', evidence), 'The server runs on port 3000.')
  assert.equal(grounded('The dev server uses port 5173.', evidence), null)
  assert.equal(grounded('The app uses nginx (on port 8080).', evidence), 'The app uses nginx.')
})

test('plan facts saved with their s taken out are forgotten; real ones stay', async () => {
  const { forgetDamagedPlanFacts } = await import('../../src/main/memory/store')
  const damaged = rememberFact(db, 'p-plan', 'Plan the user approved: # Overview of fab ticky / FNote Thi reque t wa ju t to look over the project — no change needed.', 'user', { category: 'decision' })
  const fine = rememberFact(db, 'p-plan', 'Plan the user approved: # Add a sell price. Shields sell for half; tests check every item in the shop.', 'user', { category: 'decision' })
  assert.equal(forgetDamagedPlanFacts(db), 1)
  const left = listFacts(db, 'p-plan').map((f) => f.id)
  assert.ok(!left.includes(damaged.fact.id), 'damaged one forgotten')
  assert.ok(left.includes(fine.fact.id), 'good one kept')
})

test('an approved plan is kept whole, with a one-line fact that names it', () => {
  const text = 'Add a sell price to the shop.\n\n## Steps\n1. (Claude) Add sellPrice(item) to shop.js\n2. (Codex) Write tests in shop.test.js\n\n## Risks\nNone.'
  const plan = rememberPlan(db, 'p-plans', text)
  assert.equal(getPlan(db, 'p-plans', plan.id)?.text, text)
  assert.equal(getPlan(db, 'another-project', plan.id), null, 'only its own project can read it')
  const facts = listFacts(db, 'p-plans')
  assert.equal(facts.length, 1)
  assert.equal(facts[0].text, `Approved ${plan.approvedAt.slice(0, 10)}: Add a sell price to the shop (plan #${plan.id}, full text in the plans memory tool).`)
  assert.equal(facts[0].category, 'decision')
  // A second plan with the same name is its own plan and its own fact.
  const again = rememberPlan(db, 'p-plans', text)
  assert.deepEqual(recentPlans(db, 'p-plans').map((p) => p.id), [plan.id, again.id])
  assert.equal(listFacts(db, 'p-plans').length, 2)
  eraseProjectFromMemory(db, 'p-plans')
  assert.equal(recentPlans(db, 'p-plans').length, 0)
})

test('plan facts from before 0.5.5 become plan records, their steps one per line again', () => {
  const old = rememberFact(db, 'p-old-plans', 'Plan the user approved: 1. (claude) Add sellPrice(item) to shop.js 2. (codex) Write tests in shop.test.js 3. (codex) Run the tests', 'user', { category: 'decision' })
  rememberFact(db, 'p-old-plans', 'The shop sells shields and swords.', 'user', { category: 'about' })
  assert.ok(movePlanFacts(db) >= 1)
  const [plan, ...others] = recentPlans(db, 'p-old-plans')
  assert.equal(others.length, 0, 'only the plan fact became a plan')
  assert.equal(plan.text, '1. (claude) Add sellPrice(item) to shop.js\n2. (codex) Write tests in shop.test.js\n3. (codex) Run the tests')
  assert.equal(plan.approvedAt, old.fact.createdAt, 'keeps when it was approved')
  const fact = listFacts(db, 'p-old-plans').find((f) => f.id === old.fact.id)!
  assert.equal(fact.text, `Approved ${plan.approvedAt.slice(0, 10)}: Add sellPrice(item) to shop.js (plan #${plan.id}, full text in the plans memory tool).`)
  assert.equal(movePlanFacts(db), 0, 'nothing left to move')
})

test('a near-duplicate fact updates the old one instead of adding a second', () => {
  rememberFact(db, 'p1', 'The game uses a canvas renderer for the map.', 'user', { category: 'about' })
  const result = rememberFact(db, 'p1', 'The game uses a canvas renderer for the map view.', 'user', { category: 'about' })
  assert.ok(result.mergedInto, 'merged')
  assert.equal(listFacts(db, 'p1').length, 1)
})

test('review conventions surface related rules but not unrelated ones', async () => {
  rememberFact(db, 'p2', 'Never call the orders API from the cart code; go through the checkout service.', 'user', { category: 'gotcha' })
  rememberFact(db, 'p2', 'The project uses a blue and white colour scheme.', 'user', { category: 'about' })
  const related = await conventionsFor(db, 'p2', 'add a discount code to the cart src/cart.js')
  assert.equal(related.length, 1)
  assert.match(related[0].text, /orders API/)
  assert.equal((await conventionsFor(db, 'p2', 'rename the logo file')).length, 0)
})

test('key facts and code map lookups', () => {
  rememberFact(db, 'p3', 'Never touch public/battle.js.', 'user', { category: 'preference', key: true })
  assert.match(keyFactsBlock(db, 'p3'), /battle\.js/)
  saveCodeSummaries(db, 'p3', [{ path: 'src/a.js', summary: 'Player movement', hash: 'x' }])
  assert.deepEqual([...codeSummariesFor(db, 'p3', ['src/a.js', 'missing.js'])], [['src/a.js', 'Player movement']])
})

test('the Chat tab replays the latest messages within its budget, labelled by agent', () => {
  const id = 'aaaaaaaa-1111-2222-3333-444444444444'
  addTalkMessage(id, { role: 'user', text: 'My favourite number is 7.' })
  addTalkMessage(id, { role: 'assistant', text: 'OK', agent: 'claude' })
  const c = addTalkMessage(id, { role: 'user', text: 'What is it?' })
  const history = historyText(c)
  assert.match(history, /Reply from Claude: OK/)
  assert.ok(history.endsWith('User: What is it?'))
  assert.ok(historyText(c, undefined, 30).includes('What is it?'), 'always keeps the newest message')
  // From the answering agent's side: its own replies are "you", the others' are not.
  assert.match(historyText(c, 'claude'), /Reply from Claude \(you\): OK/)
  assert.match(historyText(c, 'api'), /Reply from Claude \(another agent, not you\): OK/)
})

test("each Chat-tab agent is told who it is and that the chat is shared (API model once said it was Claude)", async () => {
  const { talkIdentity, talkPrompt } = await import('../../src/main/chat/talk')
  const cline = talkIdentity('api', 'cline-pass/deepseek-v4-pro')
  assert.match(cline, /You are the API model[^.]*cline-pass\/deepseek-v4-pro/)
  assert.match(cline, /not Claude or Codex/)
  assert.match(cline, /shared between four different AI agents/)
  assert.match(talkIdentity('local', 'recursivesi/flint'), /You are the local model: recursivesi\/flint/)
  assert.match(talkIdentity('claude', null), /^You are Claude, made by Anthropic\./)
  assert.match(talkIdentity('codex', 'gpt-5.5'), /You are Codex[^.]*gpt-5\.5/)
  const id = 'aaaaaaaa-1111-2222-3333-555555555555'
  addTalkMessage(id, { role: 'assistant', text: "I'm Claude (Sonnet 5).", agent: 'claude' })
  const c = addTalkMessage(id, { role: 'user', text: 'what model are you?' })
  const prompt = talkPrompt(c, 'api')
  assert.match(prompt, /Reply from Claude \(another agent, not you\): I'm Claude/)
  assert.match(prompt, /Reply to the last User message, as the API model\.$/)
})

test('an extension that needs keys stays off until they are supplied', () => {
  const ext = addExtension({ name: 'Weather', command: 'npx', args: ['-y', 'weather-mcp'], env: {}, needsKeys: ['WEATHER_KEY'], enabled: false })
  assert.equal(ext.enabled, false)
  assert.deepEqual(ext.needsKeys, ['WEATHER_KEY'])
  setExtensionEnv(ext.id, { WEATHER_KEY: 'abc' })
  const after = listExtensions().find((e) => e.id === ext.id)!
  assert.equal(after.enabled, true)
  assert.deepEqual(after.needsKeys, [])
  const active = activeExtensions().find((e) => e.server === `ext_${ext.id}`)!
  assert.equal(active.env.WEATHER_KEY, 'abc')
  if (process.platform === 'win32') assert.deepEqual(active.command, 'cmd', 'npx is started through cmd on Windows')
  removeExtension(ext.id)
  assert.equal(listExtensions().some((e) => e.id === ext.id), false)
})
