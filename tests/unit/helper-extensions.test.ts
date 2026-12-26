import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  addExtension,
  helperExtensions,
  listExtensions,
  removeExtension,
  setExtensionHelpers,
  type ActiveExtension
} from '../../src/main/extensions/store'
import { helperExtensionNote, helperToolsNote } from '../../src/main/delegation/helperTools'
import { bridgeToolName, resultText, startExtensionBridge } from '../../src/main/local/extensionBridge'

const temps: string[] = []
const added: string[] = []
after(async () => {
  for (const id of added) removeExtension(id)
  // Servers are stopped by a taskkill started in the background: a stopped one may hold its folder a
  // moment longer on Windows, so the folders go asynchronously (a blocking retry would stop taskkill running).
  await Promise.all(temps.map((t) => rm(t, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })))
})

/** A folder with a space in its name, as a Windows user folder can have (a shell can split those). */
const spaced = (): string => {
  const parent = mkdtempSync(join(tmpdir(), 'vibeapp-unit-ext-'))
  temps.push(parent)
  const dir = join(parent, 'My Tools')
  mkdirSync(dir, { recursive: true })
  return dir
}

/** A tiny MCP server: one tool, "shout", that upper-cases its text (and one that fails). */
const ECHO_SERVER = `let buf = ''
process.stdin.on('data', (d) => {
  buf += d
  const lines = buf.split('\\n'); buf = lines.pop()
  for (const line of lines) {
    if (!line.trim()) continue
    const m = JSON.parse(line)
    const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n')
    if (m.method === 'initialize') reply({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'echo', version: '1' } })
    else if (m.method === 'tools/list') reply({ tools: [
      { name: 'shout', description: 'Upper-cases text.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
      { name: 'fail', description: 'Always fails.', inputSchema: { type: 'object', properties: {} } }
    ] })
    else if (m.method === 'tools/call' && m.params.name === 'shout') reply({ content: [{ type: 'text', text: String(m.params.arguments.text).toUpperCase() }, { type: 'image', data: 'x' }] })
    else if (m.method === 'tools/call') reply({ content: [{ type: 'text', text: 'it broke' }], isError: true })
  }
})
`

const echoExtension = (dir: string): ActiveExtension => {
  const script = join(dir, 'echo server.cjs')
  writeFileSync(script, ECHO_SERVER)
  return { server: 'ext_echo', name: 'Echo', command: process.execPath, args: [script], env: {}, instructions: 'Shout things.' }
}

test('the Extensions screen: the API model and the local model get an extension only when switched on, never a browser', () => {
  const plain = addExtension({ name: 'Helper Lookup', command: 'node', args: ['lookup.js'], env: {} })
  const browser = addExtension({ name: 'Browser Test', command: 'npx', args: ['-y', '@playwright/mcp@latest'], env: {} })
  const keyed = addExtension({ name: 'Keyed Thing', command: 'node', args: ['k.js'], env: {}, needsKeys: ['THING_KEY'], enabled: true })
  added.push(plain.id, browser.id, keyed.id)

  assert.equal(plain.forApi, false, 'off until the user switches it on')
  assert.equal(plain.forLocal, false)
  assert.equal(helperExtensions('api').some((e) => e.name === 'Helper Lookup'), false)

  setExtensionHelpers(plain.id, { forApi: true, forLocal: true })
  assert.ok(helperExtensions('api').some((e) => e.name === 'Helper Lookup'))
  assert.ok(helperExtensions('local').some((e) => e.name === 'Helper Lookup'))
  setExtensionHelpers(plain.id, { forLocal: false })
  assert.ok(!helperExtensions('local').some((e) => e.name === 'Helper Lookup'), 'each switch on its own')
  assert.ok(helperExtensions('api').some((e) => e.name === 'Helper Lookup'))

  const info = listExtensions().find((e) => e.id === browser.id)!
  assert.match(info.notForApi ?? '', /Browser tools stay with Claude and Codex/)
  assert.match(info.notForLocal ?? '', /Browser tools stay with Claude and Codex/)
  assert.throws(() => setExtensionHelpers(browser.id, { forLocal: true }), /Browser tools stay/)

  const keyedInfo = listExtensions().find((e) => e.id === keyed.id)!
  assert.equal(keyedInfo.notForApi, undefined, 'one with keys is fine: Starwright starts it, keys in memory')
  assert.equal(keyedInfo.notForLocal, undefined)
})

test("Claude's hand-off tool says who has which extensions, and who has a browser", () => {
  const ext = (name: string, args: string[] = []): ActiveExtension => ({ server: `ext_${name}`, name, command: 'npx', args, env: {}, instructions: '' })
  const withBrowser = helperToolsNote({ codex: [ext('Playwright', ['@playwright/mcp@latest']), ext('Docs')], api: [ext('Docs')], local: [] })
  assert.match(withBrowser, /Codex has the user's extensions \(Playwright, Docs\), the API model has Docs and the local model has none/)
  assert.match(withBrowser, /Only Codex has the browser/)
  const none = helperToolsNote({ codex: [ext('Docs')], api: [], local: [] })
  assert.match(none, /None of them has a browser, so do browser checks yourself/)
  assert.equal(helperExtensionNote([]), undefined)
  assert.match(helperExtensionNote([{ ...ext('Docs'), instructions: 'For library docs.' }])!, /- Docs \(tools named ext_Docs…\): For library docs\./)
})

test("the local model's bridge: starts an extension, offers its tools under its own names, passes calls on, names what won't start", async () => {
  const dir = spaced()
  const bridge = await startExtensionBridge(
    [echoExtension(dir), { server: 'ext_broken', name: 'Broken', command: process.execPath, args: ['-e', 'process.exit(3)'], env: {}, instructions: '' }],
    { cwd: dir, startTimeoutMs: 10_000 }
  )
  try {
    assert.deepEqual(bridge.tools.map((t) => t.function.name), ['ext_echo__shout', 'ext_echo__fail'])
    assert.match(bridge.tools[0].function.description, /^\(Echo\) Upper-cases text\./)
    assert.deepEqual(await bridge.call('ext_echo__shout', { text: 'hello' }), { text: 'HELLO\n[image left out]', ok: true })
    assert.deepEqual(await bridge.call('ext_echo__fail', {}), { text: 'it broke', ok: false })
    assert.equal(bridge.problems.length, 1)
    assert.match(bridge.problems[0], /^Broken couldn't be started \(it stopped \(exit code 3\)\)/)
  } finally {
    bridge.close()
  }
  assert.equal(bridgeToolName('ext_a', 'look.up/thing'), 'ext_a__look_up_thing')
  assert.equal(resultText({ content: [] }), '(no output)')
})
