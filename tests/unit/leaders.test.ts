import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { VibeEvent } from '@shared/types'
import { FADER_PRESETS, faderProblem, fadersOf, ownAgentSetUp, workModeOf, leadersInOrder, localOnly, presetOf, type HelperRoute } from '../../shared/balance'
import { forgetLmStudioStatus } from '../../src/main/cli/lmStudio'
import { noteStatus } from '../../src/main/cli/signedIn'
import { workSettingsFor } from '../../src/main/projects/work'
import { claudeTrouble } from '../../src/main/usage/claudeTrouble'
import { claudeAwayReason, claudeBlockedUntil, clearClaudeLimit, noteClaudeLimit, noteClaudeOutage } from '../../src/main/usage/usage'
import { codexNeverStarted } from '../../src/main/cli/codexExec'
import { setApiKey } from '../../src/main/api/apiKey'
import { runLocalAgent } from '../../src/main/local/localAgent'
import { chooseLeader } from '../../src/main/orchestrator/leader'
import { runTakeover, takeCatchUpNote } from '../../src/main/orchestrator/takeover'
import { runHelperJob } from '../../src/main/helpers/helperJob'
import { updateSettings } from '../../src/main/settings/store'
import { makeProject } from '../support/fixtures'

// Who leads with Claude off (Codex, API model or the local model, by the faders), the local model
// leading a whole request, looking only for questions and plans, and Local only.

/** A stand-in LM Studio playing back the model's turns (tool calls, then a report). */
const fake = { script: [] as { calls?: [string, Record<string, unknown>][]; say?: string }[], requests: [] as { tools?: { function: { name: string } }[]; messages: { role: string; content: string }[] }[] }
const server = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', () => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (req.url === '/api/v0/models') return res.end(JSON.stringify({ data: [{ id: 'coder', type: 'llm', state: 'loaded', loaded_context_length: 32000 }] }))
    if (req.url === '/api/v1/models') return res.end(JSON.stringify({ models: [{ type: 'llm', key: 'coder', loaded_instances: [{ id: 'coder', config: { context_length: 32000 } }] }] }))
    const body = JSON.parse(raw)
    fake.requests.push(body)
    const turn = fake.script.shift() ?? { say: 'Done.' }
    const message = turn.calls
      ? { content: '', tool_calls: turn.calls.map(([name, args], i) => ({ id: `c${fake.requests.length}-${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) }
      : { content: turn.say }
    res.end(JSON.stringify({ model: 'coder', choices: [{ message, finish_reason: turn.calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10 } }))
  })
})

let url = ''
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
after(() => {
  server.close()
  updateSettings({ workMode: 'auto', workFaders: { claude: 3, codex: 3, api: 3, local: 3 }, localServer: 'lmstudio', lmStudioHelpers: false })
})
beforeEach(() => {
  fake.script = []
  fake.requests = []
  updateSettings({ localServer: 'lmstudio', lmStudioUrl: url, lmStudioModel: null, localHandoffs: true, lmStudioHelpers: false })
  forgetLmStudioStatus()
})

const manual = (claude: number, codex: number, api: number, local: number): void => {
  updateSettings({ workMode: 'manual', workFaders: { claude, codex, api, local } })
}

test('with Claude off, any helper can lead; only everyone off is refused', () => {
  assert.equal(faderProblem({ claude: 0, codex: 0, api: 3, local: 0 }), null, 'API model can lead')
  assert.equal(faderProblem({ claude: 0, codex: 0, api: 0, local: 2 }), null, 'the local model can lead')
  assert.match(faderProblem({ claude: 0, codex: 0, api: 0, local: 0 }) ?? '', /can't all be off too/)
  assert.deepEqual(leadersInOrder({ claude: 0, codex: 2, api: 4, local: 2 }), ['api', 'codex', 'local'], 'highest first, Codex winning a tie')
  assert.deepEqual(leadersInOrder({ claude: 0, codex: 3, api: 3, local: 3 }), ['codex', 'api', 'local'])
  assert.deepEqual(leadersInOrder({ claude: 0, codex: 0, api: 0, local: 4 }), ['local'])
  assert.equal(localOnly({ workMode: 'manual', workFaders: { claude: 0, codex: 0, api: 0, local: 4 } }), true)
  assert.equal(localOnly({ workMode: 'manual', workFaders: { claude: 0, codex: 1, api: 0, local: 4 } }), false)
  assert.equal(localOnly({ workMode: 'auto', workFaders: { claude: 0, codex: 0, api: 0, local: 4 } }), false, 'only in Manual')
  for (const p of FADER_PRESETS) assert.equal(faderProblem(p.faders), null, p.id)
  assert.equal(presetOf({ claude: 0, codex: 0, api: 0, local: 4 })?.label, 'Local only')
  assert.equal(presetOf({ claude: 0, codex: 2, api: 4, local: 2 })?.label, 'API leads')
})

test('who leads: the faders first, skipping one that can\'t take work; Local only never falls back', async () => {
  const up = (...routes: HelperRoute[]) => async (r: HelperRoute) => routes.includes(r)
  manual(0, 2, 4, 2)
  assert.deepEqual(await chooseLeader(undefined, up('codex', 'api', 'local')), { leader: 'api' })
  assert.deepEqual(await chooseLeader(undefined, up('codex', 'local')), { leader: 'codex' }, 'API model not set up: the next one')
  manual(0, 0, 3, 4)
  assert.deepEqual(await chooseLeader(undefined, up('api', 'local')), { leader: 'local' })
  assert.deepEqual(await chooseLeader(undefined, up('api')), { leader: 'api' })
  const nobody = await chooseLeader(undefined, up())
  assert.ok('problem' in nobody && /and the local model and the API model can't either.*API model isn't set up, or is at its spending limit.*local model's server isn't answering/.test(nobody.problem), JSON.stringify(nobody))
  manual(0, 0, 0, 4)
  const down = await chooseLeader(undefined, up('codex', 'api'))
  assert.ok('problem' in down && /Local only is on.*nothing ran/.test(down.problem), JSON.stringify(down))
  // Claude out by its plan, not the faders: Codex, or API model when Codex is out too.
  manual(3, 0, 3, 3)
  assert.deepEqual(await chooseLeader(undefined, up('codex', 'api')), { leader: 'codex' })
  assert.deepEqual(await chooseLeader(undefined, up('api', 'local')), { leader: 'api' })
  // Only the local model left: it steps in, unless its fader or its hand-offs are off.
  assert.deepEqual(await chooseLeader(undefined, up('local')), { leader: 'local' })
  assert.deepEqual(await chooseLeader(undefined, up()), { leader: 'codex' }, 'nobody: Codex says why itself')
  manual(3, 3, 3, 0)
  assert.deepEqual(await chooseLeader(undefined, up('local')), { leader: 'codex' })
  manual(3, 3, 3, 3)
  updateSettings({ localHandoffs: false })
  assert.deepEqual(await chooseLeader(undefined, up('local')), { leader: 'codex' })
})

test('looking only: just list, read and search are offered, and a change is refused', async () => {
  const dir = makeProject({ 'shop.js': 'module.exports = { potion: 25 }\n' })
  fake.script.push({ calls: [['read_file', { path: 'shop.js' }]] }, { calls: [['write_file', { path: 'shop.js', content: 'oops' }]] }, { say: 'A potion costs 25 gold (shop.js).' })
  const result = await runLocalAgent({ task: 'How much is a potion?', cwd: dir, readOnly: true, timeoutMs: 30_000 })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.text, 'A potion costs 25 gold (shop.js).')
  assert.deepEqual(fake.requests[0].tools?.map((t) => t.function.name).sort(), ['list_files', 'read_file', 'search'])
  assert.match(fake.requests[0].messages[0].content, /You can only look/)
  assert.equal(readFileSync(join(dir, 'shop.js'), 'utf-8'), 'module.exports = { potion: 25 }\n', 'nothing changed')
})

test('the local model leads a whole request: it does it, the chat says so, and Claude hears about it later', async () => {
  manual(0, 0, 0, 4)
  const dir = makeProject({ 'shop.js': 'module.exports = { potion: 25 }\n' })
  fake.script.push(
    { calls: [['read_file', { path: 'shop.js' }]] },
    { calls: [['edit_file', { path: 'shop.js', old_text: 'potion: 25', new_text: 'potion: 30' }]] },
    { say: 'Changed the potion price to 30 in shop.js.' }
  )
  const events: VibeEvent[] = []
  await runTakeover({
    projectId: 'leaders-local',
    projectPath: dir,
    text: 'Make potions cost 30 gold.',
    images: [],
    resetsAt: null,
    why: 'faders',
    unsandboxed: false,
    emit: (e) => events.push(e),
    signal: new AbortController().signal
  })
  assert.equal(readFileSync(join(dir, 'shop.js'), 'utf-8'), 'module.exports = { potion: 30 }\n')
  const started = events.find((e) => e.type === 'takeover_started')
  assert.deepEqual(started && 'by' in started ? started.by : undefined, 'local')
  const call = events.find((e) => e.type === 'tool_call')
  assert.equal(call && 'name' in call ? call.name : '', 'mcp__vibe_tools__run_local_subtask')
  const said = events.filter((e) => e.type === 'assistant_text').map((e) => ('text' in e ? e.text : ''))
  assert.deepEqual(said, ['Changed the potion price to 30 in shop.js.'])
  assert.equal(events.at(-1)?.type, 'turn_complete')
  assert.match(fake.requests[0].messages[0].content, /Claude is switched off/, 'told it works for the user')
  assert.match(fake.requests[0].messages[1].content, /The user's request:\nMake potions cost 30 gold\./)
  assert.match(takeCatchUpNote('leaders-local') ?? '', /done \(by the local model\)\. Changed the potion price/)
})

test('Local only with the local model unreachable: nothing runs, and why is said', async () => {
  manual(0, 0, 0, 4)
  updateSettings({ lmStudioUrl: 'http://127.0.0.1:9' })
  forgetLmStudioStatus()
  const events: VibeEvent[] = []
  await runTakeover({ projectId: 'leaders-down', projectPath: makeProject(), text: 'Anything.', images: [], resetsAt: null, why: 'faders', unsandboxed: false, emit: (e) => events.push(e), signal: new AbortController().signal })
  assert.deepEqual(events.map((e) => e.type), ['error', 'turn_complete'])
  assert.match((events[0] as { message: string }).message, /Local only is on, and the local model can't be reached/)
})

test('Local only keeps background jobs on the local model: skipped rather than sent to the API model or Haiku', async () => {
  manual(0, 0, 0, 4)
  // Background jobs on the local model switched off: nothing is allowed to do them.
  await assert.rejects(runHelperJob({ kind: 'scribe', system: 's', prompt: 'p' } as never), /Local only is on.*skipped/)
  updateSettings({ lmStudioHelpers: true })
  forgetLmStudioStatus()
  fake.script.push({ say: '{"facts": []}' })
  const done = await runHelperJob({ kind: 'scribe', system: 'Answer in JSON.', prompt: 'Anything to save?' } as never)
  assert.equal(done.text, '{"facts": []}')
})

test('leading, a command outside the project is asked about (Allow/Deny), as in a hand-off', async () => {
  manual(0, 0, 0, 4)
  const dir = makeProject({ 'a.txt': 'a\n' })
  fake.script.push({ calls: [['run_command', { command: 'ls ..' }]] }, { say: 'Looked around.' })
  const asked: string[] = []
  await runTakeover({
    projectId: 'leaders-ask',
    projectPath: dir,
    text: 'Look at the folder above.',
    images: [],
    resetsAt: null,
    why: 'faders',
    unsandboxed: false,
    ask: async (agent, command) => {
      asked.push(`${agent}: ${command}`)
      return false
    },
    emit: () => undefined,
    signal: new AbortController().signal
  })
  assert.deepEqual(asked, ['The local model: ls ..'])
})

test('Claude not signed in counts as Off, whatever the faders say, until it signs in', async () => {
  const signedOut = (cli: 'claude' | 'codex'): void => void noteStatus({ cli, status: 'logged_out' })
  try {
    updateSettings({ workMode: 'auto', workFaders: { claude: 4, codex: 1, api: 0, local: 3 } })
    signedOut('claude')
    assert.equal(workModeOf(workSettingsFor()), 'manual')
    assert.deepEqual(fadersOf(workSettingsFor()), { claude: 0, codex: 1, api: 0, local: 3 })
    assert.deepEqual(await chooseLeader(undefined, async () => true), { leader: 'local' }, 'the highest fader leads')

    // A check that was cut off says nothing either way.
    noteStatus({ cli: 'claude', status: 'checking' } as never)
    assert.equal(fadersOf(workSettingsFor()).claude, 0)

    // Everything else at Off: the usual faders, rather than nobody.
    manual(4, 0, 0, 0)
    assert.deepEqual(fadersOf(workSettingsFor()), { claude: 0, codex: 3, api: 3, local: 3 })

    // Codex signed out too, with nothing else answering: said plainly, not handed to Codex.
    signedOut('codex')
    const nobody = await chooseLeader(undefined, async () => false)
    assert.match((nobody as { problem: string }).problem, /^Claude isn't signed in, and .*Codex isn't signed in; .*Settings → Accounts/)

    noteStatus({ cli: 'claude', status: 'logged_in' })
    assert.equal(fadersOf(workSettingsFor()).claude, 4, 'signed in again: the user\'s own faders')
  } finally {
    noteStatus({ cli: 'claude', status: 'logged_in' })
    noteStatus({ cli: 'codex', status: 'logged_in' })
  }
})

test('projects open without Claude when the API model or the local model is set up', () => {
  assert.equal(ownAgentSetUp({ apiHandoffs: true, apiModel: null, localHandoffs: false }), false)
  assert.equal(ownAgentSetUp({ apiHandoffs: true, apiModel: 'm', localHandoffs: false }), true)
  assert.equal(ownAgentSetUp({ apiHandoffs: false, apiModel: 'm', localHandoffs: false }), false)
  assert.equal(ownAgentSetUp({ apiHandoffs: false, apiModel: null, localHandoffs: true }), true)
})

test("Claude's service being down is told apart from its plan being used up", () => {
  // As Claude Code really reports them (529, 500 and a refused connection, checked 2026-12-29).
  assert.equal(claudeTrouble({ type: 'assistant', error: 'server_error' }), 'outage')
  assert.equal(claudeTrouble({ type: 'assistant', error: 'overloaded' }), 'outage')
  assert.equal(claudeTrouble({ type: 'result', subtype: 'success', is_error: true, api_error_status: 529 }), 'outage')
  assert.equal(claudeTrouble({ type: 'assistant', error: 'rate_limit' }), 'limit')
  assert.equal(claudeTrouble({ type: 'result', is_error: true, api_error_status: 429 }), 'limit')
  assert.equal(claudeTrouble({ type: 'assistant', error: 'server_error', parent_tool_use_id: 't1' }), null, "a helper agent's failure isn't the request's")
  assert.equal(claudeTrouble({ type: 'assistant', error: 'invalid_request' }), null)
  assert.equal(claudeTrouble({ type: 'result', is_error: false, api_error_status: null }), null)

  manual(3, 3, 3, 3)
  try {
    noteClaudeOutage()
    const wait = (claudeBlockedUntil() ?? 0) - Date.now()
    assert.ok(wait > 9 * 60_000 && wait <= 10 * 60_000, 'tried again after ten minutes')
    assert.equal(claudeAwayReason(), "Claude's service isn't answering")
    noteClaudeLimit(null)
    assert.equal(claudeAwayReason(), 'Claude is out right now')
  } finally {
    clearClaudeLimit()
  }
  assert.equal(claudeBlockedUntil(), null)
})

test("the API model's service never answers: the local model takes the request", async () => {
  // Claude at Off with the API model first; its address refuses connections.
  manual(0, 0, 4, 3)
  updateSettings({ apiHandoffs: true, apiProvider: 'custom', apiModel: 'gone', apiUrl: 'http://127.0.0.1:9/v1' })
  setApiKey('custom', 'sk-test-key')
  forgetLmStudioStatus()
  fake.script.push({ say: 'Hello from the local model.' })
  const events: VibeEvent[] = []
  try {
    await runTakeover({ projectId: 'leaders-pass', projectPath: makeProject(), text: 'Say hello.', images: [], resetsAt: null, why: 'faders', unsandboxed: false, emit: (e) => events.push(e), signal: new AbortController().signal })
  } finally {
    setApiKey('custom', null)
    updateSettings({ apiModel: null, apiProvider: 'openrouter', apiUrl: '' })
  }
  const said = events.filter((e) => e.type === 'assistant_text').map((e) => (e as { text: string }).text)
  assert.equal((events.find((e) => e.type === 'takeover_started') as { by?: string }).by, 'api', 'the API model had its turn first')
  assert.deepEqual(said, ['Hello from the local model.'], JSON.stringify(events))
  assert.equal(events.filter((e) => e.type === 'turn_complete').length, 1)
})

test('Codex offline (it did nothing at all) is told apart from Codex failing at the work', () => {
  // As Codex reports it with no connection (checked 2026-12-29).
  const offline = [
    { type: 'thread.started', thread_id: 't' },
    { type: 'turn.started' },
    { type: 'error', message: 'Reconnecting... 5/5 (workspace routing discovery failed)' },
    { type: 'item.completed', item: { id: 'item_0', type: 'error', message: 'Falling back from WebSockets to HTTPS transport. workspace routing discovery failed' } }
  ]
  assert.equal(codexNeverStarted({ events: offline, finalMessage: '', exitCode: 1 } as never), true)
  const worked = [...offline, { type: 'item.completed', item: { type: 'command_execution', command: 'npm test' } }]
  assert.equal(codexNeverStarted({ events: worked, finalMessage: '', exitCode: 1 } as never), false)
  assert.equal(codexNeverStarted({ events: offline, finalMessage: '', exitCode: 0 } as never), false)
})
