import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { VibeEvent } from '@shared/types'
import { takeSnapshot, undoChange } from '../../src/main/git/snapshots'
import { makeProject } from '../support/fixtures'

const PROJECT = {
  'shop.js': 'module.exports = { potion: 25 }\n',
  'README.md': '# Shop\n',
  'package.json': JSON.stringify({ name: 'shop', scripts: { test: 'node -e "process.exit(require(\'./shop.js\').potion === 25 ? 0 : 1)"' } })
}

/** Runs one request through the review flow with a stand-in session; resolves when turn_complete comes out. */
function fakeRequest(projectId: string, dir: string) {
  const events: VibeEvent[] = []
  const sent: string[] = []
  let onComplete: (() => void) | undefined
  const session = { isDead: () => false, send: (text: string) => void sent.push(text) }
  const forward = (event: VibeEvent): void => {
    events.push(event)
    if (event.type === 'turn_complete') onComplete?.()
  }
  return {
    events,
    sent,
    async begin() {
      const { beginTurn } = await import('../../src/main/review/reviewFlow')
      // skipReview: only the checks are under test here, not Codex's review.
      beginTurn(projectId, { projectPath: dir, request: 'change the shop', snapshot: await takeSnapshot(dir, 'before'), skipReview: true })
    },
    async event(event: VibeEvent) {
      const { handleSessionEvent } = await import('../../src/main/review/reviewFlow')
      handleSessionEvent(projectId, session as never, event, forward)
    },
    edit: (file: string): VibeEvent => ({ type: 'tool_call', toolUseId: 't1', name: 'Edit', input: { file_path: join(dir, file) }, friendlyLabel: 'Edit' }),
    /** Waits for the request to finish, or for Claude to be asked to fix something. */
    settle: () =>
      new Promise<void>((resolve, reject) => {
        const asked = sent.length
        const timer = setTimeout(() => reject(new Error(`stuck: ${events.map((e) => e.type).join(', ')}`)), 60_000)
        onComplete = () => (clearTimeout(timer), resolve())
        const poll = setInterval(() => {
          if (sent.length > asked) {
            clearInterval(poll)
            clearTimeout(timer)
            resolve()
          }
        }, 50)
        const done = onComplete
        onComplete = () => (clearInterval(poll), done())
      })
  }
}

test("checks run after Claude's own code changes; a failure goes back to Claude once, then the checks run again", async () => {
  const dir = makeProject(PROJECT)
  const run = fakeRequest('checks-project', dir)
  await run.begin()
  await run.event(run.edit('shop.js'))
  writeFileSync(join(dir, 'shop.js'), 'module.exports = { potion: 30 }\n')
  await run.event({ type: 'turn_complete' })
  await run.settle()
  assert.equal(run.events.some((e) => e.type === 'turn_complete'), false, 'held back while Claude fixes it')
  const failed = run.events.find((e) => e.type === 'checks' && e.phase === 'done')
  assert.ok(failed && failed.type === 'checks' && failed.ok === false && failed.fixing === true, JSON.stringify(run.events))
  assert.equal(run.sent.length, 1)
  assert.match(run.sent[0], /automatic checks after your changes and they failed:\nnpm test failed/)
  assert.match(run.sent[0], /already there before this request/)

  // Claude's fix turn: the checks run again and only report.
  writeFileSync(join(dir, 'shop.js'), 'module.exports = { potion: 25 }\n')
  await run.event({ type: 'turn_complete' })
  await run.settle()
  const results = run.events.filter((e) => e.type === 'checks' && e.phase === 'done')
  assert.equal(results.length, 2)
  const again = results[1]
  assert.ok(again.type === 'checks' && again.ok === true && again.afterFix === true && !again.fixing, JSON.stringify(again))
  assert.equal(run.events.at(-1)?.type, 'turn_complete')
  assert.equal(run.sent.length, 1, 'no second fix round')
})

test('no checks when Claude changed only docs, or nothing itself', async () => {
  const dir = makeProject(PROJECT)
  const docs = fakeRequest('docs-project', dir)
  await docs.begin()
  await docs.event(docs.edit('README.md'))
  writeFileSync(join(dir, 'README.md'), '# Shop, now open\n')
  await docs.event({ type: 'turn_complete' })
  await docs.settle()
  assert.equal(docs.events.some((e) => e.type === 'checks'), false)
  assert.equal(docs.events.at(-1)?.type, 'turn_complete')

  // A hand-off changed the code (its own checks ran), Claude edited nothing.
  const handoff = fakeRequest('docs-project', dir)
  await handoff.begin()
  writeFileSync(join(dir, 'shop.js'), 'module.exports = { potion: 99 }\n')
  await handoff.event({ type: 'turn_complete' })
  await handoff.settle()
  assert.equal(handoff.events.some((e) => e.type === 'checks'), false)
})

test("a failed hand-off's changes are removed file by file, leaving files changed since, and can be put back", async () => {
  const dir = makeProject({ 'a.js': 'a1\n', 'b.js': 'b1\n', 'c.js': 'c1\n', 'other.js': 'o1\n' })
  const before = await takeSnapshot(dir, 'before hand-off')
  writeFileSync(join(dir, 'a.js'), 'a2 half done\n')
  writeFileSync(join(dir, 'b.js'), 'b2 half done\n')
  writeFileSync(join(dir, '_debug.mjs'), 'scratch\n')
  unlinkSync(join(dir, 'c.js'))
  const after = await takeSnapshot(dir, 'after hand-off')
  // Meanwhile Claude carried on with b.js, and changed a file the hand-off never touched.
  writeFileSync(join(dir, 'b.js'), 'b3 by Claude\n')
  writeFileSync(join(dir, 'other.js'), 'o2 by Claude\n')

  const removed = await undoChange(dir, before, after)
  assert.deepEqual(removed.undone.sort(), ['_debug.mjs', 'a.js', 'c.js'])
  assert.deepEqual(removed.kept, ['b.js'])
  assert.equal(readFileSync(join(dir, 'a.js'), 'utf-8'), 'a1\n')
  assert.equal(readFileSync(join(dir, 'b.js'), 'utf-8'), 'b3 by Claude\n')
  assert.equal(readFileSync(join(dir, 'c.js'), 'utf-8'), 'c1\n', 'the deleted file is back')
  assert.equal(existsSync(join(dir, '_debug.mjs')), false, 'the new file is gone')
  assert.equal(readFileSync(join(dir, 'other.js'), 'utf-8'), 'o2 by Claude\n')

  const restored = await undoChange(dir, after, before)
  assert.deepEqual(restored.undone.sort(), ['_debug.mjs', 'a.js', 'c.js'])
  assert.equal(readFileSync(join(dir, 'a.js'), 'utf-8'), 'a2 half done\n')
  assert.equal(existsSync(join(dir, '_debug.mjs')), true)
  assert.equal(existsSync(join(dir, 'c.js')), false)
  assert.equal(readFileSync(join(dir, 'b.js'), 'utf-8'), 'b3 by Claude\n')
  await assert.rejects(undoChange(dir, 'nope', after), /Invalid snapshot/)
})

test('the last agent failing with changes offers to remove them; a success or a clean failure does not', async () => {
  const { tryInOrder } = await import('../../src/main/delegation/codexTool')
  const left: unknown[] = []
  const out = (ok: boolean, changed: number) => ({
    content: [{ type: 'text' as const, text: ok ? 'Done.' : 'API model timed out.' }],
    isError: !ok,
    outcome: { ok, stopped: false, changed, before: 'b'.repeat(40), after: 'a'.repeat(40), files: changed ? ['x.js', 'y.js'] : [] }
  })
  const failed = await tryInOrder(['codex'], async () => out(false, 2), 'moderate feature', { leftBehind: (l) => left.push(l) })
  assert.deepEqual(left, [{ agent: 'Codex', before: 'b'.repeat(40), after: 'a'.repeat(40), files: ['x.js', 'y.js'] }])
  assert.match(failed.content[0].text, /The user can remove Codex's half-done changes with a button in the chat/)
  left.length = 0
  await tryInOrder(['codex'], async () => out(true, 2), 'moderate feature', { leftBehind: (l) => left.push(l) })
  await tryInOrder(['codex'], async () => out(false, 0), 'moderate feature', { leftBehind: (l) => left.push(l) })
  assert.deepEqual(left, [])
})
