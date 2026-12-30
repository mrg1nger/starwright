import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'fs'
import { join } from 'path'
import type { VibeEvent } from '@shared/types'
import { takeSnapshot } from '../../src/main/git/snapshots'
import { runTakeover } from '../../src/main/orchestrator/takeover'
import { beginTurn, handleSessionEvent } from '../../src/main/review/reviewFlow'
import { updateSettings } from '../../src/main/settings/store'
import { makeProject, projectId, testSession } from '../support/fixtures'

// The real Claude and Codex going back over a request, point by point, before it counts as done.

test('Claude finds and does the point that was missed, and lists the result', { timeout: 300_000 }, async (t) => {
  updateSettings({ claudeModel: 'haiku', autoMemory: false, codexReview: false })
  const dir = makeProject()
  const id = projectId('reqcheck')
  const session = testSession(t, id, dir)
  // Claude is only told the first half: as if it had forgotten the rest.
  beginTurn(id, {
    projectPath: dir,
    request: 'In shop.js, make the potion cost 30 gold, add a shield that costs 80 gold, and create a CREDITS.md with the line "Made by Sam".',
    snapshot: await takeSnapshot(dir, 'before'),
    skipReview: false
  })
  const events: VibeEvent[] = []
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out')), 280_000)
    session.on('event', (e: VibeEvent) =>
      handleSessionEvent(id, session, e, (x) => {
        events.push(x)
        if (x.type === 'turn_complete') (clearTimeout(timer), resolve())
      })
    )
    session.send('In shop.js, make the potion cost 30 gold.')
  })
  assert.equal(events.filter((e) => e.type === 'request_check').length, 1)
  const shop = readFileSync(join(dir, 'shop.js'), 'utf-8')
  assert.match(shop, /potion: 30/)
  assert.match(shop, /shield: 80/)
  assert.match(readFileSync(join(dir, 'CREDITS.md'), 'utf-8'), /Made by Sam/)
  const last = events.flatMap((e) => (e.type === 'assistant_text' ? [e.text] : [])).at(-1) ?? ''
  t.diagnostic(last)
  assert.match(last, /✅/)
  assert.match(last, /🔧/)
})

test('Codex leading goes back over the request in the same session, and the report ends with the list', { timeout: 600_000 }, async (t) => {
  updateSettings({ workMode: 'manual', workFaders: { claude: 0, codex: 4, api: 0, local: 0 }, autoMemory: false })
  const dir = makeProject()
  const events: VibeEvent[] = []
  await runTakeover({
    projectId: projectId('reqcheckcodex'),
    projectPath: dir,
    text: 'In shop.js, make the potion cost 30 gold and add a shield that costs 80 gold.',
    images: [],
    resetsAt: null,
    why: 'faders',
    unsandboxed: false,
    emit: (e) => events.push(e),
    signal: new AbortController().signal
  })
  assert.match(readFileSync(join(dir, 'shop.js'), 'utf-8'), /shield: 80/)
  const said = events.flatMap((e) => (e.type === 'assistant_text' ? [e.text] : []))
  t.diagnostic(said.join('\n---\n'))
  assert.equal(said.length, 1)
  assert.match(said[0], /✅/)
  assert.equal(events.filter((e) => e.type === 'usage').length, 2, 'the second look is counted')
})
