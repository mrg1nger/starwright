import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { addedLinesOf, isRedone, missingLines, settleRedone } from '../../src/main/delegation/redone'
import { memoryDb } from '../../src/main/memory/paths'
import { finishHandoff, startHandoff, trackRows } from '../../src/main/memory/store'

// "Redone" means the lines a hand-off added were removed or rewritten later in the request, not
// just that its files were changed again (plan steps building on one big file did that every time).

const diff = (path: string, added: string[]): string =>
  [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, '@@ -1,2 +1,5 @@', ' keep this line here', ...added.map((l) => `+${l}`), ' }'].join('\n')

const STEP_ONE = ['function addHooks(game) {', '  game.on("miniboss", spawnMiniBoss)', '  game.on("win", checkWin)', '}']

test('only meaningful added lines are fingerprinted, by file, and never the code itself', () => {
  const added = addedLinesOf(diff('src/game.js', STEP_ONE) + '\n' + diff('README.md', ['Mini bosses can be called up from the console.']))
  assert.deepEqual(Object.keys(added).sort(), ['README.md', 'src/game.js'])
  assert.equal(added['src/game.js'].length, 3, 'the lone closing brace says nothing about whose work it is')
  assert.ok(added['src/game.js'].every((p) => /^[0-9a-f]{12}$/.test(p)))
  assert.deepEqual(addedLinesOf(['--- a/gone.js', '+++ /dev/null', '-removed line of code'].join('\n')), {}, 'a deleted file adds nothing')
  assert.deepEqual(Object.keys(addedLinesOf(['+++ b/src/my file.js\t', '+const spaced = true;'].join('\n'))), ['src/my file.js'], 'git ends a spaced name with a tab')
  assert.deepEqual(Object.keys(addedLinesOf(['+++ "b/src/odd\\tname.js"', '+const quoted = true;'].join('\n'))), ['src/odd\\tname.js'], 'and quotes unusual ones')
})

test('building on a hand-off is not redoing it; removing or rewriting its lines is', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sw-redone-'))
  const file = join(dir, 'game.js')
  const added = addedLinesOf(diff('game.js', STEP_ONE))

  // A later plan step adds more to the same file and reindents a little: still all there.
  writeFileSync(file, ['keep this line here', 'function addHooks(game) {', 'game.on("miniboss", spawnMiniBoss)', '    game.on("win",   checkWin)', '  game.on("lose", checkLose)', '}', 'function fixLevelEnd() { return 1 }'].join('\r\n'))
  assert.deepEqual(await missingLines(dir, added), { total: 3, missing: 0 })
  assert.equal(isRedone(await missingLines(dir, added)), false)

  // One of its three lines tweaked: a third gone, but a single line is a touch-up, not a redo.
  writeFileSync(file, ['function addHooks(game) {', '  game.on("miniboss", spawnMiniBoss, { hold: true })', '  game.on("win", checkWin)', '}'].join('\n'))
  assert.deepEqual(await missingLines(dir, added), { total: 3, missing: 1 })
  assert.equal(isRedone(await missingLines(dir, added)), false)

  // Rewritten: most of it is gone.
  writeFileSync(file, ['function addHooks(game) {', '  game.hooks = makeHooks(game)', '}'].join('\n'))
  assert.equal(isRedone(await missingLines(dir, added)), true)

  // The file deleted: all of it is gone.
  assert.equal(isRedone(await missingLines(dir, { 'missing.js': added['game.js'] })), true)
})

test('the thresholds: a share of the lines, and at least two of them (or all of a tiny hand-off)', () => {
  assert.equal(isRedone({ total: 0, missing: 0 }), false)
  assert.equal(isRedone({ total: 1, missing: 1 }), true)
  assert.equal(isRedone({ total: 10, missing: 2 }), false, '20% gone: touched up')
  assert.equal(isRedone({ total: 10, missing: 3 }), true, '30% gone: redone')
  assert.equal(isRedone({ total: 400, missing: 1 }), false)
})

test("at the request's end, only the hand-offs whose lines were rewritten are marked, and they count against the agent", async () => {
  const db = memoryDb()
  const dir = mkdtempSync(join(tmpdir(), 'sw-redone-settle-'))
  const P = 'redone-settle-project'
  const since = new Date(Date.now() - 1000).toISOString()

  const built = startHandoff(db, P, 'codex', 'add hooks', 'req', { kind: 'feature', difficulty: 'moderate' })
  finishHandoff(db, built, { status: 'done', report: 'r', files: ['game.js'], checksOk: true, addedLines: addedLinesOf(diff('game.js', STEP_ONE)) })
  const rewritten = startHandoff(db, P, 'cline', 'add a score', 'req', { kind: 'bugfix', difficulty: 'simple' })
  const scoreLines = ['let score = computeScore(level)', 'drawScore(score, 10, 20)', 'saveScore(player, score)']
  finishHandoff(db, rewritten, { status: 'done', report: 'r', files: ['score.js'], checksOk: true, addedLines: addedLinesOf(diff('score.js', scoreLines)) })
  const failed = startHandoff(db, P, 'local', 'try', 'req', { kind: 'tests', difficulty: 'simple' })
  finishHandoff(db, failed, { status: 'error', report: 'gave up', files: null })

  // Claude then builds on game.js and rewrites score.js.
  writeFileSync(join(dir, 'game.js'), ['keep this line here', ...STEP_ONE, 'function more() { return addHooks(this) }'].join('\n'))
  writeFileSync(join(dir, 'score.js'), 'export const score = new ScoreBoard(level)\n')

  assert.equal(await settleRedone(dir, P, since), 1)
  assert.equal(await settleRedone(dir, P, since), 0, 'marked once')
  assert.equal(trackRows(db, 'codex', 'feature', since).find(() => true)?.reworked, 0)
  assert.equal(trackRows(db, 'cline', 'bugfix', since)[0].reworked, 1)
})

test('the hand-off log shows what each agent was asked and how it went, newest first, filtered', async () => {
  const { handoffLog } = await import('../../src/main/memory/store')
  const db = memoryDb()
  const P = 'handoff-log-project'
  const since = new Date(Date.now() - 1000).toISOString()
  const ok = startHandoff(db, P, 'codex', 'add hooks', 'req', { kind: 'feature', difficulty: 'moderate' })
  finishHandoff(db, ok, { status: 'done', report: 'Added the hooks.', files: ['a.js'], checksOk: true, model: 'gpt' })
  const bad = startHandoff(db, P, 'local', 'x'.repeat(500), 'req', { kind: 'bugfix', difficulty: 'simple' })
  finishHandoff(db, bad, { status: 'error', report: 'Ran out of time while reading game.bas.', files: null, model: 'qwen' })

  const all = handoffLog(db, since, { projectId: P })
  assert.deepEqual(all.map((r) => r.id), [bad, ok])
  assert.equal(all[0].task.length, 301, 'the task is clipped')
  assert.deepEqual(
    { agent: all[0].agent, model: all[0].model, kind: all[0].kind, status: all[0].status, checksOk: all[0].checksOk, report: all[0].report },
    { agent: 'local', model: 'qwen', kind: 'bugfix', status: 'error', checksOk: null, report: 'Ran out of time while reading game.bas.' }
  )
  assert.deepEqual(handoffLog(db, since, { projectId: P, failedOnly: true }).map((r) => r.id), [bad])
  assert.deepEqual(handoffLog(db, since, { projectId: P, agent: 'codex' }).map((r) => r.id), [ok])
})
