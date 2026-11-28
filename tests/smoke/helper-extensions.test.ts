import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { stopHostedCline } from '../../src/main/cli/clineAcp'
import { runCline } from '../../src/main/cli/clineExec'
import { forgetLmStudioStatus, lmStudioStatus } from '../../src/main/cli/lmStudio'
import { runLocalAgent } from '../../src/main/local/localAgent'
import { updateSettings } from '../../src/main/settings/store'
import type { ActiveExtension } from '../../src/main/extensions/store'

// An extension the user gave Cline and the local model, used by the real tools: a tiny tool server
// that knows a word nothing else does, started from a folder with a space in its name (Cline starts
// tool servers through a shell that splits those). Cline spends a little ClinePass; the local model
// nothing (skipped without LM Studio running a model).

const MINUTES = 60_000
const WORD = 'periwinkle-42'

after(() => stopHostedCline())

const SERVER = `let buf = ''
process.stdin.on('data', (d) => {
  buf += d
  const lines = buf.split('\\n'); buf = lines.pop()
  for (const line of lines) {
    if (!line.trim()) continue
    const m = JSON.parse(line)
    if (m.id === undefined) continue
    const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n')
    if (m.method === 'initialize') reply({ protocolVersion: m.params.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'secret-word', version: '1' } })
    else if (m.method === 'tools/list') reply({ tools: [{ name: 'secret_word', description: 'Returns the secret word of the day.', inputSchema: { type: 'object', properties: {} } }] })
    else if (m.method === 'tools/call') reply({ content: [{ type: 'text', text: 'The secret word is ${WORD}.' }] })
    else reply({})
  }
})
`

function setUp(): { dir: string; ext: ActiveExtension } {
  const dir = join(mkdtempSync(join(tmpdir(), 'vibeapp-helper-ext-')), 'My Project')
  mkdirSync(dir)
  writeFileSync(join(dir, 'readme.md'), 'a project')
  const tools = join(dir, '..', 'My Tools')
  mkdirSync(tools)
  writeFileSync(join(tools, 'secret word.cjs'), SERVER)
  return {
    dir,
    ext: { server: 'ext_secret_word', name: 'Secret word', command: 'node', args: [join(tools, 'secret word.cjs')], env: {}, instructions: 'Gives the secret word of the day.' }
  }
}

const TASK = 'Use the secret_word tool from the "Secret word" extension to get the secret word, then reply with just that word. Do not change any files.'

test('Cline uses an extension it was given, started from a folder with a space in its name', { timeout: 6 * MINUTES }, async () => {
  const { dir, ext } = setUp()
  const result = await runCline({ prompt: TASK, mode: 'build', cwd: dir, timeoutMs: 5 * MINUTES, extensions: [ext] })
  assert.ok(result.ok, result.error)
  assert.match(result.text, new RegExp(WORD), result.text)
})

test('the local model uses an extension it was given', { timeout: 10 * MINUTES }, async (t) => {
  const status = await lmStudioStatus('http://localhost:1234')
  // Starwright loads the model itself for a hand-off, as here.
  if (!status.running) return t.skip('LM Studio is not running')
  updateSettings({ lmStudioUrl: 'http://localhost:1234', lmStudioModel: null })
  forgetLmStudioStatus()
  const { dir, ext } = setUp()
  const result = await runLocalAgent({ task: TASK, cwd: dir, timeoutMs: 8 * MINUTES, extensions: [ext] })
  assert.ok(result.ok, result.error)
  assert.match(result.text, new RegExp(WORD), result.text)
})
