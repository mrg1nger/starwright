import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { recentHangs, startHangWatch, stopHangWatch, tracked } from '../../src/main/diagnostics/hangWatch'

// When Starwright stops responding, the log says what was under way and where the main thread was
// (on Lazarus a hang after an update left nothing to go on).

function blockMainThreadFor(ms: number): number {
  const until = Date.now() + ms
  let spins = 0
  while (Date.now() < until) spins++
  return spins
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

test('a hang is logged with what was under way, where the main thread was, and how long it lasted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hang-watch-'))
  const log = join(dir, 'logs', 'hangs.log')
  try {
    startHangWatch(log, '9.9.9', 600)
    await wait(1200)
    tracked('vibe:test:block', () => blockMainThreadFor(3000))
    // The thread writes the stack once the main thread runs again, then the recovery.
    for (let i = 0; i < 40 && !recentHangs(log).some((e) => (e as { event: string }).event === 'recovered'); i++) await wait(250)
    const entries = recentHangs(log) as { event: string; version: string; underWay?: { what: string }[]; stack?: string[]; lastedMs?: number }[]
    const hang = entries.find((e) => e.event === 'hang')
    assert.ok(hang, JSON.stringify(entries))
    assert.equal(hang.version, '9.9.9')
    assert.ok(hang.underWay?.some((u) => u.what === 'vibe:test:block'), JSON.stringify(hang.underWay))
    const stack = entries.find((e) => e.event === 'stack')
    assert.ok(stack?.stack?.some((f) => f.startsWith('blockMainThreadFor ')), JSON.stringify(stack))
    const recovered = entries.find((e) => e.event === 'recovered')
    assert.ok(recovered && (recovered.lastedMs ?? 0) >= 2000, JSON.stringify(recovered))
    // What finished isn't listed as under way afterwards; the main thread wasn't left paused.
    const before = Date.now()
    await wait(300)
    assert.ok(Date.now() - before < 1500)
  } finally {
    stopHangWatch()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('outside a hang nothing is logged, and tracked passes results and errors through', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hang-watch-'))
  const log = join(dir, 'hangs.log')
  try {
    startHangWatch(log, '9.9.9', 600)
    assert.equal(tracked('vibe:test:sync', () => 42), 42)
    assert.equal(await tracked('vibe:test:async', async () => 'ok'), 'ok')
    assert.throws(() => tracked('vibe:test:throws', () => { throw new Error('boom') }), /boom/)
    await assert.rejects(tracked('vibe:test:rejects', async () => { throw new Error('async boom') }), /async boom/)
    await wait(2500)
    assert.deepEqual(recentHangs(log), [])
  } finally {
    stopHangWatch()
    rmSync(dir, { recursive: true, force: true })
  }
})
