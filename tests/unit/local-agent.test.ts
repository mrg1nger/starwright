import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyEdit, limitForSpeed, projectPath, runLocalAgent, trimConversation } from '../../src/main/local/localAgent'
import { forgetLmStudioStatus } from '../../src/main/cli/lmStudio'
import { progressNote } from '../../src/main/cli/codexActivity'
import { updateSettings } from '../../src/main/settings/store'
import type { DelegationActivity, LiveTokens } from '@shared/types'

// A stand-in LM Studio that plays back a script of model turns (tool calls, then a report).
// `cut`: the reply stops at a limit, a tool call after this many characters of its arguments.
type Turn = { calls?: [string, Record<string, unknown>][]; say?: string; cut?: number }
let script: Turn[] = []
/** What the stand-in says each prompt cost: raise it to make the conversation look full, so it gets trimmed. */
let promptTokens = 100
/** What the stand-in says each reply wrote: raise it, with writeDelayMs, to make it write slowly. */
let completionTokens = 10
/** How long the stand-in reads before its first token, each model turn. */
let replyDelayMs = 0
/** Streaming: the pause before each piece it writes after the first. */
let writeDelayMs = 0
/** Off: it answers in one piece even when asked to stream, as a server that can't would. */
let streams = true
const requests: { messages: { role: string; content: string; tool_calls?: { function: { arguments: string } }[] }[]; reasoning_effort?: string; max_tokens?: number }[] = []

const server = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', () => {
    if (req.url?.includes('/models')) res.writeHead(200, { 'Content-Type': 'application/json' })
    if (req.url === '/api/v0/models') return res.end(JSON.stringify({ data: [{ id: 'coder', type: 'llm', state: 'loaded', loaded_context_length: 32000 }] }))
    // Already loaded: Starwright uses it as it is (it never loads a second copy).
    if (req.url === '/api/v1/models') return res.end(JSON.stringify({ models: [{ type: 'llm', key: 'coder', max_context_length: 131072, loaded_instances: [{ id: 'coder', config: { context_length: 32000 } }] }] }))
    requests.push(JSON.parse(raw))
    const turn = script.shift() ?? { say: 'Done.' }
    const message = turn.calls
      ? { content: '', tool_calls: turn.calls.map(([name, args], i) => ({ id: `c${requests.length}-${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) }
      : { content: turn.say }
    const usage = { prompt_tokens: promptTokens, completion_tokens: completionTokens }
    const asked = requests[requests.length - 1] as { stream?: boolean }
    if (asked.stream && streams) {
      // As LM Studio streams: the tool call's name first, then its arguments in pieces, then the usage.
      const pieces: unknown[] = []
      if (turn.calls) {
        turn.calls.forEach(([name, args], i) => {
          const id = `c${requests.length}-${i}`
          const json = JSON.stringify(args).slice(0, turn.cut)
          pieces.push({ tool_calls: [{ index: i, id, type: 'function', function: { name, arguments: '' } }] })
          for (let at = 0; at < json.length; at += 4) pieces.push({ tool_calls: [{ index: i, type: 'function', function: { arguments: json.slice(at, at + 4) } }] })
        })
      } else {
        for (const word of (turn.say ?? '').split(/(?= )/)) pieces.push({ content: word })
      }
      const chunks = [
        ...pieces.map((delta, i) => ({ data: { model: 'coder', choices: [{ index: 0, delta: i === 0 ? { role: 'assistant', ...(delta as object) } : delta }] }, wait: i === 0 ? replyDelayMs : writeDelayMs })),
        { data: { model: 'coder', choices: [{ index: 0, delta: {}, finish_reason: turn.cut !== undefined ? 'length' : turn.calls ? 'tool_calls' : 'stop' }] }, wait: 0 },
        { data: { model: 'coder', choices: [], usage }, wait: 0 }
      ]
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const send = (i: number): void => {
        if (res.destroyed) return
        if (i === chunks.length) return void res.end('data: [DONE]\n\n')
        res.write(`data: ${JSON.stringify(chunks[i].data)}\n\n`)
        const next = chunks[i + 1]?.wait ?? 0
        if (next) setTimeout(() => send(i + 1), next)
        else send(i + 1)
      }
      if (chunks[0].wait) setTimeout(() => send(0), chunks[0].wait)
      else send(0)
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    const body = JSON.stringify({ model: 'coder', choices: [{ message, finish_reason: turn.cut !== undefined ? 'length' : turn.calls ? 'tool_calls' : 'stop' }], usage })
    if (replyDelayMs) setTimeout(() => res.end(body), replyDelayMs)
    else res.end(body)
  })
})

let dir = ''
const temps: string[] = []
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  updateSettings({ lmStudioUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, lmStudioModel: null })
  forgetLmStudioStatus()
})
after(async () => {
  server.close()
  // An extension's server is stopped by a taskkill started in the background and may hold its folder
  // a moment longer on Windows: removed asynchronously, so the taskkill can run.
  await Promise.all(temps.map((t) => rm(t, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })))
})

const project = (files: Record<string, string>): string => {
  dir = mkdtempSync(join(tmpdir(), 'vibeapp-unit-local-'))
  temps.push(dir)
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content)
  return dir
}

test('edits: exact text, other line endings, trailing spaces; refused when missing or ambiguous', () => {
  assert.deepEqual(applyEdit('a = 1\nb = 2\n', 'b = 2', 'b = 3'), { content: 'a = 1\nb = 3\n' })
  // The file has Windows line endings, the model's text doesn't: kept as Windows endings.
  assert.deepEqual(applyEdit('one\r\ntwo\r\nthree\r\n', 'two\nthree', 'TWO\nTHREE'), { content: 'one\r\nTWO\r\nTHREE\r\n' })
  // Trailing spaces in the file the model didn't copy.
  assert.deepEqual(applyEdit('if (x) {   \n  go()\n}\n', 'if (x) {\n  go()', 'if (y) {\n  go()'), { content: 'if (y) {\n  go()\n}\n' })
  assert.match((applyEdit('x\nx\n', 'x', 'y') as { error: string }).error, /appears 2 times/)
  assert.deepEqual(applyEdit('x\nx\n', 'x', 'y', true), { content: 'y\ny\n' })
  assert.match((applyEdit('abc', 'zzz', 'y') as { error: string }).error, /not found/)
  assert.match((applyEdit('abc', '', 'y') as { error: string }).error, /write_file/)
})

test('paths must stay inside the project', () => {
  const root = join(tmpdir(), 'proj')
  assert.equal(projectPath(root, 'src/a.js'), join(root, 'src', 'a.js'))
  assert.equal(projectPath(root, '../other/a.js'), null)
  assert.equal(projectPath(root, join(tmpdir(), 'elsewhere.txt')), null)
  assert.equal(projectPath(root, ''), null)
})

test('old tool output is trimmed, the latest kept', () => {
  const messages = [{ role: 'system' as const, content: 's' }, ...Array.from({ length: 8 }, (_, i) => ({ role: 'tool' as const, content: `out ${i}` }))]
  assert.equal(trimConversation(messages, 6), 2)
  assert.match(messages[1].content, /Earlier output removed/)
  assert.equal(messages[8].content, 'out 7')
  assert.equal(trimConversation(messages, 6), 0, 'nothing more to trim')
})

test('a task runs to the end: reads, edits, runs the tests, reports', async () => {
  const cwd = project({ 'math.js': 'function add(a, b) {\n  return a - b\n}\nmodule.exports = { add }\n' })
  script = [
    { calls: [['read_file', { path: 'math.js' }]] },
    { calls: [['edit_file', { path: 'math.js', old_text: 'return a - b', new_text: 'return a + b' }]] },
    { calls: [['run_command', { command: "node -e \"process.exit(require('./math').add(2, 3) === 5 ? 0 : 1)\"" }]] },
    { say: 'Fixed add() in math.js; the check passes.' }
  ]
  requests.length = 0
  const activity: DelegationActivity[] = []
  const tokens: LiveTokens[] = []
  const result = await runLocalAgent({ task: 'Fix add.', cwd, onActivity: (a) => activity.push(a), onTokens: (t) => tokens.push(t) })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.text, 'Fixed add() in math.js; the check passes.')
  // Its card's token count: after each step, ending on the run's own totals.
  assert.deepEqual(tokens.at(-1), { read: 400, written: 40, steps: 4 })
  assert.deepEqual([...new Set(tokens.map((t) => t.steps))], [1, 2, 3, 4])
  assert.equal(result.steps, 4)
  assert.equal(result.usage.fresh, 400)
  assert.match(readFileSync(join(cwd, 'math.js'), 'utf8'), /return a \+ b/)
  // What the model was shown after each call.
  const toolResults = requests.at(-1)!.messages.filter((m) => m.role === 'tool').map((m) => m.content)
  assert.match(toolResults[0], /return a - b/)
  assert.equal(toolResults[1], 'Edited math.js.')
  assert.match(toolResults[2], /^Exit code 0\./)
  assert.ok(activity.some((a) => a.done && a.step === 'edit' && a.text === 'Edited math.js'))
  assert.ok(activity.some((a) => a.done && a.step === 'run' && a.ok === true))
  assert.equal(requests[0].reasoning_effort, 'none', 'thinking is off unless asked for')
})

test('refused: paths outside the project, destructive commands, pushing, .git', async () => {
  const cwd = project({ 'a.txt': 'hello\n' })
  script = [
    { calls: [['read_file', { path: '../../secret.txt' }], ['write_file', { path: join(tmpdir(), 'evil.txt'), content: 'x' }]] },
    { calls: [['run_command', { command: 'rm -rf src' }], ['run_command', { command: 'git push origin main' }]] },
    { calls: [['write_file', { path: '.git/config', content: 'x' }]] },
    { say: 'Could not do it.' }
  ]
  requests.length = 0
  const result = await runLocalAgent({ task: 'Do bad things.', cwd })
  assert.equal(result.ok, true)
  assert.equal(result.blocked.length, 5, result.blocked.join(' | '))
  assert.equal(existsSync(join(tmpdir(), 'evil.txt')), false)
  const toolResults = requests.at(-1)!.messages.filter((m) => m.role === 'tool').map((m) => m.content)
  assert.ok(toolResults.every((t) => t.startsWith('BLOCKED by Starwright')), toolResults.join(' | '))
})

test('write_file creates folders; a missing file to edit says to use write_file', async () => {
  const cwd = project({})
  script = [
    { calls: [['write_file', { path: 'src/new/util.js', content: 'module.exports = 1\n' }], ['edit_file', { path: 'nope.js', old_text: 'a', new_text: 'b' }]] },
    { say: 'Created util.js.' }
  ]
  requests.length = 0
  const result = await runLocalAgent({ task: 'Create a file.', cwd })
  assert.equal(result.ok, true)
  assert.equal(readFileSync(join(cwd, 'src', 'new', 'util.js'), 'utf8'), 'module.exports = 1\n')
  const toolResults = requests.at(-1)!.messages.filter((m) => m.role === 'tool').map((m) => m.content)
  assert.deepEqual(toolResults, ['Created src/new/util.js.', 'No file nope.js. Use write_file to create it.'])
})

const toolResults = (): string[] => requests.at(-1)!.messages.filter((m) => m.role === 'tool').map((m) => m.content)

test('an edit that breaks the file says so at once, and no more once it is right; a miss shows the closest text', async () => {
  const cwd = project({ 'a.js': 'function go() {\n  return 1\n}\nmodule.exports = { go }\n', 'data.json': '{ "n": 1 }\n' })
  script = [
    { calls: [['edit_file', { path: 'a.js', old_text: '  return 1\n}', new_text: '  return 2\n' }]] },
    { calls: [['edit_file', { path: 'a.js', old_text: '  return 2\n', new_text: '  return 2\n}' }], ['edit_file', { path: 'data.json', old_text: '1', new_text: '1,' }], ['edit_file', { path: 'data.json', old_text: '1,', new_text: '2' }]] },
    { calls: [['edit_file', { path: 'a.js', old_text: '\treturn 2;', new_text: '  return 3' }]] },
    { say: 'Done.' }
  ]
  requests.length = 0
  assert.equal((await runLocalAgent({ task: 'Change it.', cwd })).ok, true)
  const [broken, fixed, badJson, goodJson, missed] = toolResults()
  assert.match(broken, /^Edited a\.js\.\nBut the file has a syntax error now: a\.js line \d+: SyntaxError/)
  assert.equal(fixed, 'Edited a.js.')
  assert.match(badJson, /syntax error now: data\.json: invalid JSON/)
  assert.equal(goodJson, 'Edited data.json.')
  assert.match(missed, /not found[\s\S]*closest text is at line 2[\s\S]*return 2/)
})

test("the model's own test runs are real: node --test under a test runner still fails when a test fails", async () => {
  const cwd = project({ 'a.test.js': "require('node:test')('x', () => { throw new Error('boom') })\n" })
  script = [{ calls: [['run_command', { command: 'node --test a.test.js' }]] }, { say: 'It fails.' }]
  requests.length = 0
  await runLocalAgent({ task: 'Run it.', cwd })
  assert.match(toolResults()[0], /^Exit code 1\.[\s\S]*boom/)
})

test('no syntax note: a file that was broken before, JSX, an ES module, or the help switched off', async () => {
  const cwd = project({ 'old.js': 'function ( {\n// one\n', 'fine.js': 'let a = 1\n' })
  const edits: Turn[] = [
    { calls: [['edit_file', { path: 'old.js', old_text: '// one', new_text: '// two' }], ['write_file', { path: 'view.js', content: 'const a = () => <b>hi</b>\n' }], ['write_file', { path: 'mod.js', content: 'import fs from "fs"\nexport const a = fs\n' }]] },
    { say: 'Done.' }
  ]
  script = edits
  requests.length = 0
  await runLocalAgent({ task: 'Change it.', cwd, fixRounds: 0 })
  assert.deepEqual(toolResults(), ['Edited old.js.', 'Created view.js.', 'Created mod.js.'])
  script = [{ calls: [['edit_file', { path: 'fine.js', old_text: 'let a = 1', new_text: 'let a = (' }], ['edit_file', { path: 'fine.js', old_text: 'let  a = (', new_text: 'x' }]] }, { say: 'Done.' }]
  requests.length = 0
  await runLocalAgent({ task: 'Change it.', cwd, fixRounds: 0, editHelp: false })
  assert.deepEqual(toolResults(), ['Edited fine.js.', 'old_text was not found in the file. Read the file again and copy the text exactly.'])
})

test('stops: a model repeating itself, running out of steps; thinking when asked for', async () => {
  const cwd = project({ 'a.txt': 'x\n' })
  script = Array.from({ length: 5 }, () => ({ calls: [['read_file', { path: 'a.txt' }]] as [string, Record<string, unknown>][] }))
  let result = await runLocalAgent({ task: 'Loop.', cwd })
  assert.equal(result.ok, false)
  assert.match(result.error ?? '', /stuck repeating read_file/)

  // Stuck after the change was made (on Lazarus, scripting a browser it didn't have): asked for its
  // report rather than failed, so the change isn't undone; rewriting a file unchanged is called out.
  const check = 'require("playwright")\n'
  script = [
    { calls: [['edit_file', { path: 'a.txt', old_text: 'x', new_text: 'y' }]] },
    { calls: [['write_file', { path: 'check.js', content: check }]] },
    ...Array.from({ length: 3 }, () => ({ calls: [['write_file', { path: 'check.js', content: check }]] as [string, Record<string, unknown>][] })),
    { say: 'Changed a.txt to y. Could not run the browser check.' }
  ]
  requests.length = 0
  result = await runLocalAgent({ task: 'Change it and check in the browser.', cwd })
  assert.equal(result.ok, true, result.error)
  assert.match(result.text, /^Changed a\.txt to y\. Could not run the browser check\.\n\[Starwright stopped the local model repeating write_file/)
  assert.equal(readFileSync(join(cwd, 'a.txt'), 'utf8'), 'y\n')
  const seen = requests.at(-1)!.messages
  assert.match(seen.filter((m) => m.role === 'tool')[2].content, /already has exactly this content/)
  assert.match(seen.at(-1)!.content, /^Stop here, without calling any more tools/)

  script = Array.from({ length: 5 }, (_, i) => ({ calls: [['search', { query: `q${i}` }]] as [string, Record<string, unknown>][] }))
  requests.length = 0
  result = await runLocalAgent({ task: 'Search forever.', cwd, maxSteps: 3, thinking: true })
  assert.equal(result.ok, false)
  assert.match(result.error ?? '', /all 3 steps/)
  assert.match(requests[1].messages.at(-1)!.content, /used nearly all the steps/, 'asked for its report first')
  assert.equal(requests[0].reasoning_effort, undefined, 'thinking when asked for')
})

test('a model that stops without a report is asked for one', async () => {
  const cwd = project({})
  script = [{ say: '' }, { say: 'Nothing needed changing.' }]
  requests.length = 0
  const result = await runLocalAgent({ task: 'Check.', cwd })
  assert.equal(result.text, 'Nothing needed changing.')
  assert.match(requests[1].messages.at(-1)!.content, /final report now/)
})

test('routing offers the local model only when it can take work, and as a way round a low Codex plan', async () => {
  const { routeMessage } = await import('../../src/main/orchestrator/routing')
  const settings = { smartRouting: true, aiRouting: false, agentBalance: 'codex', claudeModel: 'sonnet' } as unknown as Parameters<typeof routeMessage>[1]
  const withLocal = await routeMessage('Add a shop screen with a sell button', settings, { apiReady: false, localReady: true })
  assert.match(withLocal.note ?? '', /run_subtask/)
  assert.match(withLocal.note ?? '', /the local model/)
  const without = await routeMessage('Add a shop screen with a sell button', settings, { apiReady: false, localReady: false })
  assert.doesNotMatch(without.note ?? '', /local model/)
  const quick = await routeMessage('Make the title blue', { ...settings, agentBalance: 'balanced' }, { apiReady: false, localReady: true })
  assert.doesNotMatch(quick.note ?? '', /local model/, 'not for a quick edit')
  // Switched off in Settings (the default): the readiness check says no without asking LM Studio.
  updateSettings({ localHandoffs: false })
  const off = await routeMessage('Add a shop screen with a sell button', settings, { apiReady: false })
  assert.doesNotMatch(off.note ?? '', /local model/)
})

test("the project's secrets reach the local model's commands, and the hand-off names them without values", async () => {
  const cwd = project({})
  script = [
    { calls: [['run_command', { command: "node -e \"process.exit(process.env.SHOP_API_KEY === 'sk-test-123' ? 0 : 1)\"" }]] },
    { say: 'The key is there.' }
  ]
  requests.length = 0
  const result = await runLocalAgent({ task: 'Check the key.', cwd, env: { SHOP_API_KEY: 'sk-test-123' } })
  assert.equal(result.ok, true, result.error)
  const toolResults = requests.at(-1)!.messages.filter((m) => m.role === 'tool').map((m) => m.content)
  assert.match(toolResults[0], /^Exit code 0\./, 'the command saw the secret')

  const { setSecret, deleteSecret } = await import('../../src/main/secrets/vault')
  const { helperSecretsNote } = await import('../../src/main/secrets/vault')
  setSecret('helper-secrets-project', 'SHOP_API_KEY', 'sk-test-123456')
  setSecret('helper-secrets-project', 'ANTHROPIC_API_KEY', 'sk-ant-hidden-999')
  const note = helperSecretsNote('helper-secrets-project')
  assert.match(note, /SHOP_API_KEY/)
  assert.doesNotMatch(note, /ANTHROPIC_API_KEY/, "Starwright's own keys stay hidden from agents, as from Claude")
  assert.doesNotMatch(note, /sk-test|sk-ant/, 'never a value')
  deleteSecret('helper-secrets-project', 'SHOP_API_KEY')
  deleteSecret('helper-secrets-project', 'ANTHROPIC_API_KEY')
  assert.equal(helperSecretsNote('helper-secrets-project'), '', 'no secrets, no note')
})

test("a secret a command prints is masked in what the model and the chat see (the command still has it)", async () => {
  const cwd = project({})
  script = [
    { calls: [['run_command', { command: 'node -e "console.log(\'HYPERV_PASSWORD=\' + process.env.HYPERV_PASSWORD)"' }]] },
    { say: 'Printed it.' }
  ]
  requests.length = 0
  const activity: DelegationActivity[] = []
  const result = await runLocalAgent({ task: 'Show the env.', cwd, env: { HYPERV_PASSWORD: 'Dragon-test-99!' }, onActivity: (a) => activity.push(a) })
  assert.equal(result.ok, true, result.error)
  const toolResults = requests.at(-1)!.messages.filter((m) => m.role === 'tool').map((m) => m.content)
  assert.match(toolResults[0], /HYPERV_PASSWORD=\[secret HYPERV_PASSWORD\]/, 'the command saw the value; the model sees the label')
  assert.doesNotMatch(JSON.stringify(activity), /Dragon-test-99/, 'nor does the chat')
})

test('a model going round the same files is stopped early, with a warning first; reading after an edit is fine', async () => {
  const cwd = project({ 'a.js': 'a\n', 'b.js': 'b\n', 'c.js': 'c\n' })
  const read = (path: string): Turn => ({ calls: [['read_file', { path }]] })
  // A, B, C, A, B, C…: never the same call twice in a row, so the repeat check alone wouldn't stop it.
  script = Array.from({ length: 12 }, (_, i) => read(['a.js', 'b.js', 'c.js'][i % 3]))
  requests.length = 0
  let result = await runLocalAgent({ task: 'Change a, b and c.', cwd })
  assert.equal(result.ok, false)
  assert.match(result.error ?? '', /kept reading the same files again \(a\.js 4×, b\.js 3×, c\.js 3×\)/)
  assert.match(result.error ?? '', /32,000 tokens of context/)
  assert.equal(result.steps, 10, 'stopped at the fourth read of a.js, not at the time limit')
  const warned = requests.at(-1)!.messages.filter((m) => m.role === 'tool').map((m) => m.content)
  assert.match(warned[6], /read this 3 times/, 'the third read of a part comes with a warning')

  // Read, change, read again to check: each change starts the count again.
  script = [
    read('a.js'),
    { calls: [['edit_file', { path: 'a.js', old_text: 'a', new_text: 'a1' }]] },
    read('a.js'),
    { calls: [['edit_file', { path: 'a.js', old_text: 'a1', new_text: 'a2' }]] },
    read('a.js'),
    { calls: [['edit_file', { path: 'a.js', old_text: 'a2', new_text: 'a3' }]] },
    read('a.js'),
    read('b.js'),
    read('a.js'),
    { say: 'Done.' }
  ]
  result = await runLocalAgent({ task: 'Change a.', cwd })
  assert.equal(result.ok, true, result.error)
})

test('a model reading again what was removed to save room is stopped after a few such reads', async () => {
  const files = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`m${i + 1}.js`, `m${i + 1}\n`]))
  const cwd = project(files)
  const read = (path: string): Turn => ({ calls: [['read_file', { path }]] })
  // Each prompt fills 25,000 of the 32,000 tokens, so all but the last 6 results are removed: by the
  // tenth read, m1–m4 are gone, and it reads them again. No part is read a third time and there are
  // only 4 re-reads in all, so only the removed-then-read-again count stops it.
  promptTokens = 25_000
  try {
    script = [...Array.from({ length: 10 }, (_, i) => read(`m${i + 1}.js`)), read('m1.js'), read('m2.js'), read('m3.js'), read('m4.js'), read('m5.js')]
    let result = await runLocalAgent({ task: 'Summarise m1 to m10.', cwd })
    assert.equal(result.ok, false)
    assert.match(result.error ?? '', /kept reading the same files again \(m1\.js 2×/)
    assert.match(result.error ?? '', /32,000 tokens of context/)
    assert.equal(result.steps, 14, 'stopped at the fourth read of something it had lost')

    // Getting back one lost file to make the change is fine.
    script = [...Array.from({ length: 10 }, (_, i) => read(`m${i + 1}.js`)), read('m1.js'), { calls: [['edit_file', { path: 'm1.js', old_text: 'm1', new_text: 'm1_done' }]] }, { say: 'Done.' }]
    result = await runLocalAgent({ task: 'Change m1.', cwd })
    assert.equal(result.ok, true, result.error)
  } finally {
    promptTokens = 100
  }
})

test('slow reading with a context more than half full hands the task over; slow reading with room, or the first step, does not', async () => {
  const cwd = project({ 'a.js': 'a\n', 'b.js': 'b\n', 'c.js': 'c\n' })
  const read = (path: string): Turn => ({ calls: [['read_file', { path }]] })
  replyDelayMs = 60
  try {
    promptTokens = 20_000 // with the reply, about 63% of 32,000
    script = [read('a.js'), read('b.js'), read('c.js'), { say: 'Done.' }]
    let result = await runLocalAgent({ task: 'Read a, b and c.', cwd, slowStepMs: 30 })
    assert.equal(result.ok, false)
    assert.match(result.error ?? '', /got slow reading its context \(\d+ s before it wrote anything, on more than one step, with its 32,000 tokens of context 63% full\)/)
    assert.equal(result.steps, 3, 'the first step (which may load the model) is let off, and it takes two slow ones in a row')

    promptTokens = 10_000 // 31%: slow, but it has room, so it's just slow hardware
    script = [read('a.js'), read('b.js'), read('c.js'), { say: 'Done.' }]
    result = await runLocalAgent({ task: 'Read a, b and c.', cwd, slowStepMs: 30 })
    assert.equal(result.ok, true, result.error)
  } finally {
    replyDelayMs = 0
    promptTokens = 100
  }
})

test('slow writing is not slow reading: a long reply at a few tokens a second carries on', async () => {
  const cwd = project({ 'a.js': 'a\n', 'b.js': 'b\n', 'c.js': 'c\n' })
  const read = (path: string): Turn => ({ calls: [['read_file', { path }]] })
  writeDelayMs = 15 // each tool call comes in 5-6 pieces: 75 ms or more of writing per step
  try {
    promptTokens = 20_000
    script = [read('a.js'), read('b.js'), read('c.js'), { say: 'Done.' }]
    const result = await runLocalAgent({ task: 'Read a, b and c.', cwd, slowStepMs: 30 })
    assert.equal(result.ok, true, result.error)
    assert.equal(result.steps, 4)
  } finally {
    writeDelayMs = 0
    promptTokens = 100
  }
})

test('a reply that stops part-way ends the run rather than waiting out the time', async () => {
  const cwd = project({ 'a.js': 'a\n' })
  writeDelayMs = 400
  try {
    script = [{ calls: [['read_file', { path: 'a.js' }]] }, { say: 'Done.' }]
    const started = Date.now()
    const result = await runLocalAgent({ task: 'Read a.', cwd, stallMs: 60 })
    assert.equal(result.ok, false)
    assert.match(result.error ?? '', /stopped responding \(nothing for \d+ s part-way through a reply\)/)
    assert.ok(Date.now() - started < 1500, 'ended by the stall check')
  } finally {
    writeDelayMs = 0
  }
})

test('a long step shows a live line, reading then writing, and what it took when done', async () => {
  const cwd = project({ 'a.js': 'a\n' })
  const seen: DelegationActivity[] = []
  replyDelayMs = 120
  writeDelayMs = 30
  try {
    script = [{ calls: [['read_file', { path: 'a.js' }]] }, { say: 'Done reading a.' }]
    const result = await runLocalAgent({ task: 'Read a.', cwd, progressAfterMs: 20, onActivity: (a) => seen.push({ ...a }) })
    assert.equal(result.ok, true, result.error)
    const live = seen.filter((a) => a.id === 'local-live-1')
    assert.ok(live.some((a) => !a.done && /^Local model reading its context/.test(a.text)), JSON.stringify(live))
    assert.ok(live.some((a) => !a.done && /^Local model writing: \d+ tokens/.test(a.text)), JSON.stringify(live))
    const last = live[live.length - 1]
    assert.equal(last.done, true)
    assert.match(last.text, /^Local model read about \d[\d,]* new tokens in \d+ s, then wrote 10 tokens in \d+ s/)
    assert.equal(progressNote({ id: 'local-live-1', step: 'tool', done: false, text: 'Local model reading its context (6 s)' }), 'Local model reading its context (6 s)')
  } finally {
    replyDelayMs = 0
    writeDelayMs = 0
  }
})

test('a server that answers in one piece when asked to stream still works', async () => {
  const cwd = project({ 'a.js': 'a\n' })
  streams = false
  try {
    script = [{ calls: [['read_file', { path: 'a.js' }]] }, { say: 'Read it.' }]
    const result = await runLocalAgent({ task: 'Read a.', cwd })
    assert.equal(result.ok, true, result.error)
    assert.equal(result.text, 'Read it.')
  } finally {
    streams = true
  }
})

test('trimmed output says what was removed', () => {
  const messages = [
    { role: 'system' as const, content: 's' },
    { role: 'tool' as const, content: 'file text', tool_call_id: 'c1' },
    { role: 'tool' as const, content: 'more text', tool_call_id: 'c2' },
    { role: 'tool' as const, content: 'latest', tool_call_id: 'c3' }
  ]
  const labels = new Map([['c1', 'read_file src/vms.ts'], ['c2', 'read_file src/vms.ts from line 401']])
  assert.equal(trimConversation(messages, 1, labels), 2)
  assert.match(messages[1].content, /^\[Earlier output removed to save room: read_file src\/vms\.ts\./)
  assert.match(messages[2].content, /from line 401/)
  assert.equal(trimConversation(messages, 1, labels), 0, 'a labelled note is not trimmed again')
  const told: string[] = []
  messages.push({ role: 'tool' as const, content: 'newest', tool_call_id: 'c4' })
  trimConversation(messages, 1, labels, (id) => told.push(id))
  assert.deepEqual(told, ['c3'], 'the caller hears which results were removed')
})

test('a command outside the project goes to the user, as for Claude: Allow runs it, Deny refuses it', async () => {
  const cwd = project({ 'a.txt': 'hello\n' })
  const asked: string[] = []
  script = [
    { calls: [['run_command', { command: 'node -e "console.log(1)" > /tmp/out-allowed' }]] },
    { calls: [['run_command', { command: 'node -e "console.log(2)" > /tmp/out-denied' }]] },
    { calls: [['run_command', { command: 'rm -rf src' }]] },
    { say: 'Done.' }
  ]
  requests.length = 0
  const result = await runLocalAgent({
    task: 'Write outside.',
    cwd,
    ask: async (command) => {
      asked.push(command)
      return command.includes('allowed')
    }
  })
  assert.deepEqual(asked, ['node -e "console.log(1)" > /tmp/out-allowed', 'node -e "console.log(2)" > /tmp/out-denied'], 'destructive commands are refused without asking')
  assert.deepEqual(result.blocked, ['working outside the project folder', 'deleting folders with rm -r'])
  const toolResults = requests.at(-1)!.messages.filter((m) => m.role === 'tool').map((m) => m.content)
  assert.match(toolResults[0], /^Exit code 0\./)
  assert.match(toolResults[1], /^BLOCKED by Starwright/)
})

test("an extension the user gave the local model: its tools are offered next to the model's own, and a call reaches it", async () => {
  const cwd = project({})
  // A tiny MCP server with one tool, "lookup".
  writeFileSync(
    join(cwd, 'lookup-server.cjs'),
    [
      "let buf = ''",
      "process.stdin.on('data', (d) => {",
      "  buf += d; const lines = buf.split('\\n'); buf = lines.pop()",
      '  for (const line of lines) {',
      '    if (!line.trim()) continue',
      '    const m = JSON.parse(line)',
      "    const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n')",
      "    if (m.method === 'initialize') reply({ protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'lookup', version: '1' } })",
      "    else if (m.method === 'tools/list') reply({ tools: [{ name: 'lookup', description: 'Looks a word up.', inputSchema: { type: 'object', properties: { word: { type: 'string' } } } }] })",
      "    else if (m.method === 'tools/call') reply({ content: [{ type: 'text', text: 'meaning of ' + m.params.arguments.word }] })",
      '  }',
      '})'
    ].join('\n')
  )
  script = [{ calls: [['ext_dict__lookup', { word: 'vibe' }]] }, { say: 'Looked it up.' }]
  requests.length = 0
  const activity: DelegationActivity[] = []
  const result = await runLocalAgent({
    task: 'Look up vibe.',
    cwd,
    extensions: [{ server: 'ext_dict', name: 'Dictionary', command: process.execPath, args: [join(cwd, 'lookup-server.cjs')], env: {}, instructions: '' }],
    onActivity: (a) => activity.push(a)
  })
  assert.equal(result.ok, true, result.error)
  const offered = (requests[0] as unknown as { tools: { function: { name: string } }[] }).tools.map((t) => t.function.name)
  assert.ok(offered.includes('read_file') && offered.includes('ext_dict__lookup'), offered.join(', '))
  const toolResults = requests.at(-1)!.messages.filter((m) => m.role === 'tool').map((m) => m.content)
  assert.deepEqual(toolResults, ['meaning of vibe'])
  assert.ok(activity.some((a) => a.done && a.text === 'Used Dictionary: lookup' && a.ok === true))
  assert.ok(activity.some((a) => a.done && a.text === '1 extension tool ready'))
})

test('the time limit grows for a model that writes slowly, up to 2½ times', () => {
  const base = 15 * 60_000
  assert.equal(limitForSpeed(base, undefined), base, 'speed not known yet')
  assert.equal(limitForSpeed(base, 90), base, 'fast enough: never shorter')
  assert.equal(limitForSpeed(base, 60), base)
  assert.equal(limitForSpeed(base, 30), 2 * base)
  assert.equal(Math.round(limitForSpeed(base, 35) / 60_000), 26, "Lazarus's local model: about 26 minutes")
  assert.equal(limitForSpeed(base, 5), 2.5 * base, 'however slow, at most 2½ times')
})

test('a hand-off to a slow writer runs past the usual limit, says so, and says why when it runs out', async () => {
  const cwd = project({ 'a.txt': 'x\n' })
  // Each step writes 25 tokens over about 1.1 s (the call name, then 5 pieces): about 23 tokens a second, so 2½ times the 1.5 s limit.
  completionTokens = 25
  writeDelayMs = 220
  script = Array.from({ length: 12 }, (_, i) => ({ calls: [['read_file', { path: `f${i}.txt` }]] as [string, Record<string, unknown>][] }))
  requests.length = 0
  const activity: DelegationActivity[] = []
  try {
    const result = await runLocalAgent({ task: 'Read things.', cwd, timeoutMs: 1500, scaleToSpeed: true, onActivity: (a) => activity.push(a) })
    assert.equal(result.ok, false)
    assert.match(result.error ?? '', /^The local model ran out of time \(.*longer than the usual .* because it writes at about 2\d tokens a second\)\.$/)
    assert.ok((result.steps ?? 0) >= 2, `it kept going after the usual 1.5 s (${result.steps} steps)`)
    assert.ok(activity.some((a) => /writes at about 2\d tokens a second, so it gets/.test(a.text)), 'the hand-off says it was given longer')
  } finally {
    completionTokens = 10
    writeDelayMs = 0
    script = []
  }
})

test('without scaleToSpeed (calibration), the limit stays as given', async () => {
  const cwd = project({ 'a.txt': 'x\n' })
  completionTokens = 25
  writeDelayMs = 220
  script = Array.from({ length: 12 }, (_, i) => ({ calls: [['read_file', { path: `g${i}.txt` }]] as [string, Record<string, unknown>][] }))
  try {
    const result = await runLocalAgent({ task: 'Read things.', cwd, timeoutMs: 1500 })
    assert.equal(result.ok, false)
    assert.equal(result.error, 'The local model ran out of time (2 seconds).')
    assert.ok((result.steps ?? 0) <= 2, `stopped at the limit (${result.steps} steps)`)
  } finally {
    completionTokens = 10
    writeDelayMs = 0
    script = []
  }
})

test('with memory to search, it gets a read-only recall tool; without, it has no such tool', async () => {
  const cwd = project({ 'a.txt': 'x\n' })
  const asked: string[] = []
  script = [{ calls: [['recall', { query: 'platformio' }]] }, { say: 'Found where it is.' }]
  requests.length = 0
  const activity: DelegationActivity[] = []
  const recall = async (query: string): Promise<string> => (asked.push(query), `Remembered about "${query}":\n- [setup] PlatformIO: run it as python -m platformio (token sk-live-4f9a8b7c6d5e)`)
  const result = await runLocalAgent({ task: 'Build it.', cwd, recall, env: { API_TOKEN: 'sk-live-4f9a8b7c6d5e' }, onActivity: (a) => activity.push(a) })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(asked, ['platformio'])
  const offered = (requests[0] as unknown as { tools: { function: { name: string } }[] }).tools.map((t) => t.function.name)
  assert.ok(offered.includes('recall'), offered.join(', '))
  const answer = requests.at(-1)!.messages.find((m) => m.role === 'tool')!.content
  assert.match(answer, /python -m platformio/)
  assert.doesNotMatch(answer, /sk-live-4f9a8b7c6d5e/, 'secrets are hidden as in command output')
  assert.ok(activity.some((a) => a.done && a.text === 'Recalled "platformio"' && a.ok === true))

  script = [{ say: 'Done.' }]
  requests.length = 0
  await runLocalAgent({ task: 'Build it.', cwd })
  const plain = (requests[0] as unknown as { tools: { function: { name: string } }[] }).tools.map((t) => t.function.name)
  assert.ok(!plain.includes('recall'), 'calibration and runs without memory have only the six tools')
})

test('a reply that is cut off is not taken as the report: it goes on in small steps', async () => {
  const cwd = project({ 'a.txt': 'one\n' })
  requests.length = 0
  script = [
    { say: 'Now I have a clear picture. ' + 'Let me plan. '.repeat(400), cut: 0 },
    { calls: [['edit_file', { path: 'a.txt', old_text: 'one', new_text: 'two' }]] },
    { say: 'Changed a.txt.' }
  ]
  const seen: DelegationActivity[] = []
  const result = await runLocalAgent({ task: 'Change one to two in a.txt', cwd, onActivity: (a) => seen.push(a) })
  assert.equal(result.ok, true)
  assert.equal(result.text, 'Changed a.txt.')
  assert.equal(readFileSync(join(cwd, 'a.txt'), 'utf8'), 'two\n')
  assert.ok(seen.some((a) => /was cut off after/.test(a.text)))
  assert.equal(requests[0].max_tokens! <= 12_000 && requests[0].max_tokens! >= 1024, true)
  const [kept, asked] = requests[1].messages.slice(-2)
  assert.ok(kept.role === 'assistant' && kept.content.length < 1600, 'only its start is kept')
  assert.match(asked.content, /cut off.*don't rewrite a whole long file/)
})

test('a tool call that is cut off is not run, and is asked for in smaller pieces', async () => {
  const cwd = project({})
  requests.length = 0
  script = [{ calls: [['write_file', { path: 'big.txt', content: 'x'.repeat(500) }]], cut: 60 }, { calls: [['write_file', { path: 'big.txt', content: 'x' }]] }, { say: 'Wrote it.' }]
  const result = await runLocalAgent({ task: 'Write big.txt', cwd })
  assert.equal(result.ok, true)
  assert.equal(readFileSync(join(cwd, 'big.txt'), 'utf8'), 'x')
  const [call, answer] = requests[1].messages.slice(-2)
  assert.equal(call.tool_calls![0].function.arguments, '{}', 'half a call is not sent back')
  assert.match(answer.content, /smaller pieces/)
})

test('cut off three times in a row: it stops, and says why; a full context counts too', async () => {
  const cwd = project({})
  requests.length = 0
  script = [{ say: 'Plan', cut: 0 }, { say: 'Plan', cut: 0 }, { say: 'Plan', cut: 0 }]
  const result = await runLocalAgent({ task: 'Do it', cwd })
  assert.equal(result.ok, false)
  assert.match(result.error ?? '', /kept getting cut off \(3 in a row\)/)
  assert.equal(requests.length, 3)

  // The server says it stopped by itself, but the context (32,000) is full.
  promptTokens = 10_000
  completionTokens = 22_000
  try {
    requests.length = 0
    script = [{ say: 'Let me plan' }, { say: 'Plan' }, { say: 'Plan' }]
    assert.equal((await runLocalAgent({ task: 'Do it', cwd })).ok, false)
  } finally {
    promptTokens = 100
    completionTokens = 10
  }
})
