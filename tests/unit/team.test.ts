import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanName, findAgent, nameProblem, orderTeam, settingsForAgent, takes, teamOf, type TeamAgent } from '@shared/team'
import { agentOfRoutedNote, memberOfRoutedNote, routedNote } from '@shared/handoff'
import { scoreRuns, suggestFaders, type CalibrateRun } from '@shared/calibrate'
import { setApiKey } from '../../src/main/api/apiKey'
import { anyApiReadyForHandoffs, apiReadyForHandoffs, apiUsageSnapshot, monthSpend } from '../../src/main/api/apiService'
import { createCodexDelegationServer } from '../../src/main/delegation/codexTool'
import { trackSummary } from '../../src/main/delegation/trackReport'
import { nameWording } from '../../src/main/local/localAgent'
import { memoryDb } from '../../src/main/memory/paths'
import { finishHandoff, latestHandoffModel, memberCountsSince, startHandoff, teamWorkSince } from '../../src/main/memory/store'
import { routeMessage, teamNote } from '../../src/main/orchestrator/routing'
import { workSection } from '../../src/main/usage/report'
import { getSettings, updateSettings } from '../../src/main/settings/store'

const agent = (name: string, extra: Partial<TeamAgent> = {}): TeamAgent => ({
  id: name.toLowerCase().replace(/\W/g, ''),
  name,
  on: true,
  via: 'api',
  provider: 'custom',
  model: `m/${name.toLowerCase().replace(/\W/g, '')}`,
  url: null,
  server: 'lmstudio',
  context: null,
  prices: null,
  taskLimit: null,
  kinds: [],
  hardest: 'moderate',
  about: '',
  ...extra
})

// ---- a stand-in service: what each model does is set per test ----

type Reply = { status?: number; calls?: [string, Record<string, unknown>][]; say?: string }
const plays: Record<string, Reply[]> = {}
const asked: { model: string; text: string }[] = []
const service = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url?.endsWith('/models')) return res.end(JSON.stringify({ data: [] }))
    const body = JSON.parse(raw) as { model: string; messages: { content: string }[] }
    asked.push({ model: body.model, text: body.messages.map((m) => m.content).join('\n') })
    const play = plays[body.model]?.shift() ?? { say: 'Nothing to do.' }
    if (play.status) {
      res.statusCode = play.status
      return res.end(JSON.stringify({ error: { message: 'no' } }))
    }
    const message = play.calls ? { content: '', tool_calls: play.calls.map(([name, args], i) => ({ id: `c${asked.length}-${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) } : { content: play.say }
    res.end(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 100, completion_tokens: 10, cost: 0.01 } }))
  })
})

const original = getSettings()
let dir = ''
const P = 'team-project'

before(async () => {
  await new Promise<void>((r) => service.listen(0, '127.0.0.1', r))
  setApiKey('custom', 'sk-team')
  dir = mkdtempSync(join(tmpdir(), 'team-'))
  writeFileSync(join(dir, 'notes.txt'), 'start\n')
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' })
  git('init')
  git('add', '-A')
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', 'start')
  updateSettings({
    apiProvider: 'custom',
    apiUrl: `http://127.0.0.1:${(service.address() as AddressInfo).port}/v1`,
    apiModel: 'm/main',
    apiHandoffs: true,
    localHandoffs: false,
    // Codex stays out of it: nothing here may run the real one.
    workMode: 'manual',
    workFaders: { claude: 2, codex: 0, api: 3, local: 0 }
  })
})
after(() => {
  service.close()
  setApiKey('custom', null)
  updateSettings(original)
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

async function handOff(args: Record<string, unknown>): Promise<{ text: string; notes: string[]; isError?: boolean }> {
  const notes: string[] = []
  const server = createCodexDelegationServer(dir, (n) => notes.push(n), () => false, { projectId: P, projectPath: dir, scriptPath: '', dbPath: '' } as never)
  const tools = (server.instance as unknown as { _registeredTools: Record<string, { handler: (a: unknown, e: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }> }> })._registeredTools
  const out = await tools.run_subtask.handler({ prompt: 'Update notes.txt', kind: 'feature', difficulty: 'simple', ...args }, {})
  return { text: out.content[0].text, notes, isError: out.isError }
}
const write = (say: string): Reply[] => [{ calls: [['write_file', { path: 'notes.txt', content: `${say}\n` }]] }, { say }]

test('names: one short line, never one that means another agent', () => {
  assert.equal(cleanName('  Quick (fixes)\n; "now" '), 'Quick fixes now')
  assert.ok(nameProblem('codex', []))
  assert.ok(nameProblem('The local model', []))
  assert.ok(nameProblem('', []))
  assert.ok(nameProblem('BUILDER', [agent('Builder')]))
  assert.equal(nameProblem('Builder', []), null)
  assert.equal(findAgent([agent('Quick fixes')], 'quick FIXES')?.name, 'Quick fixes')
})

test('a saved team is tidied: broken entries, repeats and hard work for a local model', () => {
  const team = teamOf({
    team: [
      agent('Builder', { hardest: 'hard', kinds: ['feature', 'nonsense' as never] }),
      agent('builder', { id: 'other' }),
      null,
      { name: 'No route', id: 'x' },
      agent('Helper B', { via: 'local', hardest: 'hard', taskLimit: -1 as never }),
      agent('Odd', { provider: 'nowhere' as never, hardest: 'max' as never })
    ]
  })
  assert.deepEqual(team.map((a) => [a.name, a.hardest]), [['Builder', 'hard'], ['Helper B', 'moderate'], ['Odd', 'simple']])
  assert.deepEqual(team[0].kinds, ['feature'])
  assert.equal(team[1].taskLimit, null)
  assert.deepEqual(teamOf({}), [])
})

test('each agent sees its own service, model, server and limit over the settings', () => {
  const s = { ...getSettings(), apiTaskLimit: 1, localServer: 'lmstudio' as const, lmStudioUrl: 'http://here:1234', lmStudioModel: 'main-local' }
  const api = settingsForAgent(s, agent('A', { provider: 'opencode-go', model: 'kimi', taskLimit: 0.5 }))
  assert.deepEqual([api.apiProvider, api.apiModel, api.apiTaskLimit, api.apiMonthlyLimit], ['opencode-go', 'kimi', 0.5, s.apiMonthlyLimit])
  assert.equal(settingsForAgent(s, agent('B')).apiTaskLimit, 1, "no limit of its own: the API model's")
  const same = settingsForAgent(s, agent('C', { via: 'local', model: 'small' }))
  assert.deepEqual([same.localServer, same.lmStudioUrl, same.lmStudioModel], ['lmstudio', 'http://here:1234', 'small'])
  const own = settingsForAgent(s, agent('D', { via: 'local', model: null, url: 'http://there:8080', server: 'llamacpp' }))
  assert.deepEqual([own.localServer, own.llamaCppUrl, own.llamaCppModel, own.lmStudioUrl], ['llamacpp', 'http://there:8080', null, 'http://here:1234'])
  assert.equal(settingsForAgent(s, undefined), s)
})

test('who gets a task: what it takes, specialists first, then whoever had fewer', () => {
  const tests = agent('Tester', { kinds: ['tests'], hardest: 'simple' })
  const any = agent('Any', { hardest: 'moderate' })
  assert.ok(takes(tests, 'tests', 'moderate'), 'moderate tests count as simple')
  assert.ok(!takes(tests, 'tests', 'hard'))
  assert.ok(!takes(tests, 'feature', 'simple'))
  const names = (list: (TeamAgent | undefined)[]) => list.map((a) => a?.name ?? 'main')
  const all = [undefined, any, tests]
  assert.deepEqual(names(orderTeam(all, { kind: 'tests', difficulty: 'simple' })), ['Tester', 'main', 'Any'])
  assert.deepEqual(names(orderTeam(all, { kind: 'feature', difficulty: 'moderate' }, (a) => (a ? 0 : 3))), ['Any', 'main'])
  assert.deepEqual(names(orderTeam(all, { kind: 'feature', difficulty: 'hard' })), ['main'])
  assert.deepEqual(orderTeam([tests], { kind: 'feature', difficulty: 'simple' }), [], 'nobody')
  // The second try is on another service when there is one.
  const go = (n: string) => agent(n, { provider: 'opencode-go', kinds: ['docs'] })
  assert.deepEqual(names(orderTeam([go('G1'), go('G2'), agent('Other', { provider: 'deepseek', kinds: ['docs'] })], { kind: 'docs', difficulty: 'simple' })), ['G1', 'Other', 'G2'])
})

test('the chat card learns the agent by name, and messages use it', () => {
  const note = routedNote('API model', 'simple', 'tests', 'Quick fixes')
  assert.equal(note, 'Handed to Quick fixes (API model; simple tests)')
  assert.equal(agentOfRoutedNote(note), 'API model')
  assert.equal(memberOfRoutedNote(note), 'Quick fixes')
  assert.equal(memberOfRoutedNote(routedNote('Codex', 'hard', 'feature')), undefined)
  assert.equal(nameWording("The local model ran out of time. Checking the local model's work", 'Builder'), "Builder ran out of time. Checking Builder's work")
  assert.equal(nameWording('Check the key in Settings → Models: the API model', '$1'), 'Check the key in Settings → Models: $1')
})

test('a hand-off goes to the agent that takes that kind of task, on its own model, and is recorded under its name', async () => {
  updateSettings({ team: [agent('Tester', { kinds: ['tests'], hardest: 'simple', about: 'Always check edge cases.' }), agent('Builder', { hardest: 'hard' })] })
  plays['m/tester'] = write('tested')
  asked.length = 0
  const spent = monthSpend()
  const out = await handOff({ kind: 'tests' })
  assert.equal(readFileSync(join(dir, 'notes.txt'), 'utf8').trim(), 'tested')
  assert.ok(asked.length && asked.every((a) => a.model === 'm/tester'), JSON.stringify(asked.map((a) => a.model)))
  assert.match(asked[0].text, /You are Tester[\s\S]*Always check edge cases/)
  assert.match(out.text, /gave this simple tests task to Tester\./)
  assert.match(out.text, /Tester \(API model\) hand-off #\d+/)
  assert.ok(out.notes.includes('Handed to Tester (API model; simple tests)'))
  assert.ok(monthSpend() > spent, "its spending counts in the month's")
  const row = memoryDb().prepare('SELECT agent, member, model, order_note AS o FROM handoffs WHERE project_id = ? ORDER BY id DESC').get(P) as Record<string, string>
  assert.deepEqual([row.agent, row.member, row.model], ['api', 'Tester', 'm/tester'])
  assert.match(row.o, /^Tester, /)
})

test('one that fails passes the task to one other agent, not the whole team', async () => {
  updateSettings({ team: [agent('Tester', { kinds: ['tests'] }), agent('Builder'), agent('Third')] })
  for (const m of ['m/tester', 'm/main', 'm/builder', 'm/third']) plays[m] = [{ status: 402 }, { status: 402 }]
  asked.length = 0
  const out = await handOff({ kind: 'tests' })
  assert.equal(asked.length, 2, JSON.stringify(asked.map((a) => a.model)))
  assert.equal(asked[0].model, 'm/tester')
  assert.equal(out.isError, true)
  assert.match(out.text, /after Tester couldn't do it \(.*out of credit/)
  for (const m of Object.keys(plays)) plays[m] = []
})

test('an agent asked for by name goes first; one that is off or unknown is explained', async () => {
  updateSettings({ team: [agent('Builder', { hardest: 'simple' }), agent('Resting', { on: false })] })
  plays['m/builder'] = write('built')
  let out = await handOff({ member: 'builder', kind: 'feature', difficulty: 'hard' })
  assert.match(out.text, /to Builder\./, 'even for work it would not be given')
  assert.equal(readFileSync(join(dir, 'notes.txt'), 'utf8').trim(), 'built')

  plays['m/main'] = write('main did it')
  plays['m/builder'] = write('builder did it')
  asked.length = 0
  out = await handOff({ member: 'Resting', difficulty: 'moderate' })
  assert.match(out.text, /to the API model after skipping Resting \(it is switched off in Settings\)/)
  assert.ok(asked.every((a) => a.model === 'm/main'))

  asked.length = 0
  out = await handOff({ member: 'Nobody' })
  assert.match(out.text, /no agent called "Nobody".*there is: Builder/)
  assert.equal(asked.length, 0)
})

test('with only the team set up, API hand-offs still run, and nobody taking the task is said', async () => {
  updateSettings({ apiModel: null, team: [agent('Tester', { kinds: ['tests'], hardest: 'simple' })] })
  try {
    assert.equal(apiReadyForHandoffs(), false, 'the API model itself (it leads and does background work)')
    assert.equal(anyApiReadyForHandoffs(), true)
    const meter = apiUsageSnapshot()
    assert.deepEqual([meter.status, meter.service, meter.model], ['ok', 'API team', '1 agent'])
    plays['m/tester'] = write('again')
    assert.match((await handOff({ kind: 'tests' })).text, /to Tester\./)
    const none = await handOff({ kind: 'feature', difficulty: 'hard' })
    assert.equal(none.isError, true)
    assert.match(none.text, /None of the user's agents .* takes hard feature tasks/)
  } finally {
    updateSettings({ apiModel: 'm/main' })
  }
})

test('Claude is told who is on the team, only the ones that can take work', async () => {
  updateSettings({ team: [agent('Builder', { about: 'Careful with SQL' }), agent('Resting', { on: false }), agent('Home', { via: 'local' })] })
  const note = teamNote(getSettings(), { api: true, local: false })
  assert.match(note, /Builder \(API model m\/builder; any kind of task · up to moderate work; "Careful with SQL"\)/)
  assert.doesNotMatch(note, /Resting|Home/)
  assert.equal(teamNote({ ...getSettings(), team: [] }, { api: true, local: true }), '')
  const route = await routeMessage('Add a settings page with three sections and tests for each', { ...getSettings(), smartRouting: false }, { localReady: false })
  assert.match(route.note ?? '', /named agents[\s\S]*Builder/)
})

test("records are kept apart: an agent's model has its own track record, and the all-rounder's is untouched", () => {
  const db = memoryDb()
  const since = new Date(Date.now() - 60_000).toISOString()
  updateSettings({ team: [agent('Flaky')] })
  const add = (member: string | undefined, model: string, status: 'done' | 'error') => {
    const id = startHandoff(db, 'team-track', 'api', 'b', null, { kind: 'team-kind', difficulty: 'simple', version: '0.57.0', member })
    finishHandoff(db, id, { status, report: 'r', files: [], model })
  }
  add(undefined, 'm/main', 'done')
  for (let i = 0; i < 3; i++) add('Flaky', 'm/flaky', 'error')
  assert.equal(latestHandoffModel(db, 'api'), 'm/main', "the team's runs don't change what the API model is judged on")
  assert.equal(memberCountsSince(db, since)['api Flaky'], 3)
  const moved = trackSummary(db).moved.filter((m) => m.kind === 'team-kind')
  assert.deepEqual(moved.map((m) => [m.name, m.model, m.bad]), [['Flaky', 'm/flaky', 3]])
  const team = teamWorkSince(db, since, 'team-track')
  assert.deepEqual(team, [{ name: 'Flaky', model: 'm/flaky', total: 3, failed: 3, checksFailed: 0, reworked: 0 }])
  const blank = { build: 0, lead: 0, review: 0, background: 0, handoffs: { total: 0 }, reviewed: { total: 0, fixesChecked: 0 }, requests: { built: 0 } }
  const lines = workSection({ claude: blank, codex: blank, api: blank, local: blank } as never, { team })
  assert.ok(lines.some((l) => /Your team's hand-offs: Flaky \(m\/flaky\) 3 \(3 failed/.test(l)), lines.join('\n'))
})

test("Calibrate scores each agent apart, and only the ones from Settings move the faders", () => {
  const run = (pass: boolean, member?: string): CalibrateRun => ({ agent: 'api', member, model: 'same', task: 't', size: 'small', run: 1, pass, seconds: 5, tokens: 1, timedOut: false, carriedOn: false })
  const runs = [run(true), run(true), run(false, 'Builder'), run(false, 'Builder')]
  assert.deepEqual(scoreRuns(runs).map((s) => [s.member, s.passed, s.total]), [[undefined, 2, 2], ['Builder', 0, 2]])
  assert.equal(suggestFaders(runs, { claude: 2, codex: 2, api: 1, local: 1 }).faders.api, 3)
  assert.equal(suggestFaders(runs.slice(2), { claude: 2, codex: 2, api: 1, local: 1 }).faders.api, 1, 'only a team agent measured: left as it is')
})
