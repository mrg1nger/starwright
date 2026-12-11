import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { RunResult } from '@shared/types'
import { deleteRun, getRuns, guessRunCommand, outputChange, plainOutput, saveRun, startRun, stopRun } from '../../src/main/preview/runs'

const folder = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), 'starwright-run-'))
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content)
  return dir
}

test('the command is guessed from the project files', () => {
  assert.equal(guessRunCommand(folder({ 'main.py': '' , 'helpers.py': '' })), 'python main.py')
  assert.equal(guessRunCommand(folder({ 'tool.py': '' })), 'python tool.py')
  assert.equal(guessRunCommand(folder({ 'a.py': '', 'b.py': '' })), null, 'two scripts: no guess')
  assert.equal(guessRunCommand(folder({ 'package.json': JSON.stringify({ bin: { tool: 'bin/x.js' } }), 'index.js': '' })), 'node index.js', 'a bin that is missing is skipped')
  assert.equal(guessRunCommand(folder({ 'package.json': JSON.stringify({ bin: 'cli.js' }), 'cli.js': '' })), 'node cli.js')
  assert.equal(guessRunCommand(folder({ 'package.json': JSON.stringify({ scripts: { start: 'node .' } }) })), 'npm start')
  assert.equal(guessRunCommand(folder({ 'Cargo.toml': '' })), 'cargo run')
  assert.equal(guessRunCommand(folder({ 'go.mod': '' })), 'go run .')
  assert.equal(guessRunCommand(folder({ 'Tool.csproj': '' })), 'dotnet run')
  assert.equal(guessRunCommand(folder({ 'pyproject.toml': '[project.scripts]\nshop = "shop.cli:main"\n' })), 'python -m shop.cli')
  assert.equal(guessRunCommand(folder({ 'backup.ps1': '' })), 'powershell -NoProfile -ExecutionPolicy Bypass -File backup.ps1')
  assert.equal(guessRunCommand(folder({ 'my tool.py': '' })), 'python "my tool.py"')
  assert.equal(guessRunCommand(folder({ 'README.md': '' })), null)
})

test('terminal output is read as plain text, and the change from last time is counted by lines', () => {
  assert.equal(plainOutput('\x1b[32mOK\x1b[0m\r\n\x1b]0;title\x07two\r\n\x1b[?25lthree'), 'OK\ntwo\nthree')
  assert.deepEqual(outputChange('a\nb\nc', 'a\nc\nd\ne'), { added: 2, removed: 1 })
  assert.deepEqual(outputChange('a\nb', 'a\nb\n'), { added: 0, removed: 0 })
  assert.deepEqual(outputChange('a\nb', 'a\nb\na\nb'), { added: 0, removed: 0 }, 'a redraw repeating lines is no change')
  assert.equal(plainOutput('Which item?\x1b[1Csword'), 'Which item? sword')
})

test('runs are saved per project, a guessed one is made once, and removing it does not bring it back', () => {
  const dir = folder({ 'main.py': 'print(1)\n' })
  const first = getRuns('run-test-guess', dir)
  assert.equal(first.runs.length, 1)
  assert.equal(first.runs[0].command, 'python main.py')
  assert.equal(first.runs[0].guessed, true)
  const added = saveRun('run-test-guess', dir, { name: 'Help', command: 'python main.py --help', input: 'y\n', auto: false })
  assert.equal(added.runs.length, 2)
  assert.equal(added.selected, added.runs[1].id)
  assert.throws(() => saveRun('run-test-guess', dir, { command: '  ' }), /Type the command/)
  assert.throws(() => saveRun('run-test-guess', dir, { command: 'a\nb' }), /one line/)
  let state = deleteRun('run-test-guess', dir, first.runs[0].id)
  state = deleteRun('run-test-guess', dir, state.runs[0].id)
  assert.equal(state.runs.length, 0, 'not guessed again')
})

test('a run goes in a terminal in the project folder, gets its typed input, and says what changed from last time', async () => {
  const dir = folder({ 'ask.js': "process.stdout.write('Name? ');process.stdin.once('data',(d)=>{console.log('Hello '+String(d).trim()+' v1');process.exit(3)})\n" })
  const { runs } = saveRun('run-test-go', dir, { name: 'Ask', command: 'node ask.js', input: 'Ada', auto: true })
  const runOnce = (): Promise<RunResult> =>
    new Promise((resolve) => {
      startRun('run-test-go', dir, runs[0].id, { data: () => undefined, exit: (_p, _id, result) => resolve(result) }, { auto: true })
    })
  {
    const first = await runOnce()
    assert.equal(first.exitCode, 3, first.output)
    assert.match(first.output, /Hello Ada v1/)
    assert.equal(first.changed, undefined, 'nothing to compare with yet')
    writeFileSync(join(dir, 'ask.js'), "process.stdin.once('data',(d)=>{console.log('Hello '+String(d).trim()+' v2');process.exit(0)})\n")
    const second = await runOnce()
    assert.equal(second.exitCode, 0)
    assert.match(second.output, /Hello Ada v2/)
    assert.ok(second.changed && second.changed.added >= 1 && second.changed.removed >= 1, JSON.stringify(second.changed))
    assert.match(second.previousOutput ?? '', /v1/)
    assert.equal(getRuns('run-test-go', dir).last[runs[0].id].exitCode, 0)

    // Stopped: reported as stopped, and not what the next run is compared with.
    writeFileSync(join(dir, 'ask.js'), 'setInterval(() => {}, 1000)\n')
    const stopped = new Promise<RunResult>((resolve) =>
      startRun('run-test-go', dir, runs[0].id, { data: () => undefined, exit: (_p, _id, result) => resolve(result) })
    )
    setTimeout(() => stopRun('run-test-go'), 1500)
    const result = await stopped
    assert.equal(result.stopped, true)
    assert.equal(result.exitCode, null)
    assert.match(getRuns('run-test-go', dir).last[runs[0].id].output, /v2/)
  }
})

test('a run going by itself is skipped when the files are the same as at the last run', async () => {
  const dir = folder({ 'hi.js': "console.log('hi')\n" })
  const { runs } = saveRun('run-test-skip', dir, { command: 'node hi.js', auto: true })
  const go = (tree: string, auto: boolean): Promise<string | null> =>
    new Promise((resolve) => {
      const { id } = startRun('run-test-skip', dir, runs[0].id, { data: () => undefined, exit: () => resolve(id) }, { auto, tree })
      if (!id) resolve(null)
    })
  assert.ok(await go('tree-1', false), 'run by hand')
  assert.equal(await go('tree-1', true), null, 'nothing changed since: skipped')
  assert.ok(await go('tree-2', true), 'files changed: runs')
  assert.ok(await go('tree-2', false), 'by hand it always runs')
})
