import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type { VibeEvent } from '@shared/types'
import { RunCollector, requestLabel } from '../../src/main/memory/runLog'
import { ensureRunsImported, noteRunRequest, recordRunEvent } from '../../src/main/memory/runHistory'
import { addRun, countRuns, eraseProjectFromMemory, openMemory, recentRuns, searchRuns } from '../../src/main/memory/store'
import { memoryDb } from '../../src/main/memory/paths'
import { appendEvent, appendUserMessage } from '../../src/main/projects/transcript'

// What was run for each request is kept for the history tool: commands (Claude's and a
// hand-off's), other programs' tools and the saved Deploy, each with whether it worked.

const KEY = `sk-ant-${'a'.repeat(30)}`

const call = (id: string, name: string, input: unknown): VibeEvent => ({ type: 'tool_call', toolUseId: id, name, input, friendlyLabel: name })
const result = (id: string, ok: boolean, raw: unknown): VibeEvent => ({ type: 'tool_result', toolUseId: id, ok, summary: ok ? 'done' : 'failed', raw })
const activity = (id: string, text: string, ok: boolean, detail = ''): VibeEvent => ({
  type: 'delegation_activity',
  activity: { id, step: 'run', text, detail, done: true, ok }
})

test("Claude's commands are kept with whether they worked, their output and the request; looking around is left out", () => {
  const c = new RunCollector(() => 'restart the web server')
  assert.deepEqual(c.take(call('1', 'Bash', { command: 'ls -la' })), [])
  assert.deepEqual(c.take(result('1', true, 'a b c')), [], 'ls only looks around')
  assert.deepEqual(c.take(call('2', 'Bash', { command: `ssh root@10.0.0.5 "rc-service nginx restart" # ${KEY}` })), [])
  const [run] = c.take(result('2', true, [{ type: 'text', text: ' * Starting nginx ... [ ok ]' }]))
  assert.equal(run.kind, 'server')
  assert.equal(run.agent, 'claude')
  assert.equal(run.ok, true)
  assert.match(run.text, /rc-service nginx restart/)
  assert.ok(!run.text.includes(KEY), 'a key in the command is hidden')
  assert.match(run.output, /Starting nginx/)
  assert.equal(run.request, 'restart the web server')
  c.take(call('3', 'PowerShell', { command: 'npm run build' }))
  const [failed] = c.take(result('3', false, `error TS2304 ${KEY}`))
  assert.equal(failed.kind, 'command')
  assert.equal(failed.ok, false)
  assert.ok(!failed.output.includes(KEY), 'a key in the output is hidden')
})

test("a hand-off's commands are its agent's, once each; other programs' tools and Deploy are kept, Starwright's own tools aren't", () => {
  const c = new RunCollector(() => 'clone a vm')
  c.take(call('h1', 'mcp__vibe_tools__run_cline_subtask', { task: 'x' }))
  const [run] = c.take(activity('a1', 'npm test', true, '12 passing'))
  assert.equal(run.agent, 'cline')
  assert.equal(run.output, '12 passing')
  assert.deepEqual(c.take(activity('a1', 'npm test', true, '12 passing')), [], 'the same step again is not a second run')
  assert.deepEqual(c.take(result('h1', true, 'report')), [], "the hand-off's own result is in the hand-off records, not here")
  // Codex taking over while Claude is out: no hand-off call.
  const [takeover] = new RunCollector(() => '').take(activity('b1', 'docker compose up -d', true))
  assert.equal(takeover.agent, 'codex')

  c.take(call('t1', 'mcp__hyperv__vm_clone', { source: 'alpine base', name: 'MultiWeb' }))
  const [tool] = c.take(result('t1', true, 'Created MultiWeb'))
  assert.equal(tool.kind, 'tool')
  assert.equal(tool.text, 'hyperv: vm_clone {"source":"alpine base","name":"MultiWeb"}')
  c.take(call('m1', 'mcp__vibe_memory__recall', { query: 'deploy' }))
  assert.deepEqual(c.take(result('m1', true, 'facts')), [])
  c.take(call('p1', 'mcp__plugin_playwright_playwright__browser_click', { ref: 'e1' }))
  assert.deepEqual(c.take(result('p1', true, 'clicked')), [])

  const [deploy] = c.take({ type: 'deploy_result', name: 'Ship it', ok: false, seconds: 9, failedStep: 'upload', rolledBack: true })
  assert.equal(deploy.kind, 'deploy')
  assert.equal(deploy.ok, false)
  assert.match(deploy.output, /Failed at "upload".*put back/)
})

test('building an approved plan is filed under the request that led to it, not the approval', () => {
  const asked = 'make a website management page on MultiWeb'
  assert.equal(requestLabel(asked, '✅ Approved the plan. Go ahead and build it.'), asked)
  assert.equal(requestLabel(asked, 'yes'), asked)
  assert.equal(requestLabel(asked, 'Yes, but also add a delete button for each site'), 'Yes, but also add a delete button for each site')
  assert.equal(requestLabel(asked, 'restart nginx'), 'restart nginx')
  assert.equal(requestLabel('', 'yes'), 'yes', 'nothing before it: kept as it is')
})

test('what was run is searched by its command, its output and its request; erasing a project removes it', () => {
  const db = openMemory(join(mkdtempSync(join(tmpdir(), 'vibeapp-runs-')), 'memory.db'))
  const p = 'project-1'
  addRun(db, p, { kind: 'server', agent: 'claude', text: 'ssh root@web "rc-service nginx restart"', ok: true, output: 'Starting nginx', request: 'the site is down' })
  addRun(db, p, { kind: 'command', agent: 'codex', text: 'npm test', ok: false, output: '3 failing', request: 'fix the cart' })
  addRun(db, 'other', { kind: 'command', agent: 'claude', text: 'nginx -t', ok: true, output: '', request: '' })
  assert.deepEqual(searchRuns(db, p, 'restart nginx').map((r) => r.text), ['ssh root@web "rc-service nginx restart"'])
  assert.deepEqual(searchRuns(db, p, 'failing').map((r) => r.text), ['npm test'], 'found by its output')
  assert.deepEqual(searchRuns(db, p, 'cart').map((r) => r.text), ['npm test'], 'found by its request')
  assert.deepEqual(recentRuns(db, p, 5).map((r) => r.ok), [true, false], 'oldest first')
  eraseProjectFromMemory(db, p)
  assert.equal(countRuns(db, p), 0)
  assert.equal(searchRuns(db, p, 'nginx').length, 0, 'gone from the search too')
  assert.equal(countRuns(db, 'other'), 1)
})

test("a project's older chat log is moved over once, then new requests are added as they run", () => {
  const p = `runs-${randomUUID()}`
  appendUserMessage(p, 'deploy to the vm')
  appendEvent(p, call('1', 'Bash', { command: 'scp dist.tar root@vm:/srv' }))
  appendEvent(p, result('1', true, 'dist.tar 100%'))
  appendEvent(p, { type: 'turn_complete' })
  assert.equal(ensureRunsImported(p), true)
  assert.equal(ensureRunsImported(p), false, 'only once')
  const [old] = recentRuns(memoryDb(), p, 5)
  assert.equal(old.request, 'deploy to the vm')
  assert.equal(old.createdAt, '', 'no time is known for older ones')

  appendUserMessage(p, 'restart it')
  noteRunRequest(p, 'restart it')
  const restart = call('2', 'Bash', { command: 'ssh root@vm "rc-service app restart"' })
  appendEvent(p, restart)
  recordRunEvent(p, restart)
  const done = result('2', true, 'ok')
  appendEvent(p, done)
  recordRunEvent(p, done)
  const runs = recentRuns(memoryDb(), p, 5)
  assert.equal(runs.length, 2)
  assert.equal(runs[1].request, 'restart it')
  assert.ok(runs[1].createdAt, 'a new one has its time')
  eraseProjectFromMemory(memoryDb(), p)
})
