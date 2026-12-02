import { test } from 'node:test'
import assert from 'node:assert/strict'
import { expandVars, mergePath, parseRegQuery, refreshPath } from '../../src/main/env/freshPath'

// A tool installed after Starwright started (its folder added to the saved PATH) is found by name
// from the next request on, instead of being "not recognized" and installed again.

test('folders added to the saved PATH are added at the end; nothing is removed, reordered or repeated', () => {
  const env = { USERPROFILE: 'C:\\Users\\me', AppData: 'C:\\Users\\me\\AppData\\Roaming' }
  const current = 'C:\\Windows\\system32;C:\\Users\\me\\bin\\;C:\\Starwright\\only-here'
  const merged = mergePath(
    current,
    ['C:\\Windows\\System32;C:\\Program Files\\nodejs\\', '%USERPROFILE%\\bin;%APPDATA%\\Python\\Python312\\Scripts;D:\\Tools\\go\\bin;;%NOT_SET%\\x'],
    env
  )
  assert.equal(
    merged,
    `${current};C:\\Program Files\\nodejs\\;C:\\Users\\me\\AppData\\Roaming\\Python\\Python312\\Scripts;D:\\Tools\\go\\bin`
  )
  assert.equal(mergePath(merged!, ['D:\\tools\\GO\\bin\\'], env), undefined, 'already there (case and a trailing slash aside)')
})

test("the saved Path is read from reg query's output", () => {
  const out = '\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    %USERPROFILE%\\bin;D:\\Tools\\go\\bin\r\n\r\n'
  assert.equal(parseRegQuery(out), '%USERPROFILE%\\bin;D:\\Tools\\go\\bin')
  assert.equal(parseRegQuery('    Path    REG_SZ    C:\\a'), 'C:\\a')
  assert.equal(parseRegQuery('ERROR: The system was unable to find the specified registry key or value.'), '')
  assert.equal(expandVars('%SystemRoot%\\x;%nope%', { SYSTEMROOT: 'C:\\Windows' }), 'C:\\Windows\\x;%nope%')
})

test('on Windows, a saved folder missing from this process is put back', { skip: process.platform !== 'win32' }, () => {
  const before = process.env.PATH ?? ''
  const dirs = before.split(';').filter(Boolean)
  try {
    // Take out the system folder, which is always on the saved PATH.
    process.env.PATH = dirs.filter((d) => !/\\system32\\?$/i.test(d)).join(';')
    assert.equal(refreshPath(true), true)
    assert.ok((process.env.PATH ?? '').split(';').some((d) => /\\system32\\?$/i.test(d)))
    assert.equal(refreshPath(true), false, 'nothing new the second time')
  } finally {
    process.env.PATH = before
  }
})
