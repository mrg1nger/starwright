import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  addToQueue,
  editQueued,
  getQueue,
  initQueue,
  MAX_QUEUED,
  moveQueued,
  removeQueued,
  resumeQueue,
  sendQueuedNow,
  watchQueueEvent,
  type QueueDeps
} from '../../src/main/chat/queue'
import type { QueuedMessage, VibeEvent } from '../../shared/types'

// Messages typed while a request runs wait in line and go one at a time once the project is free;
// the line waits for the user after Stop, a problem, a plan to approve or a question about how to go on.

const P = 'project-1'
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function harness(opts: { file?: string; failStart?: string } = {}) {
  let busy = true
  const started: QueuedMessage[] = []
  const events: VibeEvent[] = []
  const sent: { text: string; snapshot?: string }[] = []
  const deps: QueueDeps = {
    busy: () => busy,
    start: async (_projectId, message) => {
      if (opts.failStart && message.text === opts.failStart) throw new Error('the folder is gone')
      started.push(message)
      busy = true
      return { snapshot: `snap-${started.length}` }
    },
    chatEvent: (_projectId, event) => events.push(event),
    changed: () => undefined,
    sent: (_projectId, text, result) => sent.push({ text, snapshot: result.snapshot }),
    file: opts.file,
    settleMs: 5
  }
  initQueue(deps)
  /** The running request ends (its last event first, if given) and the project is free. */
  const finish = async (...last: VibeEvent[]): Promise<void> => {
    for (const e of last) watchQueueEvent(P, e)
    busy = false
    watchQueueEvent(P, { type: 'turn_complete' })
    await wait(40)
  }
  return { started, events, sent, finish, setBusy: (b: boolean) => (busy = b) }
}

test('queued messages wait for the request, then go one at a time in order, with their Undo point', async () => {
  const h = harness()
  const first = addToQueue(P, { text: 'first', mode: 'build' })
  addToQueue(P, { text: 'second', mode: 'plan' })
  await wait(40)
  assert.equal(h.started.length, 0, 'nothing goes while a request runs')
  assert.equal(getQueue(P).items.length, 2)

  await h.finish()
  assert.deepEqual(h.started.map((m) => [m.text, m.mode]), [['first', 'build']])
  const run = h.events.find((e) => e.type === 'queued_run')
  assert.deepEqual(run, { type: 'queued_run', id: first.id, text: 'first', mode: 'build', images: 0, pointedAt: false, left: 1 })
  assert.deepEqual(h.sent, [{ text: 'first', snapshot: 'snap-1' }])
  assert.deepEqual(getQueue(P).items.map((m) => m.text), ['second'])

  await h.finish()
  assert.deepEqual(h.started.map((m) => [m.text, m.mode]), [['first', 'build'], ['second', 'plan']])
  assert.equal(getQueue(P).items.length, 0)
  assert.equal(h.started[0].forceBuild, undefined, 'typed in Build: may still be answered as a question')

  // send_message with mode 'build' (over the MCP server) is built whatever it reads like; only Build keeps the flag.
  addToQueue(P, { text: 'what does the sword cost?', mode: 'build', forceBuild: true })
  addToQueue(P, { text: 'and the shield?', mode: 'ask', forceBuild: true })
  await h.finish()
  await h.finish()
  assert.deepEqual(h.started.slice(2).map((m) => [m.mode, m.forceBuild]), [['build', true], ['ask', undefined]])
})

test('Stop pauses the line until Resume; a problem pauses it too', async () => {
  const h = harness()
  addToQueue(P, { text: 'after stop', mode: 'build' })
  await h.finish({ type: 'stopped' })
  assert.equal(h.started.length, 0)
  assert.equal(getQueue(P).paused?.reason, 'stopped')
  // Another request finishing normally doesn't undo a Stop.
  await h.finish()
  assert.equal(h.started.length, 0)

  resumeQueue(P)
  await wait(40)
  assert.deepEqual(h.started.map((m) => m.text), ['after stop'])

  addToQueue(P, { text: 'after error', mode: 'build' })
  await h.finish({ type: 'error', message: 'Claude stopped with an error' })
  assert.equal(getQueue(P).paused?.reason, 'error')
  assert.equal(h.started.length, 1)
})

test('a plan to approve holds the line; it carries on after the plan is built, or at once if cancelled', async () => {
  const h = harness()
  addToQueue(P, { text: 'next thing', mode: 'build' })
  await h.finish({ type: 'plan_proposed', toolUseId: 't1', plan: 'p', steps: [] })
  assert.equal(h.started.length, 0)
  assert.equal(getQueue(P).paused?.reason, 'waiting')

  // Approved: the build that follows ends first, then the next message goes.
  watchQueueEvent(P, { type: 'plan_decided', toolUseId: 't1', decision: 'approved' })
  h.setBusy(true)
  await wait(40)
  assert.equal(h.started.length, 0)
  await h.finish()
  assert.deepEqual(h.started.map((m) => m.text), ['next thing'])

  // Cancelled: nothing follows, so it goes straight away.
  addToQueue(P, { text: 'after cancel', mode: 'build' })
  await h.finish({ type: 'plan_proposed', toolUseId: 't2', plan: 'p', steps: [] })
  watchQueueEvent(P, { type: 'plan_decided', toolUseId: 't2', decision: 'cancelled' })
  await wait(40)
  assert.deepEqual(h.started.map((m) => m.text), ['next thing', 'after cancel'])
})

test('a question about how to go on (plan it first? let Codex?) holds the line until a request after it ends', async () => {
  const h = harness()
  addToQueue(P, { text: 'later', mode: 'build' })
  h.setBusy(false)
  watchQueueEvent(P, { type: 'plan_suggested', text: 'a big request' })
  await wait(40)
  assert.equal(h.started.length, 0)
  assert.equal(getQueue(P).paused?.reason, 'waiting')
  // The user answers; that request runs and ends normally.
  h.setBusy(true)
  await h.finish()
  assert.deepEqual(h.started.map((m) => m.text), ['later'])
})

test('changing, moving, removing; limits; Ask with a picture goes as Build', async () => {
  harness()
  const a = addToQueue(P, { text: 'a', mode: 'build' })
  const b = addToQueue(P, { text: 'b', mode: 'ask' })
  const c = addToQueue(P, { text: 'c', mode: 'ask', images: [{ mediaType: 'image/png', data: 'AAAA' }] })
  assert.equal(c.mode, 'build')
  assert.equal(c.pictures, 1)
  assert.equal('images' in c, false, 'the screens get a count, not the picture')
  assert.equal(b.mode, 'ask')
  editQueued(P, a.id, '  a, changed ')
  moveQueued(P, c.id, -1)
  removeQueued(P, b.id)
  assert.deepEqual(getQueue(P).items.map((m) => m.text), ['a, changed', 'c'])
  assert.throws(() => editQueued(P, a.id, '   '), /needs some text/)
  assert.throws(() => editQueued(P, 'gone', 'x'), /already been sent or removed/)
  assert.throws(() => addToQueue(P, { text: '  ', mode: 'build' }), /nothing to queue/)
  for (let i = getQueue(P).items.length; i < MAX_QUEUED; i++) addToQueue(P, { text: `m${i}`, mode: 'build' })
  assert.throws(() => addToQueue(P, { text: 'one too many', mode: 'build' }), /already waiting/)
  // Send now waits for a running request.
  await assert.rejects(sendQueuedNow(P, a.id), /request is running/)
})

test('a message that fails to start goes back to the front, and the line pauses', async () => {
  const h = harness({ failStart: 'broken' })
  addToQueue(P, { text: 'broken', mode: 'build' })
  addToQueue(P, { text: 'fine', mode: 'build' })
  await h.finish()
  assert.equal(h.started.length, 0)
  assert.deepEqual(getQueue(P).items.map((m) => m.text), ['broken', 'fine'])
  assert.equal(getQueue(P).paused?.reason, 'failed')
  assert.match(getQueue(P).paused?.text ?? '', /the folder is gone/)
  assert.ok(h.events.some((e) => e.type === 'note' && /back in the line/.test(e.text)))
})

test('the line is kept across a restart, paused so nothing starts on its own, pictures and all', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'message-queue-'))
  const file = join(dir, 'queued-messages.json')
  try {
    const before = harness({ file })
    addToQueue(P, { text: 'kept', mode: 'plan', images: [{ mediaType: 'image/png', data: 'AAAA' }] })
    assert.ok(readFileSync(file, 'utf-8').includes('AAAA'))
    void before

    const after = harness({ file })
    const state = getQueue(P)
    assert.deepEqual(state.items.map((m) => [m.text, m.mode, m.pictures]), [['kept', 'plan', 1]])
    assert.equal(state.paused?.reason, 'restart')
    await after.finish()
    assert.equal(after.started.length, 0)
    resumeQueue(P)
    await wait(40)
    assert.equal(after.started.length, 1)
    assert.equal(after.started[0].images?.[0].data, 'AAAA', 'the picture itself goes with the request')
    // Sent: the file no longer holds it.
    assert.equal(readFileSync(file, 'utf-8'), '{}')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
