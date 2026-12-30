import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AppSettings, VibeEvent } from '@shared/types'
import { setApiKey } from '../../src/main/api/apiKey'
import { noteStatus } from '../../src/main/cli/signedIn'
import { claudeHelper, claudeToolDanger, type ClaudeRunArgs } from '../../src/main/delegation/claudeRun'
import { takeSnapshot } from '../../src/main/git/snapshots'
import { memoryDb } from '../../src/main/memory/paths'
import { eraseProjectFromMemory, recordPlanAnswer } from '../../src/main/memory/store'
import { runTakeover } from '../../src/main/orchestrator/takeover'
import { parseReview } from '../../src/main/review/codexReview'
import { beginTurn, handleSessionEvent, skipReview, takeReviewNote } from '../../src/main/review/reviewFlow'
import { pickReviewer, type Agent } from '../../src/main/review/reviewer'
import { secondOpinion } from '../../src/main/review/secondOpinion'
import { getSettings, updateSettings } from '../../src/main/settings/store'
import { clearClaudeLimit } from '../../src/main/usage/usage'
import { makeProject } from '../support/fixtures'

// Whoever leads, another agent looks over the result, and what's serious goes back to the leader.

const ASK = 'Make potions cost 30 gold and add a shield that costs 80 gold'
const GOOD = '{"summary": "Looks right.", "findings": []}'
const BAD = '{"summary": "The shield is missing.", "findings": [{"severity": "high", "file": "shop.js", "line": 1, "title": "No shield", "detail": "It was asked for."}, {"severity": "low", "file": "shop.js", "line": null, "title": "A nit", "detail": "Small."}]}'

type Reply = { calls?: [string, Record<string, unknown>][]; say?: string }
const plays: Record<string, Reply[]> = {}
const asked: { model: string; tools: string[]; text: string }[] = []
const service = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url?.endsWith('/models')) return res.end(JSON.stringify({ data: [] }))
    const body = JSON.parse(raw) as { model: string; messages: { content: string }[]; tools?: { function: { name: string } }[] }
    asked.push({ model: body.model, tools: (body.tools ?? []).map((t) => t.function.name), text: body.messages.map((m) => m.content).join('\n') })
    const play = plays[body.model]?.shift() ?? { say: 'Done.' }
    const message = play.calls
      ? { content: '', tool_calls: play.calls.map(([name, args], i) => ({ id: `c${asked.length}-${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) }
      : { content: play.say }
    res.end(JSON.stringify({ choices: [{ message, finish_reason: play.calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10, cost: 0.01 } }))
  })
})

// Never the real Claude: a stand-in reviewer.
const claudeAsked: ClaudeRunArgs[] = []
let claudeSays: (args: ClaudeRunArgs) => string | Promise<string> = () => GOOD
claudeHelper.run = async (args) => {
  claudeAsked.push(args)
  return { ok: true, report: await claudeSays(args), counts: { fresh: 5, cached: 0, output: 1, steps: 1 }, model: 'claude-test' }
}

const original = getSettings()
before(async () => {
  await new Promise<void>((r) => service.listen(0, '127.0.0.1', r))
  setApiKey('custom', 'sk-review')
})
after(() => {
  service.close()
  setApiKey('custom', null)
  updateSettings({ ...original, leader: 'claude' })
})
const teamAgent = (name: string): Record<string, unknown> => ({ id: name.toLowerCase(), name, on: true, via: 'api', provider: 'custom', model: `m/${name.toLowerCase()}`, server: 'lmstudio', kinds: [], hardest: 'hard', about: '' })
beforeEach(() => {
  for (const k of Object.keys(plays)) delete plays[k]
  asked.length = 0
  claudeAsked.length = 0
  claudeSays = () => GOOD
  noteStatus({ cli: 'codex', status: 'logged_out' }) // nothing here may run the real one
  noteStatus({ cli: 'claude', status: 'logged_in' })
  clearClaudeLimit()
  updateSettings({
    apiProvider: 'custom', apiUrl: `http://127.0.0.1:${(service.address() as AddressInfo).port}/v1`, apiModel: 'm/main', apiHandoffs: true, apiTaskLimit: 0, apiMonthlyLimit: 0,
    localHandoffs: false, reviewLocal: false, codexReview: true, checkRequest: false, checkClaude: false, workMode: 'auto', workFaders: { claude: 3, codex: 3, api: 3, local: 3 }, team: [], leader: 'api'
  } as Partial<AppSettings>)
})

const all = async (): Promise<boolean> => true
const only = (...routes: string[]) => async (a: Agent): Promise<boolean> => routes.includes(a.member?.name ?? a.route)
const picked = async (leader: Agent, available: (a: Agent) => Promise<boolean>): Promise<string> => {
  const r = await pickReviewer('so-pick', leader, available)
  return 'skipped' in r ? r.skipped : r.name
}

test('who reviews: another agent than the leader, Codex first, the local model only when allowed and last', async () => {
  assert.equal(await picked({ route: 'claude' }, all), 'Codex')
  assert.equal(await picked({ route: 'codex' }, all), 'Claude')
  assert.equal(await picked({ route: 'api' }, all), 'Codex')
  assert.equal(await picked({ route: 'claude' }, only('claude', 'api')), 'the API model')
  // One model never looks over its own work, whatever it's called.
  assert.equal(await picked({ route: 'api' }, only('api')), 'skipped: no other agent available')
  updateSettings({ team: [teamAgent('Boss'), { ...teamAgent('Twin'), model: 'm/main' }] } as unknown as Partial<AppSettings>)
  assert.equal(await picked({ route: 'api' }, only('Twin')), 'skipped: no other agent available')
  assert.equal(await picked({ route: 'api' }, only('api', 'Twin', 'Boss')), 'Boss')
  // The local model: off unless switched on, last in line, never about its own work.
  assert.equal(await picked({ route: 'claude' }, only('local')), 'skipped: no other agent available')
  updateSettings({ reviewLocal: true })
  assert.equal(await picked({ route: 'claude' }, only('local')), 'the local model')
  assert.equal(await picked({ route: 'claude' }, only('local', 'api')), 'the API model')
  assert.equal(await picked({ route: 'local' }, only('local')), 'skipped: no other agent available')
  // At Off in the equalizer: it doesn't work, reviews included.
  updateSettings({ workMode: 'manual', workFaders: { claude: 0, codex: 0, api: 3, local: 3 } })
  assert.equal(await picked({ route: 'local' }, all), 'the API model')
  updateSettings({ codexReview: false })
  assert.equal(await picked({ route: 'claude' }, all), 'skipped: reviews switched off')
})

test("an answer is read out of what's written around it, and nonsense isn't taken for a review", () => {
  const read = parseReview('Here is {my} review:\n```json\n' + BAD + '\n```')
  assert.deepEqual(read.findings.map((f) => [f.severity, f.title, f.line]), [['high', 'No shield', 1], ['low', 'A nit', null]])
  assert.equal(parseReview('{"summary":"x","findings":[{"severity":"critical","title":"T"},null,{"severity":"high"}]}').findings.length, 1)
  for (const bad of ['', 'All good!', '{"summary": "no list"}', '{"findings": [']) assert.throws(() => parseReview(bad), /expected format/)
})

test('Claude as a reviewer can only read the project', async () => {
  const run = { cwd: makeProject({ 'a.js': '' }), goNutz: true, images: [], readOnly: true }
  for (const [tool, input] of [['Bash', { command: 'ls' }], ['Edit', { file_path: 'a.js' }], ['Write', { file_path: 'a.js' }], ['WebFetch', { url: 'https://example.com' }]] as const)
    assert.ok(await claudeToolDanger(tool, input, run, 'C:/data'), tool)
  assert.equal(await claudeToolDanger('Read', { file_path: 'a.js' }, run, 'C:/data'), null)
})

async function lead(projectId: string, text = ASK, signal = new AbortController().signal) {
  const dir = makeProject({ 'shop.js': 'module.exports = { potion: 25 }\n' })
  const events: VibeEvent[] = []
  await runTakeover({ projectId, projectPath: dir, text, images: [], resetsAt: null, why: 'chosen', unsandboxed: false, emit: (e) => events.push(e), signal })
  const reviews = events.filter((e) => e.type === 'review_result')
  return { dir, events, reviews, note: takeReviewNote(projectId), shop: () => readFileSync(join(dir, 'shop.js'), 'utf-8') }
}
const writes = (text: string): Reply => ({ calls: [['write_file', { path: 'shop.js', content: text }]] })

test('the API model leads: Claude reviews, the leader fixes what is serious, and it is on record', async () => {
  plays['m/main'] = [writes('module.exports = { potion: 30 }\n'), { say: 'Potions cost 30.' }, writes('module.exports = { potion: 30, shield: 80 }\n'), { say: 'Added the shield.' }]
  claudeSays = () => BAD
  const { events, reviews, note, shop } = await lead('so-api')
  assert.equal(claudeAsked.length, 1, 'reviewed once: the fix is not reviewed again')
  assert.equal(claudeAsked[0].readOnly, true)
  assert.match(claudeAsked[0].prompt, /potion: 30/)
  assert.match(claudeAsked[0].prompt, /add a shield/)
  assert.deepEqual(reviews.map((r) => r.type === 'review_result' && [r.by, r.of, r.ok, r.fixing]), [['Claude', 'the API model', true, true]])
  const fix = asked.find((a) => /Claude reviewed the changes you just made/.test(a.text))
  assert.ok(fix && /No shield/.test(fix.text) && !/A nit/.test(fix.text), 'told only what is serious')
  assert.match(fix.text, /don't start it again/)
  assert.match(shop(), /shield: 80/)
  assert.equal(note, 'reviewed')
  const order = events.map((e) => e.type)
  assert.ok(order.indexOf('assistant_text') < order.indexOf('review_started'), 'its report shows first')
  assert.equal(order.filter((t) => t === 'turn_complete').length, 1)
  assert.equal(order.at(-1), 'turn_complete')
  const row = memoryDb().prepare("SELECT reviewer, built_by, high, low, findings FROM review_log WHERE project_id = 'so-api'").get() as Record<string, unknown>
  assert.deepEqual([row.reviewer, row.built_by, row.high, row.low], ['claude', '["api"]', 1, 1])
  assert.deepEqual((JSON.parse(String(row.findings)) as { title: string; file: string }[]).map((f) => [f.title, f.file]), [['No shield', 'shop.js'], ['A nit', 'shop.js']], 'with what it found')
  recordPlanAnswer(memoryDb(), 'so-api', 'Build a shop', 'plan')
  const left = (table: string): number => (memoryDb().prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE project_id = 'so-api'`).get() as { n: number }).n
  assert.deepEqual([left('review_log'), left('plan_answers')], [1, 1])
  eraseProjectFromMemory(memoryDb(), 'so-api')
  assert.deepEqual([left('review_log'), left('plan_answers')], [0, 0], "gone with the project's data")
})

test('nothing found, a small change, or nobody else there: no fix round', async () => {
  plays['m/main'] = [writes('module.exports = { potion: 30, shield: 80 }\n'), { say: 'Done.' }]
  let run = await lead('so-clean')
  assert.equal(run.reviews.length, 1)
  assert.equal(run.events.filter((e) => e.type === 'tool_call').length, 1)

  plays['m/main'] = [writes('module.exports = { potion: 30 }\n'), { say: 'Done.' }]
  run = await lead('so-small', 'Make potions cost 30 gold.')
  assert.equal(run.reviews.length, 0)
  assert.equal(run.note, 'skipped: small change')

  noteStatus({ cli: 'claude', status: 'logged_out' })
  plays['m/main'] = [writes('module.exports = { potion: 30, shield: 80 }\n'), { say: 'Done.' }]
  run = await lead('so-alone')
  assert.equal(run.events.filter((e) => e.type === 'review_started').length, 0)
  assert.equal(run.note, 'skipped: no other agent available')
})

test("a review that fails or is skipped leaves the work as it is, and the request still ends", async () => {
  plays['m/main'] = [writes('module.exports = { potion: 30 }\n'), { say: 'Done.' }]
  claudeSays = () => 'I would rather chat.'
  let run = await lead('so-odd')
  assert.ok(run.reviews.length === 1 && run.reviews[0].type === 'review_result' && !run.reviews[0].ok && /Claude couldn't review/.test(run.reviews[0].summary))
  assert.equal(run.note, 'review failed')
  assert.equal(run.events.at(-1)?.type, 'turn_complete')

  plays['m/main'] = [writes('module.exports = { potion: 30 }\n'), { say: 'Done.' }]
  claudeSays = () => {
    setTimeout(() => assert.equal(skipReview('so-skip'), true), 20)
    return new Promise(() => undefined)
  }
  run = await lead('so-skip')
  assert.equal(run.note, 'skipped by the user')
  assert.match(run.shop(), /potion: 30/)
  assert.equal(skipReview('so-skip'), false, 'nothing left to skip')
})

test('Stop while the leader fixes the findings stops it, without failing the request', async () => {
  const stop = new AbortController()
  const dir = makeProject({ 'shop.js': 'module.exports = { potion: 25 }\n' })
  const from = await takeSnapshot(dir, 'before')
  writeFileSync(join(dir, 'shop.js'), 'module.exports = { potion: 30 }\n')
  const events: VibeEvent[] = []
  const changed = await secondOpinion({
    projectId: 'so-stop', projectPath: dir, request: ASK, leader: { route: 'codex' }, before: from, startedAt: new Date().toISOString(), signal: stop.signal, emit: (e) => events.push(e),
    pick: async () => ({ route: 'claude', name: 'Claude' }), review: async () => parseReview(BAD),
    fix: async (prompt) => { assert.match(prompt, /No shield/); stop.abort(); return false }
  })
  assert.deepEqual(changed?.map((c) => c.path), ['shop.js'])
  assert.deepEqual(events.map((e) => e.type), ['review_started', 'review_result'])
  assert.equal(takeReviewNote('so-stop'), 'reviewed')
})

test("Claude leads and Codex isn't there: the API model reviews, and Claude is asked to fix", async () => {
  updateSettings({ leader: 'claude' })
  const dir = makeProject({ 'shop.js': 'module.exports = { potion: 25 }\n' })
  const events: VibeEvent[] = []
  const sent: string[] = []
  const session = { isDead: () => false, send: (t: string) => void sent.push(t) }
  beginTurn('so-claude', { projectPath: dir, request: ASK, snapshot: await takeSnapshot(dir, 'before'), skipReview: false })
  const send = (e: VibeEvent): void => handleSessionEvent('so-claude', session as never, e, (x) => void events.push(x))
  send({ type: 'tool_call', toolUseId: 't', name: 'Edit', input: {}, friendlyLabel: 'Edit' })
  writeFileSync(join(dir, 'shop.js'), 'module.exports = { potion: 30 }\n')
  plays['m/main'] = [{ say: BAD }]
  send({ type: 'turn_complete' })
  for (let i = 0; i < 300 && !sent.length; i++) await new Promise((r) => setTimeout(r, 50))
  assert.match(sent[0] ?? '', /The API model reviewed the changes you just made[\s\S]*No shield/)
  assert.ok(!asked[0].tools.some((t) => /write|edit|run/.test(t)), `only looks: ${asked[0].tools}`)
  assert.ok(events.some((e) => e.type === 'review_started' && e.by === 'the API model' && e.of === 'Claude'))
  assert.equal(takeReviewNote('so-claude'), 'reviewed')
})
