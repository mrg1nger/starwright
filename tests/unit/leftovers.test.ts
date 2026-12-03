import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { leftoverNote, looksLeftOver } from '../../src/main/delegation/leftovers'
import { addedFiles, takeSnapshot } from '../../src/main/git/snapshots'
import { makeProject } from '../support/fixtures'

// What a hand-off left behind is pointed out to Claude (on Lazarus the local model left
// _debug.mjs, tests/_debug.test.js and physics.js.bak, and nothing said so).

test('scratch and backup names are spotted; ordinary files are not', () => {
  for (const path of [
    '_debug.mjs',
    'tests/_debug.test.js',
    'src/game/physics.js.bak',
    'src\\main.js.orig',
    'notes.txt~',
    'scratch.py',
    'tmp-check.ts',
    'temp_out.json',
    'debug.log',
    '_try.js',
    '_check.sh',
    'test-output.txt',
    'render.old.js',
    'state_copy.js',
    'main (copy).js'
  ]) {
    assert.equal(looksLeftOver(path), true, path)
  }
  for (const path of [
    'src/debugger.js',
    'src/template.html',
    'src/temperature.ts',
    'tests/physics.test.js',
    'src/game/powerups.js',
    'docs/DESIGN.md',
    'styles/bold.css',
    'src/scaffold.js',
    'src/tryhard.js',
    'backup.md'
  ]) {
    assert.equal(looksLeftOver(path), false, path)
  }
})

test('the note names the files, and there is none when nothing looks left over', () => {
  assert.equal(leftoverNote(['src/a.js', 'tests/a.test.js']), undefined)
  assert.equal(leftoverNote([]), undefined)
  assert.equal(
    leftoverNote(['src/a.js', 'src/game/physics.js.bak']),
    '[Left behind? New file that looks like scratch or a backup: src/game/physics.js.bak. Delete it unless the task wanted it.]'
  )
  assert.match(leftoverNote(['_debug.mjs', 'tests/_debug.test.js']) ?? '', /New files that look like scratch or a backup: _debug\.mjs, tests\/_debug\.test\.js\. Delete them/)
})

test('only files that are new since the snapshot count', async () => {
  const dir = makeProject({ 'app.js': 'v1\n', 'old.bak': 'was already here\n' })
  const before = await takeSnapshot(dir, 'before')
  writeFileSync(join(dir, 'app.js'), 'v2\n')
  writeFileSync(join(dir, 'old.bak'), 'changed, but not new\n')
  mkdirSync(join(dir, 'tests'))
  writeFileSync(join(dir, 'tests', '_debug.test.js'), 'x\n')
  writeFileSync(join(dir, 'feature.js'), 'new\n')
  const after = await takeSnapshot(dir, 'after')
  assert.deepEqual((await addedFiles(dir, before, after)).sort(), ['feature.js', 'tests/_debug.test.js'])
  assert.match(leftoverNote(await addedFiles(dir, before, after)) ?? '', /tests\/_debug\.test\.js/)
})
