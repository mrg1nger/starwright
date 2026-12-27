import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { rm } from 'fs/promises'
import { createServer } from 'http'
import type { AddressInfo } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import { forgetLmStudioStatus } from '../../src/main/cli/lmStudio'
import { PROBES_NOTED, PROBES_TO_WRAP_UP, commandSubject, runLocalAgent } from '../../src/main/local/localAgent'
import { projectTestsNow, testTail } from '../../src/main/review/checks'
import { updateSettings } from '../../src/main/settings/store'

// The local model's work is checked before its report is accepted: what fails is sent back to it.

type Turn = { say?: string; calls?: [string, Record<string, unknown>][] }
let script: Turn[] = []
const requests: { messages: { role: string; content: string }[]; reasoning_effort?: string }[] = []

const server = createServer((req, res) => {
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', () => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (req.url === '/api/v0/models') return res.end(JSON.stringify({ data: [{ id: 'coder', type: 'llm', state: 'loaded', loaded_context_length: 32000 }] }))
    if (req.url === '/api/v1/models') return res.end(JSON.stringify({ models: [{ type: 'llm', key: 'coder', max_context_length: 131072, loaded_instances: [{ id: 'coder', config: { context_length: 32000 } }] }] }))
    requests.push(JSON.parse(raw))
    const turn = script.shift() ?? { say: 'Done.' }
    const message = turn.calls
      ? { content: '', tool_calls: turn.calls.map(([name, args], i) => ({ id: `c${requests.length}-${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) }
      : { content: turn.say }
    res.end(JSON.stringify({ model: 'coder', choices: [{ message, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10 } }))
  })
})

const temps: string[] = []
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  updateSettings({ lmStudioUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, lmStudioModel: null })
  forgetLmStudioStatus()
})
after(async () => {
  server.close()
  await Promise.all(temps.map((t) => rm(t, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })))
})

/** A project whose npm test passes when value.js exports `want`. */
function project(value: number, want: number): string {
  const dir = mkdtempSync(join(tmpdir(), 'vibeapp-unit-fix-'))
  temps.push(dir)
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'p', scripts: { test: 'node check.js' } }))
  writeFileSync(join(dir, 'check.js'), `const v = require('./value'); if (v !== ${want}) { console.error('value is ' + v + ', expected ${want}'); process.exit(1) }\n`)
  writeFileSync(join(dir, 'value.js'), `module.exports = ${value}\n`)
  return dir
}

const set = (value: string | number): Turn => ({ calls: [['write_file', { path: 'value.js', content: `module.exports = ${value}\n` }]] })
const run = (cwd: string, extra = {}): ReturnType<typeof runLocalAgent> => {
  requests.length = 0
  return runLocalAgent({ task: 'Set the value.', cwd, ...extra })
}

test('work that fails the checks is sent back, with what failed, until it passes; thinking for that only when asked', async () => {
  const cwd = project(1, 1)
  script = [set(2), { say: 'All done.' }, set(1), { say: 'Fixed it.' }]
  const result = await run(cwd)
  assert.equal(result.ok, true, result.error)
  assert.equal(result.fixRounds, 1)
  assert.match(result.text, /^Fixed it\.\n\[The checks failed at first, so Starwright sent the work back 1 time; they pass now\.\]$/)
  const asked = requests[2].messages.at(-1)!
  assert.equal(asked.role, 'user')
  assert.match(asked.content, /value is 2, expected 1/)
  assert.doesNotMatch(asked.content, /already failing before/)
  assert.deepEqual(requests.map((r) => r.reasoning_effort), ['none', 'none', 'none', 'none'])

  script = [set(2), { say: 'All done.' }, set(1), { say: 'Fixed it.' }]
  await run(cwd, { thinkWhenFixing: true })
  assert.deepEqual(requests.map((r) => r.reasoning_effort), ['none', 'none', undefined, undefined])
})

test('still failing after three goes, or sent back and nothing done about it: the hand-off fails', async () => {
  const cwd = project(1, 1)
  script = [set(2), { say: 'a' }, set(3), { say: 'b' }, set(4), { say: 'c' }, set(5), { say: 'd' }]
  let result = await run(cwd)
  assert.equal(result.ok, false)
  assert.equal(result.fixRounds, 3)
  assert.match(result.error ?? '', /couldn't get its change past the checks \(sent back 3 times\)[^]*value is 5/)
  assert.equal(result.text, 'd')

  writeFileSync(join(cwd, 'value.js'), 'module.exports = 1\n')
  script = [set(2), { say: 'Done.' }, { say: 'It really is done.' }]
  result = await run(cwd)
  assert.equal(result.ok, false)
  assert.equal(result.fixRounds, 1)
  assert.equal(requests.length, 3)
})

test('tests that failed before it started: told so, and not failed for leaving them', async () => {
  const cwd = project(1, 9)
  script = [set(2), { say: 'Done.' }, { say: 'That failure was there before and is something else.' }]
  let result = await run(cwd)
  assert.equal(result.ok, true, result.error)
  assert.match(requests[2].messages.at(-1)!.content, /already failing before you changed anything/)
  assert.match(result.text, /fail, as they did before this task/)

  // Fixing them was the task: sent back until they pass.
  script = [set(3), { say: 'Done.' }, set(9), { say: 'Now it passes.' }]
  result = await run(cwd)
  assert.equal(result.ok, true, result.error)
  assert.match(result.text, /they pass now/)
})

test('syntax errors are caught without a test script; docs and reading run no checks; it can be off', async () => {
  const cwd = project(1, 1)
  writeFileSync(join(cwd, 'package.json'), '{}')
  script = [set('{'), { say: 'Done.' }, set(2), { say: 'Fixed.' }]
  let result = await run(cwd)
  assert.match(requests[2].messages.at(-1)!.content, /syntax error in value\.js/)
  assert.equal(result.ok, true)

  const failing = project(1, 2)
  script = [{ calls: [['write_file', { path: 'README.md', content: '# Hi\n' }]] }, { say: 'Wrote it.' }]
  result = await run(failing)
  assert.deepEqual([result.ok, result.text, requests.length], [true, 'Wrote it.', 2])

  script = [set(5), { say: 'Done.' }]
  result = await run(failing, { fixRounds: 0 })
  assert.deepEqual([result.ok, result.text, requests.length], [true, 'Done.', 2])
  assert.equal(readFileSync(join(failing, 'value.js'), 'utf8'), 'module.exports = 5\n')
})

test('time spent on the checks is not taken from the model', async () => {
  const cwd = project(1, 1)
  writeFileSync(join(cwd, 'check.js'), `setTimeout(() => process.exit(require('./value') === 1 ? 0 : 1), 1500)\n`)
  script = [set(2), { say: 'Done.' }, set(1), { say: 'Fixed.' }]
  const result = await run(cwd, { timeoutMs: 2000 })
  assert.equal(result.ok, true, result.error)
})

test('what is kept of a failing test run is the failure, not the runner\'s own stack', async () => {
  const stack = Array.from({ length: 20 }, () => '    at Test.run (node:internal/test_runner/test:1160:12)').join('\n')
  const kept = testTail(`Expected 5, got 4\n    at sum (C:\\p\\sum.test.js:4:3)\n${stack}\n    at async Promise.all (node:internal/x)\n`)
  assert.equal(kept, 'Expected 5, got 4\n    at sum (C:\\p\\sum.test.js:4:3)')
  assert.equal(await projectTestsNow(project(1, 2)), 'failed')
  const aborted = AbortSignal.abort()
  assert.equal(await projectTestsNow(project(1, 1), aborted), 'unknown')
})

test('with memory to search, the model is told to use recall, and a failed command brings up what memory holds about it, once', async () => {
  const cwd = project(1, 1)
  const asked: string[] = []
  const recall = async (query: string): Promise<string> => {
    asked.push(query)
    return query === 'npm test' ? `Remembered about "${query}":\n- [procedure] Run the tests with npm test -- --runInBand here.` : `Nothing remembered matches "${query}".`
  }
  script = [
    { calls: [['run_command', { command: 'npm test -- --bad' }]] },
    { calls: [['run_command', { command: 'cd sub && npm test' }]] },
    { calls: [['run_command', { command: 'qb64pe -x game.bas' }]] },
    { say: 'Done.' }
  ]
  writeFileSync(join(cwd, 'value.js'), 'module.exports = 2\n') // so npm test fails
  await run(cwd, { recall, fixRounds: 0 })
  assert.match(requests[0].messages[0].content, /use recall with a few words/)
  const results = requests.slice(1).map((r) => r.messages.at(-1)!.content)
  assert.match(results[0], /Exit code 1[\s\S]*Starwright's memory, looked up because this failed:\nRemembered about "npm test"[\s\S]*--runInBand/)
  assert.doesNotMatch(results[1], /Starwright's memory/, 'once per subject in a run')
  assert.doesNotMatch(results[2], /Starwright's memory/, 'nothing remembered: nothing added')
  assert.deepEqual(asked, ['npm test', 'qb64pe'])

  script = [{ say: 'Done.' }]
  await run(cwd, { fixRounds: 0 })
  assert.doesNotMatch(requests[0].messages[0].content, /recall/, 'no memory, no mention of it')
})

test('what a failed command was doing, in a few words to search memory for', () => {
  assert.equal(commandSubject('npm test'), 'npm test')
  assert.equal(commandSubject('cd firmware && PLATFORMIO_CORE_DIR=/x pio run -e esp32'), 'pio run')
  assert.equal(commandSubject('C:/qb64pe/qb64pe.exe -x -c ASCII_RUNNER.bas'), 'qb64pe')
  assert.equal(commandSubject('python -m pytest tests'), 'python pytest')
  assert.equal(commandSubject('node scripts/check.mjs'), 'node')
  assert.equal(commandSubject('cd only'), null)
})

const probe = (i: number): Turn => ({ calls: [['run_command', { command: `node -e "console.log(${i})"` }]] })

test('command after command without changing the project: a note, then it is asked for its report, and what it found goes to the next agent', async () => {
  const cwd = project(2, 1)
  // Scratch files don't count as changing the project.
  script = [{ calls: [['write_file', { path: '_probe.mjs', content: 'console.log(1)\n' }]] }, ...Array.from({ length: PROBES_TO_WRAP_UP }, (_, i) => probe(i)), { say: 'The bounce flips vy twice at a corner; I could not fix it.' }]
  const result = await run(cwd, { fixRounds: 0 })
  assert.equal(result.ok, false)
  assert.match(result.error ?? '', /asked for its report because it ran 16 commands in a row without changing the project/)
  assert.equal(result.text, 'The bounce flips vy twice at a corner; I could not fix it.')
  const noted = requests[PROBES_NOTED + 1].messages.at(-1)!.content
  assert.match(noted, /that's 10 commands in a row without a change to the project/)
  const asked = requests[PROBES_TO_WRAP_UP + 1].messages.at(-1)!
  assert.equal(asked.role, 'user')
  assert.match(asked.content, /You have run 16 commands in a row[\s\S]*what you found out/)
})

test('asked for its report after making a change that passes the checks: kept, with a note for Claude; still calling tools: failed', async () => {
  const cwd = project(2, 1)
  script = [set(1), ...Array.from({ length: PROBES_TO_WRAP_UP }, (_, i) => probe(i)), { say: 'Set the value to 1. Did not get to the docs.' }]
  const kept = await run(cwd)
  assert.equal(kept.ok, true, kept.error)
  assert.match(kept.text, /^Set the value to 1\. Did not get to the docs\.\n\[Starwright asked the local model for this report because it ran 16 commands/)

  script = [...Array.from({ length: PROBES_TO_WRAP_UP }, (_, i) => probe(i)), probe(99)]
  const ignored = await run(project(1, 1), { fixRounds: 0 })
  assert.equal(ignored.ok, false)
  assert.match(ignored.error ?? '', /didn't stop when asked for its report/)
})

test('a job that is commands (a server to inspect) is not stopped for changing no files, nor are commands on another machine', async () => {
  const many = Array.from({ length: PROBES_TO_WRAP_UP + 4 }, (_, i) => probe(i))
  script = [...many, { say: 'The server runs Ubuntu 26.04; everything is healthy.' }]
  const job = await run(project(1, 1), { commandJob: true })
  assert.equal(job.ok, true, job.error)
  assert.equal(job.text, 'The server runs Ubuntu 26.04; everything is healthy.')
  assert.ok(!requests.some((r) => /commands in a row/.test(r.messages.at(-1)!.content)), 'no note either')
})

test('nearly out of steps: told so, then asked for its report; work that passes the checks is kept', async () => {
  const looks = (n: number): Turn[] => Array.from({ length: n }, (_, i) => ({ calls: [['search', { query: `q${i}` }]] }))
  script = [set(1), ...looks(28), { say: 'Set the value to 1. The docs are left.' }]
  const result = await run(project(2, 1), { maxSteps: 31 })
  assert.equal(result.ok, true, result.error)
  assert.match(result.text, /^Set the value to 1\. The docs are left\.\n\[Starwright asked the local model for this report because it had used nearly all of its 31 steps/)
  assert.equal(requests.filter((r) => /about 10 steps are left/.test(r.messages.at(-1)!.content)).length, 1)

  script = [...looks(30), { say: 'never reached' }]
  const ignored = await run(project(1, 1), { maxSteps: 30, fixRounds: 0 })
  assert.equal(ignored.ok, false)
  assert.match(ignored.error ?? '', /used all 30 steps without finishing/)
})

test('with a fifth of its time left, it is asked to finish and report', async () => {
  const cwd = project(1, 1)
  script = [{ calls: [['run_command', { command: 'sleep 4.3' }]] }, { say: 'Found the cause in value.js but ran out of time to change it.' }]
  const result = await run(cwd, { timeoutMs: 5000, fixRounds: 0 })
  assert.equal(result.ok, false)
  assert.match(result.error ?? '', /its time was nearly up/)
  assert.match(result.text, /Found the cause/)
  assert.match(requests[1].messages.at(-1)!.content, /Your time for this task is nearly up \(about 1 minute left\)/)
})
