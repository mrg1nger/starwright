import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { backupNow, listBackups } from '../../src/main/backup/backup'
import { updateSettings } from '../../src/main/settings/store'
import { memoryDb } from '../../src/main/memory/paths'
import { addTodo } from '../../src/main/memory/store'

const data = (...p: string[]): string => join(app.getPath('userData'), ...p)

test('the app keeps running while a backup is made, and what it writes meanwhile does no harm', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vibeapp-backup-thread-'))
  updateSettings({ backupDir: dir, backupKeep: 3 })
  for (let d = 0; d < 20; d++) {
    mkdirSync(data('extensions', 'big', `d${d}`), { recursive: true })
    for (let f = 0; f < 100; f++) writeFileSync(data('extensions', 'big', `d${d}`, `f${f}.js`), `// ${d} ${f}`)
  }
  mkdirSync(data('transcripts'), { recursive: true })
  writeFileSync(data('transcripts', 'busy.jsonl'), '{"n":0}\n')
  addTodo(memoryDb(), 'thread-project', 'Before', 'user')

  let ticks = 0
  let longest = 0
  let last = Date.now()
  const timer = setInterval(() => {
    longest = Math.max(longest, Date.now() - last)
    last = Date.now()
    ticks++
    appendFileSync(data('transcripts', 'busy.jsonl'), `{"n":${ticks}}\n`)
    addTodo(memoryDb(), 'thread-project', `During ${ticks}`, 'user')
  }, 10)
  const started = Date.now()
  const making = backupNow('manual')
  await assert.rejects(backupNow('manual'), /already being made/)
  const backup = await making
  clearInterval(timer)
  const took = Date.now() - started

  assert.ok(ticks > 5, `the app went on: ${ticks} ticks in ${took} ms`)
  assert.ok(longest < Math.max(500, took / 2), `never held up for long: ${longest} ms of ${took} ms`)
  const part = backup.parts?.find((p) => p.name === 'extensions')
  assert.ok(part && part.files >= 2000, `every file copied: ${part?.files}`)
  assert.equal(readFileSync(join(backup.path, 'extensions', 'big', 'd19', 'f99.js'), 'utf-8'), '// 19 99')
  for (const line of readFileSync(join(backup.path, 'transcripts', 'busy.jsonl'), 'utf-8').trim().split('\n')) JSON.parse(line)
  assert.ok(!existsSync(join(backup.path, 'unfinished')))
  assert.equal(listBackups(dir).length, 1)
})

test('a backup cut short is not listed, and the next one clears it away', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vibeapp-backup-cut-'))
  updateSettings({ backupDir: dir, backupKeep: 3 })
  const cut = join(dir, 'Starwright backup 2026-01-01 01.01.01')
  mkdirSync(cut)
  writeFileSync(join(cut, 'unfinished'), '')
  const other = join(dir, 'Starwright backup my own notes')
  mkdirSync(other)
  assert.equal(listBackups(dir).length, 0)
  await backupNow('manual')
  assert.ok(!existsSync(cut))
  assert.ok(existsSync(other), "a folder that isn't one of those is left alone")
  assert.equal(listBackups(dir).length, 1)
})

test('a backup that fails says so and leaves nothing behind', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vibeapp-backup-fail-'))
  const notAFolder = join(dir, 'file')
  writeFileSync(notAFolder, 'x')
  await assert.rejects(backupNow('export', notAFolder))
  const fine = await backupNow('export', dir) // not stuck on "already being made"
  assert.ok(existsSync(join(fine.path, 'memory.db')))
})
