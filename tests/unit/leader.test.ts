import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { app } from 'electron'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import type { VibeEvent } from '@shared/types'
import type { TeamAgent } from '@shared/team'
import { claudeAtZero, fadersOf, localOnly, projectWorkOf, withProjectWork } from '@shared/balance'
import { chosenLeader, claudeOffAsBefore, leaderChoices, leaderIdOf, withLeader } from '@shared/leader'
import { claudeHelper, claudeToolDanger, type ClaudeRunArgs, type ClaudeRunResult } from '../../src/main/delegation/claudeRun'
import { startHandOffServer } from '../../src/main/delegation/handOffServer'
import { setApiKey } from '../../src/main/api/apiKey'
import { noteStatus } from '../../src/main/cli/signedIn'
import { MAX_HAND_OFFS, leadingNote, namedInTask, whoDidWhat, whoIsItFor } from '../../src/main/delegation/leading'
import { subtaskArgs } from '../../src/main/local/localAgent'
import { memoryDb } from '../../src/main/memory/paths'
import { chooseLeader } from '../../src/main/orchestrator/leader'
import { runTakeover } from '../../src/main/orchestrator/takeover'
import { workSettingsFor } from '../../src/main/projects/work'
import { getSettings, updateSettings } from '../../src/main/settings/store'
import { claudeAwayReason, claudeOff, claudeStandsDown, clearClaudeLimit } from '../../src/main/usage/usage'
import { makeProject } from '../support/fixtures'

// The user picks who leads: that agent takes the request and splits it between the others, Claude too unless its fader is at Off.

const agent = (name: string, extra: Partial<TeamAgent> = {}): TeamAgent => ({
  id: name.toLowerCase(), name, on: true, via: 'api', provider: 'custom', model: `m/${name.toLowerCase()}`, url: null, server: 'lmstudio',
  context: null, prices: null, taskLimit: null, kinds: [], hardest: 'hard', about: '', ...extra
})

type Reply = { status?: number; calls?: [string, Record<string, unknown>][]; say?: string }
const plays: Record<string, Reply[]> = {}
const asked: { model: string; tools: string[]; text: string }[] = []
let cost = 0.01
const service = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url?.endsWith('/models')) return res.end(JSON.stringify({ data: [] }))
    const body = JSON.parse(raw) as { model: string; messages: { content: string }[]; tools?: { function: { name: string } }[] }
    asked.push({ model: body.model, tools: (body.tools ?? []).map((t) => t.function.name), text: body.messages.map((m) => m.content).join('\n') })
    const play = plays[body.model]?.shift() ?? { say: 'Nothing to do.' }
    if (play.status) {
      res.statusCode = play.status
      return res.end(JSON.stringify({ error: { message: 'no' } }))
    }
    const message = play.calls
      ? { content: '', tool_calls: play.calls.map(([name, args], i) => ({ id: `c${asked.length}-${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) }
      : { content: play.say }
    res.end(JSON.stringify({ choices: [{ message, finish_reason: play.calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10, cost } }))
  })
})

// Never the real Claude (it would use the user's plan): a stand-in that writes what the test says.
const claudeAsked: ClaudeRunArgs[] = []
let claudePlay: (args: ClaudeRunArgs) => ClaudeRunResult = () => ({ ok: true, report: 'Claude did it.', counts: { fresh: 5, cached: 0, output: 1, steps: 1 }, model: 'claude-test' })
claudeHelper.run = async (args) => {
  claudeAsked.push(args)
  return claudePlay(args)
}
const claudeWrites = (file: string, text: string): typeof claudePlay => (args) => {
  writeFileSync(join(args.cwd, file), text)
  return { ok: true, report: `Wrote ${file}.`, counts: { fresh: 5, cached: 0, output: 1, steps: 1 }, model: 'claude-test' }
}

const original = getSettings()
before(async () => {
  await new Promise<void>((r) => service.listen(0, '127.0.0.1', r))
  setApiKey('custom', 'sk-lead')
})
after(() => {
  service.close()
  setApiKey('custom', null)
  updateSettings({ ...original, leader: 'claude' })
  noteStatus({ cli: 'codex', status: 'logged_in' })
  noteStatus({ cli: 'claude', status: 'logged_in' })
})
beforeEach(() => {
  for (const k of Object.keys(plays)) delete plays[k]
  asked.length = 0
  cost = 0.01
  // Codex stays out of it: nothing here may run the real one.
  noteStatus({ cli: 'codex', status: 'logged_out' })
  // Claude out of the way too, unless a test brings it in.
  noteStatus({ cli: 'claude', status: 'logged_out' })
  clearClaudeLimit()
  claudeAsked.length = 0
  updateSettings({
    apiProvider: 'custom', apiUrl: `http://127.0.0.1:${(service.address() as AddressInfo).port}/v1`, apiModel: 'm/main', apiHandoffs: true, apiTaskLimit: 0, apiMonthlyLimit: 0,
    localHandoffs: false, workMode: 'auto', workFaders: { claude: 3, codex: 3, api: 3, local: 3 },
    team: [agent('Boss'), agent('Worker')], leader: 'api:boss'
  })
})

async function lead(text: string, projectId = 'lead-test', dir = makeProject({ 'notes.txt': 'start\n' })): Promise<{ events: VibeEvent[]; dir: string; said: string[] }> {
  const events: VibeEvent[] = []
  await runTakeover({ projectId, projectPath: dir, text, images: [], resetsAt: null, why: 'chosen', unsandboxed: false, emit: (e) => events.push(e), signal: new AbortController().signal })
  return { events, dir, said: events.filter((e) => e.type === 'assistant_text').map((e) => (e as { text: string }).text) }
}
const piece = (prompt: string, extra: Record<string, unknown> = {}): [string, Record<string, unknown>] => ['run_subtask', { prompt, kind: 'feature', difficulty: 'moderate', ...extra }]

test('the choice: who can be picked, and what counts as one', () => {
  assert.equal(leaderIdOf('api:boss'), 'api:boss')
  for (const bad of [undefined, null, '', 'claude:x', 'codex:x', 'api:', 'gpt', 3]) assert.equal(leaderIdOf(bad), null, String(bad))
  const s = getSettings()
  assert.deepEqual(leaderChoices(s).map((c) => c.id), ['claude', 'codex', 'api', 'local', 'api:boss', 'api:worker'])
  assert.equal(chosenLeader(s)?.name, 'Boss')
  assert.equal(chosenLeader({ ...s, leader: 'claude' }), null)
  assert.equal(chosenLeader({ ...s, leader: undefined }), null, 'never picked: Claude')
  assert.equal(chosenLeader({ ...s, team: [agent('Boss', { on: false })] }), null, 'switched off')
  assert.equal(chosenLeader({ ...s, team: [] }), null, 'removed')
  assert.equal(chosenLeader({ ...s, workMode: 'manual', workFaders: { claude: 3, codex: 3, api: 0, local: 3 } }), null, 'its fader at Off')
})

test("another leader takes the requests, and Claude's fader stays as it was; Local only is never led by a paid model", () => {
  noteStatus({ cli: 'claude', status: 'logged_in' })
  assert.equal(claudeStandsDown('lead-test'), true, 'Boss takes the requests')
  assert.equal(claudeOff('lead-test'), false, 'but Claude may be used')
  assert.deepEqual(fadersOf(workSettingsFor()), { claude: 3, codex: 3, api: 3, local: 3 })
  updateSettings({ workMode: 'manual', workFaders: { claude: 0, codex: 3, api: 3, local: 3 } })
  assert.equal(claudeOff('lead-test'), true, 'its fader at Off')
  updateSettings({ workMode: 'auto' })
  assert.equal(claudeAwayReason(), 'Boss is set to lead')
  // On Auto, faders left from an earlier Manual don't count.
  assert.equal(fadersOf(withLeader({ ...getSettings(), workFaders: { claude: 4, codex: 0, api: 0, local: 0 } })).api, 3)
  const only = { ...getSettings(), workMode: 'manual' as const, workFaders: { claude: 0, codex: 0, api: 0, local: 4 } }
  assert.equal(chosenLeader(only), null)
  assert.equal(localOnly(withLeader(only)), true)
  updateSettings({ leader: 'claude' })
  assert.equal(claudeStandsDown('lead-test'), false)
})

test("a project's own leader, and older project settings without one", () => {
  const own = projectWorkOf({ mode: 'auto', faders: { claude: 3, codex: 3, api: 3, local: 3 }, leader: 'claude' })!
  assert.equal(chosenLeader(withProjectWork(getSettings(), own)), null, 'Claude in this project')
  const old = projectWorkOf({ mode: 'auto', faders: { claude: 3, codex: 3, api: 3, local: 3 } })!
  assert.equal('leader' in old, false)
  assert.equal(chosenLeader(withProjectWork(getSettings(), old))?.name, 'Boss', 'follows the global choice')
  assert.equal('leader' in projectWorkOf({ mode: 'auto', faders: {}, leader: 'nonsense' })!, false)
})

test('who leads: the pick first, then the others by their faders, saying who it stands in for', async () => {
  const chosen = await chooseLeader(undefined, async () => true)
  assert.ok('leader' in chosen && chosen.member?.name === 'Boss' && !chosen.insteadOf)
  const instead = await chooseLeader(undefined, async (r, member) => r === 'api' && !member)
  assert.deepEqual(instead, { leader: 'api', insteadOf: 'Boss' })
  const nobody = await chooseLeader(undefined, async () => false)
  assert.match((nobody as { problem: string }).problem, /^Boss is set to lead but can't right now, and .*Pick who leads/)
})

test('it splits the request: the piece goes to another agent, on its own card, and is in the project', async () => {
  plays['m/boss'] = [{ calls: [piece('Create shop.js exporting potion = 25.', { member: 'Worker' })] }, { say: 'Worker made shop.js. All done.' }]
  plays['m/worker'] = [{ calls: [['write_file', { path: 'shop.js', content: 'module.exports = { potion: 25 }\n' }]] }, { say: 'Created shop.js.' }]
  const { events, dir, said } = await lead('Build the shop.', 'lead-split')
  assert.equal(readFileSync(join(dir, 'shop.js'), 'utf8'), 'module.exports = { potion: 25 }\n')
  // Who did what comes from the records, after the leader's own words.
  assert.deepEqual(said, ["Worker made shop.js. All done.\n\n**Who did what** (from Starwright's records)\n- Worker, feature: shop.js\n- Boss: led the request, and the rest"])
  const started = events.find((e) => e.type === 'takeover_started') as { by: string; name?: string; why: string }
  assert.deepEqual([started.by, started.name, started.why], ['api', 'Boss', 'chosen'])
  // Its own card inside the leader's, closed before the leader's.
  const cards = events.filter((e) => e.type === 'tool_call' || e.type === 'tool_result') as { type: string; toolUseId: string; name?: string; ok?: boolean }[]
  assert.deepEqual(cards.map((c) => c.type), ['tool_call', 'tool_call', 'tool_result', 'tool_result'])
  assert.equal(cards[1].name, 'mcp__vibe_tools__run_subtask')
  assert.equal(cards[1].toolUseId, cards[2].toolUseId)
  assert.ok(cards.every((c) => c.ok !== false))
  // The leader heard what changed; the worker heard who it works for and can't pass the work on.
  const boss = asked.filter((a) => a.model === 'm/boss')
  assert.ok(boss[0].tools.includes('run_subtask'))
  assert.match(boss[0].text, /you lead this request/)
  assert.doesNotMatch(boss[0].text, /Boss \(any kind/, "it isn't on its own list of helpers")
  assert.match(boss[1].text, /files changed: shop\.js/)
  const worker = asked.find((a) => a.model === 'm/worker')!
  assert.ok(!worker.tools.includes('run_subtask'), 'no passing it on')
  assert.match(worker.text, /working for Boss/)
  assert.match(worker.text, /Task from Boss:/)
  const rows = memoryDb().prepare("SELECT member, status FROM handoffs WHERE project_id = 'lead-split' ORDER BY id").all() as { member: string; status: string }[]
  assert.deepEqual(rows.map((r) => `${r.member} ${r.status}`), ['Boss done', 'Worker done'])
  assert.equal(events.filter((e) => e.type === 'turn_complete').length, 1)
})

test('it never gets its own pieces back', async () => {
  updateSettings({ team: [agent('Boss')], apiModel: 'm/boss' })
  plays['m/boss'] = [{ say: 'Did it myself.' }]
  await lead('Build it.', 'lead-alone')
  assert.ok(!asked[0].tools.includes('run_subtask'), 'nobody else there: the tool is not offered')
  updateSettings({ team: [agent('Boss'), agent('Worker')], apiModel: 'm/main' })
  asked.length = 0
  plays['m/boss'] = [{ calls: [piece('Write something useful.', { member: 'Boss' })] }, { say: 'Done.' }]
  await lead('Build it.', 'lead-self')
  assert.match(asked.at(-1)!.text, /skipping Boss \(it is the one leading this request/)
  assert.ok(['m/main', 'm/worker'].includes(asked[1].model), asked[1].model)
})

test('one spending limit covers the leader and everyone it hands work to', async () => {
  cost = 0.04
  updateSettings({ apiProvider: 'custom', team: [agent('Boss', { taskLimit: 0.1, prices: { input: 400, output: 0 } }), agent('Worker', { prices: { input: 400, output: 0 } })] })
  // $0.04 a step: the leader's first, the worker's two, and the request is over $0.10.
  plays['m/boss'] = [{ calls: [piece('Create a.txt with the word one in it.', { member: 'Worker' })] }, { say: 'All done.' }]
  plays['m/worker'] = Array.from({ length: 6 }, (_, i): Reply => ({ calls: [['write_file', { path: `a${i}.txt`, content: 'one\n' }]] }))
  const { said } = await lead('Build it.', 'lead-spend')
  assert.match(said.join('\n'), /spending limit for one task .*hand-offs included/)
  assert.ok(asked.length <= 4, `stopped soon after the limit: ${asked.length} steps`)
})

test('a leader that keeps handing work out is stopped', async () => {
  updateSettings({ team: [agent('Boss'), agent('Worker', { hardest: 'hard' })] })
  plays['m/boss'] = [...Array.from({ length: MAX_HAND_OFFS + 1 }, (_, i): Reply => ({ calls: [piece(`Look at part number ${i} of it.`, { member: 'Worker' })] })), { say: 'Enough.' }]
  plays['m/worker'] = Array.from({ length: 20 }, (): Reply => ({ say: 'Looked at it.' }))
  const { said } = await lead('Go on for ever.', 'lead-loop')
  assert.match(said[0], /^Enough\./)
  assert.equal(asked.filter((a) => a.model === 'm/worker').length, MAX_HAND_OFFS)
  assert.match(asked.at(-1)!.text, /the most there can be/)
})

test("work handed out is checked before the leader's report counts", async () => {
  // Nobody but Worker to take it, so its broken change stays for the leader.
  updateSettings({ apiModel: null })
  const dir = makeProject({ 'package.json': JSON.stringify({ scripts: { test: 'node check.js' } }), 'check.js': "process.exit(require('fs').existsSync('bad.js') ? 1 : 0)\n" })
  plays['m/boss'] = [
    { calls: [piece('Create bad.js with a comment in it.', { member: 'Worker' })] },
    { say: 'All fine.' },
    { calls: [['run_command', { command: 'rm bad.js' }]] },
    { say: 'Fixed: removed bad.js.' }
  ]
  plays['m/worker'] = [{ calls: [['write_file', { path: 'bad.js', content: '// x\n' }]] }, ...Array.from({ length: 5 }, (): Reply => ({ say: 'Created bad.js.' }))]
  const { said } = await lead('Build it.', 'lead-checks', dir)
  assert.match(said.join('\n'), /Fixed: removed bad\.js/)
  assert.ok(asked.some((a) => a.model === 'm/boss' && /the checks on your changes failed/.test(a.text)), 'sent back to the leader')
})

test("the model's arguments are made usable, and the note lists who is there", () => {
  assert.match(String(subtaskArgs({})), /Give the piece of work/)
  assert.deepEqual(subtaskArgs({ prompt: 'Write the tests.', kind: 'stuff', difficulty: 'max', agent: 'gpt', files: ['a.js', 3] }), { prompt: 'Write the tests.', kind: 'other', difficulty: 'moderate', files: ['a.js'] })
  assert.equal(leadingNote({ codex: false, api: false, local: false, team: [] }), null)
  assert.match(leadingNote({ codex: true, api: false, local: true, team: [agent('Worker', { kinds: ['tests'], hardest: 'simple' })] })!, /Codex \(strong; harder work\), the local model \(free; simple work only\), Worker \(tests · simple work only\)/)
})

test('an agent the user named gets the piece even when the leader only writes the name in the task', async () => {
  const team = [agent('Boss'), agent('Quick fixes'), agent('Worker')]
  const user = 'Have quick fixes write the tests.'
  assert.equal(namedInTask('(Assigned to Quick fixes.) Write the tests.', user, team, 'Boss'), 'Quick fixes')
  assert.equal(namedInTask('Write the tests.', user, team, 'Boss'), null, 'not said in the task')
  assert.equal(namedInTask('Ask Worker to write the tests.', user, team, 'Boss'), null, "the leader's idea, not the user's")
  assert.equal(namedInTask('Quick fixes or Worker: write it.', 'Quick fixes and Worker do it.', team, 'Boss'), null, 'two of them: Starwright picks')
  assert.equal(namedInTask('For Boss: write the tests.', 'Boss should do it.', team, 'Boss'), null, 'never itself')
  assert.equal(namedInTask('Fix the Workers list.', 'Fix the Workers list.', team, 'Boss'), null, 'whole words only')

  // Main and Worker could both take it; Worker is only named in the words.
  plays['m/boss'] = [{ calls: [piece('(For Worker, as the user asked.) Create b.txt with the word two.')] }, { say: 'I wrote it.' }]
  for (const m of ['m/main', 'm/worker']) plays[m] = [{ calls: [['write_file', { path: 'b.txt', content: `${m}\n` }]] }, { say: 'Done.' }]
  const { dir, said } = await lead('Have Worker create b.txt.', 'lead-named')
  assert.equal(readFileSync(join(dir, 'b.txt'), 'utf8'), 'm/worker\n')
  assert.match(said[0], /- Worker, feature: b\.txt/)
})

test('a piece without a name, when the user named someone: the leader is asked before anything starts', async () => {
  const team = [agent('Boss'), agent('Quick fixes'), agent('Off', { on: false })]
  const boss = { name: 'Boss', route: 'api', member: team[0] }
  const ask = (request: string, lead: { name: string; route: string; member?: unknown } = boss): string | null => whoIsItFor(request, team, lead)({})
  assert.match(ask('The tests are made by Codex.')!, /names Codex \(agent: "codex"\)\. If/)
  assert.match(ask('Have quick fixes, claude and the local model do one each.')!, /Claude \(agent: "claude"\), the local model \(agent: "local"\), Quick fixes \(member: "Quick fixes"\)/)
  for (const none of ['Build a shop.', 'Create src/codex.js and claude.md.', 'Fix codex-config and src/claude/x.', 'Boss should do it.', 'Off does it.']) assert.equal(ask(none), null, none)
  assert.equal(ask('Codex does it.', { name: 'Codex', route: 'codex' }), null, 'never itself')
  assert.ok(ask('The API model does it.'), "a team agent isn't the API model from Settings")

  const next = whoIsItFor('Codex writes a.js.', team, boss)
  assert.equal(next({ agent: 'codex' }), null, 'said: nothing to ask')
  for (let i = 0; i < 2; i++) {
    assert.ok(next({}))
    assert.equal(next({}), null, 'sent again as it is: goes ahead')
  }
  assert.equal(next({}), null, 'not asked for ever')

  // Main would get it; asked, Boss says Worker, and only that hand-off is made.
  plays['m/boss'] = [{ calls: [piece('Create b.txt with the word two.')] }, { calls: [piece('Create b.txt with the word two.', { member: 'Worker' })] }, { say: 'Done.' }]
  for (const m of ['m/main', 'm/worker']) plays[m] = [{ calls: [['write_file', { path: 'b.txt', content: `${m}\n` }]] }, { say: 'Done.' }]
  const { dir, events, said } = await lead('Have Worker create b.txt.', 'lead-asked')
  assert.equal(readFileSync(join(dir, 'b.txt'), 'utf8'), 'm/worker\n')
  assert.equal(events.filter((e) => e.type === 'tool_call' && e.toolUseId.startsWith('lead-')).length, 1)
  assert.match(said[0], /- Worker, feature: b\.txt/)
})

test('who did what: failures and long lists said plainly, nothing when nothing was handed out', () => {
  assert.equal(whoDidWhat('Boss', []), '')
  const text = whoDidWhat('the API model', [
    { by: 'the local model', kind: 'docs', files: ['1', '2', '3', '4', '5', '6', '7', '8'], ok: true },
    { by: 'Codex', kind: 'tests', files: [], ok: false },
    { by: 'Worker', kind: 'other work', files: [], ok: true }
  ])
  assert.match(text, /- The local model, docs: 1, 2, 3, 4, 5, 6 and 2 more\n- Codex, tests \(couldn't finish\)\n- Worker, other work \(no files changed\)\n- The API model: led/)
})

test('the remote connection says who is really leading, and why', () => {
  const source = readFileSync(join(process.cwd(), 'src/main/remote/vibeappMcp.mjs'), 'utf8').replace(/\r\n/g, '\n')
  const takeoverText = new Function(`${source.match(/function takeoverText[\s\S]*?\n}\n/)![0]}; return takeoverText`)() as (e: object) => string
  assert.equal(takeoverText({ why: 'chosen', by: 'api', name: 'Builder' }), '(Builder is leading this request, as the user chose.)')
  assert.equal(takeoverText({ why: 'chosen', by: 'codex', insteadOf: 'Builder' }), "(Builder is set to lead but can't right now: Codex is leading this request.)")
  assert.equal(takeoverText({ why: 'limit', by: 'local' }), '(Claude is out of plan: the local model is handling this directly.)')
  assert.equal(takeoverText({}), '(Claude is out of plan: Codex is handling this directly.)')
})

test('a leader picked before 0.62.0 keeps Claude at Off until the user turns it up', () => {
  const file = join(app.getPath('userData'), 'settings.json')
  const kept = readFileSync(file, 'utf8')
  try {
    const old = (extra: object): void => {
      const { leaderShares: _, ...rest } = { ...JSON.parse(kept), ...extra }
      writeFileSync(file, JSON.stringify(rest))
    }
    old({ leader: 'api', workMode: 'auto' })
    assert.deepEqual([getSettings().workMode, fadersOf(getSettings())], ['manual', { claude: 0, codex: 3, api: 3, local: 3 }])
    old({ leader: 'codex', workMode: 'manual', workFaders: { claude: 4, codex: 2, api: 1, local: 0 } })
    assert.deepEqual(fadersOf(getSettings()), { claude: 0, codex: 2, api: 1, local: 0 })
    // Turned up afterwards, it stays up.
    updateSettings({ workFaders: { claude: 2, codex: 2, api: 1, local: 0 } })
    assert.equal(fadersOf(getSettings()).claude, 2)
    old({ leader: 'claude', workMode: 'auto' })
    assert.equal(getSettings().workMode, 'auto', 'Claude led: nothing to change')
  } finally {
    writeFileSync(file, kept)
  }
  assert.equal(claudeOffAsBefore({ leader: 'api', workMode: 'manual', workFaders: { claude: 3, codex: 3, api: 0, local: 3 } }), null, "a pick at Off didn't count: Claude led")
  // A project's own settings: with their own leader, or following the global one.
  const faders = { claude: 3, codex: 3, api: 3, local: 3 }
  assert.equal(projectWorkOf({ mode: 'auto', faders, leader: 'codex' })!.faders.claude, 0)
  assert.equal(projectWorkOf({ mode: 'auto', faders, leader: 'codex', shares: true })!.faders.claude, 3)
  assert.equal(fadersOf(withProjectWork(getSettings(), { mode: 'manual', faders })).claude, 0)
  assert.equal(fadersOf(withProjectWork(getSettings(), { mode: 'manual', faders, shares: true })).claude, 3)
})

test('Claude is handed the hard pieces by another leader, on its own card', async () => {
  noteStatus({ cli: 'claude', status: 'logged_in' })
  claudePlay = claudeWrites('engine.js', 'module.exports = 1\n')
  plays['m/boss'] = [{ calls: [piece('Write the tricky engine in engine.js.', { difficulty: 'hard' })] }, { say: 'All done.' }]
  const { dir, said, events } = await lead('Build the engine.', 'lead-claude')
  assert.equal(readFileSync(join(dir, 'engine.js'), 'utf8'), 'module.exports = 1\n')
  assert.match(said[0], /- Claude, feature: engine\.js/)
  assert.match(asked[0].text, /Claude \(strongest/)
  assert.match(claudeAsked[0].prompt, /Task from Boss:\nWrite the tricky engine/)
  assert.ok(events.some((e) => e.type === 'delegation_progress' && /^Handed to Claude \(hard feature\)/.test(e.note)))
  const rows = memoryDb().prepare("SELECT agent, model, status FROM handoffs WHERE project_id = 'lead-claude' ORDER BY id").all() as { agent: string; model: string; status: string }[]
  assert.deepEqual(rows.map((r) => `${r.agent} ${r.status}`), ['api done', 'claude done'])

  // Simple work goes to the cheaper ones first.
  claudeAsked.length = 0
  plays['m/boss'] = [{ calls: [piece('Write a line in the notes file.', { kind: 'docs', difficulty: 'simple' })] }, { say: 'Done.' }]
  await lead('Add a note.', 'lead-simple')
  assert.equal(claudeAsked.length, 0)
})

test('Claude at Off, or out of plan, is handed nothing, asked for or not', async () => {
  noteStatus({ cli: 'claude', status: 'logged_in' })
  updateSettings({ workMode: 'manual', workFaders: { claude: 0, codex: 3, api: 3, local: 3 } })
  plays['m/boss'] = [{ calls: [piece('Write the tricky engine.', { difficulty: 'hard', agent: 'claude' })] }, { say: 'Done.' }]
  await lead('Build it with Claude.', 'lead-claude-off')
  assert.equal(claudeAsked.length, 0)
  assert.doesNotMatch(asked[0].text, /Claude \(strongest/)
  assert.match(asked.at(-1)!.text, /skipping Claude \(its fader in the equalizer is at Off\)/)

  // It runs into its plan limit: the piece goes to the next agent, and the next piece doesn't try it.
  updateSettings({ workMode: 'auto' })
  claudePlay = () => ({ ok: false, report: "You've hit your session limit", counts: { fresh: 0, cached: 0, output: 0, steps: 0 }, trouble: 'limit' })
  plays['m/boss'] = [{ calls: [piece('Write the tricky engine.', { difficulty: 'hard' })] }, { calls: [piece('Write the other tricky engine.', { difficulty: 'hard' })] }, { say: 'Done.' }]
  await lead('Build it.', 'lead-claude-limit')
  assert.equal(claudeAsked.length, 1)
  assert.match(asked.at(-1)!.text, /after Claude couldn't do it/)
  clearClaudeLimit()
})

test('nobody else can lead: Claude does, unless it is at Off or out', async () => {
  noteStatus({ cli: 'claude', status: 'logged_in' })
  const nobody = await chooseLeader(undefined, async () => false)
  assert.ok('problem' in nobody && nobody.claudeCan && /so Claude is leading/.test(nobody.problem))
  updateSettings({ workMode: 'manual', workFaders: { claude: 0, codex: 3, api: 3, local: 3 } })
  const off = await chooseLeader(undefined, async () => false)
  assert.ok(!('problem' in off && off.claudeCan))
})

test('what Claude may do as a helper: the project, not the rest of the computer', async () => {
  const cwd = makeProject({ 'a.txt': 'a\n' })
  const data = app.getPath('userData')
  const run = { cwd, goNutz: false, images: ['C:/pics/shot.png'] }
  const why = (tool: string, input: Record<string, unknown>, extra: object = {}): Promise<string | null> => claudeToolDanger(tool, input, { ...run, ...extra }, data)
  assert.equal(await why('Write', { file_path: join(cwd, 'a.js') }), null)
  assert.equal(await why('Bash', { command: 'npm test' }), null)
  assert.equal(await why('Read', { file_path: 'C:/pics/shot.png' }), null, 'an image the user attached')
  assert.match((await why('Write', { file_path: 'C:/pics/shot.png' }))!, /outside the project/)
  assert.match((await why('Read', { file_path: join(data, 'settings.json') }, { goNutz: true }))!, /Starwright's own data/)
  assert.equal(await why('Read', { file_path: 'C:/other/x.txt' }, { goNutz: true }), null)
  assert.match((await why('Bash', { command: 'cat C:/other/x.txt' }))!, /outside the project/)
  assert.equal(await why('Bash', { command: 'cat C:/other/x.txt' }, { ask: async () => true }), null, 'the user allowed it')
  assert.notEqual(await why('Bash', { command: 'rm -rf src' }), null)
})

test("Codex's hand-off server: the tool, one call, and nobody without the key", async () => {
  const got: unknown[] = []
  const server = await startHandOffServer(async (args) => {
    got.push(args)
    return { text: 'Worker did it.', ok: true }
  })
  const call = async (body: object, headers: Record<string, string> = { Authorization: `Bearer ${server.key}` }): Promise<{ status: number; reply?: { result?: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean } } }> => {
    const res = await fetch(server.url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', ...body }) })
    const data = /^data: (.*)$/m.exec(await res.text())
    return { status: res.status, reply: data ? JSON.parse(data[1]) : undefined }
  }
  try {
    assert.equal((await call({ id: 1, method: 'tools/list' }, {})).status, 401)
    assert.equal((await call({ id: 1, method: 'tools/list' }, { Authorization: 'Bearer nope' })).status, 401)
    assert.equal((await call({ method: 'notifications/initialized' })).status, 202)
    assert.deepEqual((await call({ id: 2, method: 'tools/list' })).reply?.result?.tools?.map((t) => t.name), ['run_subtask'])
    const done = await call({ id: 3, method: 'tools/call', params: { name: 'run_subtask', arguments: { prompt: 'Write the tests.', kind: 'tests', difficulty: 'simple', agent: 'claude' } } })
    assert.equal(done.reply?.result?.content?.[0].text, 'Worker did it.')
    assert.deepEqual(got, [{ prompt: 'Write the tests.', kind: 'tests', difficulty: 'simple', agent: 'claude' }])
    assert.equal((await call({ id: 4, method: 'tools/call', params: { name: 'run_subtask', arguments: {} } })).reply?.result?.isError, true)
  } finally {
    server.close()
  }
  await assert.rejects(call({ id: 5, method: 'ping' }), 'gone with the request')
})
