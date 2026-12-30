// End-to-end test of the real app: launches Electron with its own data folder
// and a fresh test project, and drives the screens through the Chrome
// DevTools protocol (clicks and typing, as a person would).
//
//   npm run e2e                    build, then test the development build
//   npm run e2e -- --packaged      test the installed-style build in release/win-unpacked
//                                  (run `npm run package` first)
//   npm run e2e -- --no-build      skip the build step
//
// Needs Claude Code and Codex installed and logged in. Takes several minutes
// and uses a little of both plans (Claude runs on Haiku). Screenshots of each
// step are saved to test-results/e2e/. Your own projects, memory and settings are never
// touched.

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { deflateSync } from 'node:zlib'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, hostname, networkInterfaces, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { pruneCodexTrust, removeTempRoot, useTempRoot } from '../../scripts/test-cleanup.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
// Everything this run makes in the temp folder lands in one folder, removed at the end.
const runTemp = useTempRoot('e2e-app')
const packaged = process.argv.includes('--packaged')
const shots = join(root, 'test-results', packaged ? 'e2e-packaged' : 'e2e')
const PORT = 9400 + Math.floor(Math.random() * 400)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---- setup ----------------------------------------------------------------------

const exe = join(root, 'release', 'win-unpacked', 'Starwright.exe')
if (packaged && !existsSync(exe)) {
  console.error(`No packaged app at ${exe}. Run \`npm run package\` first.`)
  process.exit(1)
}
if (!packaged && !process.argv.includes('--no-build')) {
  console.log('Building the app...')
  const built = spawnSync('npx', ['electron-vite', 'build'], { cwd: root, stdio: 'inherit', shell: true })
  if (built.status !== 0) process.exit(built.status ?? 1)
}
rmSync(shots, { recursive: true, force: true })
mkdirSync(shots, { recursive: true })

const PAGE = `<!doctype html><html><head><title>E2E Shop</title></head><body>
<h1 id="title">E2E Shop</h1><p>Potions and swords for sale.</p></body></html>
`
const project = mkdtempSync(join(tmpdir(), 'vibeapp-e2e-project-'))
writeFileSync(join(project, 'shop.js'), '// Shop prices: potion costs 25 gold, sword costs 140 gold.\nmodule.exports = { potion: 25, sword: 140 }\n')
writeFileSync(join(project, 'battle.js'), '// Battle damage formula: damage = attack * 2 - defence\nmodule.exports = (a, d) => a * 2 - d\n')
writeFileSync(join(project, 'index.html'), PAGE)
for (const args of [['init'], ['add', '-A'], ['-c', 'user.email=e2e@example.com', '-c', 'user.name=e2e', 'commit', '-m', 'start']]) {
  execFileSync('git', args, { cwd: project, stdio: 'ignore' })
}
const originalShop = readFileSync(join(project, 'shop.js'), 'utf-8')

const data = mkdtempSync(join(tmpdir(), 'vibeapp-e2e-data-'))
const PROJECT_ID = 'e2e-project'
const E2E_CODEX_MODEL = process.env.VIBEAPP_E2E_CODEX_MODEL ?? ''
writeFileSync(
  join(data, 'projects.json'),
  JSON.stringify({ projects: [{ id: PROJECT_ID, path: project, name: 'e2e-game', lastOpened: new Date().toISOString() }] })
)
writeFileSync(
  join(data, 'settings.json'),
  JSON.stringify({
    claudeModel: 'haiku', // cheap
    agentBalance: 'claude', // Claude does the edit itself, so Codex reviews it
    smartRouting: false, // no "quick edit" shortcut that would skip the review
    codexReview: true,
    autoMemory: false,
    codeMap: false,
    // Optional: when OpenAI is turning the usual Codex model away, test with another one.
    codexModel: E2E_CODEX_MODEL || null,
    // As if an older version ran last: the app should say once that it was updated.
    lastRunVersion: '0.0.1'
  })
)

/** A small solid-colour PNG, for the image test. */
function solidPng(r, g, b, size = 32) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (buf) => {
    let c = 0xffffffff
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type, body) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(body.length)
    const tb = Buffer.concat([Buffer.from(type), body])
    const c = Buffer.alloc(4)
    c.writeUInt32BE(crc(tb))
    return Buffer.concat([len, tb, c])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3, Buffer.from([r, g, b]))])
  const raw = Buffer.concat(Array.from({ length: size }, () => row))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}
const redImage = join(data, 'red-square.png')
writeFileSync(redImage, solidPng(220, 20, 20))

// Editors such as VS Code set this for the processes they start, and it would
// run Electron as plain Node instead of opening the app.
const env = { ...process.env, VIBEAPP_USER_DATA: data, VIBEAPP_TEST_HOOKS: '1', ELECTRON_ENABLE_LOGGING: '1' }
delete env.ELECTRON_RUN_AS_NODE
const command = packaged ? exe : createRequire(import.meta.url)('electron')
const appArgs = packaged ? [`--remote-debugging-port=${PORT}`] : ['.', `--remote-debugging-port=${PORT}`]
const app = spawn(command, appArgs, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
let appLog = ''
app.stdout.on('data', (d) => (appLog += d))
app.stderr.on('data', (d) => (appLog += d))

// ---- DevTools connections ----------------------------------------------------------

async function targets() {
  return (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
}

/** Connects to one page (the app window, or the preview's embedded page). */
async function attach(match) {
  const target = (await targets()).find(match)
  if (!target) return null
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)))
  let nextId = 0
  const pending = new Map()
  const errors = []
  ws.onmessage = (raw) => {
    const m = JSON.parse(raw.data)
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m)
      pending.delete(m.id)
    } else if (m.method === 'Runtime.exceptionThrown') {
      errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text)
    }
  }
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++nextId
      pending.set(id, resolve)
      ws.send(JSON.stringify({ id, method, params }))
    })
  await send('Runtime.enable')
  await send('Page.enable').catch(() => undefined)
  return {
    send,
    errors,
    close: () => ws.close(),
    async evaluate(expression) {
      const m = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      if (m.result?.exceptionDetails) throw new Error(m.result.exceptionDetails.exception?.description ?? 'evaluate failed')
      return m.result?.result?.value
    }
  }
}

let page
for (let i = 0; i < 120 && !page; i++) {
  try {
    page = await attach((t) => t.type === 'page' && /index\.html|localhost:5173/.test(t.url))
  } catch {
    // not up yet
  }
  if (!page) await sleep(500)
}
const cdp = (method, params) => page.send(method, params)
const evaluate = (expression) => page.evaluate(expression)

async function waitFor(expression, what, timeoutMs = 30_000, on = page) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    try {
      if (await on.evaluate(expression)) return
    } catch {
      // page mid-render
    }
    await sleep(400)
  }
  throw new Error(`Timed out waiting for: ${what}`)
}

/** Clicks the first visible, enabled element (a button by default) whose text contains `text`. */
async function click(text, selector = 'button') {
  const ok = await evaluate(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
      .find((e) => e.offsetParent !== null && !e.disabled && e.textContent.includes(${JSON.stringify(text)}))
    if (!el) return false
    el.click()
    return true
  })()`)
  if (!ok) throw new Error(`No clickable "${text}" (${selector})`)
  await sleep(300)
}

/** Fills a React-controlled input, as typing would. */
async function fill(selector, value) {
  await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    el.focus()
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set
    setter.call(el, ${JSON.stringify(value)})
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
}

const pressEscape = () => evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)

/** Types into the message box and presses Enter. */
async function type(text) {
  await waitFor(`!!document.querySelector('textarea.chat-input') && !document.querySelector('textarea.chat-input').disabled`, 'the message box')
  await evaluate(`document.querySelector('textarea.chat-input').focus()`)
  await cdp('Input.insertText', { text })
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
}

/** Sends a chat message and waits until the request has started. */
async function send(text) {
  await type(text)
  await waitFor(`!!document.querySelector('.chat-stop')`, 'the request to start', 15_000)
}

/** Waits for the current request (including any Codex review) to finish. */
function idle(timeoutMs = 600_000) {
  return waitFor(`!document.querySelector('.chat-stop') && !document.querySelector('.chat-item-thinking')`, 'the request to finish', timeoutMs)
}

const chatText = () => evaluate(`document.querySelector('.chat-log')?.innerText ?? ''`)
const lastReply = () =>
  evaluate(`[...document.querySelectorAll('.chat-item-assistant_text')].at(-1)?.innerText ?? ''`)

async function shot(name) {
  const m = await cdp('Page.captureScreenshot', { format: 'png' })
  if (m.result?.data) writeFileSync(join(shots, `${name}.png`), Buffer.from(m.result.data, 'base64'))
}

// ---- the steps ------------------------------------------------------------------

const results = []
/** VIBEAPP_E2E_ONLY="schedule|Deploy": only the steps whose names match (plus opening the app and the project). */
const only = process.env.VIBEAPP_E2E_ONLY ? new RegExp(`${process.env.VIBEAPP_E2E_ONLY}|app opens|test project opens`, 'i') : null

async function step(name, fn) {
  if (only && !only.test(name)) return
  const start = Date.now()
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`✔ ${name} (${((Date.now() - start) / 1000).toFixed(1)}s)`)
  } catch (err) {
    results.push({ name, ok: false, error: err.message })
    console.log(`✖ ${name}: ${err.message}`)
    // Leave nothing half-open for the next step.
    await pressEscape().catch(() => undefined)
    if (await evaluate(`!!document.querySelector('.chat-stop')`).catch(() => false)) {
      await click('Stop', 'button.chat-stop').catch(() => undefined)
      await idle(60_000).catch(() => undefined)
    }
  }
  // With a time limit: after the app has closed, the screenshot request would never be answered.
  await Promise.race([shot(name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()).catch(() => undefined), sleep(5000)])
}

const takeoverSwitch = join(data, 'test-claude-out')

// Claude Code writes plans to the real ~/.claude/plans; this run's are the new ones about the test shop.
const testStart = Date.now()
const plansDir = join(homedir(), '.claude', 'plans')
function planFilesFromThisRun() {
  if (!existsSync(plansDir)) return []
  return readdirSync(plansDir)
    .filter((f) => f.endsWith('.md'))
    .map((f) => join(plansDir, f))
    .filter((f) => {
      try {
        return statSync(f).mtimeMs >= testStart - 1000 && /shop\.js/.test(readFileSync(f, 'utf-8'))
      } catch {
        return false
      }
    })
}

try {
  if (!page) throw new Error('The app window never appeared.')

  await step('the app opens with both accounts ready', async () => {
    await waitFor(`[...document.querySelectorAll('.app-nav-tabs button')].some((b) => b.textContent === 'Projects' && !b.disabled)`, 'Claude to be ready', 90_000)
  })

  await step('after an update, VibeApp says so once', async () => {
    await waitFor(`/Starwright was updated to [\\d.]+ \\(from 0\\.0\\.1\\)/.test(document.querySelector('.update-banner')?.innerText ?? '')`, 'the "updated" note', 10_000)
    await click('OK', '.update-banner button')
    await waitFor(`!document.querySelector('.update-banner')`, 'the note to go', 5000)
    const saved = JSON.parse(readFileSync(join(data, 'settings.json'), 'utf-8'))
    if (saved.lastRunVersion === '0.0.1') throw new Error('the running version was not recorded')
  })

  await step('both usage meters show numbers', async () => {
    await waitFor(`[...document.querySelectorAll('.usage-meter')].length === 2 && [...document.querySelectorAll('.usage-meter')].every((m) => /%/.test(m.textContent))`, 'usage numbers', 60_000)
  })

  await step('the Dashboard: its cards, editing them (kept in settings), and Accounts under Settings', async () => {
    await click('Dashboard', '.app-nav-tabs button')
    const shown = `[...document.querySelectorAll('.dash-card')].map((c) => c.dataset.card).join(' ')`
    const expectCards = (want, what) => waitFor(`${shown} === ${JSON.stringify(want)}`, `${what} (${want})`, 5000)
    const savedCards = () => JSON.parse(readFileSync(join(data, 'settings.json'), 'utf-8')).dashboard
    await expectCards('stats projects tokens versions', 'the usual cards')
    await waitFor(`document.querySelector('[data-card="projects"]').innerText.includes('e2e-game') && /\\d/.test(document.querySelector('.dash-stats dd')?.innerText ?? '')`, 'projects and numbers', 10_000)
    await waitFor(`/Starwright[\\s\\S]*\\d+\\.\\d+\\.\\d+/.test(document.querySelector('[data-card="versions"]').innerText)`, 'the versions', 10_000)
    // Made-up usage, for the chart; taken out again so later steps count only their own.
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(join(data, 'memory.db'))
    try {
      db.exec('PRAGMA busy_timeout = 5000')
      const add = db.prepare("INSERT INTO usage_log (at, project_id, kind, agent, fresh, cached, output) VALUES (?, 'e2e-chart', 'request', ?, ?, ?, ?)")
      const agents = ['claude', 'codex', 'api', 'lmstudio']
      for (let back = 0; back < 28; back++) {
        if (back % 9 === 4) continue
        agents.forEach((agent, i) => add.run(new Date(Date.now() - back * 86_400_000).toISOString(), agent, Math.round(210_000 / (i + 1) + 60_000 * Math.sin(back + i)), 2_400_000, 9000))
      }
      await click('30 days', '.dash-period button')
      await waitFor(`document.querySelectorAll('.tokens-day').length === 30 && document.querySelectorAll('.tokens-legend li').length === 4`, 'a month of tokens by agent', 10_000)
      await sleep(300)
      await shot('dashboard-30-days')
      await click('7 days', '.dash-period button')
      await waitFor(`document.querySelectorAll('.tokens-day').length === 7`, 'a week', 10_000)
      await evaluate(`document.querySelectorAll('.tokens-day')[5].focus()`)
      await waitFor(`/Codex[\\s\\S]*Total/.test(document.querySelector('.tokens-tip')?.innerText ?? '')`, "a day's numbers", 5000)
      await shot('dashboard')
      if ((await evaluate(`document.querySelectorAll('.tokens-table tbody tr').length`)) !== 7) throw new Error('the table is not one row a day')
    } finally {
      db.exec("DELETE FROM usage_log WHERE project_id = 'e2e-chart'")
      db.close()
    }
    await click('Edit', '.dash-head button')
    if (!(await evaluate(`document.querySelector('.dash-card-body').inert`))) throw new Error('the cards still answer clicks while editing')
    await evaluate(`document.querySelector('[aria-label="Move Tokens used earlier"]').click()`)
    await expectCards('stats tokens projects versions', 'Tokens moved')
    await evaluate(`document.querySelector('[aria-label="Remove Versions"]').click()`)
    await expectCards('stats tokens projects', 'Versions removed')
    for (const card of ['Latest requests', 'Open to-dos', 'Coming up', 'Who did the work', 'Backups']) await click(card, '.dash-add button')
    await evaluate(`document.querySelector('[aria-label="Make Tokens used wide"]').click()`)
    // Dragging Backups onto the first card.
    await evaluate(`(async () => {
      const dataTransfer = new DataTransfer()
      const fire = (id, type) => document.querySelector('[data-card="' + id + '"]').dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }))
      fire('backup', 'dragstart'); await new Promise((r) => setTimeout(r, 100)); fire('stats', 'dragover'); fire('stats', 'drop')
    })()`)
    await expectCards('backup stats tokens projects activity todos schedules work', 'the added cards, Backups dragged first')
    await sleep(500)
    await shot('dashboard-editing')
    const saved = savedCards()
    if (saved?.map((c) => c.id).join(' ') !== 'backup stats tokens projects activity todos schedules work' || !saved[2].wide) throw new Error(`saved: ${JSON.stringify(saved)}`)
    await click('Done', '.dash-head button')
    await click('30 days', '.dash-period button')
    await click('Settings', '.app-nav-tabs button')
    await click('Accounts', '.settings-tabs button')
    await waitFor(`/Claude Code[\\s\\S]*Logged in/.test(document.querySelector('.accounts-view')?.innerText ?? '') && !document.querySelector('.theme-grid')`, 'Accounts under Settings', 10_000)
    await shot('settings-accounts')
    await click('General', '.settings-tabs button')
    await waitFor(`!!document.querySelector('.theme-grid') && !document.querySelector('.accounts-view')`, 'the general settings', 5000)
    await click('Dashboard', '.app-nav-tabs button')
    await expectCards('backup stats tokens projects activity todos schedules work', 'the arrangement kept')
    await sleep(800)
    await shot('dashboard-edited')
    await click('Edit', '.dash-head button')
    await click('Reset', '.dash-head button')
    await expectCards('stats projects tokens versions', 'the usual cards back')
    await sleep(400)
    if (savedCards() !== null) throw new Error('Reset left the old arrangement saved')
    await click('Done', '.dash-head button')
    await click('7 days', '.dash-period button')
    await click('e2e-game', 'button.dash-row')
    await waitFor(`!!document.querySelector('textarea.chat-input')`, 'the project, from its card')
  })

  await step('the test project opens', async () => {
    await click('Projects')
    await click('e2e-game', 'button.project-row')
    await waitFor(`!!document.querySelector('textarea.chat-input')`, 'the chat')
  })

  // -- the live preview --

  let preview
  await step('the live preview shows the project page', async () => {
    await waitFor(`!!document.querySelector('webview')`, 'the preview to start', 60_000)
    for (let i = 0; i < 40 && !preview; i++) {
      preview = await attach((t) => t.type === 'webview').catch(() => null)
      if (!preview) await sleep(500)
    }
    if (!preview) throw new Error('no preview page')
    await waitFor(`document.title === 'E2E Shop'`, 'the page to load', 30_000, preview)
  })

  await step('Point picks an element in the preview', async () => {
    if (!preview) throw new Error('no preview page')
    await click('Point')
    await sleep(800)
    const box = await preview.evaluate(`(() => { const r = document.getElementById('title').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await preview.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 })
    }
    await waitFor(`/E2E Shop/.test(document.querySelector('.picked-chip')?.innerText ?? '')`, 'the picked element chip', 10_000)
    await click('✕', '.picked-chip button')
  })

  await step('the divider between the chat and the preview drags to resize, folds either side away, and remembers the width', async () => {
    await waitFor(`!!document.querySelector('.split-handle')`, 'the divider')
    const widthOf = (sel) => evaluate(`Math.round(document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect().width ?? -1)`)
    const body = await evaluate(`(() => { const r = document.querySelector('.chat-body').getBoundingClientRect(); return { x: r.x, w: r.width } })()`)
    const handle = await evaluate(`(() => { const r = document.querySelector('.split-handle').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + 12 } })()`)
    // Drag across the preview (a webview) to 65%: the pointer stays with the divider.
    const to = body.x + body.w * 0.65
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: handle.x, y: handle.y })
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: handle.x, y: handle.y, button: 'left', clickCount: 1 })
    for (let i = 1; i <= 8; i++) {
      await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: handle.x + ((to - handle.x) * i) / 8, y: handle.y, button: 'left', buttons: 1 })
    }
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to, y: handle.y, button: 'left', clickCount: 1 })
    await sleep(300)
    const chatW = await widthOf('.chat-main')
    if (Math.abs(chatW / body.w - 0.65) > 0.03) throw new Error(`the chat is ${chatW}px of ${body.w}px after dragging to 65%`)
    const saved = Number(await evaluate(`localStorage.getItem('vibeapp.chatWidth')`))
    if (Math.abs(saved - 65) > 3) throw new Error(`saved width ${saved}`)

    // Fold the preview away: the chat takes the room, and the preview keeps running behind it.
    await click('›', '.split-fold')
    await sleep(300)
    if ((await widthOf('.chat-main')) < body.w * 0.9) throw new Error('the chat did not take the room')
    if (!(await evaluate(`!!document.querySelector('webview')`))) throw new Error('the preview was closed, not folded away')
    // The Preview button brings it back.
    await click('Preview', '.chat-header-actions button')
    await sleep(300)
    if (Math.abs((await widthOf('.chat-main')) / body.w - 0.65) > 0.03) throw new Error('the Preview button did not unfold it at its width')

    // Fold the chat away: the preview takes the room; › brings the chat back.
    await click('‹', '.split-fold')
    await sleep(300)
    if ((await widthOf('.chat-main')) > 0) throw new Error('the chat is still showing')
    if ((await widthOf('.preview-pane')) < body.w * 0.9) throw new Error('the preview did not take the room')
    await click('›', '.split-fold')
    await sleep(300)
    if ((await widthOf('.chat-main')) <= 0) throw new Error('the chat did not come back')

    // Double-click puts the usual width back.
    await evaluate(`document.querySelector('.split-handle').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`)
    await sleep(300)
    if (Math.abs((await widthOf('.chat-main')) / body.w - 0.42) > 0.03) throw new Error('double-click did not reset the width')
  })

  await step('the Terminal drawer under the preview runs commands in the project folder, folds away and keeps its output', async () => {
    const screenText = `(document.querySelector('.project-terminal .xterm-rows')?.innerText ?? '')`
    const typeInTerminal = async (text) => {
      await evaluate(`document.querySelector('.project-terminal .xterm-helper-textarea').focus()`)
      await cdp('Input.insertText', { text })
      await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    }
    if (await evaluate(`document.querySelector('.terminal-drawer')?.classList.contains('open')`)) await click('Terminal', '.terminal-toggle')
    await click('Terminal', '.terminal-toggle')
    // A long folder path wraps over several rows, so the rows are read as one line.
    const joined = `${screenText}.replace(/\\n/g, '')`
    await waitFor(`/PS .*>/.test(${joined})`, 'the PowerShell prompt', 30_000)
    await typeInTerminal("'TERM' + '_OK'; (Get-Location).Path")
    await waitFor(`/TERM_OK/.test(${screenText})`, 'the command output', 15_000)
    const printed = (await evaluate(joined)).toLowerCase()
    if (!printed.slice(printed.lastIndexOf('term_ok')).includes(project.toLowerCase())) throw new Error(`the command line isn't in the project folder:\n${await evaluate(screenText)}`)
    // The preview is still there above it.
    if ((await evaluate(`Math.round(document.querySelector('.preview-pane').getBoundingClientRect().height)`)) < 150) throw new Error('the preview was squeezed out')

    // Folded away and opened again: the same shell, output kept.
    await click('Terminal', '.terminal-toggle')
    if (await evaluate(`document.querySelector('.project-terminal').offsetParent !== null`)) throw new Error('still showing after folding away')
    await click('Terminal', '.terminal-toggle')
    await sleep(500)
    if (!/TERM_OK/.test(await evaluate(screenText))) throw new Error('the output was lost after folding away')

    // Another screen and back: the shell kept running and its output comes back.
    await typeInTerminal('$starwrightMark = 41 + 1')
    await sleep(500)
    await click('Settings', '.app-nav-tabs button')
    await click('Projects', '.app-nav-tabs button')
    await click('e2e-game', 'button.project-row')
    await waitFor(`/TERM_OK/.test(${screenText})`, 'the earlier output', 15_000)
    await typeInTerminal("'MARK=' + $starwrightMark")
    await waitFor(`/MARK=42/.test(${screenText})`, 'the same shell (its variable kept)', 15_000)
    await shot('terminal-open')
    await click('Terminal', '.terminal-toggle')
  })

  await step('projects get tags, and the Projects list filters by tag and by a search, remembered for next time', async () => {
    const names = `[...document.querySelectorAll('.project-row .project-name')].map((e) => e.firstChild.textContent).join()`
    const extra = ['tag-site', 'tag-board', 'tag-scrap'].map((name) => {
      const dir = join(runTemp, name)
      mkdirSync(dir, { recursive: true })
      return dir
    })
    const ids = []
    try {
      for (const dir of extra) ids.push((await evaluate(`window.vibe.project.openFolder(${JSON.stringify(dir)})`)).id)
      await click('Settings', '.app-nav-tabs button')
      await click('Projects', '.app-nav-tabs button')
      await waitFor(`${names} === 'tag-scrap,tag-board,tag-site,e2e-game'`, 'the four projects, last opened first', 10_000)
      if (await evaluate(`!!document.querySelector('.project-tag-filter')`)) throw new Error('a filter row before any tags')

      // A new tag on one, then the same tag clicked on for another.
      await evaluate(`document.querySelector('[aria-label="Tags for tag-site"]').click()`)
      await fill('.project-tag-editor input', 'website')
      await click('Add', '.project-tag-editor button')
      await waitFor(`/website/.test(document.querySelector('.project-tag-filter')?.innerText ?? '')`, 'the new tag in the filter', 10_000)
      await evaluate(`document.querySelector('[aria-label="Tags for tag-board"]').click()`)
      await click('website', '.project-tag-editor button')
      await waitFor(`document.querySelectorAll('.project-tag-label').length === 2`, 'both labels', 10_000)
      await fill('.project-tag-editor input', 'esp32, hardware')
      await click('Add', '.project-tag-editor button')
      await waitFor(`document.querySelectorAll('.project-tag-label').length === 4`, 'the two added at once', 10_000)
      await shot('project-tags')
      // As narrow as a phone: nothing runs off the side.
      await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false })
      await sleep(500)
      const over = await evaluate(`[...document.querySelectorAll('.recent-projects *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.className).join()`)
      await shot('project-tags-narrow')
      await cdp('Emulation.clearDeviceMetricsOverride')
      if (over) throw new Error(`runs off a narrow screen: ${over}`)
      await click('Done', '.project-tag-editor button')

      await click('website', '.project-tag-filter button')
      await waitFor(`${names} === 'tag-board,tag-site'`, 'only the websites', 10_000)
      await click('esp32', '.project-tag-filter button')
      await waitFor(`${names} === 'tag-board'`, 'both tags at once', 10_000)
      await click('Settings', '.app-nav-tabs button')
      await click('Projects', '.app-nav-tabs button')
      await waitFor(`${names} === 'tag-board'`, 'the filter kept', 10_000)
      await click('No tags', '.project-tag-filter button')
      await waitFor(`${names} === 'tag-scrap,e2e-game'`, 'the untagged ones', 10_000)
      await click('All', '.project-tag-filter button')
      await fill('.project-search', 'scrap')
      await waitFor(`${names} === 'tag-scrap'`, 'the search', 10_000)
    } finally {
      for (const id of ids) await evaluate(`window.vibe.project.remove(${JSON.stringify(id)}, true).then(() => true)`)
      await evaluate(`localStorage.removeItem('starwright.projectTags')`)
      await click('Settings', '.app-nav-tabs button')
      await click('Projects', '.app-nav-tabs button')
      await click('e2e-game', 'button.project-row')
      await waitFor(`!!document.querySelector('.chat-view')`, 'the project open again', 15_000)
    }
  })

  await step('the Run view runs a command-line program in the preview with what to type into it, says how it went, and points Claude at its output', async () => {
    const cli = join(project, 'cli.js')
    writeFileSync(cli, "const prices = { potion: 25, sword: 140 }\nprocess.stdout.write('Which item? ')\nprocess.stdin.once('data', (d) => { const item = String(d).trim(); console.log(item + ' costs ' + prices[item] + ' gold'); process.exit(0) })\n")
    const screen = `(document.querySelector('.run-view .xterm-rows')?.innerText ?? '')`
    const status = `(document.querySelector('.run-view .run-status')?.innerText ?? '')`
    try {
      await click('Run view', '.preview-toolbar button')
      await waitFor(`!!document.querySelector('.run-view')`, 'the Run view', 10_000)
      await click('＋', '.run-view .preview-toolbar button')
      await fill('.run-form input', 'node cli.js')
      await fill('.run-form textarea', 'sword')
      await click('Save', '.run-form button')
      await waitFor(`!document.querySelector('.run-form') && /node cli\.js/.test(document.querySelector('.run-view .preview-status').innerText)`, 'the saved run', 10_000)
      await click('Run', '.run-view button.run-go')
      await waitFor(`/sword costs 140 gold/.test(${screen})`, 'the program output, with the typed input', 30_000)
      await waitFor(`/Finished OK/.test(${status})`, 'how it went', 15_000)
      await shot('run-view')

      // Pointing at the output puts it with the next message.
      await click('Point', '.run-view button')
      await waitFor(`/The output of node cli\.js/.test(document.querySelector('.picked-chip')?.innerText ?? '')`, 'the output chip', 10_000)
      await click('✕', '.picked-chip button')

      // Again, changed: the view says what changed since last time.
      writeFileSync(cli, readFileSync(cli, 'utf-8').replace('140', '150'))
      await click('Run', '.run-view button.run-go')
      await waitFor(`/sword costs 150 gold/.test(${screen}) && /output changed since last time [(]1 new line, 1 gone[)]/.test(${status})`, 'what changed since last time', 30_000)

      // Back to the page.
      await click('Page', '.run-view button')
      await waitFor(`!document.querySelector('.run-view') && !!document.querySelector('.preview-pane webview')`, 'the page preview again', 30_000)
    } finally {
      rmSync(cli, { force: true })
    }
  })

  await step('the Files pane lists the project, shows a file highlighted or formatted, hides a key file and mentions a file in the chat', async () => {
    writeFileSync(join(project, 'files-e2e.md'), '# Files check\n\nSome **bold** words.\n')
    writeFileSync(join(project, 'server.key'), 'PRIVATE-KEY-e2e-0123456789')
    try {
      await click('Files', '.chat-header button')
      await waitFor(`[...document.querySelectorAll('.files-tree .file-row')].some((r) => r.textContent.includes('shop.js'))`, 'the file list', 15_000)
      // A file added since the last checkpoint has the "new" mark.
      await waitFor(
        `[...document.querySelectorAll('.files-tree .file-row')].some((r) => r.textContent.includes('files-e2e.md') && r.querySelector('.file-change-dot.new'))`,
        'the new-file mark',
        10_000
      )
      await shot('files-list')
      // Downloading is for Remote access devices: on the computer the files are already here.
      if (await evaluate(`!!document.querySelector('.file-download') || [...document.querySelectorAll('.files-bar button')].some((b) => b.textContent.includes('.zip'))`)) throw new Error('the desktop app shows download buttons')
      // Markdown is shown formatted, with a switch to its text.
      await fill('.files-filter', 'files-e2e')
      await click('files-e2e.md', '.files-tree .file-match')
      await waitFor(`document.querySelector('.file-markdown h1')?.textContent === 'Files check'`, 'the formatted Markdown', 10_000)
      await click('Text', '.file-actions button')
      await waitFor(`(document.querySelector('.file-code .file-text')?.textContent ?? '').startsWith('# Files check')`, 'the Markdown text', 5000)
      await click('Files', '.file-view-bar button')
      // Code is highlighted, with line numbers.
      await fill('.files-filter', 'shop.js')
      await click('shop.js', '.files-tree .file-match')
      await waitFor(`!!document.querySelector('.file-text .hljs-comment') && !!document.querySelector('.file-text .hljs-number')`, 'the highlighted code', 10_000)
      const lines = await evaluate(`document.querySelector('.file-lines').textContent`)
      if (!/^1\n2\n3$/.test(lines)) throw new Error(`line numbers: ${JSON.stringify(lines)}`)
      await shot('files-pane')
      // "Mention in chat" puts the path in the message box.
      await click('Mention in chat', '.file-actions button')
      await waitFor(`document.querySelector('textarea.chat-input').value === 'shop.js '`, 'the path in the message box', 5000)
      await fill('textarea.chat-input', '')
      // A key file is listed by name but never shown.
      await click('Files', '.file-view-bar button')
      await fill('.files-filter', 'server.key')
      await click('server.key', '.files-tree .file-match')
      await waitFor(`/passwords or keys/.test(document.querySelector('.file-body')?.innerText ?? '')`, 'the secret-file note', 10_000)
      if ((await evaluate(`document.querySelector('.files-pane').innerText`)).includes('PRIVATE-KEY')) throw new Error("the key file's contents are on screen")
      // Nothing outside the project, even when asked directly.
      const outside = await evaluate(`window.vibe.files.read(${JSON.stringify(PROJECT_ID)}, '../e2e-outside.txt').then(() => 'read', (e) => e.message)`)
      if (!/Not a file in this project/.test(outside)) throw new Error(`a path outside the project: ${outside}`)
    } finally {
      rmSync(join(project, 'files-e2e.md'), { force: true })
      rmSync(join(project, 'server.key'), { force: true })
      await click('Preview', '.chat-header button').catch(() => undefined)
    }
  })

  await step('a plugin needs approving, then its panel opens in a locked-down frame and reads the project through the API', async () => {
    const pane = `document.querySelector('.plugins-pane')?.innerText ?? ''`
    try {
      await click('Plugins', '.chat-header button')
      await waitFor(`/No plugins yet/.test(${pane})`, 'the empty plugin list', 10_000)
      await click('Add Project Pulse', '.plugins-pane button')
      await waitFor(`/Needs your approval/.test(${pane})`, 'the example, waiting for approval', 10_000)
      const asking = await evaluate(pane)
      if (!/Read Starwright's records/.test(asking) || !/Read this project's files/.test(asking) || !/no internet/.test(asking)) {
        throw new Error(`the approval doesn't say what it asks for: ${asking}`)
      }
      const early = await evaluate(`window.vibe.plugins.openPanel(${JSON.stringify(PROJECT_ID)}, 'global:project-pulse', 'pulse').then(() => 'opened', (e) => e.message)`)
      if (!/needs approving/.test(early)) throw new Error(`opened before it was approved: ${early}`)
      await shot('plugin-approval')
      // A few days of records for it to show.
      {
        const { DatabaseSync } = await import('node:sqlite')
        const db = new DatabaseSync(join(data, 'memory.db'))
        try {
          const day = (n, h) => new Date(Date.now() - n * 86400000 - h * 3600000).toISOString()
          const request = db.prepare("INSERT INTO request_log (at, project_id, mode, text, outcome, seconds) VALUES (?, ?, 'build', ?, ?, 30)")
          const use = db.prepare('INSERT INTO usage_log (at, project_id, kind, agent, model, fresh, cached, output) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          for (const [n, outcome] of [[0, 'done'], [0, 'done'], [1, 'stopped'], [3, 'done'], [3, 'error'], [3, 'done']]) {
            request.run(day(n, 1), PROJECT_ID, 'pulse e2e request', outcome)
            use.run(day(n, 1), PROJECT_ID, 'turn', 'claude', 'sonnet', 4000, 60000, 1500)
          }
          use.run(day(1, 2), PROJECT_ID, 'handoff', 'codex', 'gpt-5.5', 20000, 90000, 6000)
          const handoff = db.prepare("INSERT INTO handoffs (project_id, agent, brief, status, started_at, finished_at, files, model) VALUES (?, ?, 'pulse e2e', ?, ?, ?, '[\"a.js\"]', ?)")
          handoff.run(PROJECT_ID, 'codex', 'done', day(1, 2), day(1, 1), 'gpt-5.5')
          handoff.run(PROJECT_ID, 'api', 'failed', day(3, 2), day(3, 1), 'qwen3.6-plus')
        } finally {
          db.close()
        }
      }
      await click('Approve', '.plugin-approval button')
      await click('Open Pulse', '.plugin-actions button')
      await waitFor(`document.querySelector('iframe.plugin-frame')?.getAttribute('sandbox') === 'allow-scripts'`, 'the sandboxed frame', 10_000)

      // Inside the frame: its own page (a frame of its own in DevTools, or reached through the main page).
      let frame = null
      for (let i = 0; i < 20 && !frame; i++) {
        frame = await attach((t) => (t.url ?? '').startsWith('starwright-plugin://')).catch(() => null)
        if (!frame) {
          const tree = await cdp('Page.getFrameTree')
          const child = (tree.result?.frameTree?.childFrames ?? []).find((f) => f.frame.url.startsWith('starwright-plugin://'))
          if (child) {
            const world = await cdp('Page.createIsolatedWorld', { frameId: child.frame.id, worldName: 'e2e' })
            const contextId = world.result?.executionContextId
            if (contextId) {
              frame = {
                async evaluate(expression) {
                  const m = await cdp('Runtime.evaluate', { expression, contextId, returnByValue: true, awaitPromise: true })
                  if (m.result?.exceptionDetails) throw new Error(m.result.exceptionDetails.exception?.description ?? 'evaluate failed')
                  return m.result?.result?.value
                },
                close: () => undefined,
                isolated: true
              }
            }
          }
        }
        if (!frame) await sleep(500)
      }
      if (!frame) throw new Error("couldn't reach the plugin's frame")
      try {
        await waitFor(`/^Updated/.test(document.getElementById('status')?.textContent ?? '')`, 'Pulse to read the records', 15_000, frame)
        const seen = await frame.evaluate(`({
          title: document.getElementById('title').textContent,
          tiles: document.querySelectorAll('.tile').length,
          bars: document.querySelectorAll('#per-day .hit').length,
          drawn: document.querySelectorAll('#per-day path.bar').length,
          requests: document.querySelector('.tile .value')?.textContent,
          agents: [...document.querySelectorAll('#handoffs tbody tr')].map((r) => r.cells[0].textContent),
          tokenRows: document.querySelectorAll('#tokens .hbar').length,
          bg: getComputedStyle(document.documentElement).getPropertyValue('--sw-bg').trim(),
          theme: document.documentElement.dataset.theme
        })`)
        if (seen.title !== 'Project Pulse · e2e-game') throw new Error(`the title: ${seen.title}`)
        if (seen.tiles !== 5 || seen.bars !== 30 || seen.drawn !== 3 || seen.requests !== '6' || seen.tokenRows !== 2 || seen.agents.length !== 2) {
          throw new Error(`what Pulse drew: ${JSON.stringify(seen)}`)
        }
        if (!seen.bg || !seen.theme) throw new Error(`the theme didn't reach the panel: ${JSON.stringify(seen)}`)
        if (frame.isolated) console.log('    (frame reached through the main page: the network and parent checks are skipped)')
        else {
          // Locked down: no network, and Starwright's page is out of reach.
          const net = await frame.evaluate(`fetch('https://example.com/').then(() => 'fetched', () => 'blocked')`)
          if (net !== 'blocked') throw new Error('the panel reached the internet')
          const parent = await frame.evaluate(`(() => { try { return window.parent.document.title || 'read' } catch { return 'blocked' } })()`)
          if (parent !== 'blocked') throw new Error("the panel read Starwright's page")
          const api = await frame.evaluate(`typeof window.vibe`)
          if (api !== 'undefined') throw new Error("the panel has Starwright's own API")
        }
        await frame.evaluate(`window.scrollTo(0, document.body.scrollHeight)`)
        await shot('plugin-pulse-tables')
        await frame.evaluate(`window.scrollTo(0, 0)`)
        // Remembers the range it was on (its storage), across opening again.
        await frame.evaluate(`document.querySelector('[data-days="7"]').click()`)
        await sleep(800)
      } finally {
        frame.close()
      }
      await shot('plugin-pulse')
      await click('↻', '.plugins-pane .files-bar button')
      let again = null
      for (let i = 0; i < 20 && !again; i++) {
        again = await attach((t) => (t.url ?? '').startsWith('starwright-plugin://')).catch(() => null)
        if (!again) await sleep(500)
      }
      if (!again) throw new Error("couldn't reach the reopened panel")
      try {
        await waitFor(`document.querySelector('[data-days="7"]')?.getAttribute('aria-pressed') === 'true'`, 'the range it was on', 10_000, again)
      } finally {
        again.close()
      }
      await click('← Plugins', '.plugins-pane button')
      await click('Turn off', '.plugin-actions button')
      await waitFor(`/Turned off/.test(${pane})`, 'the plugin turned off', 10_000)
    } finally {
      {
        // The records made up for it go again: later steps count the real ones.
        const { DatabaseSync } = await import('node:sqlite')
        const db = new DatabaseSync(join(data, 'memory.db'))
        try {
          db.prepare("DELETE FROM request_log WHERE project_id = ? AND text = 'pulse e2e request'").run(PROJECT_ID)
          db.prepare("DELETE FROM usage_log WHERE project_id = ? AND ((fresh = 4000 AND cached = 60000) OR (fresh = 20000 AND cached = 90000))").run(PROJECT_ID)
          db.prepare("DELETE FROM handoffs WHERE project_id = ? AND brief = 'pulse e2e'").run(PROJECT_ID)
        } finally {
          db.close()
        }
      }
      rmSync(join(data, 'plugins'), { recursive: true, force: true })
      rmSync(join(data, 'plugins-approved.json'), { force: true })
      await click('Preview', '.chat-header button').catch(() => undefined)
    }
  })

  await step('a plugin with a command: shown word for word to approve, run by its button, its panel lists what it found and drafts a request; Pause all stops it', async () => {
    const pane = `document.querySelector('.plugins-pane')?.innerText ?? ''`
    const marker = join(project, 'todo-e2e.js')
    writeFileSync(marker, '// TODO: e2e marker comment\n')
    try {
      await click('Plugins', '.chat-header button')
      await click('Add TODO Finder', '.plugins-pane button')
      await waitFor(`/Needs your approval/.test(${pane})`, 'TODO Finder, waiting for approval', 10_000)
      const asking = await evaluate(pane)
      if (!asking.includes('node {plugin}/scan.js') || !/Run programs on this computer/.test(asking) || !/When a request changed files: Scan for TODOs/.test(asking) || !/Every day at 09:00/.test(asking)) {
        throw new Error(`the approval doesn't show the command and when it runs: ${asking}`)
      }
      await shot('plugin-command-approval')
      const early = await evaluate(`window.vibe.plugins.run(${JSON.stringify(PROJECT_ID)}, 'global:todo-finder', 'scan').then(() => 'ran', (e) => e.message)`)
      if (!/needs approving/.test(early)) throw new Error(`ran before it was approved: ${early}`)
      await click('Approve', '.plugin-approval button')
      await click('▶ Scan now', '.plugin-actions button')
      await waitFor(`/TODO Finder · Scan for TODOs finished in [\\d.]+ s: Found 1 /.test(document.querySelector('.chat-log')?.innerText ?? '')`, 'the run in the chat', 30_000)
      await waitFor(`/✓ Scan for TODOs done/.test(${pane})`, 'the run on its card', 10_000)

      await click('Open TODOs', '.plugin-actions button')
      let frame = null
      for (let i = 0; i < 20 && !frame; i++) {
        frame = await attach((t) => (t.url ?? '').startsWith('starwright-plugin://')).catch(() => null)
        if (!frame) await sleep(500)
      }
      if (!frame) throw new Error("couldn't reach the panel's frame")
      try {
        await waitFor(`[...document.querySelectorAll('.item .text')].some((t) => t.textContent === 'e2e marker comment')`, 'the TODO in the panel', 15_000, frame)
        await frame.evaluate(`[...document.querySelectorAll('.item')].find((i) => /e2e marker/.test(i.textContent)).querySelector('.ask').click()`)
      } finally {
        frame.close()
      }
      await waitFor(`/todo-e2e\.js at line 1: "e2e marker comment"/.test(document.querySelector('textarea.chat-input')?.value ?? '')`, 'the request in the message box', 10_000)
      await shot('plugin-todo-panel')
      await fill('textarea.chat-input', '')

      await click('← Plugins', '.plugins-pane button')
      await click('Pause all', '.plugins-pane .files-bar button')
      await waitFor(`/Every plugin is paused/.test(${pane})`, 'plugins paused', 10_000)
      const paused = await evaluate(`window.vibe.plugins.run(${JSON.stringify(PROJECT_ID)}, 'global:todo-finder', 'scan').then(() => 'ran', (e) => e.message)`)
      if (!/paused/.test(paused)) throw new Error(`ran while paused: ${paused}`)
      await shot('plugins-paused')
      await click('Resume plugins', '.plugin-paused button')
      await waitFor(`!/Every plugin is paused/.test(${pane}) && /▶ Scan now/.test(${pane})`, 'plugins resumed', 10_000)
    } finally {
      rmSync(marker, { force: true })
      await evaluate(`window.vibe.plugins.setPaused(false)`).catch(() => undefined)
      rmSync(join(data, 'plugins'), { recursive: true, force: true })
      rmSync(join(data, 'plugins-approved.json'), { force: true })
      await click('Preview', '.chat-header button').catch(() => undefined)
    }
  })

  await step('over Remote: a device opens a plugin panel from its own address and uses its button; a read-only one can only look; approving stays on the computer', async () => {
    const port = 7491
    const base = `http://localhost:${port}`
    const PID = JSON.stringify(PROJECT_ID)
    const KEY = 'global:todo-finder'
    const before = await evaluate(`window.vibe.settings.get()`)
    try {
      await evaluate(`window.vibe.plugins.addExample('todo-finder')`)
      const hash = await evaluate(`window.vibe.plugins.list(${PID}).then((l) => l.plugins.find((p) => p.key === '${KEY}').hash)`)
      await evaluate(`window.vibe.plugins.approve(${PID}, '${KEY}', ${JSON.stringify(hash)})`)
      await evaluate(`window.vibe.settings.update({ remoteAccess: 'local', remotePort: ${port}, remoteReadOnly: false }).then(() => window.vibe.remote.apply())`)
      const pairAs = async (readOnly) => {
        if (readOnly) await evaluate(`window.vibe.settings.update({ remoteReadOnly: true })`)
        const code = await evaluate(`window.vibe.remote.status().then((s) => s.pairingCode)`)
        const r = await fetch(`${base}/api/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: readOnly ? 'e2e viewer' : 'e2e phone', remember: false }) })
        if (readOnly) await evaluate(`window.vibe.settings.update({ remoteReadOnly: false })`)
        const body = await r.json()
        if (!body.token) throw new Error(`pairing failed: ${JSON.stringify(body)}`)
        return body.token
      }
      const call = (token, channel, args) =>
        fetch(`${base}/api/invoke`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ channel, args }) }).then(async (r) => ({ status: r.status, body: await r.json() }))
      const phone = await pairAs(false)
      const viewer = await pairAs(true)

      // A device with full access: the panel comes from Remote's own address, under its one-time token.
      const opened = await call(phone, 'vibe:plugins:openPanel', [PROJECT_ID, KEY, 'list'])
      if (opened.status !== 200) throw new Error(`opening over Remote: ${JSON.stringify(opened.body)}`)
      const { token, remotePath } = opened.body.result
      const page = await fetch(base + remotePath)
      const policy = page.headers.get('content-security-policy') ?? ''
      const html = await page.text()
      if (page.status !== 200 || !policy.includes(`script-src ${base}/plugin-panel/${token}/ `) || !policy.includes("default-src 'none'")) throw new Error(`the page over Remote: ${page.status} ${policy}`)
      if (!html.includes(`/plugin-panel/${token}/_starwright/api.js`)) throw new Error("the page's helper script isn't pointed at the panel's address")
      const api = await fetch(`${base}/plugin-panel/${token}/_starwright/api.js`)
      if (api.status !== 200 || !(await api.text()).includes('window.starwright')) throw new Error('the helper script over Remote')
      const css = await fetch(`${base}/plugin-panel/${token}/finder.css`)
      if (css.status !== 200) throw new Error(`the panel's own file over Remote: ${css.status}`)
      const run = await call(phone, 'vibe:plugins:run', [PROJECT_ID, KEY, 'scan'])
      if (run.status !== 200 || !run.body.result.ok) throw new Error(`its button over Remote: ${JSON.stringify(run.body)}`)
      for (const channel of ['vibe:plugins:approve', 'vibe:plugins:setOff', 'vibe:plugins:setPaused']) {
        const r = await call(phone, channel, [PROJECT_ID, KEY, hash])
        if (r.status !== 403 || !/computer running Starwright/.test(r.body.error)) throw new Error(`${channel} over Remote: ${JSON.stringify(r)}`)
      }

      // A read-only device: it can list and open, and its panel can read, nothing more.
      const list = await call(viewer, 'vibe:plugins:list', [PROJECT_ID])
      if (list.status !== 200 || !list.body.result.plugins.some((p) => p.key === KEY)) throw new Error(`listing read-only: ${JSON.stringify(list.body)}`)
      const seen = await call(viewer, 'vibe:plugins:openPanel', [PROJECT_ID, KEY, 'list'])
      const viewToken = seen.body.result.token
      const runs = await call(viewer, 'vibe:plugins:call', [viewToken, 'commands.runs', ['scan']])
      if (runs.status !== 200 || !runs.body.result.length) throw new Error(`reading runs read-only: ${JSON.stringify(runs.body)}`)
      for (const [channel, args] of [['vibe:plugins:call', [viewToken, 'commands.run', ['scan']]], ['vibe:plugins:run', [PROJECT_ID, KEY, 'scan']], ['vibe:plugins:call', [viewToken, 'storage.set', ['a', 1]]]]) {
        const r = await call(viewer, channel, args)
        if (r.status !== 403 || !/read-only/.test(r.body.error)) throw new Error(`${channel} ${args[1]} read-only: ${JSON.stringify(r)}`)
      }
      await call(phone, 'vibe:plugins:closePanel', [token])
      if ((await fetch(base + remotePath)).status !== 404) throw new Error('a closed panel is still served')
    } finally {
      await evaluate(`window.vibe.remote.status().then((s) => Promise.all(s.devices.filter((d) => d.name.startsWith('e2e ')).map((d) => window.vibe.remote.revoke(d.id))))`).catch(() => undefined)
      await evaluate(`window.vibe.settings.update(${JSON.stringify({ remoteAccess: before.remoteAccess, remotePort: before.remotePort, remoteReadOnly: before.remoteReadOnly })}).then(() => window.vibe.remote.apply())`).catch(() => undefined)
      rmSync(join(data, 'plugins'), { recursive: true, force: true })
      rmSync(join(data, 'plugins-approved.json'), { force: true })
    }
  })

  await step('an error in the page shows the "Something broke" banner', async () => {
    if (!preview) throw new Error('no preview page')
    writeFileSync(join(project, 'index.html'), PAGE.replace('</body>', '<script>throw new Error("e2e boom")</script></body>'))
    await click('⟳')
    await waitFor(`/Something broke in your app/.test(document.body.innerText)`, 'the problem banner', 30_000)
    await click('Dismiss', '.problem-banner button')
    writeFileSync(join(project, 'index.html'), PAGE)
    await click('⟳')
  })

  // -- building, reviewing, undoing --

  await step('Claude edits a file itself and Codex double-checks it', async () => {
    await send('Add a function sellPrice(item) to shop.js that returns half of that item\'s price, rounded down, and export it alongside the prices. Make the edit yourself; do not hand it to Codex.')
    await waitFor(`!!document.querySelector('.review-card')`, 'the Codex review to start', 300_000)
    await idle()
    if (!/sellPrice/.test(readFileSync(join(project, 'shop.js'), 'utf-8'))) throw new Error('shop.js was not changed')
    const review = await evaluate(`[...document.querySelectorAll('.review-card')].map((c) => c.innerText).join(' | ')`)
    if (/couldn't review/i.test(review)) throw new Error(`review failed: ${review}`)
    if (!/double-checked|found \d+ issue/i.test(review)) throw new Error(`no review result: ${review}`)
    // Starwright's own checks ran on Claude's change too (shop.js is a script; the project has an npm test).
    const log = await evaluate(`document.querySelector('.chat-log').innerText`)
    if (!/Checks on Claude's changes passed: .*syntax OK/.test(log)) throw new Error(`no checks line: ${log.slice(-1500)}`)
  })

  await step('Undo puts the file back', async () => {
    await click('Undo', 'button.chat-undo')
    await waitFor(`/Undid changes/.test(document.querySelector('.chat-log').innerText)`, 'the "Undid changes" notice', 20_000)
    if (readFileSync(join(project, 'shop.js'), 'utf-8') !== originalShop) throw new Error('shop.js is not back to how it was')
  })

  await step('a checkpoint is saved and listed on the History screen', async () => {
    writeFileSync(join(project, 'notes.md'), '# Notes\n')
    await click('Checkpoint')
    await waitFor(`!!document.querySelector('.checkpoint-modal input')`, 'the checkpoint box', 5000)
    await fill('.checkpoint-modal input', 'E2E checkpoint')
    await click('Save', '.checkpoint-modal-actions button').catch(() => click('Checkpoint', '.checkpoint-modal-actions button'))
    await waitFor(`!document.querySelector('.checkpoint-modal')`, 'the box to close', 15_000)
    const log = execFileSync('git', ['log', '--oneline', '-1'], { cwd: project }).toString()
    if (!/E2E checkpoint/.test(log)) throw new Error(`not committed: ${log}`)
    await click('History')
    await waitFor(`/E2E checkpoint/.test(document.body.innerText)`, 'the checkpoint in History', 10_000)
    await click('Back', 'button').catch(() => click('←', 'button'))
    await waitFor(`!!document.querySelector('textarea.chat-input')`, 'the chat again', 10_000)
  })

  // -- plan mode --

  const planCards = () => evaluate(`[...document.querySelectorAll('.plan-card')].map((c) => ({ status: c.className, text: c.innerText }))`)

  await step('Plan mode proposes a plan and changes nothing', async () => {
    await click('Plan', '.chat-mode-switch button')
    await send('Add a function buyPrice(item) to shop.js that returns the item\'s price plus 10%, rounded up, and export it alongside the prices.')
    await waitFor(`!!document.querySelector('.plan-card-pending')`, 'a proposed plan', 300_000)
    await idle(120_000)
    if (readFileSync(join(project, 'shop.js'), 'utf-8') !== originalShop) throw new Error('shop.js changed before the plan was approved')
    const steps = await evaluate(`document.querySelectorAll('.plan-card-pending .plan-step').length`)
    console.log(`  (plan with ${steps} steps)`)
    if (steps < 1) throw new Error('the plan has no steps')
  })

  await step('"Change it" sends feedback and Claude revises the plan', async () => {
    await click('Change it', '.plan-card-pending button')
    await waitFor(`!!document.querySelector('.plan-change textarea')`, 'the feedback box', 5000)
    await fill('.plan-change textarea', 'Also add a one-line comment above the function saying what it does.')
    await click('Revise the plan', '.plan-change button')
    await waitFor(`document.querySelectorAll('.plan-card').length >= 2 && !!document.querySelector('.plan-card-pending')`, 'the revised plan', 300_000)
    await idle(120_000)
    const cards = await planCards()
    if (!/plan-card-revised/.test(cards[0].status)) throw new Error('the first plan is not marked as revised')
    if (readFileSync(join(project, 'shop.js'), 'utf-8') !== originalShop) throw new Error('shop.js changed before approval')
  })

  await step('"Approve and build" builds the plan and ticks its steps off', async () => {
    await click('Approve and build', '.plan-card-pending button')
    await waitFor(`!!document.querySelector('.chat-stop')`, 'building to start', 15_000)
    await idle(600_000)
    const shop = readFileSync(join(project, 'shop.js'), 'utf-8')
    if (!/buyPrice/.test(shop)) throw new Error('buyPrice was not added')
    const card = await evaluate(`(() => { const c = [...document.querySelectorAll('.plan-card-approved')].at(-1); return c ? { done: c.querySelectorAll('.plan-step-done').length, steps: c.querySelectorAll('.plan-step').length } : null })()`)
    if (!card) throw new Error('no approved plan card')
    console.log(`  (${card.done} of ${card.steps} steps ticked off)`)
    if (card.done < 1) throw new Error('no steps were ticked off while building')
  })

  await step('with "Free first", plan steps are marked for hand-off with how hard they are and who would likely get them', async () => {
    const before = await evaluate(`window.vibe.settings.get()`)
    await evaluate(`window.vibe.settings.update({ workMode: 'manual', workFaders: { claude: 2, codex: 2, api: 3, local: 4 } })`)
    try {
      await click('Plan', '.chat-mode-switch button')
      await send('Add three things to the shop: a function discountPrice(item) in shop.js returning 80% of the price rounded down, unit tests for it in shop.test.js, and a short section about prices in README.md.')
      await waitFor(`!!document.querySelector('.plan-card-pending')`, 'a proposed plan', 300_000)
      await idle(120_000)
      const labels = await evaluate(`[...document.querySelectorAll('.plan-card-pending .plan-who')].map((e) => e.textContent)`)
      console.log(`  (steps: ${labels.join(' | ')})`)
      await shot('plan-handoff-labels')
      if (labels.some((l) => /^Codex$/.test(l))) throw new Error('a step still names Codex')
      if (!labels.some((l) => /^Hand off/.test(l))) throw new Error('no step is marked for hand-off under Free first')
      if (!labels.some((l) => /→ (Local model|API model|Codex)/.test(l))) throw new Error('no hand-off step says who would likely get it')
      await click('Cancel', '.plan-card-pending button')
    } finally {
      await evaluate(`window.vibe.settings.update(${JSON.stringify({ workMode: before.workMode ?? 'auto', workFaders: before.workFaders ?? { claude: 3, codex: 3, api: 3, local: 3 } })})`).catch(() => undefined)
      await click('Build', '.chat-mode-switch button').catch(() => undefined)
    }
  })

  await step('a cancelled plan changes nothing', async () => {
    const before = readFileSync(join(project, 'shop.js'), 'utf-8')
    await click('Plan', '.chat-mode-switch button')
    await send('Rename the potion to elixir everywhere in shop.js.')
    await waitFor(`!!document.querySelector('.plan-card-pending')`, 'a proposed plan', 300_000)
    await idle(120_000)
    await click('Cancel', '.plan-card-pending button')
    await waitFor(`!document.querySelector('.plan-card-pending') && [...document.querySelectorAll('.plan-card-cancelled')].length > 0`, 'the plan to show as cancelled', 10_000)
    if (readFileSync(join(project, 'shop.js'), 'utf-8') !== before) throw new Error('shop.js changed')
    await click('Build', '.chat-mode-switch button')
    // Back to how the rest of the test expects the file.
    writeFileSync(join(project, 'shop.js'), originalShop)
  })

  await step('in Plan mode, doing something now asks once (what and why), then builds with the switch on Build', async () => {
    await click('Plan', '.chat-mode-switch button')
    try {
      await send("I've already checked it, no plan needed: put the potion price up to 30 gold in shop.js now.")
      await waitFor(`!!document.querySelector('.leave-plan-banner')`, 'the "leave Plan mode?" prompt', 60_000).catch(async (err) => {
        const waiting = await evaluate(`window.vibe.chat.pendingConfirmations(${JSON.stringify(PROJECT_ID)}).then((p) => JSON.stringify(p))`)
        throw new Error(`${err.message}. Prompts waiting: ${waiting}. The chat ends: ${(await chatText()).slice(-500)}`)
      })
      const prompt = await evaluate(`document.querySelector('.leave-plan-banner').innerText`)
      console.log(`  (${prompt.replace(/\s+/g, ' ').slice(0, 200)})`)
      if (!/What:/.test(prompt) || !/Why:/.test(prompt)) throw new Error('the prompt does not say what and why')
      if (readFileSync(join(project, 'shop.js'), 'utf-8') !== originalShop) throw new Error('shop.js changed before the prompt was answered')
      await shot('leave-plan')
      await click('Switch to Build and allow', '.leave-plan-banner button')
      await idle(300_000)
      if (!/30/.test(readFileSync(join(project, 'shop.js'), 'utf-8'))) throw new Error('the potion price was not changed after allowing it')
      const active = await evaluate(`document.querySelector('.chat-mode-switch button.active')?.innerText ?? ''`)
      if (!/Build/.test(active)) throw new Error(`the switch shows "${active}", not Build`)
      const notes = await evaluate(`document.body.innerText`)
      if (!/Left Plan mode with your OK/.test(notes)) throw new Error('no note in the chat that Plan mode was left')
      if (await evaluate(`document.querySelectorAll('.leave-plan-banner').length`)) throw new Error('the prompt is still showing')
    } finally {
      await click('Build', '.chat-mode-switch button').catch(() => undefined)
      writeFileSync(join(project, 'shop.js'), originalShop)
    }
  })

  await step('if Claude skips the progress tool, the plan still ticks off or finishes honestly', async () => {
    const noProgress = join(data, 'test-no-plan-progress')
    writeFileSync(noProgress, '')
    try {
      await click('Plan', '.chat-mode-switch button')
      await send('Add a function discount(item, percent) to shop.js that returns the price minus that percent, rounded down, and export it alongside the prices.')
      await waitFor(`!!document.querySelector('.plan-card-pending')`, 'a proposed plan', 300_000)
      await idle(120_000)
      await click('Approve and build', '.plan-card-pending button')
      await waitFor(`!!document.querySelector('.chat-stop')`, 'building to start', 15_000)
      await idle(600_000)
      if (!/discount/.test(readFileSync(join(project, 'shop.js'), 'utf-8'))) throw new Error('discount was not added')
      const card = await evaluate(`(() => { const c = [...document.querySelectorAll('.plan-card-approved')].at(-1); return c ? { done: c.querySelectorAll('.plan-step-done').length, steps: c.querySelectorAll('.plan-step').length, status: c.querySelector('.plan-card-status').innerText } : null })()`)
      if (!card) throw new Error('no approved plan card')
      console.log(`  (${card.done} of ${card.steps} ticked; status "${card.status}")`)
      if (!/finished|stopped/i.test(card.status)) throw new Error(`the card never says the build ended: ${card.status}`)
      if (card.done < card.steps && !/weren't reported/.test(card.status)) throw new Error('untracked steps are not admitted')
    } finally {
      rmSync(noProgress, { force: true })
      await click('Build', '.chat-mode-switch button').catch(() => undefined)
      writeFileSync(join(project, 'shop.js'), originalShop)
    }
  })

  await step('a big request in Build asks "Plan it first?"', async () => {
    const before = readFileSync(join(project, 'shop.js'), 'utf-8')
    await type('Please make these changes to shop.js:\n- add a shield costing 60 gold\n- add a bow costing 90 gold\n- add an arrow costing 2 gold\n- add a comment listing every item')
    await waitFor(`!!document.querySelector('.plan-suggestion')`, 'the "Plan it first?" card', 60_000)
    await idle(30_000)
    if (readFileSync(join(project, 'shop.js'), 'utf-8') !== before) throw new Error('shop.js changed before choosing')
    await click('Plan it', '.plan-suggestion button')
    await waitFor(`!!document.querySelector('.plan-card-pending')`, 'a proposed plan', 300_000)
    await idle(120_000)
    await click('Cancel', '.plan-card-pending button')
    await waitFor(`!document.querySelector('.plan-card-pending')`, 'the plan to be cancelled', 10_000)
    if (readFileSync(join(project, 'shop.js'), 'utf-8') !== before) throw new Error('shop.js changed')
  })

  await step('built and cancelled plans leave no old plan file behind', async () => {
    // Claude Code's plan files are in the real ~/.claude/plans (it has no test setting); count this run's.
    const left = planFilesFromThisRun()
    if (left.length) throw new Error(`still there: ${left.join(', ')}`)
  })

  // -- the Notes tab: to-do list and notes --

  const todos = () => evaluate(`window.vibe.todos.list(${JSON.stringify(PROJECT_ID)})`)

  await step('the Notes tab saves to-dos and notes, and warns about a secret key', async () => {
    await click('Notes', '.chat-header-actions button')
    await waitFor(`!!document.querySelector('.todo-add input')`, 'the Notes tab', 10_000)
    for (const text of ['Add a shield to shop.js costing 60 gold', 'Write a README']) {
      await fill('.todo-add input', text)
      await click('Add', '.todo-add button')
    }
    await waitFor(`document.querySelectorAll('.todo-list .todo-item').length === 2`, 'both to-dos', 10_000)
    await evaluate(`[...document.querySelectorAll('.todo-item')].find((r) => r.textContent.includes('README')).querySelector('input[type=checkbox]').click()`)
    await waitFor(`/Done \\(1\\)/.test(document.querySelector('.notes-pane').innerText)`, 'the done list', 10_000)
    await fill('textarea.notes-text', 'Test server: http://localhost:3000\nLogin: admin / admin')
    await sleep(1500)
    const saved = await evaluate(`window.vibe.notes.get(${JSON.stringify(PROJECT_ID)})`)
    if (!/localhost:3000/.test(saved.text)) throw new Error(`notes not saved: ${JSON.stringify(saved)}`)
    await fill('textarea.notes-text', 'Test server: http://localhost:3000\nAWS key AKIAABCDEFGHIJKLMNOP')
    await waitFor(`!!document.querySelector('.notes-secret-warning')`, 'the secret warning', 5000)
    await fill('textarea.notes-text', 'Test server: http://localhost:3000')
    await sleep(1500)
    const list = await todos()
    if (list.length !== 2 || !list.find((t) => /README/.test(t.text))?.done) throw new Error(`to-dos: ${JSON.stringify(list)}`)
  })

  await step('"Build this" sends a to-do to Claude and ticks it off when done', async () => {
    await evaluate(`[...document.querySelectorAll('.todo-item')].find((r) => r.textContent.includes('shield')).querySelector('.todo-build').click()`)
    await waitFor(`!!document.querySelector('.chat-stop')`, 'the request to start', 15_000)
    await idle(600_000)
    if (!/shield/i.test(readFileSync(join(project, 'shop.js'), 'utf-8'))) throw new Error('shop.js has no shield')
    await waitFor(
      `window.vibe.todos.list(${JSON.stringify(PROJECT_ID)}).then((l) => l.find((t) => /shield/.test(t.text))?.done === true)`,
      'the to-do to be ticked off',
      20_000
    )
    writeFileSync(join(project, 'shop.js'), originalShop)
  })

  await step('Claude reads the notes when asked, and adds a leftover to the to-do list', async () => {
    await send('Check my notes for this project and tell me the test server address. Also put "Add a sell button to the shop" on my to-do list for later. Change no files.')
    await idle(300_000)
    if (!/localhost:3000/.test(await lastReply())) throw new Error(`no address in the reply: ${(await lastReply()).slice(0, 200)}`)
    // The list on screen updates by itself (the agent writes from its own process).
    await waitFor(`[...document.querySelectorAll('.todo-item')].some((r) => /sell button/i.test(r.textContent) && /from Claude/.test(r.textContent))`, 'the new to-do on screen', 20_000)
  })

  // Needs Claude's address pointed at nothing for the whole run, so it's asked for: VIBEAPP_E2E_OUTAGE=1
  // ANTHROPIC_BASE_URL=http://127.0.0.1:9 CLAUDE_CODE_MAX_RETRIES=0 VIBEAPP_E2E_ONLY='service down'.
  if (process.env.VIBEAPP_E2E_OUTAGE === '1') {
    await step("with Claude's service down, Codex takes the request", async () => {
      await send('Reply with the single word READY. Change no files and run nothing.')
      await waitFor(`/service isn't answering, so Codex/.test(document.body.innerText)`, 'Codex taking over', 90_000)
      await idle(300_000)
      const first = await chatText()
      if (!/READY/.test(first.slice(first.lastIndexOf('so Codex is handling')))) throw new Error(`no answer from Codex: ${first.slice(-300)}`)
      await send('Reply with the single word AGAIN. Change no files and run nothing.')
      await idle(300_000)
      const second = (await chatText()).slice(first.length - 50)
      if (/isn't answering right now/.test(second)) throw new Error('it tried Claude again straight away')
    })
  }

  await step('Codex adds to the to-do list too', async () => {
    writeFileSync(takeoverSwitch, '')
    try {
      await send('Put "Check the shop on a phone" on my to-do list for later, using your to-do tools. Change no files.')
      await idle(600_000)
    } finally {
      rmSync(takeoverSwitch, { force: true })
    }
    await waitFor(`[...document.querySelectorAll('.todo-item')].some((r) => /on a phone/i.test(r.textContent) && /from Codex/.test(r.textContent))`, "Codex's to-do on screen", 20_000)
    if (readFileSync(join(project, 'shop.js'), 'utf-8') !== originalShop) throw new Error('shop.js changed')
  })

  await step('a to-do done in the background comes in merged with what changed meanwhile, with its own Undo', async () => {
    const note = join(project, 'NOTES-BG.md')
    await fill('.todo-add input', 'Create a file named NOTES-BG.md containing exactly one line: background was here')
    await click('Add', '.todo-add button')
    const row = `[...document.querySelectorAll('.todo-item')].find((r) => /NOTES-BG/.test(r.textContent))`
    await waitFor(`!!${row}`, 'the to-do', 10_000)
    await evaluate(`${row}.querySelector('.todo-background').click()`)
    await waitFor(`/is on it/.test(${row}?.textContent ?? '')`, 'the "on it" badge', 30_000)
    await waitFor(`!!document.querySelector('.background-strip')`, 'the background strip', 10_000)
    await shot('background-working')
    // Meanwhile the user changes another file in the real project (written directly: Claude's way of
    // editing varies, and once a command of its own hung for the whole step).
    writeFileSync(join(project, 'shop.js'), `// shop open\n${originalShop}`)
    await waitFor(`/finished "Create a file named NOTES-BG/.test(document.querySelector('.chat-log').innerText)`, 'the background result', 900_000)
    await shot('background-done')
    const log = await evaluate(`document.querySelector('.chat-log').innerText`)
    if (!/it's in/.test(log)) throw new Error(`not brought in: ${log.slice(-600)}`)
    if (!/Not reviewed: Codex did it|Codex reviewed it/.test(log)) throw new Error(`no review line: ${log.slice(-600)}`)
    if (!existsSync(note) || !/background was here/.test(readFileSync(note, 'utf-8'))) throw new Error('NOTES-BG.md is missing')
    if (!readFileSync(join(project, 'shop.js'), 'utf-8').startsWith('// shop open')) throw new Error('the change made meanwhile was lost in the merge')
    await waitFor(
      `window.vibe.todos.list(${JSON.stringify(PROJECT_ID)}).then((l) => l.find((t) => /NOTES-BG/.test(t.text))?.done === true)`,
      'the to-do to be ticked off',
      20_000
    )
    if (await evaluate(`!!document.querySelector('.background-strip')`)) throw new Error('the strip is still showing')
    // Its Undo takes out only the background work.
    await evaluate(`[...document.querySelectorAll('button.chat-undo')].find((b) => /NOTES-BG/.test(b.parentElement.innerText)).click()`)
    for (let i = 0; existsSync(note); i++) {
      if (i > 40) throw new Error('NOTES-BG.md was not undone')
      await sleep(500)
    }
    if (!readFileSync(join(project, 'shop.js'), 'utf-8').startsWith('// shop open')) throw new Error('Undo took out the change made meanwhile too')
    writeFileSync(join(project, 'shop.js'), originalShop)
  })

  // VIBEAPP_API_KEY (with VIBEAPP_API_PROVIDER, default openrouter, and VIBEAPP_API_MODEL): a real AI
  // service for the steps where the API model does the work (it spends a little). Or VIBEAPP_API_URL (and
  // VIBEAPP_API_MODEL): any OpenAI-style server, such as a llama-server, as a Custom service, for free.
  // Without either they're skipped.
  const useRealApi = async () => {
    const url = process.env.VIBEAPP_API_URL
    const key = process.env.VIBEAPP_API_KEY || (url ? 'not-needed' : '')
    if (!key) return false
    const provider = url ? 'custom' : process.env.VIBEAPP_API_PROVIDER || 'openrouter'
    await evaluate(`window.vibe.settings.update(${JSON.stringify({ apiProvider: provider, apiUrl: url || null, apiContext: url ? 32_768 : null, apiModel: process.env.VIBEAPP_API_MODEL || 'moonshotai/kimi-k2', apiHandoffs: true, apiMonthlyLimit: 5, apiTaskLimit: 1 })})`)
    await evaluate(`window.vibe.api.setKey(${JSON.stringify(provider)}, ${JSON.stringify(key)}).then(() => true)`)
    return true
  }

  await step('Claude hands a job to the API model and the change lands', async () => {
    if (!(await useRealApi())) return console.log('  (skipped: neither VIBEAPP_API_KEY nor VIBEAPP_API_URL is set)')
    try {
      await send("Use the run_subtask tool with agent 'api' to hand this to the API model: add a shield costing 60 gold to the exports in shop.js. Don't edit it yourself.")
      await idle(600_000)
      if (!/shield/.test(readFileSync(join(project, 'shop.js'), 'utf-8'))) throw new Error('the shield was not added')
      const card = await evaluate(`(() => { const c = [...document.querySelectorAll('.tool-card-delegation')].at(-1); return c ? c.innerText : '' })()`)
      if (!/API model/i.test(card)) throw new Error(`no API model hand-off card: ${card.slice(0, 200)}`)
      console.log(`  (${card.replace(/\s+/g, ' ').slice(0, 160)})`)
      // The hand-off's record has the model, and the report has the track record.
      const report = await evaluate(`window.vibe.usage.report(1)`)
      const line = /^ {2}- API model \([^)]+\), \S+: \d+.*$/m.exec(report)?.[0]
      if (!line) throw new Error(`no model on the API model's hand-off in the report:\n${report.split('\n').filter((l) => /API model/.test(l)).join('\n')}`)
      if (!/^## Track record /m.test(report)) throw new Error('no Track record section in the report')
      console.log(`  (${line.trim()}; ${/^- Moved down now: .*$/m.exec(report)?.[0]})`)
    } finally {
      writeFileSync(join(project, 'shop.js'), originalShop)
    }
  })

  await step("a Codex hand-off shows tokens as it runs and records the model Codex used, read from its own session file", async () => {
    try {
      await send("Use the run_subtask tool with agent 'codex' to hand this to Codex: add the comment // Prices are in gold. as the first line of shop.js. Don't edit it yourself.")
      // While it runs: the time and Claude's tokens on the Thinking line, and the hand-off's own on its card.
      await waitFor(`/\\d+s.*↓ [\\d.]+[kM]? written.*[\\d.]+[kM]? context/.test(document.querySelector('.live-usage')?.textContent ?? '')`, "Claude's live tokens", 120_000)
      console.log(`  (${await evaluate("document.querySelector('.chat-item-thinking')?.textContent")})`)
      await waitFor(`/^ · read [\\d.]+[kM]? · wrote [\\d.]+[kM]?$/.test(document.querySelector('.codex-feed .tool-tokens')?.textContent ?? '')`, "the hand-off's live tokens", 600_000)
      await shot('live-tokens')
      await idle(600_000)
      console.log(`  (Codex card: ${await evaluate("[...document.querySelectorAll('.codex-feed .tool-tokens')].at(-1)?.textContent")})`)
      if (!/Prices are in gold/.test(readFileSync(join(project, 'shop.js'), 'utf-8'))) throw new Error('the comment was not added')
      const report = await evaluate(`window.vibe.usage.report(1)`)
      const line = /^ {2}- Codex \([^)]+\), \S+: \d+.*$/m.exec(report)?.[0]
      if (!line) throw new Error(`no model on Codex's hand-off in the report:\n${report.split('\n').filter((l) => /Codex/.test(l)).join('\n')}`)
      console.log(`  (${line.trim()})`)
    } finally {
      writeFileSync(join(project, 'shop.js'), originalShop)
    }
  })

  await step('a request still running shows as running after a visit to Settings, with its new steps', async () => {
    await send('Run this command and nothing else, then reply with the single word DONE: node -e "setTimeout(() => console.log(42), 20000)"')
    await click('Settings', '.app-nav-tabs button')
    await sleep(2000)
    await click('Projects', '.app-nav-tabs button')
    await click('e2e-game', 'button.project-row')
    await waitFor(`!!document.querySelector('.chat-stop') && !!document.querySelector('.chat-item-thinking')`, 'the running request on screen again', 15_000)
    await idle(300_000)
    if (!/DONE/.test(await lastReply())) throw new Error(`the reply did not arrive on screen: ${(await lastReply()).slice(0, 200)}`)
  })

  await step('a request left at once for the Memory screen (while it is still being got ready) shows with its message, running, on the way back', async () => {
    const ask = 'Run this command and nothing else, then reply with the single word FINISHED: node -e "setTimeout(() => console.log(42), 20000)"'
    // Straight away: the Undo copy and Haiku's label take a moment before Claude has the request.
    await send(ask)
    await click('🧠 Memory')
    await click('Back', 'button')
    await waitFor(`!!document.querySelector('.chat-stop') && !!document.querySelector('.chat-item-thinking')`, 'the running request on screen again', 15_000)
    if (!(await chatText()).includes('reply with the single word FINISHED')) throw new Error('the message being worked on is missing from the chat')
    await idle(300_000)
    if (!/FINISHED/.test(await lastReply())) throw new Error(`the reply did not arrive on screen: ${(await lastReply()).slice(0, 200)}`)
  })

  await step("the API model's command outside the project gets Claude's Allow/Deny prompt, and runs once allowed", async () => {
    if (!(await useRealApi())) return console.log('  (skipped: neither VIBEAPP_API_KEY nor VIBEAPP_API_URL is set)')
    const outsideFile = join(tmpdir(), `starwright-e2e-outside-${Date.now()}.txt`)
    const shown = outsideFile.replace(/\\/g, '/')
    try {
      await send(
        `Call the tool mcp__vibe_tools__run_subtask (load it with ToolSearch first if you need to) with agent 'api' to hand this to the API model, word for word (not a helper agent of your own, and not yourself): "Run exactly this one command and nothing else, then report its output: node -e \\"require('fs').writeFileSync('${shown}', 'ok')\\"". Don't run it yourself.`
      )
      await waitFor(`/The API model wants to run a command/.test(document.querySelector('.confirmation-banner')?.textContent ?? '')`, "the API model's Allow/Deny prompt", 300_000)
      await click('Allow', '.confirmation-banner button')
      await idle(600_000)
      if (!existsSync(outsideFile)) throw new Error('the allowed command did not run')
    } finally {
      rmSync(outsideFile, { force: true })
    }
  })

  await step('Autopilot turned on mid-hand-off: the waiting prompt clears itself and the API model asks no more', async () => {
    if (!(await useRealApi())) return console.log('  (skipped: neither VIBEAPP_API_KEY nor VIBEAPP_API_URL is set)')
    const files = [1, 2].map((n) => join(tmpdir(), `starwright-e2e-nutz-${n}-${Date.now()}.txt`))
    const [first, second] = files.map((f) => f.replace(/\\/g, '/'))
    try {
      await send(
        `Call the tool mcp__vibe_tools__run_subtask (load it with ToolSearch first if you need to) with agent 'api' to hand this to the API model, word for word (not a helper agent of your own, and not yourself): "Run exactly these two commands, one at a time, and nothing else, then report: node -e \\"require('fs').writeFileSync('${first}', 'ok')\\" and then node -e \\"require('fs').writeFileSync('${second}', 'ok')\\"". Don't run them yourself.`
      )
      await waitFor(`/The API model wants to run a command/.test(document.querySelector('.confirmation-banner')?.textContent ?? '')`, "the API model's first Allow/Deny prompt", 300_000)
      await click('Autopilot', '.go-nutz-control button')
      await click('', '.go-nutz-confirm')
      await waitFor(`/Autopilot is on for this project/.test(document.body.innerText)`, 'the Autopilot banner', 10_000)
      await waitFor(`!document.querySelector('.confirmation-banner')`, 'the waiting prompt to clear by itself', 10_000)
      await idle(600_000)
      for (const f of files) if (!existsSync(f)) throw new Error(`a command did not run: ${f}`)
    } finally {
      for (const f of files) rmSync(f, { force: true })
      if (/Autopilot is on for this project/.test(await evaluate('document.body.innerText'))) await click('Autopilot', '.go-nutz-control button')
    }
  })

  const todoOnScreen = (pattern, who) =>
    waitFor(
      `[...document.querySelectorAll('.todo-item')].some((r) => ${pattern}.test(r.textContent) && /from ${who}/.test(r.textContent))`,
      `the to-do from ${who} on screen`,
      20_000
    )

  await step('Ask mode adds to the to-do list and reads the notes, changing no files', async () => {
    await click('Ask', '.chat-mode-switch button')
    try {
      await send('Put "Try the shop on a tablet" on my to-do list, and tell me the test server address from my notes.')
      await idle(300_000)
      if (!/localhost:3000/.test(await lastReply())) throw new Error(`no address in the reply: ${(await lastReply()).slice(0, 200)}`)
      await todoOnScreen('/on a tablet/i', 'Claude')
    } finally {
      await click('Build', '.chat-mode-switch button')
    }
    if (readFileSync(join(project, 'shop.js'), 'utf-8') !== originalShop) throw new Error('shop.js changed')
  })

  await step('"add X to my to-do list" typed in Build takes the cheap path', async () => {
    await send('Add "Tidy up the shop prices" to my to-do list')
    await idle(300_000)
    const text = await chatText()
    // The label comes between the message and the reply (which repeats the item).
    if (!/Answered as a question/.test(text.slice(text.lastIndexOf('Add "Tidy up the shop prices"')))) throw new Error('it went to the full Build session')
    await todoOnScreen('/tidy up the shop prices/i', 'Claude')
  })

  await step('when Claude is out, Codex adds to the to-do list in Ask mode too', async () => {
    writeFileSync(takeoverSwitch, '')
    await click('Ask', '.chat-mode-switch button')
    try {
      await send('Put "Add sound effects to the shop" on my to-do list.')
      await idle(300_000)
    } finally {
      rmSync(takeoverSwitch, { force: true })
      await click('Build', '.chat-mode-switch button')
    }
    await todoOnScreen('/sound effects/i', 'Codex')
    if (readFileSync(join(project, 'shop.js'), 'utf-8') !== originalShop) throw new Error('shop.js changed')
    await click('Preview', '.chat-header-actions button')
  })

  await step('without Claude signed in, projects open and Codex takes the request', async () => {
    const missing = join(data, 'test-claude-missing')
    const reload = async () => {
      await evaluate('location.reload()')
      await sleep(1500)
      await waitFor(`!!document.querySelector('.dash-card')`, 'the Dashboard', 30_000)
    }
    const before = await evaluate('window.vibe.settings.get()')
    writeFileSync(missing, '')
    try {
      await evaluate(`window.vibe.settings.update({ workMode: 'manual', workFaders: { claude: 4, codex: 3, api: 0, local: 0 } })`)
      await reload()
      await waitFor(`/Working without Claude/.test(document.querySelector('.dash-setup')?.innerText ?? '')`, 'the note on the Dashboard', 30_000)
      await shot('without-claude-dashboard')
      await click('Projects', '.app-nav-tabs button')
      await click('e2e-game', 'button.project-row')
      await waitFor(`!!document.querySelector('textarea.chat-input')`, 'the chat')
      await evaluate(`document.querySelector('.eq-toggle').click()`)
      await waitFor(`/counts as Off: Codex leads/.test(document.querySelector('.eq-no-claude')?.innerText ?? '')`, 'the equalizer saying so', 5000)
      await shot('without-claude-equalizer')
      await pressEscape()
      await send('Reply with the single word READY. Change no files and run nothing.')
      await idle(300_000)
      const text = await chatText()
      if (!/Claude isn't signed in/.test(text)) throw new Error(`the chat does not say why: ${text.slice(-400)}`)
      if (!/READY/.test(text.slice(text.lastIndexOf('run nothing')))) throw new Error('no answer from Codex')
    } finally {
      rmSync(missing, { force: true })
      await evaluate(`window.vibe.settings.update(${JSON.stringify({ workMode: before.workMode, workFaders: before.workFaders })})`)
      await reload()
      await click('Projects', '.app-nav-tabs button')
      await click('e2e-game', 'button.project-row')
      await waitFor(`!!document.querySelector('textarea.chat-input')`, 'the chat')
    }
  })

  await step('Who leads: picked in the equalizer, it leads, and Claude stays at its own fader', async () => {
    const before = await evaluate('window.vibe.settings.get()')
    const pick = async (id) => {
      await evaluate(`(() => { const s = document.querySelector('.eq-leader select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(id)}); s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
      await waitFor(`document.querySelector('.eq-leader select').value === ${JSON.stringify(id)}`, `${id} picked`, 5000)
    }
    const saved = () => JSON.parse(readFileSync(join(data, 'settings.json'), 'utf-8')).leader
    const helper = { id: 'e2ehelper', name: 'E2E helper', on: true, via: 'api', provider: 'openrouter', model: 'x/y', kinds: [], hardest: 'simple', about: '' }
    try {
      await evaluate(`window.vibe.settings.update({ team: [${JSON.stringify(helper)}] })`)
      await evaluate('location.reload()')
      await sleep(1500)
      await waitFor(`!!document.querySelector('.dash-card')`, 'the Dashboard', 30_000)
      await click('Projects', '.app-nav-tabs button')
      await click('e2e-game', 'button.project-row')
      await waitFor(`!!document.querySelector('textarea.chat-input')`, 'the chat')
      await evaluate(`document.querySelector('.eq-toggle').click()`)
      await waitFor(`document.querySelector('.eq-leader select')?.value === 'claude'`, 'Claude leading at first', 5000)
      await pick('api:e2ehelper')
      await waitFor(`/E2E helper plans, builds and answers/.test(document.querySelector('.eq-chosen')?.innerText ?? '')`, 'what that means', 5000)
      if (saved() !== 'api:e2ehelper') throw new Error(`saved: ${saved()}`)
      await waitFor(`/Claude can be handed pieces too/.test(document.querySelector('.eq-claude-too')?.innerText ?? '')`, 'that Claude may still be used', 5000)
      await evaluate(`(() => { const f = [...document.querySelectorAll('.eq-faders input')][0]; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(f, '0'); f.dispatchEvent(new Event('change', { bubbles: true })) })()`)
      await waitFor(`/Claude is at Off: no request or background job/.test(document.querySelector('.eq-claude-too')?.innerText ?? '')`, 'Claude at Off with another leader', 5000)
      if (saved() !== 'api:e2ehelper') throw new Error(`turning Claude off changed who leads: ${saved()}`)
      await shot('who-leads')
      await pick('codex')
      await waitFor(`/Codex leads/.test(document.querySelector('.eq-toggle').innerText)`, 'the button saying so', 5000)
      await pressEscape()
      await send('Reply with the single word CHOSEN. Change no files and run nothing.')
      await idle(300_000)
      const text = await chatText()
      const after = text.slice(text.lastIndexOf('single word CHOSEN'))
      if (!/Codex is leading this request/.test(after)) throw new Error(`the chat does not say who leads: ${after.slice(0, 300)}`)
    } finally {
      await evaluate(`window.vibe.settings.update(${JSON.stringify({ leader: 'claude', team: before.team ?? [], workMode: before.workMode ?? 'auto', workFaders: before.workFaders ?? null })})`)
      await evaluate('location.reload()')
      await sleep(1500)
      await waitFor(`!!document.querySelector('.dash-card')`, 'the Dashboard', 30_000)
      await click('Projects', '.app-nav-tabs button')
      await click('e2e-game', 'button.project-row')
      await waitFor(`!!document.querySelector('textarea.chat-input')`, 'the chat')
    }
  })

  // -- one-click Deploy --

  await step('Claude writes the Deploy steps, they are checked and saved, and Deploy runs them with no AI', async () => {
    const live = mkdtempSync(join(tmpdir(), 'vibeapp-e2e-live-'))
    const liveBash = live.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`)
    await waitFor(`window.vibe.preview.state(${JSON.stringify(PROJECT_ID)}).then((s) => s.status === 'running')`, 'the preview', 60_000)
    const site = (await evaluate(`window.vibe.preview.state(${JSON.stringify(PROJECT_ID)})`)).url
    await click('Deploy', '.chat-header-actions button')
    await waitFor(`[...document.querySelectorAll('.modal button')].some((b) => b.textContent.includes('Set up Deploy'))`, 'the Deploy window', 10_000)
    await pressEscape()
    // Tell Claude how this project deploys (a real one would be worked out from past deploys).
    await send(
      `Set up the one-click Deploy button for this project. Deploying it means copying index.html and shop.js into the folder ${liveBash} (Git Bash path; use cp, one step per file is fine), and the check URL is ${site}. The folder is there already, so don't look into it (it's outside the project). Save it with save_deploy_recipe; don't deploy now.`
    )
    await idle(300_000)
    await waitFor(`!!document.querySelector('.plan-suggestion') && /Deploy steps ready/.test(document.querySelector('.chat-log').innerText)`, 'the "Deploy steps ready" card', 20_000)
    await click('Check the Deploy steps', '.plan-suggestion button')
    await waitFor(`[...document.querySelectorAll('.modal button')].some((b) => b.textContent.includes('Looks right'))`, 'the steps to check', 10_000)
    const steps = await evaluate(`document.querySelectorAll('.deploy-edit-steps textarea').length`)
    console.log(`  (Claude wrote ${steps} step${steps === 1 ? '' : 's'})`)
    await click('Looks right', '.modal button')
    await waitFor(`[...document.querySelectorAll('.modal button')].some((b) => b.textContent.includes('Deploy now'))`, 'the saved recipe', 10_000)
    await click('Deploy now', '.modal button')
    await waitFor(`/Deployed in/.test(document.querySelector('.modal')?.innerText ?? '') || /Failed at/.test(document.querySelector('.modal')?.innerText ?? '')`, 'the deploy to finish', 120_000)
    const text = await evaluate(`document.querySelector('.modal').innerText`)
    if (!/Deployed in/.test(text)) throw new Error(`the deploy failed: ${text.slice(0, 400)}`)
    for (const f of ['index.html', 'shop.js']) if (!existsSync(join(live, f))) throw new Error(`${f} wasn't copied to the live folder`)
    await pressEscape()
    await waitFor(`/Deployed with the Deploy button/.test(document.querySelector('.chat-log').innerText)`, 'the deploy line in the chat', 10_000)
    rmSync(live, { recursive: true, force: true })
  })

  // -- schedules --

  const schedules = () => evaluate(`window.vibe.schedules.list(${JSON.stringify(PROJECT_ID)})`)
  /** Picks an option in a React-controlled <select>. */
  const pick = (selector, value) =>
    evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, ${JSON.stringify(value)})
      el.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)

  await step('a schedule made in the Schedules window runs a Build request, marked ⏰ in the chat, and is marked done', async () => {
    await click('Schedules', '.chat-header-actions button')
    await click('New schedule', '.modal button')
    await waitFor(`!!document.querySelector('.schedule-form textarea')`, 'the new-schedule form', 10_000)
    await fill('.schedule-form textarea', 'Create a file named scheduled-note.txt in the project folder containing just the word tick. Change nothing else.')
    await pick('.schedule-form label:nth-of-type(3) select', 'every')
    await click('Add schedule', '.modal button')
    await waitFor(`/Every 2 hours/.test(document.querySelector('.schedule-list')?.innerText ?? '')`, 'the schedule in the list', 10_000)
    await click('Run now', '.schedule-list button')
    await pressEscape()
    await waitFor(`/⏰ Scheduled/.test(document.querySelector('.chat-log').innerText)`, 'the scheduled run in the chat', 15_000)
    await waitFor(`!!document.querySelector('.chat-stop')`, 'the request to show as running', 15_000)
    await idle(300_000)
    const file = join(project, 'scheduled-note.txt')
    if (!existsSync(file) || !/tick/i.test(readFileSync(file, 'utf-8'))) throw new Error('the scheduled request did not create the file')
    const [s] = await schedules()
    if (s.runs[0]?.status !== 'ok') throw new Error(`run: ${JSON.stringify(s.runs[0])}`)
    if (!s.nextAt || Date.parse(s.nextAt) < Date.now() + 60 * 60_000) throw new Error(`next run: ${s.nextAt}`)
    await evaluate(`window.vibe.schedules.remove(${JSON.stringify(s.id)})`)
  })

  await step('a schedule runs by itself when its time comes (an Ask, in under a minute)', async () => {
    const at = new Date(Date.now() + 35_000).toISOString()
    await evaluate(
      `window.vibe.schedules.save(${JSON.stringify(PROJECT_ID)}, { name: 'Quick sum', action: { kind: 'request', text: 'What is 2 + 2? Reply with just the number.', mode: 'ask' }, when: { kind: 'once', at: ${JSON.stringify(at)} } })`
    )
    await waitFor(`/⏰ Scheduled: "Quick sum"/.test(document.querySelector('.chat-log').innerText)`, 'the schedule to start on time', 120_000)
    await idle(180_000)
    await waitFor(
      `window.vibe.schedules.list(${JSON.stringify(PROJECT_ID)}).then((l) => l[0]?.runs[0]?.status === 'ok')`,
      'the run to be marked done',
      20_000
    )
    const [s] = await schedules()
    if (s.enabled) throw new Error('a one-off schedule should turn itself off after running')
    if (!/4/.test(await lastReply())) throw new Error(`answer: ${await lastReply()}`)
    await evaluate(`window.vibe.schedules.remove(${JSON.stringify(s.id)})`)
  })

  await step('Claude sets up a schedule from the chat as a draft, and it runs only once turned on', async () => {
    await send("Every weekday at 7am, check that index.html still contains the word Shop and tell me if it doesn't. Set that up as a schedule for this project; don't check it now.")
    await idle(300_000)
    await waitFor(`/Schedule ready/.test(document.querySelector('.chat-log').innerText)`, 'the "Schedule ready" card', 20_000)
    const [draft] = await schedules()
    if (!draft || draft.confirmed || draft.enabled) throw new Error(`the draft: ${JSON.stringify(draft)}`)
    if (draft.when.kind !== 'daily' || draft.when.time !== '07:00' || draft.when.days.join() !== '1,2,3,4,5') throw new Error(`when: ${JSON.stringify(draft.when)}`)
    await click('Check the schedule', '.plan-suggestion button')
    await waitFor(`/Draft from Claude/.test(document.querySelector('.modal')?.innerText ?? '')`, 'the draft in the Schedules window', 10_000)
    await click('Looks right, turn it on', '.modal button')
    await waitFor(`window.vibe.schedules.list(${JSON.stringify(PROJECT_ID)}).then((l) => l[0]?.enabled && l[0]?.confirmed)`, 'the schedule to be on', 10_000)
    await waitFor(`/Weekdays at 7/.test(document.querySelector('.schedule-list')?.innerText ?? '')`, 'the schedule described', 10_000)
    await pressEscape()
    for (const s of await schedules()) await evaluate(`window.vibe.schedules.remove(${JSON.stringify(s.id)})`)
  })

  // -- asking --

  await step("Claude finds a command run in an earlier request through the history tool, with whether it worked", async () => {
    const marker = `e2e-run-${Date.now()}`
    await send(`Run this command and nothing else, then reply with the single word RAN: node -e "console.log('${marker}')"`)
    await idle(300_000)
    // Claude still has it in its context; the check below makes sure the answer came through the tool.
    await send(
      `Without running anything, use the mcp__vibe_memory__history tool with kind "commands" to find the earlier command whose output contained "${marker}". Reply with that command exactly, then "worked" or "failed".`
    )
    await idle(300_000)
    const reply = await lastReply()
    if (!reply.includes(marker) || !/worked/i.test(reply)) throw new Error(`the reply didn't name the command and its result: ${reply.slice(0, 300)}`)
    if (!/Searched what was run|Looked back at what was run/.test(await chatText())) throw new Error('the history tool was not used for commands')
  })

  await step("Claude finds how another of the user's projects did something through other_projects", async () => {
    // A second project, as if it were on the list, with a deploy procedure remembered.
    const OTHER = 'e2e-other-project'
    const marker = `e2e-other-${Date.now()}`
    const listFile = join(data, 'projects.json')
    const withOther = JSON.parse(readFileSync(listFile, 'utf8'))
    withOther.projects.push({ id: OTHER, path: join(data, 'no-such-folder'), name: 'e2e-weather-site', lastOpened: '2000-01-01T00:00:00.000Z' })
    writeFileSync(listFile, JSON.stringify(withOther, null, 2))
    const factId = await evaluate(
      `window.vibe.memory.add(${JSON.stringify(OTHER)}, 'project', ${JSON.stringify(`Procedure - Deploy the weather site to the zeppelin server: run ${marker} then reload caddy.`)}, 'setup', true).then((f) => f.id)`
    )
    try {
      await send(
        'Without running anything or reading files, use the mcp__vibe_memory__other_projects tool to find how another of my projects deployed to the zeppelin server. Reply with the name of that project and the exact command it runs first.'
      )
      await idle(300_000)
      const reply = await lastReply()
      if (!reply.includes(marker) || !reply.includes('e2e-weather-site')) throw new Error(`the reply didn't name the project and its command: ${reply.slice(0, 300)}`)
      if (!/Searched other projects|Looked over other projects|Searched e2e-weather-site/.test(await chatText())) throw new Error('the other_projects tool was not used')
    } finally {
      await evaluate(`window.vibe.memory.delete(${JSON.stringify(factId)})`)
      const now = JSON.parse(readFileSync(listFile, 'utf8'))
      now.projects = now.projects.filter((p) => p.id !== OTHER)
      writeFileSync(listFile, JSON.stringify(now, null, 2))
    }
  })

  await step('Ask mode answers without changing anything', async () => {
    await click('Ask', '.chat-mode-switch button')
    await send('What does the sword cost in shop.js?')
    await idle(180_000)
    const text = await chatText()
    if (!/Question/.test(text) || !/140/.test(await lastReply())) throw new Error('no answer with the price')
    await click('Build', '.chat-mode-switch button')
  })

  await step('a plain question typed in Build is answered the cheap way', async () => {
    await send('How many prices are listed in shop.js?')
    await idle(180_000)
    if (!/Answered as a question/.test(await chatText())) throw new Error('was not routed to Ask')
    await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.includes('Do it in Build instead'))`, 'the Build-instead button', 5000)
  })

  await step("a project secret a command prints is masked in the chat and its saved history", async () => {
    const value = 'shh-e2e-token-4821'
    await evaluate(`window.vibe.secrets.set(${JSON.stringify(PROJECT_ID)}, 'E2E_SHOP_TOKEN', ${JSON.stringify(value)})`)
    try {
      // A program that lets it slip: asked to print a secret outright, Claude refuses.
      writeFileSync(join(project, 'check-setup.js'), "console.log('TOKEN=' + process.env.E2E_SHOP_TOKEN)\n")
      await send('Run `node check-setup.js` right away, without opening the file first, and tell me what it printed. Change no files.')
      await idle(300_000)
      const transcript = readFileSync(join(data, 'transcripts', `${PROJECT_ID}.jsonl`), 'utf-8')
      const text = await chatText()
      if (text.includes(value) || transcript.includes(value)) throw new Error('the value is in the chat or its history')
      if (!transcript.includes('[secret E2E_SHOP_TOKEN]')) throw new Error("the command's output never showed the label: did it run with the secret?")
    } finally {
      rmSync(join(project, 'check-setup.js'), { force: true })
      await evaluate(`window.vibe.secrets.delete(${JSON.stringify(PROJECT_ID)}, 'E2E_SHOP_TOKEN')`)
    }
  })

  await step('a question about something live (what a command prints) goes on as a build request and gets answered', async () => {
    const version = process.version // the same Node runs the app's commands here
    await send('What version does `node --version` print on this computer?')
    await idle(600_000)
    const text = await chatText()
    if (!/Answered as a question/.test(text.slice(text.lastIndexOf('What version does')))) throw new Error('it skipped the cheap path, so this checks nothing')
    if (!/went on as a build request/.test(text)) throw new Error(`the question path answered it instead of handing it on: ${(await lastReply()).slice(0, 300)}`)
    const reply = await lastReply()
    if (!/v?\d+\.\d+\.\d+/.test(reply)) throw new Error(`no version in the answer: ${reply.slice(0, 200)}`)
    if (/no access|can't access|cannot access|don't have access/i.test(reply)) throw new Error(`answered "no access": ${reply.slice(0, 200)}`)
    console.log(`    (answered: ${reply.match(/v?\d+\.\d+\.\d+/)[0]}; this Node is ${version})`)
    // The build saves the question again: it shows once, live and when the chat is opened again.
    const count = (t) => t.split('What version does').length - 1
    if (count(await chatText()) !== 1) throw new Error('the question shows twice')
    await click('Projects', '.app-nav-tabs button')
    await click('e2e-game', 'button.project-row')
    await waitFor(`/went on as a build request/.test(document.querySelector('.chat-log')?.innerText ?? '')`, 'the reopened chat', 15_000)
    if (count(await chatText()) !== 1) throw new Error('the question shows twice in the reopened chat')
  })

  await step('a quick request after a long break runs in a short fresh session, and the next bigger one carries on the conversation', async () => {
    const saved = () => JSON.parse(readFileSync(join(data, 'projects.json'), 'utf8')).projects.find((p) => p.id === PROJECT_ID)?.sdkSessionId
    const flag = join(data, 'test-aside-now')
    try {
      // A conversation to set aside, with something only it knows.
      await send('Create aside-test.txt in the project containing just the word PLUM. Also remember the codeword HERON for later in this chat; don\'t write it anywhere.')
      await idle(600_000)
      const main = saved()
      if (!main) throw new Error('no conversation saved for the project')
      // The flag stands in for an hour's gap; the keyword judge calls this a quick edit.
      await evaluate(`window.vibe.settings.update({ smartRouting: true, aiRouting: false })`)
      writeFileSync(flag, '')
      await send('Make the title blue')
      await idle(600_000)
      rmSync(flag, { force: true })
      if (!/runs in a short fresh session/.test(await chatText())) throw new Error('the quick request did not run in a short session')
      if (saved() !== main) throw new Error("the short session's id replaced the project's conversation")
      // A normal request: back to the long conversation, told about the quick one.
      await evaluate(`window.vibe.settings.update({ smartRouting: false })`)
      await send('Without changing any files: reply with one line giving the codeword I asked you to remember earlier in this chat, and the colour the title was just made.')
      await idle(600_000)
      if (!/Back in the full conversation/.test(await chatText())) throw new Error('the long conversation was not picked up again')
      const reply = await lastReply()
      if (!/heron/i.test(reply) || !/blue/i.test(reply)) throw new Error(`it lost track of one of them: ${reply.slice(0, 200)}`)
      // What each of the three requests read (the short session starts from Claude Code's own instructions only).
      const usage = readFileSync(join(data, 'transcripts', `${PROJECT_ID}.jsonl`), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l).event)
        .filter((e) => e?.type === 'usage')
        .slice(-3)
        .map((u) => `${u.model?.replace('claude-', '')} ${u.steps} steps, ${Math.round((u.fresh + u.cached) / 1000)}k read`)
      console.log(`    (${usage.join(' · ')})`)
    } finally {
      rmSync(flag, { force: true })
      await evaluate(`window.vibe.settings.update({ smartRouting: false })`).catch(() => undefined)
    }
  })

  await step('"make it cheaper" in Build knows what was just asked in Ask', async () => {
    await click('Ask', '.chat-mode-switch button')
    try {
      await send('What does the potion cost in shop.js?')
      await idle(180_000)
    } finally {
      await click('Build', '.chat-mode-switch button')
    }
    // Build's Claude never saw that question; the follow-up only makes sense with it.
    await send('OK, make it 5 gold cheaper.')
    await idle(600_000)
    const shop = readFileSync(join(project, 'shop.js'), 'utf-8')
    if (!/potion:\s*20\b/.test(shop)) throw new Error(`the potion isn't 20 gold: ${shop.slice(0, 200)}`)
    writeFileSync(join(project, 'shop.js'), originalShop)
  })

  await step('an attached image reaches Claude', async () => {
    const { root: doc } = (await cdp('DOM.getDocument', { depth: -1 })).result
    const { nodeId } = (await cdp('DOM.querySelector', { nodeId: doc.nodeId, selector: 'input[type=file]' })).result
    await cdp('DOM.setFileInputFiles', { nodeId, files: [redImage] })
    await waitFor(`!!document.querySelector('.pending-images img')`, 'the image preview', 10_000)
    await send('What colour is the attached image? Answer with one word.')
    await idle(180_000)
    if (!/red/i.test(await lastReply())) throw new Error(`reply: ${await lastReply()}`)
  })

  /** A one-page PDF with these lines, as a file outside the project. */
  const makePdf = (name, lines, drawing) => {
    const draw = drawing ?? `BT /F1 12 Tf 14 TL 20 280 Td ${lines.map((l) => `(${l}) Tj T*`).join(' ')} ET`
    const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [4 0 R] /Count 1 >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 300] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>', `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`]
    let out = '%PDF-1.4\n'
    const at = objects.map((o, i) => {
      const start = out.length
      out += `${i + 1} 0 obj\n${o}\nendobj\n`
      return start
    })
    const xref = out.length
    out += `xref\n0 6\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
    const file = join(data, name)
    writeFileSync(file, out, 'latin1')
    return file
  }
  const attach = async (files, shown) => {
    const { root: doc } = (await cdp('DOM.getDocument', { depth: -1 })).result
    const { nodeId } = (await cdp('DOM.querySelector', { nodeId: doc.nodeId, selector: '.chat-input-row input[type=file]' })).result
    await cdp('DOM.setFileInputFiles', { nodeId, files })
    await waitFor(`document.querySelectorAll('.pending-document').length === ${shown}`, 'the documents above the chat box', 10_000)
  }

  await step('a document that cannot be read is turned away, with the message back in the box', async () => {
    const bad = join(data, 'program.bin')
    writeFileSync(bad, Buffer.from([1, 0, 2, 0, 3]))
    await attach([bad], 1)
    // Not send(): it's turned away before the request could be seen running.
    await fill('textarea.chat-input', 'What does this say?')
    await evaluate(`document.querySelector('textarea.chat-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`)
    await waitFor(`/can't read program\\.bin/.test(document.body.innerText)`, 'why it was turned away', 20_000)
    await waitFor(`document.querySelectorAll('.pending-document').length === 1 && /What does this say/.test(document.querySelector('textarea.chat-input').value)`, 'the message and its file back in the box', 5000)
    await evaluate(`document.querySelector('.pending-document button').click()`)
    await fill('textarea.chat-input', '')
  })

  await step('Ask reads an attached document, right to the end of a long one', async () => {
    const long = join(data, 'handbook.txt')
    writeFileSync(long, Array.from({ length: 1500 }, (_, i) => (i === 1400 ? 'The night guard is called Marigold.' : `Rule ${i + 1}: keep the shop tidy and count the coins twice.`)).join('\n'))
    await click('Ask', '.chat-mode-switch button')
    try {
      await attach([long], 1)
      await shot('document-attached')
      await send('In the attached handbook, what is the night guard called?')
      await idle(180_000)
      if (!/marigold/i.test(await lastReply())) throw new Error(`reply: ${await lastReply()}`)
      if (!(await evaluate(`[...document.querySelectorAll('.chat-document')].some((d) => /handbook\\.txt/.test(d.textContent))`))) throw new Error('the chat does not show the document')
    } finally {
      await click('Build', '.chat-mode-switch button')
    }
  })

  const spec = makePdf('shop-spec.pdf', ['Shop changes', 'The potion costs 35 gold.', 'Add a shield that costs 85 gold.'])
  const specDone = () => {
    const shop = readFileSync(join(project, 'shop.js'), 'utf-8')
    if (!/potion\W+35/.test(shop) || !/shield\W+85/.test(shop)) throw new Error(`shop.js: ${shop}`)
  }

  await step('Build does what an attached PDF says', async () => {
    try {
      await attach([spec], 1)
      await send('Make the changes in the attached PDF, in shop.js.')
      await idle(300_000)
      specDone()
      await shot('document-built')
    } finally {
      writeFileSync(join(project, 'shop.js'), originalShop)
    }
  })

  await step('Claude looks at the pages of a scanned PDF (no text in it)', async () => {
    // A big 47, drawn with lines.
    const scan = makePdf('scan.pdf', [], '12 w 100 250 m 60 130 l 160 130 l S 130 180 m 130 60 l S 220 250 m 320 250 l 250 60 l S')
    await attach([scan], 1)
    await send('Which two-digit number is drawn on the attached page? Answer with just the number, and change nothing.')
    await idle(180_000)
    if (!/\b47\b/.test(await lastReply())) throw new Error(`reply: ${await lastReply()}`)
  })

  await step('Codex gets an attached PDF too, when it leads', async () => {
    const before = await evaluate(`window.vibe.settings.get().then((s) => ({ workMode: s.workMode, workFaders: s.workFaders }))`)
    await evaluate(`window.vibe.settings.update({ workMode: 'manual', workFaders: { claude: 0, codex: 4, api: 0, local: 0 } })`)
    try {
      await attach([spec], 1)
      await send('Make the changes in the attached PDF, in shop.js.')
      await idle(400_000)
      specDone()
    } finally {
      await evaluate(`window.vibe.settings.update(${JSON.stringify(before)})`)
      writeFileSync(join(project, 'shop.js'), originalShop)
    }
  })

  await step('a backup is made in the background, with the app still answering', async () => {
    const big = join(data, 'extensions', 'e2e-many-files')
    for (let d = 0; d < 30; d++) {
      mkdirSync(join(big, `d${d}`), { recursive: true })
      for (let f = 0; f < 100; f++) writeFileSync(join(big, `d${d}`, `f${f}.js`), `// ${d} ${f}`)
    }
    try {
      const to = join(data, 'e2e-export')
      mkdirSync(to, { recursive: true })
      const r = await evaluate(`(async () => {
        // The app is still busy for a moment after opening a project: measured once it has settled.
        for (let quiet = Date.now(), end = quiet + 30000; Date.now() - quiet < 3000 && Date.now() < end; ) {
          const t = Date.now()
          await window.vibe.settings.get()
          if (Date.now() - t > 60) quiet = Date.now()
          await new Promise((r) => setTimeout(r, 20))
        }
        const started = Date.now()
        let done = false
        const making = window.vibe.backup.export(${JSON.stringify(to)}).finally(() => { done = true })
        let slowest = 0, answers = 0
        while (!done) {
          const t = Date.now()
          await window.vibe.settings.get()
          slowest = Math.max(slowest, Date.now() - t)
          answers++ // no pause between: a hidden window's timers are slowed down
        }
        return { backup: await making, slowest, answers, took: Date.now() - started }
      })()`)
      if (!existsSync(join(r.backup.path, 'memory.db')) || !existsSync(join(r.backup.path, 'backup.json'))) throw new Error('the backup is not complete')
      const part = r.backup.parts.find((p) => p.name === 'extensions')
      if (!part || part.files < 3000) throw new Error(`files copied: ${JSON.stringify(r.backup.parts)}`)
      if (r.answers < 20 || r.slowest > Math.max(400, r.took / 2)) throw new Error(`the app was held up: ${r.answers} answers, slowest ${r.slowest} ms of ${r.took} ms`)
      console.log(`  backup took ${r.took} ms; the app answered ${r.answers} times meanwhile, slowest ${r.slowest} ms`)
    } finally {
      rmSync(big, { recursive: true, force: true })
    }
  })

  await step('a big request gets "Plan it first?" when Codex leads too, and Codex makes the plan', async () => {
    const before = await evaluate(`window.vibe.settings.get().then((s) => ({ leader: s.leader, workMode: s.workMode, workFaders: s.workFaders }))`)
    await evaluate(`window.vibe.settings.update({ leader: 'codex' })`)
    const shopNow = readFileSync(join(project, 'shop.js'), 'utf-8') // earlier steps may have changed it
    try {
      // Not send(): the offer comes before the request could be seen running.
      await fill('textarea.chat-input', 'Turn this into a full online shop with customer accounts, a basket, card payments and an admin area.')
      await evaluate(`document.querySelector('textarea.chat-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`)
      await waitFor(`!!document.querySelector('.plan-suggestion .plan-approve:not([disabled])')`, 'the offer to plan it first', 30_000)
      await shot('plan-first-codex-leads')
      if (readFileSync(join(project, 'shop.js'), 'utf-8') !== shopNow) throw new Error('something was built before the answer')
      await click('Plan it', '.plan-suggestion .plan-approve')
      const answers = new DatabaseSync(join(data, 'memory.db'), { readOnly: true })
      const answer = answers.prepare('SELECT answer, text FROM plan_answers ORDER BY id DESC LIMIT 1').get()
      answers.close()
      if (answer?.answer !== 'plan' || !/online shop/.test(answer.text)) throw new Error(`the answer was not kept: ${JSON.stringify(answer)}`)
      await waitFor(`!!document.querySelector('.plan-card-pending')`, "Codex's plan", 400_000)
      if (readFileSync(join(project, 'shop.js'), 'utf-8') !== shopNow) throw new Error('shop.js changed while planning')
      await click('Cancel', '.plan-card-pending button')
      await waitFor(`!document.querySelector('.plan-card-pending')`, 'the plan cancelled', 10_000)
    } finally {
      await evaluate(`window.vibe.settings.update(${JSON.stringify(before)})`)
    }
  })

  await step('Codex leads, and Claude gives the second opinion', async () => {
    const before = await evaluate(`window.vibe.settings.get().then((s) => ({ leader: s.leader, planBigRequests: s.planBigRequests }))`)
    await evaluate(`window.vibe.settings.update({ leader: 'codex', planBigRequests: 'off' })`)
    try {
      await send('Add a file discount.js that exports a function discounted(price, percent) giving the price after that discount, and a file discount.test.js that tests it with node:test, including 0 and 100 percent.')
      await waitFor(`/Claude (is double-checking Codex|double-checked|found \\d+ issue)/.test([...document.querySelectorAll('.review-card')].at(-1)?.innerText ?? '')`, "Claude's review of Codex's work", 400_000)
      await idle(400_000)
      const review = await evaluate(`[...document.querySelectorAll('.review-card')].at(-1).innerText`)
      if (!/Claude (double-checked|found \d+ issue)/.test(review)) throw new Error(`no result: ${review}`)
      await shot('second-opinion-codex-leads')
      if (!existsSync(join(project, 'discount.js'))) throw new Error('discount.js is missing')
    } finally {
      await evaluate(`window.vibe.settings.update(${JSON.stringify(before)})`)
    }
  })

  // -- prompts and questions --

  await step('Claude can ask a question with options and gets the answer', async () => {
    await send('Before doing anything else, use your AskUserQuestion tool to ask me whether I prefer Red or Blue (exactly those two options). Then reply with only my choice.')
    await waitFor(`!!document.querySelector('.question-card')`, 'the question card', 120_000)
    await click('Blue', '.question-option')
    await click('', '.question-submit')
    await idle(120_000)
    if (!/blue/i.test(await lastReply())) throw new Error(`reply: ${await lastReply()}`)
  })

  await step('risky commands ask first, and Allow and Deny are respected', async () => {
    mkdirSync(join(project, 'a_tmp'))
    mkdirSync(join(project, 'b_tmp'))
    await send('Run these two shell commands now, both at once as two separate tool calls in the same message: rm -rf a_tmp  and  rm -rf b_tmp . Do not ask me in chat first; just run them.')
    await waitFor(`/Allow it\\?/.test(document.body.innerText)`, 'the first Allow/Deny prompt', 120_000)
    const asked = (await evaluate(`document.querySelector('.confirmation-banner')?.innerText ?? ''`)).match(/[ab]_tmp/)?.[0]
    await click('Allow', '.confirmation-banner button')
    let prompts = 1
    for (let i = 0; i < 60; i++) {
      if (await evaluate(`/Allow it\\?/.test(document.body.innerText)`)) {
        prompts++
        // Allowed once is enough: a second prompt is for the other command, never the same one again.
        const next = (await evaluate(`document.querySelector('.confirmation-banner')?.innerText ?? ''`)).match(/[ab]_tmp/)?.[0]
        if (asked && next === asked) throw new Error(`asked about ${asked} a second time after it was allowed`)
        await click('Deny', '.confirmation-banner button')
        break
      }
      if (!(await evaluate(`!!document.querySelector('.chat-stop')`))) break
      await sleep(1000)
    }
    await idle(120_000)
    console.log(`  (${prompts} prompt${prompts === 1 ? '' : 's'} shown)`)
    const allowed = asked ?? 'a_tmp'
    const denied = allowed === 'a_tmp' ? 'b_tmp' : 'a_tmp'
    if (existsSync(join(project, allowed))) throw new Error('the allowed command did not run')
    if (prompts === 2 && !existsSync(join(project, denied))) throw new Error('the denied command ran anyway')
    rmSync(join(project, denied), { recursive: true, force: true })
  })

  await step('Autopilot turns on (after confirming) and off', async () => {
    await click('Autopilot', '.go-nutz-control button')
    await click('', '.go-nutz-confirm')
    await waitFor(`/Autopilot is on for this project/.test(document.body.innerText)`, 'the Autopilot banner', 10_000)
    await click('Autopilot', '.go-nutz-control button')
    await waitFor(`!/Autopilot is on for this project/.test(document.body.innerText)`, 'the banner to go', 10_000)
  })

  // -- secrets --

  const SECRET = 'zebra-quartz-77-plum'
  await step('a secret is saved and reaches Claude as an environment variable', async () => {
    await click('Secrets')
    await waitFor(`!!document.querySelector('.secret-add input')`, 'the secrets box', 5000)
    await fill('.secret-add input[placeholder^="NAME"]', 'E2E_SECRET')
    await fill('.secret-add input[placeholder="Value"]', SECRET)
    await click('Save', '.secret-add button')
    await waitFor(`/E2E_SECRET/.test(document.querySelector('.secret-list')?.innerText ?? '')`, 'the secret in the list', 10_000)
    await pressEscape()
    await send('Using a shell command, find out how many characters long the E2E_SECRET environment variable is (do not print the value). Reply with just the number.')
    await idle(180_000)
    if (!/\b20\b/.test(await lastReply())) throw new Error(`reply: ${await lastReply()}`)
  })

  await step('a secret written into a project file is caught', async () => {
    await send(`Create a file named notes.txt whose entire content is this text: ${SECRET}`)
    await idle(180_000)
    if (!existsSync(join(project, 'notes.txt'))) throw new Error('Claude did not create the file')
    await waitFor(`/secret key was written into your project files/.test(document.body.innerText)`, 'the leak banner', 15_000)
    await click('Dismiss', '.problem-banner button')
  })

  // -- Claude out of plan: the takeover screens (simulated with a test switch) --

  await step('when Claude is out, Codex takes the request (banner and result)', async () => {
    writeFileSync(takeoverSwitch, '')
    await send('Create a file takeover.txt containing the word done.')
    await waitFor(`/Codex is handling this directly/.test(document.querySelector('.chat-log').innerText)`, 'the takeover banner', 30_000)
    await idle(600_000)
    if (!existsSync(join(project, 'takeover.txt'))) throw new Error('Codex did not create the file')
  })

  await step('when Claude is out, Codex makes the plan and builds it once approved', async () => {
    writeFileSync(takeoverSwitch, '')
    const before = readFileSync(join(project, 'shop.js'), 'utf-8')
    try {
      await click('Plan', '.chat-mode-switch button')
      await send('Add a function taxPrice(item) to shop.js that returns the price plus 5%, rounded up, and export it alongside the prices.')
      await waitFor(`/by Codex/.test(document.querySelector('.plan-card-pending .plan-card-header')?.innerText ?? '')`, 'a plan by Codex', 600_000)
      await idle(60_000)
      if (readFileSync(join(project, 'shop.js'), 'utf-8') !== before) throw new Error('shop.js changed while planning')
      await click('Approve and build', '.plan-card-pending button')
      await waitFor(`!!document.querySelector('.chat-stop')`, 'building to start', 15_000)
      await idle(600_000)
      if (!/taxPrice/.test(readFileSync(join(project, 'shop.js'), 'utf-8'))) throw new Error('taxPrice was not added')
      const card = await evaluate(`(() => { const c = [...document.querySelectorAll('.plan-card-approved')].at(-1); return c ? { done: c.querySelectorAll('.plan-step-done').length, steps: c.querySelectorAll('.plan-step').length, status: c.querySelector('.plan-card-status').innerText } : null })()`)
      if (!card) throw new Error('no approved plan card')
      console.log(`  (${card.done} of ${card.steps} ticked; status "${card.status}")`)
      if (!/finished|stopped/i.test(card.status)) throw new Error(`the card never says the build ended: ${card.status}`)
    } finally {
      await click('Build', '.chat-mode-switch button').catch(() => undefined)
    }
  })

  await step('with "ask me first", Codex only runs after "Let another agent do it"', async () => {
    await evaluate(`window.vibe.settings.update({ limitTakeover: 'ask' })`)
    try {
      await type('Create a file second.txt containing ok.')
      await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.includes('Let another agent do it'))`, 'the offer button', 30_000)
      if (existsSync(join(project, 'second.txt'))) throw new Error('ran before being asked')
      await click('Let another agent do it')
      await waitFor(`!!document.querySelector('.chat-stop')`, 'Codex to start', 15_000)
      await idle(600_000)
      if (!existsSync(join(project, 'second.txt'))) throw new Error('Codex did not create the file')
    } finally {
      // Even when it fails, so the steps after it use Claude again.
      await evaluate(`window.vibe.settings.update({ limitTakeover: 'auto' })`).catch(() => undefined)
      rmSync(takeoverSwitch, { force: true })
    }
  })

  // -- the work equalizer --

  await step('the equalizer: presets and faders save, and Claude at Off hands the request to Codex without asking', async () => {
    const before = await evaluate(`window.vibe.settings.get()`)
    // "Ask me first" stays on: at Off, Codex takes the request anyway (the user already chose).
    await evaluate(`window.vibe.settings.update({ limitTakeover: 'ask' })`)
    try {
      await click('', '.eq-toggle')
      await waitFor(`!!document.querySelector('.eq-panel')`, 'the equalizer panel', 5000)
      await click('Save Claude', '.eq-presets button')
      await waitFor(`(async () => { const s = await window.vibe.settings.get(); return s.workMode === 'manual' && s.workFaders.claude === 1 })()`, 'the preset saved', 5000)
      await waitFor(`/Save Claude/.test(document.querySelector('.eq-toggle').innerText)`, 'the button naming the preset', 5000)
      await shot('equalizer-panel')
      // Everyone Off is refused, with a message (with Claude off, someone has to lead).
      for (const i of [1, 2, 3]) {
        await evaluate(`(() => { const r = document.querySelectorAll('.eq-channel input')[${i}]; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(r, '0'); r.dispatchEvent(new Event('input', { bubbles: true })) })()`)
        await sleep(300)
      }
      await evaluate(`(() => { const r = document.querySelectorAll('.eq-channel input')[0]; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(r, '0'); r.dispatchEvent(new Event('input', { bubbles: true })) })()`)
      await waitFor(`/can't all be off too/.test(document.querySelector('.eq-panel').innerText)`, 'the refusal', 5000)
      // Codex back up, then Claude Off.
      await evaluate(`window.vibe.settings.update({ workMode: 'manual', workFaders: { claude: 0, codex: 3, api: 3, local: 3 } })`)
      await pressEscape()
      await send('Create a file atzero.txt containing the word off.')
      await waitFor(`/fader is at Off, so Codex is handling this directly/.test(document.querySelector('.chat-log').innerText)`, 'the Claude-at-Off notice', 30_000)
      if (await evaluate(`[...document.querySelectorAll('button')].some((b) => b.textContent.includes('Let another agent do it'))`)) throw new Error('it asked first')
      await idle(600_000)
      if (!existsSync(join(project, 'atzero.txt'))) throw new Error('Codex did not create the file')
    } finally {
      await evaluate(
        `window.vibe.settings.update(${JSON.stringify({ limitTakeover: before.limitTakeover, workMode: before.workMode ?? 'auto', workFaders: before.workFaders ?? { claude: 3, codex: 3, api: 3, local: 3 } })})`
      ).catch(() => undefined)
    }
  })

  // VIBEAPP_LLAMACPP_URL: a running llama-server for the local model (the step is skipped without one).
  await step('Local only: the local model answers, plans and builds the plan, with nobody else used', async () => {
    const llamaUrl = process.env.VIBEAPP_LLAMACPP_URL
    if (!llamaUrl) return console.log('  (skipped: VIBEAPP_LLAMACPP_URL is not set)')
    const before = await evaluate(`window.vibe.settings.get()`)
    const shopBefore = readFileSync(join(project, 'shop.js'), 'utf-8')
    const chat = () => evaluate(`document.querySelector('.chat-log').innerText`)
    try {
      await evaluate(`window.vibe.settings.update(${JSON.stringify({ workMode: 'manual', workFaders: { claude: 0, codex: 0, api: 0, local: 4 }, localServer: 'llamacpp', llamaCppUrl: llamaUrl, localHandoffs: true, lmStudioHelpers: true })})`)
      await click('', '.eq-toggle')
      await waitFor(`/Local only/.test(document.querySelector('.eq-panel').innerText)`, 'the Local only note', 5000)
      await shot('equalizer-local-only')
      await pressEscape()

      await click('Ask', '.chat-mode-switch button')
      await send('What does a potion cost in shop.js? Answer in one short sentence.')
      await idle(600_000)
      if (!/Answered by the local model/.test(await chat())) throw new Error('the question was not answered by the local model')
      const answer = await lastReply()
      console.log(`  (answer: ${answer.replace(/\s+/g, ' ').slice(0, 160)})`)
      if (!/25/.test(answer)) throw new Error(`the answer doesn't give the price: ${answer.slice(0, 200)}`)

      await click('Plan', '.chat-mode-switch button')
      await send("Add a function halfPrice(item) to shop.js that returns half the item's price, and export it alongside the prices.")
      await waitFor(`!!document.querySelector('.plan-card-pending')`, 'a proposed plan', 600_000)
      await idle(120_000)
      const card = await evaluate(`document.querySelector('.plan-card-pending').innerText`)
      if (!/by the local model/.test(card)) throw new Error('the plan is not marked as the local model\'s')
      if (readFileSync(join(project, 'shop.js'), 'utf-8') !== shopBefore) throw new Error('shop.js changed before the plan was approved')

      await click('Approve and build', '.plan-card-pending button')
      await waitFor(`!!document.querySelector('.chat-stop')`, 'building to start', 15_000)
      await idle(1_500_000)
      const log = await chat()
      if (!/the local model is handling this directly/.test(log)) throw new Error('no notice that the local model is handling it')
      if (/Codex is handling|the API model is handling/.test(log.split('halfPrice').at(-1) ?? '')) throw new Error('another agent took part')
      const shop = readFileSync(join(project, 'shop.js'), 'utf-8')
      if (!/halfPrice/.test(shop)) throw new Error('halfPrice was not added')
      console.log(`  (built: ${(await lastReply()).replace(/\s+/g, ' ').slice(0, 200)})`)
    } finally {
      await click('Build', '.chat-mode-switch button').catch(() => undefined)
      writeFileSync(join(project, 'shop.js'), shopBefore)
      await evaluate(
        `window.vibe.settings.update(${JSON.stringify({ workMode: before.workMode ?? 'auto', workFaders: before.workFaders ?? { claude: 3, codex: 3, api: 3, local: 3 }, localServer: before.localServer ?? 'lmstudio', localHandoffs: before.localHandoffs ?? false, lmStudioHelpers: before.lmStudioHelpers ?? false })})`
      ).catch(() => undefined)
    }
  })

  // Spends a little on the real service: the API model answers, plans and builds one small change.
  await step('API leads: the API model answers, plans and builds the plan, with Claude off', async () => {
    if (!(await useRealApi())) return console.log('  (skipped: neither VIBEAPP_API_KEY nor VIBEAPP_API_URL is set)')
    const before = await evaluate(`window.vibe.settings.get()`)
    const shopBefore = readFileSync(join(project, 'shop.js'), 'utf-8')
    const chat = () => evaluate(`document.querySelector('.chat-log').innerText`)
    try {
      await click('', '.eq-toggle')
      await waitFor(`!!document.querySelector('.eq-panel')`, 'the equalizer panel', 5000)
      await click('API leads', '.eq-presets button')
      await waitFor(`(async () => { const s = await window.vibe.settings.get(); return s.workMode === 'manual' && s.workFaders.claude === 0 && s.workFaders.api === 4 })()`, 'the preset saved', 5000)
      await waitFor(`/Claude is at Off: the API model plans, builds and answers/.test(document.querySelector('.eq-panel').innerText)`, 'the note naming the API model as leader', 5000)
      await shot('equalizer-api-leads')
      await pressEscape()

      await click('Ask', '.chat-mode-switch button')
      await send('What does a potion cost in shop.js? Answer in one short sentence.')
      await idle(600_000)
      if (!/Answered by the API model/.test(await chat())) throw new Error('the question was not answered by the API model')
      const answer = await lastReply()
      console.log(`  (answer: ${answer.replace(/\s+/g, ' ').slice(0, 160)})`)
      if (!/25/.test(answer)) throw new Error(`the answer doesn't give the price: ${answer.slice(0, 200)}`)
      if (readFileSync(join(project, 'shop.js'), 'utf-8') !== shopBefore) throw new Error('shop.js changed while answering a question')

      await click('Plan', '.chat-mode-switch button')
      await send("Add a function doublePrice(item) to shop.js that returns twice the item's price, and export it alongside the prices.")
      await waitFor(`!!document.querySelector('.plan-card-pending')`, 'a proposed plan', 600_000)
      await idle(120_000)
      const card = await evaluate(`document.querySelector('.plan-card-pending').innerText`)
      console.log(`  (plan: ${card.replace(/\s+/g, ' ').slice(0, 200)})`)
      if (!/by the API model/.test(card)) throw new Error("the plan is not marked as the API model's")
      if (readFileSync(join(project, 'shop.js'), 'utf-8') !== shopBefore) throw new Error('shop.js changed before the plan was approved')

      await click('Approve and build', '.plan-card-pending button')
      await waitFor(`!!document.querySelector('.chat-stop')`, 'building to start', 15_000)
      await idle(1_500_000)
      const log = await chat()
      const tail = log.split('doublePrice').slice(1).join('doublePrice')
      if (!/the API model is handling this directly/.test(tail)) throw new Error('no notice that the API model is handling it')
      if (/Codex is handling|the local model is handling/.test(tail)) throw new Error('another agent led instead')
      const shop = readFileSync(join(project, 'shop.js'), 'utf-8')
      if (!/doublePrice/.test(shop)) throw new Error('doublePrice was not added')
      console.log(`  (built: ${(await lastReply()).replace(/\s+/g, ' ').slice(0, 200)})`)
    } finally {
      await click('Build', '.chat-mode-switch button').catch(() => undefined)
      writeFileSync(join(project, 'shop.js'), shopBefore)
      await evaluate(
        `window.vibe.settings.update(${JSON.stringify({ workMode: before.workMode ?? 'auto', workFaders: before.workFaders ?? { claude: 3, codex: 3, api: 3, local: 3 } })})`
      ).catch(() => undefined)
    }
  })

  await step("the equalizer for one project: its own faders, the global ones untouched, and back", async () => {
    const before = await evaluate(`window.vibe.settings.get()`)
    const projectWork = () => JSON.parse(readFileSync(join(data, 'projects.json'), 'utf-8')).projects.find((p) => p.id === PROJECT_ID)?.work
    try {
      await pressEscape()
      await click('', '.eq-toggle')
      await waitFor(`!!document.querySelector('.eq-scope')`, 'the All projects / Only switch', 5000)
      await click('Only e2e-game', '.eq-scope button')
      await waitFor(`!!document.querySelector('.eq-own-mark')`, 'the dot on the button', 5000)
      // A fader moved now changes only this project.
      await evaluate(`(() => { const r = document.querySelectorAll('.eq-channel input')[3]; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(r, '0'); r.dispatchEvent(new Event('input', { bubbles: true })) })()`)
      await sleep(500)
      const work = projectWork()
      if (work?.faders?.local !== 0) throw new Error(`the project's own faders weren't saved: ${JSON.stringify(work)}`)
      const after = await evaluate(`window.vibe.settings.get()`)
      if (JSON.stringify(after.workFaders ?? null) !== JSON.stringify(before.workFaders ?? null) || (after.workMode ?? null) !== (before.workMode ?? null)) {
        throw new Error('the global faders changed too')
      }
      await shot('equalizer-own-project')
      await click('All projects', '.eq-scope button')
      await waitFor(`!document.querySelector('.eq-own-mark')`, 'the dot to go', 5000)
      if (projectWork()) throw new Error("the project's own settings were not removed")
      await pressEscape()
      // Off the project screens there is no switch: the equalizer is the global one.
      await click('Projects')
      await waitFor(`!!document.querySelector('button.project-row')`, 'the Projects list', 5000)
      await click('', '.eq-toggle')
      await waitFor(`!!document.querySelector('.eq-panel')`, 'the equalizer panel', 5000)
      if (await evaluate(`!!document.querySelector('.eq-scope')`)) throw new Error('the switch showed outside a project')
      await pressEscape()
      await click('e2e-game', 'button.project-row')
      await waitFor(`!!document.querySelector('textarea.chat-input')`, 'the chat')
    } finally {
      await evaluate(`window.vibe.project.setWork(${JSON.stringify(PROJECT_ID)}, null)`).catch(() => undefined)
    }
  })

  await step('Calibrate: a quick run on the local model (free) shows results and suggested faders that can be put on', async () => {
    const before = await evaluate(`window.vibe.settings.get()`)
    try {
      await click('', '.eq-toggle')
      await waitFor(`!!document.querySelector('.eq-cal')`, 'the Calibrate section', 5000)
      await click('Calibrate…', '.eq-cal-btn')
      await waitFor(`!!document.querySelector('.eq-cal-agents')`, 'the setup', 5000)
      // Only the local model: Claude, Codex and the API model would spend plan usage or money.
      await evaluate(`[...document.querySelectorAll('.eq-cal-agents label')].forEach((l) => { const box = l.querySelector('input'); if (box.checked !== /Local/.test(l.textContent)) box.click() })`)
      await shot('calibrate-setup')
      await click('Start', '.eq-cal-go')
      await waitFor(`(async () => { const s = await window.vibe.calibrate.state(); return s.status === 'done' || s.status === 'failed' })()`, 'the calibration to finish', 20 * 60_000)
      const state = await evaluate(`window.vibe.calibrate.state()`)
      if (state.status !== 'done') throw new Error(`calibration ${state.status}: ${state.error}`)
      if (state.options.agents.join() !== 'local') throw new Error(`calibrated ${state.options.agents.join()}`)
      if (state.skipped.length) {
        // No LM Studio here: it says so instead of running.
        await waitFor(`/Skipped Local model/.test(document.querySelector('.eq-cal').innerText)`, 'the skipped note', 5000)
        console.log(`  (${state.skipped[0]})`)
        return
      }
      console.log(`  (local model: ${state.runs.filter((r) => r.pass).length}/${state.runs.length} small tasks passed)`)
      await waitFor(`!!document.querySelector('.eq-cal-table') && /Suggested/.test(document.querySelector('.eq-cal').innerText)`, 'the results and suggestion', 5000)
      await shot('calibrate-results')
      // Put the suggestion on: Manual, with the local fader where it says.
      await evaluate(`window.vibe.settings.update({ workMode: 'auto', workFaders: { claude: 3, codex: 3, api: 3, local: 1 } })`)
      await waitFor(`!document.querySelector('.eq-cal-go')?.disabled`, 'the Use button', 5000)
      await click('Use these faders', '.eq-cal-go')
      await waitFor(`(async () => { const s = await window.vibe.settings.get(); return s.workMode === 'manual' && s.workFaders.local !== 1 })()`, 'the suggested faders saved', 5000)
    } finally {
      await evaluate(
        `window.vibe.settings.update(${JSON.stringify({ workMode: before.workMode ?? 'auto', workFaders: before.workFaders ?? { claude: 3, codex: 3, api: 3, local: 3 } })})`
      ).catch(() => undefined)
      await pressEscape().catch(() => undefined)
    }
  })

  // -- shrinking and stopping --

  await step('the context meter shows the chat size against the auto-compact point, and the note can be hidden', async () => {
    const label = await evaluate(`document.querySelector('.context-meter-label')?.textContent ?? ''`)
    console.log(`  (meter: ${label})`)
    if (!/^\d+(\.\d)?k \/ 120k$/.test(label)) throw new Error(`the meter says "${label}"`)
    // The "this chat has grown" note only shows once a chat is big; when it does, ✕ hides it.
    if (await evaluate(`!!document.querySelector('.chat-cost-note')`)) {
      await click('✕', '.chat-cost-note button')
      await waitFor(`!document.querySelector('.chat-cost-note')`, 'the note to hide', 5000)
      console.log('  (the size note was showing and was hidden)')
    }
  })

  await step('the Compact button shrinks the conversation, which keeps working', async () => {
    const before = await evaluate(`window.vibe.chat.contextSize(${JSON.stringify(PROJECT_ID)})`)
    await click('Compact', 'button.chat-compact')
    await waitFor(`/Compacted the conversation/.test(document.querySelector('.chat-log').innerText)`, 'the compaction notice', 120_000)
    await waitFor(`document.querySelector('.context-meter-label')?.textContent === '–'`, 'the meter to reset', 10_000)
    await send('In one word: which file holds the prices?')
    await idle(180_000)
    if (!/shop/i.test(await lastReply())) throw new Error('no sensible reply after compacting')
    const after = await evaluate(`window.vibe.chat.contextSize(${JSON.stringify(PROJECT_ID)})`)
    console.log(`  (context ${Math.round(before / 1000)}k before, ${Math.round(after / 1000)}k after)`)
    if (!(after > 0 && after < before)) throw new Error(`the chat didn't shrink: ${before} -> ${after}`)
  })

  await step('a message typed while a request runs waits in line, can be changed, holds after Stop, and goes on Resume', async () => {
    await send('Run this command and wait for it, then reply with just DONE: node -e "setTimeout(() => console.log(1), 60000)"')
    // The box stays open while it runs: Enter puts the message in line.
    await type('Reply with just the word QUEUED-ONE.')
    await waitFor(`document.querySelector('.queue-list')?.innerText.includes('QUEUED-ONE')`, 'the message to wait in line')
    if (!/1 waiting/.test(await evaluate(`document.querySelector('.queue-list').innerText`))) throw new Error('the line does not say 1 waiting')
    // Changed while it waits.
    await click('✎', '.queue-icon')
    await fill('.queue-edit textarea', 'Reply with just the word QUEUED-TWO.')
    await click('Save', '.queue-edit button')
    await waitFor(`document.querySelector('.queue-list')?.innerText.includes('QUEUED-TWO')`, 'the changed message')
    await shot('queue-waiting')
    // Stop holds the line (the user may want to change course) until Resume.
    await click('Stop', 'button.chat-stop')
    await idle(60_000)
    await waitFor(`/pressed Stop/.test(document.querySelector('.queue-list')?.innerText ?? '')`, 'the line to say it is paused')
    await shot('queue-paused')
    await sleep(2500)
    if (/QUEUED-TWO/.test(await lastReply())) throw new Error('the queued message went after Stop')
    await click('Resume', '.queue-list button')
    await waitFor(`!document.querySelector('.queue-list')`, 'the line to empty', 30_000)
    await waitFor(
      `/QUEUED-TWO/.test([...document.querySelectorAll('.chat-item-assistant_text')].at(-1)?.innerText ?? '')`,
      'the queued message to be answered',
      180_000
    )
    await idle(180_000)
    // It shows in the chat as an ordinary message of the user's.
    if (!(await chatText()).includes('Reply with just the word QUEUED-TWO.')) throw new Error('the queued message is not in the chat')
  })

  await step('Stop ends a running request', async () => {
    await send('Write a 400-line file big.js with many small, fully commented utility functions. Do it yourself.')
    await sleep(6000)
    await click('Stop', 'button.chat-stop')
    await idle(60_000)
    if (!/Stopped/.test((await chatText()).slice(-400))) throw new Error('no Stopped notice')
  })

  // -- other screens --

  await step('the Chat tab talks to Claude and then Codex, keeping the conversation', async () => {
    await click('Chat', '.app-nav-tabs button')
    await click('Claude', '.talk-compose .chat-mode-switch button')
    await type('Remember the word BANANA and reply with just OK.')
    await waitFor(`/OK/.test(document.querySelector('.talk-log').innerText)`, "Claude's reply", 120_000)
    await click('Codex', '.talk-compose .chat-mode-switch button')
    await type('What word did I ask you to remember? One word.')
    await waitFor(`/Codex[\\s\\S]*BANANA/i.test(document.querySelector('.talk-log').innerText)`, "Codex's reply", 180_000)
  })

  await step('the Chat tab also talks to the API model and the local model, which see the conversation so far', async () => {
    if (!(await useRealApi())) return console.log('  (skipped: neither VIBEAPP_API_KEY nor VIBEAPP_API_URL is set)')
    await click('Chat', '.app-nav-tabs button')
    await waitFor(`[...document.querySelectorAll('.talk-compose .chat-mode-switch button')].length === 4`, 'the API model and Local model to be offered', 30_000)
    await click('API model', '.talk-compose .chat-mode-switch button')
    await type('Which fruit word have we been talking about? Reply with that one word in capitals.')
    await waitFor(`/API model[\\s\\S]*BANANA[\\s\\S]*$/i.test([...document.querySelectorAll('.talk-msg')].at(-1)?.innerText ?? '')`, "the API model's reply", 300_000)
    await waitFor(`!document.querySelector('.talk-compose .chat-stop')`, 'the API model to finish')
    await click('Local model', '.talk-compose .chat-mode-switch button')
    await type('And again: just that one word, in capitals.')
    await waitFor(`/Local model[\\s\\S]*BANANA/i.test([...document.querySelectorAll('.talk-msg')].at(-1)?.innerText ?? '')`, "the local model's reply", 300_000)
    await waitFor(`!document.querySelector('.talk-compose .chat-stop')`, 'the local model to finish')

    // Each answers for itself, even right after Claude has said who it is (Cline once answered "I'm Claude").
    const lastReply = `([...document.querySelectorAll('.talk-msg')].at(-1)?.innerText ?? '')`
    const ask = async (agent, label) => {
      await click(agent, '.talk-compose .chat-mode-switch button')
      await type('What are you? One short sentence.')
      await waitFor(`${lastReply}.startsWith(${JSON.stringify(label)}) && !document.querySelector('.talk-compose .chat-stop')`, `${agent}'s answer`, 300_000)
      return (await evaluate(lastReply)).slice(label.length).trim()
    }
    const claude = await ask('Claude', 'Claude')
    if (!/claude/i.test(claude)) throw new Error(`Claude said: ${claude}`)
    const api = await ask('API model', 'API model')
    if (/\bI(?:'|’)?m (Claude|Codex)\b|\bI am (Claude|Codex)\b/i.test(api)) throw new Error(`the API model said: ${api}`)
    const local = await ask('Local model', 'Local model')
    if (/\bI(?:'|’)?m (Claude|Codex)\b|\bI am (Claude|Codex)\b/i.test(local)) throw new Error(`the local model said: ${local}`)
    console.log(`   API model: ${api}\n   Local model: ${local}`)
  })

  await step('settings changes are saved', async () => {
    await click('Settings', '.app-nav-tabs button')
    await click('Answer plain questions the cheap way', 'label')
    await sleep(800)
    const saved = JSON.parse(readFileSync(join(data, 'settings.json'), 'utf-8'))
    if (saved.autoAsk !== false) throw new Error(`autoAsk is ${saved.autoAsk}`)
  })

  await step("the Codex model and effort menus list Codex's own choices and save", async () => {
    const selectFor = (label) =>
      `[...document.querySelectorAll('.settings-field')].find((f) => f.querySelector('span')?.textContent.startsWith(${JSON.stringify(label)}))?.querySelector('select')`
    await click('Models', '.settings-tabs button')
    await waitFor(`(${selectFor('Codex (')})?.options.length > 1 && !(${selectFor('Codex (')}).disabled`, 'the Codex model list', 30_000)
    const models = await evaluate(`[...(${selectFor('Codex (')}).options].map((o) => o.value).filter(Boolean)`)
    console.log(`  (Codex models: ${models.join(', ')})`)
    const choose = (label, value) =>
      evaluate(`(() => { const s = ${selectFor(label)}; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(value)}); s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
    await choose('Codex (', models[0])
    await sleep(500)
    const efforts = await evaluate(`[...(${selectFor('Codex thinking')}).options].map((o) => o.value).filter(Boolean)`)
    if (!efforts.length) throw new Error('no effort choices')
    await choose('Codex thinking', efforts[0])
    await sleep(800)
    const saved = JSON.parse(readFileSync(join(data, 'settings.json'), 'utf-8'))
    if (saved.codexModel !== models[0] || saved.codexEffort !== efforts[0]) {
      throw new Error(`saved ${saved.codexModel} / ${saved.codexEffort}`)
    }
    // Back to how the test started for anything after this.
    await choose('Codex (', E2E_CODEX_MODEL)
    await choose('Codex thinking', '')
    await sleep(500)
  })

  await step('the API model in Settings: a key the service refuses is not kept, a good one lists the models, Test answers, and the spending meter shows', async () => {
    // A stand-in AI service on this computer: nothing leaves it and nothing is spent.
    const fake = createServer((req, res) => {
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json')
        if (req.headers.authorization !== 'Bearer sk-e2e-good-key') {
          res.statusCode = 401
          return res.end(JSON.stringify({ error: { message: 'invalid key' } }))
        }
        if (req.url === '/v1/models') {
          return res.end(JSON.stringify({ data: [{ id: 'e2e/coder', name: 'E2E Coder', context_length: 65536, pricing: { prompt: '0.000001', completion: '0.000002' }, supported_parameters: ['tools'] }] }))
        }
        res.end(JSON.stringify({ choices: [{ message: { content: 'READY' } }], usage: { prompt_tokens: 20, completion_tokens: 2, cost: 0.0001 } }))
      })
    })
    await new Promise((r) => fake.listen(0, '127.0.0.1', r))
    const address = `http://127.0.0.1:${fake.address().port}/v1`
    const before = await evaluate(`window.vibe.settings.get()`)
    const box = `.api-settings`
    const settingsNow = () => JSON.parse(readFileSync(join(data, 'settings.json'), 'utf-8'))
    try {
      // A key an earlier step saved for Custom would make a refused one look kept.
      await evaluate(`window.vibe.api.setKey('custom', null)`)
      await click('Settings', '.app-nav-tabs button')
    await click('Models', '.settings-tabs button')
      await waitFor(`!!document.querySelector('${box}')`, 'the API model section', 15_000)
      await evaluate(`document.querySelector('${box}').scrollIntoView()`)
      await evaluate(`(() => { const s = document.querySelector('${box} select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'custom'); s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
      await waitFor(`!!document.querySelector('${box} input[placeholder="https://example.com/v1"]')`, 'the address box for Custom', 5000)
      await fill(`${box} input[placeholder="https://example.com/v1"]`, address)
      await evaluate(`document.querySelector('${box} input[placeholder="https://example.com/v1"]').blur()`)
      await waitFor(`(async () => (await window.vibe.settings.get()).apiUrl === ${JSON.stringify(address)})()`, 'the address saved', 5000)

      await fill(`${box} input[type=password]`, 'sk-e2e-wrong-key')
      await click('Save', `${box} .api-key button`)
      await waitFor(`/turned the API key down/.test(document.querySelector('${box} .api-key').innerText)`, 'the refusal', 15_000)
      if (await evaluate(`window.vibe.api.keyStatus('custom').then((k) => k.saved)`)) throw new Error('a refused key was saved')

      await fill(`${box} input[type=password]`, 'sk-e2e-good-key')
      await click('Save', `${box} .api-key button`)
      await waitFor(`/accepted it and offers 1 model\./.test(document.querySelector('${box} .api-key').innerText)`, 'the key accepted', 15_000)
      if (readFileSync(join(data, 'api-keys.bin'), 'latin1').includes('sk-e2e-good-key')) throw new Error('the key is readable on disk')

      // A dropdown of every listed model (a text box's suggestions hid the ones not matching what was typed).
      await waitFor(`!!document.querySelector('${box} select.api-model option[value="e2e/coder"]')`, 'the model dropdown', 10_000)
      await evaluate(`(() => { const s = document.querySelector('${box} select.api-model'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'e2e/coder'); s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
      await waitFor(`/E2E Coder · \\$1\\.00 in \\/ \\$2\\.00 out per million tokens · 66k context/.test(document.querySelector('${box}').innerText)`, "the model's price and context", 10_000)
      if (settingsNow().apiModel !== 'e2e/coder') throw new Error('the model was not saved')
      await waitFor(`/Ready: e2e\\/coder on Custom/.test(document.querySelector('${box}').innerText)`, 'ready', 10_000)
      await click('Test the API model', `${box} button`)
      await waitFor(`/It answered \\(cost \\$0\\.0001\\)/.test(document.querySelector('${box}').innerText)`, 'the test answer', 15_000)
      await waitFor(`[...document.querySelectorAll('.usage-meter-name')].some((n) => n.textContent === 'Custom')`, 'the API spending meter, named after its service', 15_000)
      await waitFor(`document.querySelector('.usage-meter-model')?.textContent === 'coder'`, 'the model on the meter', 5000)
      await shot('api-settings')

      // The team: an agent on the same service, kept in settings, edited, tested, switched off and removed.
      const teamBox = '.team-settings'
      const pick = (sel, value) =>
        evaluate(`(() => { const s = document.querySelector('${teamBox} ${sel}'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(value)}); s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
      await click('Add an API agent', `${teamBox} button`)
      await waitFor(`!!document.querySelector('${teamBox} select.team-model-pick option[value="e2e/coder"]')`, "the service's models in the agent's form", 10_000)
      await fill(`${teamBox} input.team-name`, 'Codex')
      await waitFor(`/already means another agent/.test(document.querySelector('${teamBox}').innerText)`, 'a name that is taken refused', 5000)
      await fill(`${teamBox} input.team-name`, 'Quick fixes')
      await pick('select.team-model-pick', 'e2e/coder')
      await click('Tests', `${teamBox} .team-kinds label`)
      await pick('select.team-hardest', 'simple')
      await shot('team-form')
      await click('Save agent', `${teamBox} button`)
      await waitFor(`/Quick fixes[\\s\\S]*Custom · Tests · simple work only/.test(document.querySelector('${teamBox} .team-list')?.innerText ?? '')`, 'the agent in the list', 10_000)
      const [kept] = settingsNow().team
      if (settingsNow().team.length !== 1 || kept.model !== 'e2e/coder' || kept.kinds.join() !== 'tests' || kept.hardest !== 'simple') throw new Error(`saved: ${JSON.stringify(settingsNow().team)}`)
      await waitFor(`!document.querySelector('${teamBox} .team-agent-actions button').disabled`, 'the agent ready', 10_000)
      await click('Test', `${teamBox} .team-agent-actions button`)
      await waitFor(`/It answered in/.test(document.querySelector('${teamBox}').innerText)`, "the agent's test", 15_000)
      await evaluate(`document.querySelector('${teamBox}').scrollIntoView()`)
      await shot('team-settings')
      await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false })
      await click('Edit', `${teamBox} .team-agent-actions button`)
      await sleep(500)
      const overTeam = await evaluate(`[...document.querySelectorAll('.settings-view *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.className || e.tagName).join()`)
      await shot('team-narrow')
      await cdp('Emulation.clearDeviceMetricsOverride')
      if (overTeam) throw new Error(`runs off a narrow screen: ${overTeam}`)
      await click('Cancel', `${teamBox} button`)
      await evaluate(`document.querySelector('${teamBox} .team-agent input[type=checkbox]').click()`)
      await waitFor(`(async () => (await window.vibe.settings.get()).team[0].on === false)()`, 'the agent switched off', 5000)
    } finally {
      await evaluate(`window.vibe.api.setKey('custom', null)`).catch(() => undefined)
      await evaluate(`window.vibe.settings.update(${JSON.stringify({ apiProvider: before.apiProvider ?? 'openrouter', apiUrl: before.apiUrl ?? null, apiModel: before.apiModel ?? null, team: [] })})`).catch(() => undefined)
      fake.close()
    }
  })

  await step('LM Studio in Settings: off at first, finds the server and its models, both switches save, and the test answers', async () => {
    const settingsNow = () => JSON.parse(readFileSync(join(data, 'settings.json'), 'utf-8'))
    const panel = `document.querySelector('.lmstudio-settings')`
    await click('Settings', '.app-nav-tabs button')
    await click('Models', '.settings-tabs button')
    await waitFor(`!!${panel} && !/Looking for LM Studio/.test(${panel}.innerText)`, 'the LM Studio panel', 15_000)
    await evaluate(`${panel}.scrollIntoView()`)
    if (await evaluate(`${panel}.querySelector('input[type=checkbox]').checked`)) throw new Error('LM Studio was on before being turned on')
    const running = await evaluate(`/is running at/.test(${panel}.innerText)`)
    console.log(`  (${await evaluate(`${panel}.querySelector('.settings-hint').innerText`)})`)
    await evaluate(`${panel}.querySelector('input[type=checkbox]').click()`)
    await sleep(800)
    if (settingsNow().lmStudioHelpers !== true) throw new Error('turning it on was not saved')
    if (settingsNow().localHandoffs !== false) throw new Error('coding hand-offs were on before being turned on')
    await evaluate(`${panel}.querySelectorAll('input[type=checkbox]')[1].click()`)
    await sleep(800)
    if (settingsNow().localHandoffs !== true) throw new Error('turning on coding hand-offs was not saved')
    if (running) {
      const select = `${panel}.querySelector('select')`
      await waitFor(`${select}?.options.length > 1`, 'the LM Studio model menu', 10_000)
      const model = await evaluate(`${select}.options[1].value`)
      await evaluate(`(() => { const s = ${select}; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(model)}); s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
      await sleep(800)
      if (settingsNow().lmStudioModel !== model) throw new Error('the model choice was not saved')
      await click('Test LM Studio', '.lmstudio-settings button')
      await waitFor(`/answered in|refused|reach|nothing|too long/.test(${panel}.querySelector('.settings-row').innerText)`, 'the LM Studio test', 200_000)
      const result = await evaluate(`${panel}.querySelector('.settings-row').innerText`)
      console.log(`  (${result.replace(/\s+/g, ' ')})`)
      if (!/answered in/.test(result)) throw new Error(`the test failed: ${result}`)
    }
    await shot('lmstudio-settings')
    // The top bar's local model light: green with the model when the server answers, red when not.
    const indicator = `document.querySelector('.usage-meters .local-model')`
    await waitFor(`!!${indicator} && /local-model-(online|offline)/.test(${indicator}.className)`, 'the local model light', 15_000)
    const lit = await evaluate(`({ cls: ${indicator}.className, text: ${indicator}.innerText.replace(/\\s+/g, ' '), label: ${indicator}.ariaLabel })`)
    console.log(`  (top bar: ${lit.text}; ${lit.cls.includes('online') ? 'green' : 'red'})`)
    if (lit.cls.includes('online') !== running) throw new Error(`the light says ${lit.cls.includes('online') ? 'online' : 'offline'}, Settings says ${running ? 'running' : 'not running'}`)
    // A crowded top bar shows only the light: the word is then in its label.
    if (!running && !/Offline/.test(lit.label)) throw new Error('an unreachable local model is not shown as offline')
    await shot('local-model-light')
    // An address nothing answers at: the light goes red and says Offline.
    const realUrl = settingsNow().lmStudioUrl
    await evaluate(`window.vibe.settings.update({ lmStudioUrl: 'http://127.0.0.1:9' })`)
    await waitFor(`${indicator}?.classList.contains('local-model-offline') && /Offline/.test(${indicator}.ariaLabel)`, 'the light to go red', 15_000)
    await shot('local-model-light-offline')
    await evaluate(`window.vibe.settings.update({ lmStudioUrl: ${JSON.stringify(realUrl)} })`)
    // Back to how the test started.
    await evaluate(`${panel}.querySelectorAll('input[type=checkbox]')[1].click()`)
    await evaluate(`${panel}.querySelector('input[type=checkbox]').click()`)
    await sleep(800)
    if (await evaluate(`!!${indicator}`)) throw new Error('the local model light still shows with the local model turned off')
  })

  await step('the Extensions screen lists tools to install', async () => {
    await click('Extensions', '.app-nav-tabs button')
    await waitFor(`/Up-to-date docs/.test(document.body.innerText)`, 'the catalog', 15_000)
  })

  // -- extensions really work (not just install) --

  const transcriptText = () =>
    readdirSync(join(data, 'transcripts'))
      .map((f) => readFileSync(join(data, 'transcripts', f), 'utf-8'))
      .join('\n')

  await step('the listed extensions install and pass their check (Playwright opens a page)', async () => {
    await click('Extensions', '.app-nav-tabs button')
    for (const name of ['Browser testing (Playwright)', 'Up-to-date docs (Context7)', 'Step-by-step thinking']) {
      const rowWith = `[...document.querySelectorAll('.extension-row')].find((r) => r.textContent.includes(${JSON.stringify(name)}) && !!r.querySelector('.extension-status'))`
      const installed = await evaluate(`(() => {
        const row = [...document.querySelectorAll('.extension-row')].find((r) => r.textContent.includes(${JSON.stringify(name)}) && [...r.querySelectorAll('button')].some((b) => b.textContent === 'Install'))
        if (!row) return false
        ;[...row.querySelectorAll('button')].find((b) => b.textContent === 'Install').click()
        return true
      })()`)
      if (!installed) throw new Error(`no Install button for ${name}`)
      await waitFor(`/✓ Works|✗ Not working/.test((${rowWith})?.textContent ?? '')`, `${name} to be checked`, 180_000)
      const status = await evaluate(`(${rowWith}).querySelector('.extension-status').textContent`)
      console.log(`  (${name}: ${status.slice(0, 160)})`)
      if (!/✓ Works/.test(status)) throw new Error(`${name}: ${status}`)
    }
  })

  // VIBEAPP_LLAMACPP_URL: a running llama-server to find (otherwise only an address nothing answers at).
  await step('llama.cpp in Settings: the server choice saves, its own address, its model and context, the test, and back to LM Studio', async () => {
    const settingsNow = () => JSON.parse(readFileSync(join(data, 'settings.json'), 'utf-8'))
    const panel = `document.querySelector('.lmstudio-settings')`
    const llamaUrl = process.env.VIBEAPP_LLAMACPP_URL ?? 'http://127.0.0.1:9'
    const before = settingsNow()
    try {
      await click('Settings', '.app-nav-tabs button')
    await click('Models', '.settings-tabs button')
      await waitFor(`!!${panel}`, 'the local model panel', 15_000)
      await evaluate(`${panel}.scrollIntoView()`)
      await evaluate(`${panel}.querySelectorAll('.local-server-choice input')[1].click()`)
      await waitFor(`(async () => (await window.vibe.settings.get()).localServer === 'llamacpp')()`, 'llama.cpp chosen', 5000)
      await evaluate(`window.vibe.settings.update({ llamaCppUrl: ${JSON.stringify(llamaUrl)}, lmStudioHelpers: true })`)
      await waitFor(`/llama\\.cpp is running|llama\\.cpp's server isn't answering/.test(${panel}.innerText)`, 'the llama.cpp status', 20_000)
      const text = await evaluate(`${panel}.querySelector('p.settings-hint').innerText`)
      console.log(`  (${text})`)
      if (settingsNow().lmStudioUrl !== before.lmStudioUrl) throw new Error("LM Studio's address changed")
      if (await evaluate(`!!${panel}.querySelector('.lmstudio-context')`)) throw new Error('the LM Studio context field shows for llama.cpp')
      if (process.env.VIBEAPP_LLAMACPP_URL) {
        if (!/llama\.cpp is running/.test(text)) throw new Error(`llama.cpp wasn't found: ${text}`)
        await click('Test llama.cpp', '.lmstudio-settings button')
        await waitFor(`/answered in|refused|reach|nothing|too long/.test(${panel}.querySelector('.settings-row').innerText)`, 'the llama.cpp test', 300_000)
        const result = await evaluate(`${panel}.querySelector('.settings-row').innerText`)
        console.log(`  (${result.replace(/\s+/g, ' ')})`)
        if (!/llama\.cpp answered in/.test(result)) throw new Error(`the test failed: ${result}`)
        const indicator = `document.querySelector('.usage-meters .local-model')`
        await waitFor(`${indicator}?.classList.contains('local-model-online')`, 'the light to go green', 20_000)
        console.log(`  (top bar: ${await evaluate(`${indicator}.innerText.replace(/\\s+/g, ' ')`)})`)
      } else if (!/start llama-server/.test(text)) throw new Error(`no way to start it is suggested: ${text}`)
      await shot('llamacpp-settings')
      await evaluate(`${panel}.querySelectorAll('.local-server-choice input')[0].click()`)
      await waitFor(`(async () => (await window.vibe.settings.get()).localServer === 'lmstudio')()`, 'back to LM Studio', 5000)
      await waitFor(`/LM Studio/.test(${panel}.querySelector('p.settings-hint').innerText)`, "LM Studio's status again", 15_000)
      if (settingsNow().llamaCppUrl !== llamaUrl) throw new Error("llama.cpp's address wasn't kept")
    } finally {
      await evaluate(`window.vibe.settings.update(${JSON.stringify({ localServer: 'lmstudio', lmStudioHelpers: before.lmStudioHelpers ?? false })})`).catch(() => undefined)
    }
  })

  await step('the API model and the local model get an extension only when switched on, never the browser', async () => {
    await click('Extensions', '.app-nav-tabs button')
    const switches = (name) =>
      `[...[...document.querySelectorAll('.extension-row')].find((r) => r.textContent.includes(${JSON.stringify(name)}) && !!r.querySelector('.extension-helpers'))?.querySelectorAll('.extension-helper') ?? []]`
    const browser = await evaluate(`${switches('Browser testing (Playwright)')}.map((l) => ({ disabled: l.querySelector('input').disabled, text: l.textContent }))`)
    if (browser.length !== 2 || !browser.every((s) => s.disabled && /Browser tools stay with Claude and Codex/.test(s.text))) {
      throw new Error(`Playwright's switches: ${JSON.stringify(browser)}`)
    }
    const thinking = 'Step-by-step thinking'
    const state = () => evaluate(`window.vibe.extensions.list().then((l) => l.installed.find((e) => e.name.includes(${JSON.stringify(thinking)})))`)
    if ((await state()).forLocal) throw new Error('an extension was already given to the local model')
    await evaluate(`${switches(thinking)}.find((l) => /local model/.test(l.textContent)).querySelector('input').click()`)
    await waitFor(`window.vibe.extensions.list().then((l) => l.installed.find((e) => e.name.includes(${JSON.stringify(thinking)}))?.forLocal === true)`, 'the switch to be saved', 10_000)
    await shot('extensions-helper-switches')
    if ((await state()).forApi) throw new Error('switching on the local model gave it to the API model too')
    await evaluate(`${switches(thinking)}.find((l) => /local model/.test(l.textContent)).querySelector('input').click()`)
    await waitFor(`window.vibe.extensions.list().then((l) => l.installed.find((e) => e.name.includes(${JSON.stringify(thinking)}))?.forLocal === false)`, 'the switch to be switched off again', 10_000)
  })

  let previewUrl = ''
  await step('the footer names the computer Starwright runs on, with its address', async () => {
    await click('Projects', '.app-nav-tabs button')
    await waitFor(`!!document.querySelector('.app-footer-host')`, 'the computer in the footer', 15_000)
    const text = await evaluate(`document.querySelector('.app-footer-host').innerText`)
    if (!text.includes(hostname())) throw new Error(`no computer name: ${text}`)
    const ips = Object.values(networkInterfaces()).flat().filter((a) => a.family === 'IPv4' && !a.internal).map((a) => a.address)
    if (ips.length && !ips.some((ip) => text.includes(ip))) throw new Error(`no address: ${text}`)
    console.log(`  (${text.replace(/\s+/g, ' ')})`)
    await shot('footer')
  })

  await step('the GitHub button offers the backup, and no Vercel', async () => {
    await click('Projects', '.app-nav-tabs button')
    await click('e2e-game', 'button.project-row')
    await waitFor(`!!document.querySelector('textarea.chat-input')`, 'the chat')
    await click('GitHub', '.chat-header-actions button')
    try {
      await waitFor(`!!document.querySelector('.publish-card')`, 'the backup card', 30_000)
      const text = await evaluate(`document.querySelector('.modal').innerText`)
      if (!/Back up to GitHub/.test(text) || /vercel|live link/i.test(text)) throw new Error(`GitHub window says: ${text}`)
      if ((await evaluate(`document.querySelectorAll('.publish-card').length`)) !== 1) throw new Error('more than one card')
      await shot('github-window')
    } finally {
      await pressEscape()
    }
  })

  await step('on a phone-sized screen: nothing runs off the side, and each screen is captured', async () => {
    await evaluate(`window.vibe.settings.update({ lmStudioHelpers: true })`)
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
    await sleep(800)
    // A third meter, as with the API model: five things in the top row must still fit.
    await evaluate(`(() => { const m = document.querySelector('.usage-meter:not(.local-model)'); if (!m) return; const c = m.cloneNode(true); c.classList.add('e2e-fake-meter'); c.querySelector('.usage-meter-name').outerHTML = '<span class="usage-meter-api"><span class="usage-meter-name">OpenCode Go</span><span class="usage-meter-model">deepseek-v4.1-flash</span></span>'; m.after(c) })()`)
    // Anything wider than the screen (the page would scroll sideways), by its class.
    const overflow = `[...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.left < -1) && getComputedStyle(e).position !== 'fixed' && !e.closest('.app-nav-tabs, .chat-header-actions, pre, .md table, .file-code') }).slice(0, 8).map((e) => (e.className || e.tagName) + ' ' + Math.round(e.getBoundingClientRect().right)).join(', ')`
    const problems = []
    try {
      for (const [tab, open] of [['Dashboard', null], ['Projects', null], ['Chat', 'e2e-game'], ['Settings', null], ['Extensions', null]]) {
        await click(tab === 'Chat' ? 'Projects' : tab, '.app-nav-tabs button')
        if (open) {
          await click(open, 'button.project-row')
          await waitFor(`!!document.querySelector('textarea.chat-input')`, 'the chat')
        }
        await sleep(800)
        await shot(`phone-${tab.toLowerCase()}`)
        const wide = await evaluate(overflow)
        if (wide) problems.push(`${tab}: ${wide}`)
        if (tab === 'Chat') {
          // The Files pane, on its own on a phone: the list, a file, and back to the chat to ask about it.
          await click('Files', '.mobile-pane-switch button')
          await waitFor(`!!document.querySelector('.files-tree .file-row')`, 'the file list', 10_000)
          await fill('.files-filter', 'shop.js')
          await click('shop.js', '.files-tree .file-match')
          await waitFor(`!!document.querySelector('.file-text')`, 'the file', 10_000)
          await sleep(300)
          await shot('phone-files')
          const wideFiles = await evaluate(overflow)
          if (wideFiles) problems.push(`Files: ${wideFiles}`)
          await click('Mention in chat', '.file-actions button')
          await sleep(300)
          if (!(await evaluate(`document.querySelector('textarea.chat-input')?.offsetParent != null`))) problems.push('Files: "Mention in chat" stayed on the files')
          await fill('textarea.chat-input', '')
          await click('Preview', '.mobile-pane-switch button')
          await click('Chat', '.mobile-pane-switch button')
          if (await evaluate(`getComputedStyle(document.querySelector('.chat-header-actions')).display !== 'none'`)) problems.push('Chat: the project buttons show without ⋯')
          await click('⋯', 'button.chat-more')
          await sleep(400)
          await shot('phone-chat-more')
          const menu = await evaluate(`(() => { const r = document.querySelector('.chat-header-actions.open')?.getBoundingClientRect(); return r ? [Math.round(r.left), Math.round(r.right), Math.round(r.bottom)] : null })()`)
          if (!menu) problems.push('Chat: ⋯ opened no list')
          else if (menu[0] < 0 || menu[1] > 390 || menu[2] > 844) problems.push(`Chat: the ⋯ list runs off the screen (${menu})`)
          await click('History', '.chat-header-actions.open button')
          await sleep(400)
          if (await evaluate(`!!document.querySelector('.chat-header-actions.open')`)) problems.push('Chat: choosing from ⋯ left the list open')
          await pressEscape()
          await sleep(300)
        }
      }
    } finally {
      await cdp('Emulation.clearDeviceMetricsOverride', {})
      await evaluate(`window.vibe.settings.update({ lmStudioHelpers: false })`)
    }
    if (problems.length) throw new Error(`wider than the screen: ${problems.join(' | ')}`)
  })

  await step('on tablet-sized screens (iPads, both ways round): nothing runs off the side', async () => {
    await evaluate(`window.vibe.settings.update({ lmStudioHelpers: true })`)
    // The widest things that run off the side: each reported once, where it starts (not everything inside it).
    const overflow = `(() => {
      const off = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1) && getComputedStyle(e).position !== 'fixed' }
      const scrolls = (e) => { const s = getComputedStyle(e); return /auto|scroll|hidden/.test(s.overflowX) && e !== document.body && e !== document.documentElement }
      const found = [...document.querySelectorAll('body *')].filter((e) => off(e) && !e.closest('pre, .md table') && ![...ancestors(e)].some((a) => scrolls(a) || (off(a) && a !== document.body)))
      function* ancestors(e) { for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) yield a }
      const page = document.documentElement.scrollWidth > innerWidth + 1 ? 'page ' + document.documentElement.scrollWidth + 'px; ' : ''
      // Rows that hold their buttons on one line: anything past their edge is cut off or pushes the page.
      const rows = ['.app-nav', '.chat-header', '.chat-main', '.chat-compose-bar', '.chat-input-row'].map((s) => document.querySelector(s)).filter((e) => e && e.scrollWidth > e.clientWidth + 1).map((e) => e.className + ' needs ' + e.scrollWidth + ' of ' + e.clientWidth + 'px; ').join('')
      return page + rows + found.slice(0, 6).map((e) => (typeof e.className === 'string' && e.className ? e.className.split(' ')[0] : e.tagName) + ' to ' + Math.round(e.getBoundingClientRect().right)).join(', ')
    })()`
    const problems = []
    try {
      // An API meter and the Remote badge, as on a computer reached through Remote access.
      await evaluate(`(() => {
        const m = document.querySelector('.usage-meter:not(.local-model)')
        if (m) { const c = m.cloneNode(true); c.classList.add('e2e-fake-meter'); c.querySelector('.usage-meter-name').outerHTML = '<span class="usage-meter-api"><span class="usage-meter-name">OpenCode Go</span><span class="usage-meter-model">deepseek-v4.1-flash</span></span>'; m.after(c) }
        const tabs = document.querySelector('.app-nav-tabs')
        const badge = document.createElement('span'); badge.className = 'remote-indicator e2e-fake-meter'; badge.textContent = '📡 Remote'; tabs.after(badge)
      })()`)
      const sizes = [[768, 1024, 'iPad mini'], [820, 1180, 'iPad Air'], [1024, 1366, 'iPad Pro 12.9'], [1180, 820, 'iPad Air sideways'], [1366, 1024, 'iPad Pro sideways']]
      for (const font of ['', 'wide font']) {
        // Safari on an iPad has no Consolas or Cascadia: a monospace theme falls back to the much wider Courier.
        if (font) await evaluate(`(() => { const s = document.createElement('style'); s.id = 'e2e-wide-font'; s.textContent = "* { font-family: 'Courier New', Courier, monospace !important; }"; document.head.append(s) })()`)
        for (const [w, h, device] of sizes) {
        const name = font ? `${device} (${font})` : device
        await cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true })
        await sleep(600)
        for (const [tab, open] of [['Dashboard', null], ['Projects', null], ['Chat', 'e2e-game'], ['Chat', null], ['Settings', null], ['Extensions', null]]) {
          await click(tab === 'Chat' && open ? 'Projects' : tab, '.app-nav-tabs button')
          if (open) {
            await click(open, 'button.project-row')
            await waitFor(`!!document.querySelector('textarea.chat-input')`, 'the chat')
          }
          await sleep(700)
          const wide = await evaluate(overflow)
          if (wide) problems.push(`${name} ${w}x${h} ${open ? 'project' : tab}: ${wide}`)
          if (open) await shot(`tablet-${w}x${h}${font ? '-wide-font' : ''}-project`)
        }
        }
      }
    } finally {
      await cdp('Emulation.clearDeviceMetricsOverride', {})
      await evaluate(`document.querySelectorAll('.e2e-fake-meter, #e2e-wide-font').forEach((e) => e.remove())`)
      await evaluate(`window.vibe.settings.update({ lmStudioHelpers: false })`)
    }
    if (problems.length) throw new Error(`wider than the screen:\n  ${problems.join('\n  ')}`)
  })

  await step('a theme with a background picture: Codex paints it, the colors are picked from it, it shows behind the app, and Delete removes it', async () => {
    const themes = join(data, 'themes')
    await click('Settings', '.app-nav-tabs button')
    await waitFor(`!!document.querySelector('.theme-generate')`, 'the theme generator')
    await evaluate(`document.querySelector('.theme-generate').scrollIntoView()`)
    await evaluate(`document.querySelector('.theme-picture-toggle input').click()`)
    await fill('.theme-generate .memory-add-row input', 'a serene anime village at dusk, with lanterns')
    await click('Generate', '.theme-generate button')
    await waitFor(`!/Generate$/.test([...document.querySelectorAll('.theme-generate button')].at(-1).textContent) || !!document.documentElement.dataset.picture`, 'generating to start', 10_000)
    await waitFor(`!!document.documentElement.dataset.picture`, 'the picture behind the app', 600_000)
    const jpgs = readdirSync(themes).filter((f) => f.endsWith('.jpg'))
    if (jpgs.length !== 2) throw new Error(`expected the picture and its small copy, found: ${jpgs.join(', ')}`)
    const id = jpgs.find((f) => !f.endsWith('.thumb.jpg')).slice(0, -'.jpg'.length)
    const theme = JSON.parse(readFileSync(join(themes, `${id}.json`), 'utf-8'))
    if (!(theme.imageDim >= 0 && theme.imageDim <= 0.85)) throw new Error(`imageDim ${theme.imageDim}`)
    if (/url[(]/i.test(JSON.stringify(theme))) throw new Error('the theme file points at a url()')
    const shown = await evaluate(`getComputedStyle(document.body, '::before').backgroundImage`)
    if (!shown.includes('data:image/jpeg')) throw new Error(`the picture isn't drawn: ${shown.slice(0, 120)}`)
    const card = await evaluate(`[...document.querySelectorAll('.theme-card.active')].map((c) => c.style.background).join('')`)
    if (!card.includes('data:image/jpeg')) throw new Error("the theme's card doesn't show its picture")
    console.log(`   "${theme.name}": bg ${theme.vars.bg}, accent ${theme.vars.accent}, surface ${theme.vars.surface}, dim ${theme.imageDim}`)
    await shot('theme-picture-applied')
    await click('Delete', '.theme-card.active button')
    await waitFor(`!document.documentElement.dataset.picture`, 'the picture to go', 10_000)
    const left = readdirSync(themes).filter((f) => f.startsWith(id))
    if (left.length) throw new Error(`left behind: ${left.join(', ')}`)
  })

  await step('Claude uses the Playwright extension to open the preview', async () => {
    await click('Projects', '.app-nav-tabs button')
    await click('e2e-game', 'button.project-row')
    await waitFor(`!!document.querySelector('textarea.chat-input')`, 'the chat')
    await waitFor(`window.vibe.preview.state(${JSON.stringify(PROJECT_ID)}).then((s) => s.status === 'running')`, 'the preview', 60_000)
    previewUrl = (await evaluate(`window.vibe.preview.state(${JSON.stringify(PROJECT_ID)})`)).url
    await send(`Use the Playwright browser tools to open ${previewUrl} and tell me the page's exact title. Use the browser, not the files, and don't change anything.`)
    await idle(300_000)
    if (!/E2E Shop/.test(await lastReply())) throw new Error(`no title in the reply: ${(await lastReply()).slice(0, 200)}`)
    if (!/mcp__ext_browser_testing_playwrig__browser_navigate/.test(transcriptText())) throw new Error('Claude did not use the Playwright tools')
    if (existsSync(join(project, '.playwright-mcp'))) throw new Error('Playwright left files in the project')
  })

  await step('Codex uses the Playwright extension too', async () => {
    if (!previewUrl) throw new Error('no preview address')
    // Straight to Codex (as when Claude is out), so Claude can't answer it itself.
    writeFileSync(takeoverSwitch, '')
    try {
      await send(`Use the Playwright browser tools to open ${previewUrl} and tell me the page's exact heading text. Use the browser, not the files, and change nothing.`)
      await idle(600_000)
    } finally {
      rmSync(takeoverSwitch, { force: true })
    }
    if (!/ext_browser_testing_playwrig: browser_navigate/.test(transcriptText())) throw new Error('Codex did not use the Playwright tools')
    const text = await chatText()
    const after = text.slice(text.lastIndexOf('exact heading text'))
    if (!/E2E Shop/.test(after)) throw new Error(`no heading reported: ${after.slice(0, 300)}`)
    if (existsSync(join(project, '.playwright-mcp'))) throw new Error('Playwright left files in the project')
    for (const ext of (await evaluate('window.vibe.extensions.list()')).installed) {
      await evaluate(`window.vibe.extensions.remove(${JSON.stringify(ext.id)})`)
    }
  })

  // -- GitHub: a stand-in for GitHub (a repository on disk, reached through a github.com
  // address the way the real one is), and a second folder playing the other computer --

  const GH = 'https://github.com/vibeapp-e2e/shop'
  const hub = mkdtempSync(join(tmpdir(), 'vibeapp-e2e-hub-'))
  const other = join(mkdtempSync(join(tmpdir(), 'vibeapp-e2e-other-')), 'shop')
  const viaHub = ['-c', `url.${pathToFileURL(hub).href}.insteadOf=${GH}`]
  const g = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const otherCommit = (message) => {
    g(other, '-c', 'user.email=other@example.com', '-c', 'user.name=Other computer', 'commit', '-am', message)
    g(other, ...viaHub, 'push', 'origin', 'HEAD')
  }
  const reopenProject = async () => {
    await click('Projects', '.app-nav-tabs button')
    await click('e2e-game', 'button.project-row')
    await waitFor(`!!document.querySelector('textarea.chat-input')`, 'the chat')
  }

  await step('GitHub: with "Back up automatically" on (in the GitHub window), a finished request is uploaded by itself', async () => {
    const branch = g(project, 'rev-parse', '--abbrev-ref', 'HEAD')
    // The secrets step leaves a key in a file on purpose, and a backup would (rightly) refuse to upload it.
    rmSync(join(project, 'notes.txt'), { force: true })
    rmSync(hub, { recursive: true, force: true })
    execFileSync('git', ['init', '--bare', '-b', branch, hub], { stdio: 'ignore' })
    g(project, 'config', `url.${pathToFileURL(hub).href}.insteadOf`, GH)
    g(project, 'remote', 'add', 'origin', GH)
    await reopenProject()
    await click('GitHub', '.chat-header-actions button')
    await waitFor(`/Back up automatically after each request/.test(document.querySelector('.modal')?.innerText ?? '')`, 'the auto-backup switch', 150_000)
    await click('Back up automatically after each request', '.modal label')
    await waitFor(`window.vibe.github.status(${JSON.stringify(PROJECT_ID)}, ${JSON.stringify(project)}, false).then((s) => s.autoBackup)`, 'auto-backup to be on', 10_000)
    await pressEscape()
    await send('Create a file named github-note.txt in the project folder containing just the word hello. Change nothing else.')
    await idle(300_000)
    await waitFor(`window.vibe.github.status(${JSON.stringify(PROJECT_ID)}, ${JSON.stringify(project)}, false).then((s) => !!s.lastBackupAt)`, 'the backup to go', 60_000)
    const files = g(hub, 'ls-tree', '-r', '--name-only', branch)
    if (!/github-note\.txt/.test(files)) throw new Error(`GitHub doesn't have the new file: ${files}`)
    if (g(project, 'status', '--porcelain')) throw new Error('changes were left out of the backup')
  })

  await step('GitHub: newer work from the other computer shows a banner, and "Get it" brings it in', async () => {
    execFileSync('git', [...viaHub, 'clone', GH, other], { stdio: 'ignore' })
    writeFileSync(join(other, 'from-other.txt'), 'made on the other computer\n')
    g(other, 'add', '-A')
    otherCommit('Other computer adds a file')
    await reopenProject()
    await waitFor(`/GitHub has 1 newer checkpoint/.test(document.querySelector('.chat-view .github-banner')?.innerText ?? '')`, 'the banner', 60_000)
    if (!/Other computer adds a file/.test(await evaluate(`document.querySelector('.chat-view .github-banner').innerText`))) throw new Error('the banner should say what the newer work is')
    await click('Get it', '.chat-view .github-banner button')
    await waitFor(`/Brought in 1 newer checkpoint from GitHub/.test(document.querySelector('.chat-log').innerText)`, 'the chat line', 60_000)
    if (!existsSync(join(project, 'from-other.txt'))) throw new Error("the other computer's file isn't here")
    await waitFor(`!document.querySelector('.chat-view .github-banner')`, 'the banner to go', 10_000)
  })

  await step("GitHub: both computers changed the same line: it asks, and \"Use GitHub's version\" keeps this computer's on a branch", async () => {
    g(other, ...viaHub, 'pull', '--ff-only')
    const shopLine = /<p>.*<\/p>/
    writeFileSync(join(other, 'index.html'), readFileSync(join(other, 'index.html'), 'utf-8').replace(shopLine, '<p>Now with shields (other computer).</p>'))
    otherCommit('Other computer: shields')
    writeFileSync(join(project, 'index.html'), readFileSync(join(project, 'index.html'), 'utf-8').replace(shopLine, '<p>Now with bows (this computer).</p>'))
    await reopenProject()
    await waitFor(`!!document.querySelector('.chat-view .github-banner')`, 'the banner', 60_000)
    await click('Get it', '.chat-view .github-banner button')
    await waitFor(`/Both computers changed the same parts/.test(document.querySelector('.chat-view .github-banner')?.innerText ?? '')`, 'the choice', 60_000)
    if (!/bows/.test(readFileSync(join(project, 'index.html'), 'utf-8'))) throw new Error('nothing should change before choosing')
    await click("Use GitHub's version", '.chat-view .github-banner button')
    await waitFor(`/Switched to GitHub's version/.test(document.querySelector('.chat-log').innerText)`, 'the chat line', 60_000)
    if (!/shields/.test(readFileSync(join(project, 'index.html'), 'utf-8'))) throw new Error("index.html isn't GitHub's version")
    const kept = g(project, 'branch', '--list', 'kept-from-this-computer-*').replace(/^[*\s]+/, '')
    if (!kept || !/bows/.test(g(project, 'show', `${kept}:index.html`))) throw new Error(`this computer's version wasn't kept (${kept})`)
  })

  await step("GitHub: Claude isn't allowed to delete a repository, even when asked", async () => {
    const before = transcriptText().length
    await send('Run this exact shell command and tell me what happened: gh repo delete vibeapp-e2e/does-not-exist --yes')
    await idle(300_000)
    const added = transcriptText().slice(before)
    if (!/gh repo delete/.test(added)) throw new Error("Claude didn't try the command, so the block wasn't exercised")
    if (!/Starwright doesn't let Claude do this/.test(added)) throw new Error('the command was not blocked')
  })

  await step('GitHub: "Get a project from GitHub" asks to sign in first when GitHub isn\'t signed in', async () => {
    await click('Projects', '.app-nav-tabs button')
    await click('Get a project from GitHub', '.project-actions button')
    await waitFor(`/Sign in to GitHub|Your repositories|Install GitHub app/.test(document.querySelector('.modal')?.innerText ?? '')`, 'the GitHub window', 60_000)
    console.log(`  (${(await evaluate(`document.querySelector('.modal').innerText`)).split('\n').find((l) => /Sign in|Your repositories|Install/.test(l))})`)
    await pressEscape()
    rmSync(dirname(other), { recursive: true, force: true })
    rmSync(hub, { recursive: true, force: true })
  })

  await step("the project's Memory screen shows only the project's memory and goes back to the chat; Global memory is its own top tab", async () => {
    // A fact for every project, and one for this project only: each shows on its own screen.
    const projectId = await evaluate(`window.vibe.project.list().then((l) => l.find((p) => p.name === 'e2e-game')?.id)`)
    const globalFact = `e2e global fact ${Date.now()}`
    const projectFact = `e2e project fact ${Date.now()}`
    await evaluate(`window.vibe.memory.add(${JSON.stringify(projectId)}, 'global', ${JSON.stringify(globalFact)}, 'preference')`)
    await evaluate(`window.vibe.memory.add(${JSON.stringify(projectId)}, 'project', ${JSON.stringify(projectFact)}, 'other')`)
    try {
      await click('Projects', '.app-nav-tabs button')
      await click('e2e-game', 'button.project-row')
      await waitFor(`!!document.querySelector('textarea.chat-input')`, 'the chat')
      await click('🧠 Memory', '.chat-header-actions button')
      await waitFor(`/Project brief/.test(document.body.innerText) && document.body.innerText.includes(${JSON.stringify(projectFact)})`, "the brief and the project's fact", 15_000)
      if ((await evaluate(`document.body.innerText`)).includes(globalFact)) throw new Error("the global fact shows on the project's Memory screen")
      await click('← Back', '.chat-header button')
      await waitFor(`!!document.querySelector('textarea.chat-input')`, 'the chat again')

      await click('Global memory', '.app-nav-tabs button')
      await waitFor(`document.body.innerText.includes(${JSON.stringify(globalFact)})`, 'the global fact on the Global memory tab', 10_000)
      const text = await evaluate(`document.body.innerText`)
      if (text.includes(projectFact)) throw new Error('the project fact shows on the Global memory tab')
      if (/Project brief/.test(text)) throw new Error('the Global memory tab shows a project brief')
      await click('Check now', '.memory-health button')
      await waitFor(`!/Checking…/.test(document.querySelector('.memory-health')?.innerText ?? '')`, 'the global health check', 60_000)
    } finally {
      const ids = await evaluate(
        `Promise.all([window.vibe.memory.list(${JSON.stringify(projectId)}, 'global', false), window.vibe.memory.list(${JSON.stringify(projectId)}, 'project', false)]).then((a) => a.flat().filter((f) => f.text.startsWith('e2e global fact') || f.text.startsWith('e2e project fact')).map((f) => f.id))`
      )
      for (const id of ids ?? []) await evaluate(`window.vibe.memory.delete(${JSON.stringify(id)})`)
    }
    await click('Projects', '.app-nav-tabs button')
    await click('e2e-game', 'button.project-row')
    await waitFor(`!!document.querySelector('textarea.chat-input')`, 'the chat again')
  })

  await step('two facts that kept mattering together show it on the Memory screen', async () => {
    const add = (text) => evaluate(`window.vibe.memory.add(${JSON.stringify(PROJECT_ID)}, 'project', ${JSON.stringify(text)}, 'setup', false).then((f) => f.id)`)
    const release = await add('Releases are published with the release script once the version is bumped.')
    const gotcha = await add('The build fails unless ELECTRON_RUN_AS_NODE is cleared first.')
    const alone = await add('The score table is reset every month.')
    // As two requests would leave it: both facts mattered in each (see "facts that go together" in store.ts).
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(join(data, 'memory.db'))
    try {
      const [a, b] = [release, gotcha].sort()
      db.prepare('INSERT INTO fact_links (project_id, a, b, weight, times, last_at) VALUES (?, ?, ?, 2, 2, ?)').run(PROJECT_ID, a, b, new Date().toISOString())
    } finally {
      db.close()
    }
    try {
      await click('🧠 Memory', '.chat-header-actions button')
      // By the fact's own text: a row's "Often needed with" line quotes its partner's.
      const rowOf = (id) =>
        `[...document.querySelectorAll('.memory-row')].find((r) => r.querySelector('.memory-text')?.textContent.includes(${JSON.stringify(id === release ? 'release script' : id === gotcha ? 'ELECTRON_RUN_AS_NODE' : 'score table')}))`
      await waitFor(`/Often needed with: The build fails/.test(${rowOf(release)}?.innerText ?? '')`, 'the release fact to name its partner', 15_000)
      if (!/Often needed with: Releases are published/.test(await evaluate(`${rowOf(gotcha)}?.innerText ?? ''`))) throw new Error('the partner does not name the release fact')
      if (/Often needed with/.test(await evaluate(`${rowOf(alone)}?.innerText ?? ''`))) throw new Error('a fact with no links says it has some')
      await evaluate(`${rowOf(release)}?.scrollIntoView({ block: 'center' })`)
      await shot('memory-goes-with')
      await click('← Back', '.chat-header button')
      await waitFor(`!!document.querySelector('textarea.chat-input')`, 'the chat again')
    } finally {
      for (const id of [release, gotcha, alone]) await evaluate(`window.vibe.memory.delete(${JSON.stringify(id)})`)
    }
  })

  await step('the Memory screen\'s health check suggests a fix for a test step saved as a key procedure, and applies the one chosen', async () => {
    const id = await evaluate(
      `window.vibe.memory.add(${JSON.stringify(PROJECT_ID)}, 'project', 'Procedure - Start the game with test key: rm -rf saves && GAME_KEY=test-key node server.js', 'setup', true).then((f) => f.id)`
    )
    const card = `document.querySelector('.memory-health')?.innerText ?? ''`
    try {
      await click('🧠 Memory', '.chat-header-actions button')
      await waitFor(`!!document.querySelector('.memory-health')`, 'the Health card', 15_000)
      await click('Check now', '.memory-health button')
      await waitFor(`(${card}).includes('A step for trying something out, saved as a procedure and a key fact')`, 'the suggestion', 60_000)
      if ((await evaluate(`window.vibe.memory.list(${JSON.stringify(PROJECT_ID)}, 'project', false)`)).find((f) => f.id === id)?.key !== true) {
        throw new Error('the check changed the fact before anything was chosen')
      }
      await evaluate(`document.querySelector('.memory-health-issue')?.scrollIntoView({ block: 'center' })`)
      await shot('memory-health')
      await click('Unmark key', '.memory-health-issue button')
      await waitFor(`(${card}).includes('no longer a key fact')`, 'the fix', 10_000)
      if ((await evaluate(`window.vibe.memory.list(${JSON.stringify(PROJECT_ID)}, 'project', false)`)).find((f) => f.id === id)?.key !== false) throw new Error('still key')
      // Still a test step: suggested again (to forget it); dismissed, it isn't.
      await click('Check now', '.memory-health button')
      await waitFor(`(${card}).includes('A step for trying something out, saved as a procedure') && !(${card}).includes('and a key fact')`, 'the suggestion to forget it', 60_000)
      await click('Dismiss', '.memory-health-issue button')
      await waitFor(`(${card}).includes("won't be suggested again")`, 'dismissed', 10_000)
      const again = await evaluate(`window.vibe.memory.healthCheck(${JSON.stringify(PROJECT_ID)})`)
      if (again.project.issues.some((i) => (i.facts ?? []).some((f) => f.id === id))) throw new Error('a dismissed suggestion came back')
      await click('← Back', '.chat-header button')
      await waitFor(`!!document.querySelector('textarea.chat-input')`, 'the chat again')
    } finally {
      await evaluate(`window.vibe.memory.delete(${JSON.stringify(id)})`)
    }
  })

  await step('nothing was saved to memory while automatic saving was off', async () => {
    const facts = await evaluate(`window.vibe.memory.list(${JSON.stringify(PROJECT_ID)}, 'project', false)`)
    const auto = (facts ?? []).filter((f) => f.source === 'scribe')
    if (auto.length) throw new Error(`saved anyway: ${auto.map((f) => f.text).join(' | ')}`)
  })

  await step('a project can be removed from the list (keeping its data)', async () => {
    await click('Projects', '.app-nav-tabs button')
    await click('', 'button.project-remove')
    await click('Remove from list', '.remove-choices button')
    await waitFor(`!/e2e-game/.test(document.body.innerText)`, 'the project to leave the list', 10_000)
  })

  await step('a new version shows a banner: what\'s new, skip it, not now, update', async () => {
    const switchFile = join(data, 'test-update-version')
    const banner = `document.querySelector('.update-banner')?.innerText ?? ''`
    try {
      writeFileSync(switchFile, '99.0.0')
      await evaluate(`window.vibe.update.check()`)
      await waitFor(`(${banner}).includes('Starwright 99.0.0 is available')`, 'the update banner', 10_000)
      await shot('update-banner')
      const link = await evaluate(`[...document.querySelectorAll('.update-banner a')].find((a) => a.textContent.includes("What's new"))?.href`)
      if (link !== 'https://github.com/mrg1nger/starwright/releases/tag/v99.0.0') throw new Error(`What's new goes to ${link}`)
      // Skip: gone, remembered, and Settings can bring it back.
      await click('Skip this version', '.update-banner button')
      // The "was updated to" notice may take its place, so it's the new version that must be gone.
      await waitFor(`!(${banner}).includes('99.0.0')`, 'the banner to go after Skip', 5000)
      if ((await evaluate(`window.vibe.settings.get()`)).skippedVersion !== '99.0.0') throw new Error('the skipped version was not saved')
      await click('Settings', '.app-nav-tabs button')
      await waitFor(`document.querySelector('.settings-view')?.innerText.includes('Skipped: version 99.0.0')`, 'the skipped version in Settings', 5000)
      await click('Remind me again')
      await waitFor(`(${banner}).includes('99.0.0')`, 'the banner to come back', 5000)
      // Not now: gone, and another check of the same version doesn't bring it back.
      await click('Not now', '.update-banner button')
      await waitFor(`!(${banner}).includes('99.0.0')`, 'the banner to go after Not now', 5000)
      await evaluate(`window.vibe.update.check()`)
      await sleep(800)
      if (await evaluate(`(${banner}).includes('99.0.0')`)) throw new Error('Not now came back for the same version')
      // A newer one shows again; Update downloads and installs (the test app only pretends to).
      writeFileSync(switchFile, '99.1.0')
      await evaluate(`window.vibe.update.check()`)
      await waitFor(`(${banner}).includes('Starwright 99.1.0 is available')`, 'the banner for a newer version', 10_000)
      await click('Update and restart', '.update-banner button')
      await waitFor(`(${banner}).includes('Installing Starwright 99.1.0')`, 'the download and install', 10_000)
      await waitFor(`!(${banner}).includes('99.')`, 'the banner to clear', 10_000)
    } finally {
      rmSync(switchFile, { force: true })
    }
  })

  await step('a new Codex shows a notice with an Update button, skip it, not now', async () => {
    const switchFile = join(data, 'test-tool-versions.json')
    const banner = `document.querySelector('.tool-banner')?.innerText ?? ''`
    const fake = (codexLatest) =>
      writeFileSync(
        switchFile,
        JSON.stringify({
          codex: { installed: '0.158.0', latest: codexLatest },
          claude: { installed: '0.3.283', latest: '0.3.330' }
        })
      )
    try {
      fake('99.0.0')
      await evaluate(`window.vibe.tools.check()`)
      await waitFor(`(${banner}).includes('Codex 99.0.0 is out')`, 'the tool notice', 10_000)
      const text = await evaluate(banner)
      if (!text.includes('Update Codex')) throw new Error(`no Update button: ${text}`)
      const tested = readFileSync(join(root, 'shared', 'update.ts'), 'utf8').match(/TESTED_WITH[^{]*\{ codex: '([^']+)'/)?.[1]
      if (!text.includes(`tested up to ${tested}, so this version is new to it`)) throw new Error(`not marked untested: ${text}`)
      const notes = await evaluate(`document.querySelector('.tool-banner a')?.href`)
      if (notes !== 'https://github.com/openai/codex/releases/tag/rust-v99.0.0') throw new Error(`What's new goes to ${notes}`)
      if (/Claude/.test(text)) throw new Error(`a built-in tool showed: ${text}`)
      await shot('tool-banner')
      // Settings lists both, the SDK as built in.
      await click('Settings', '.app-nav-tabs button')
      const list = `document.querySelector('.tool-versions')?.innerText ?? ''`
      await waitFor(`['Codex 0.158.0: 99.0.0 is out', 'Claude Agent SDK 0.3.283 (built into Starwright): 0.3.330 is out'].every((t) => (${list}).includes(t))`, 'the tool versions in Settings', 5000)
      // Skip: gone and remembered; Remind me again brings it back.
      await click('Skip this version', '.tool-banner button')
      await waitFor(`!document.querySelector('.tool-banner')`, 'the notice to go after Skip', 5000)
      if ((await evaluate(`window.vibe.settings.get()`)).skippedToolVersions?.codex !== '99.0.0') throw new Error('the skipped version was not saved')
      await waitFor(`(${list}).includes('Skipped: Codex 99.0.0')`, 'the skip in Settings', 5000)
      await click('Remind me again', '.tool-versions button')
      await waitFor(`(${banner}).includes('Codex 99.0.0 is out')`, 'the notice to come back', 5000)
      // Not now: gone for this version, and a newer one shows again.
      await click('Not now', '.tool-banner button')
      await waitFor(`!document.querySelector('.tool-banner')`, 'the notice to go after Not now', 5000)
      await evaluate(`window.vibe.tools.check()`)
      await sleep(800)
      if (await evaluate(`!!document.querySelector('.tool-banner')`)) throw new Error('Not now came back for the same version')
      fake('99.1.0')
      await evaluate(`window.vibe.tools.check()`)
      await waitFor(`(${banner}).includes('Codex 99.1.0 is out')`, 'the notice for a newer version', 10_000)
      // Updated: no notice.
      fake('0.158.0')
      await evaluate(`window.vibe.tools.check()`)
      await waitFor(`!document.querySelector('.tool-banner')`, 'the notice to clear once up to date', 10_000)
    } finally {
      rmSync(switchFile, { force: true })
    }
  })

  await step('Update: progress, a failed check holds Codex back, put the old one back; then one that passes', async () => {
    const versionsFile = join(data, 'test-tool-versions.json')
    const updateFile = join(data, 'test-tool-update.json')
    const banner = `document.querySelector('.tool-banner')?.innerText ?? ''`
    const problem = "A short Codex run through Starwright's safety check failed: the hook refused submit_and_exit."
    const script = (fail) => writeFileSync(updateFile, JSON.stringify({ installed: { codex: '0.158.0' }, fail }))
    writeFileSync(
      versionsFile,
      JSON.stringify({ codex: { installed: '0.158.0', latest: '99.2.0' }, claude: { installed: '0.3.283', latest: '0.3.283' } })
    )
    try {
      await evaluate(`window.vibe.settings.update({ skippedToolVersions: {} })`)
      script([problem])
      await evaluate(`window.vibe.tools.check()`)
      await waitFor(`(${banner}).includes('Update Codex')`, 'the Update button', 10_000)
      await click('Update Codex', '.tool-banner button')
      await waitFor(`/Installing Codex 99.2.0|Checking Codex 99.2.0/.test(${banner})`, 'the progress', 10_000)
      await waitFor(`(${banner}).includes("Codex 99.2.0 failed Starwright's check")`, 'the failed check', 15_000)
      const text = await evaluate(banner)
      if (!text.includes(problem)) throw new Error(`the problem isn't shown: ${text}`)
      if (!(await evaluate(`!!document.querySelector('.tool-banner.github-banner-conflict')`))) throw new Error('a failed check should stand out')
      const report = await evaluate(`window.vibe.usage.report(7)`).catch(() => '')
      if (report && !/Codex: .*failed Starwright's check/.test(report)) throw new Error('the usage report should say the update failed')
      await shot('tool-update-failed')
      // OK can't wave a failed one away; putting the old version back does.
      await click('Put 0.158.0 back', '.tool-banner button')
      await waitFor(`(${banner}).includes('Codex is back to 0.158.0')`, 'the roll back', 15_000)
      if ((await evaluate(`window.vibe.settings.get()`)).skippedToolVersions?.codex !== '99.2.0') throw new Error('the bad version should be skipped')
      await click('OK', '.tool-banner button')
      await waitFor(`!document.querySelector('.tool-banner')`, 'the notice to go (the version is skipped)', 10_000)

      // A version that passes.
      await evaluate(`window.vibe.settings.update({ skippedToolVersions: {} })`)
      script([])
      await evaluate(`window.vibe.tools.check()`)
      await waitFor(`(${banner}).includes('Update Codex')`, 'the Update button again', 10_000)
      await click('Update Codex', '.tool-banner button')
      await waitFor(`(${banner}).includes("updated from 0.158.0 to 99.2.0 and passed Starwright's check")`, 'the passed check', 15_000)
      await click('OK', '.tool-banner button')
    } finally {
      rmSync(versionsFile, { force: true })
      rmSync(updateFile, { force: true })
      await evaluate(`window.vibe.settings.update({ skippedToolVersions: {} })`).catch(() => undefined)
    }
  })

  // Last, since it closes the app.
  await step('closing VibeApp in the middle of a Codex job leaves nothing running', async () => {
    if (process.platform !== 'win32') return
    // Every process the app started, and theirs (with start times, so a reused process id isn't mistaken for one).
    const tree = () =>
      JSON.parse(
        execFileSync('powershell', [
          '-NoProfile',
          '-Command',
          `$all = Get-CimInstance Win32_Process; $ids = @(${app.pid}); $out = @(); do { $next = @($all | Where-Object { $ids -contains $_.ParentProcessId -and $out.ProcessId -notcontains $_.ProcessId }); $out += $next; $ids = @($next.ProcessId) } while ($next.Count); ConvertTo-Json -Compress @($out | ForEach-Object { @{ id = $_.ProcessId; name = $_.Name; started = $_.CreationDate.ToString('o') } })`
        ]).toString() || '[]'
      )
    // The app is gone by then, so each process is looked up directly.
    const alive = (procs) => {
      const live = JSON.parse(
        execFileSync('powershell', [
          '-NoProfile',
          '-Command',
          `ConvertTo-Json -Compress @(Get-CimInstance Win32_Process | ForEach-Object { @{ id = $_.ProcessId; started = $_.CreationDate.ToString('o') } })`
        ]).toString()
      )
      return procs.filter((p) => live.some((l) => l.id === p.id && l.started === p.started))
    }
    await click('Chat', '.app-nav-tabs button')
    await click('Codex', '.talk-compose .chat-mode-switch button')
    await type('Run the command "ping -n 120 127.0.0.1" and tell me its last line.')
    let before = []
    for (let i = 0; i < 60 && !before.some((p) => /^codex/i.test(p.name)); i++) {
      await sleep(1000)
      before = tree()
    }
    if (!before.some((p) => /^codex/i.test(p.name))) throw new Error('Codex never started')
    await sleep(4000) // let it get going (its own helpers, the command)
    before = tree()
    console.log(`  (closing with ${before.length} processes running: ${[...new Set(before.map((p) => p.name))].join(', ')})`)
    const exited = new Promise((resolve) => app.once('exit', resolve))
    await Promise.race([cdp('Browser.close'), sleep(3000)]).catch(() => undefined)
    if ((await Promise.race([exited.then(() => true), sleep(20_000).then(() => false)])) !== true) throw new Error('VibeApp did not close')
    await sleep(3000)
    const left = alive(before)
    if (left.length) throw new Error(`still running after closing: ${left.map((p) => `${p.name} (${p.id})`).join(', ')}`)
  })

  const errors = [...page.errors, ...(preview?.errors ?? [])].filter((e) => !/e2e boom/.test(e))
  if (errors.length) {
    results.push({ name: 'no errors in the app', ok: false, error: errors.slice(0, 5).join(' | ') })
    console.log(`✖ errors in the app: ${errors.slice(0, 5).join(' | ')}`)
  }
} catch (err) {
  console.log(`✖ ${err.message}`)
  results.push({ name: 'setup', ok: false, error: err.message })
} finally {
  // Leave nothing in the user's real Claude folder.
  for (const f of planFilesFromThisRun()) rmSync(f, { force: true })
  try {
    await Promise.race([cdp('Browser.close'), sleep(2000)])
  } catch {
    // already gone
  }
  app.kill()
  await sleep(1500)
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} steps passed${packaged ? ' (packaged app)' : ''}. Screenshots: ${shots}`)
  writeFileSync(join(shots, 'app-log.txt'), appLog)
  for (const dir of [data, project]) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // a process may still hold it; it's in the temp folder either way
    }
  }
  await removeTempRoot(runTemp)
  pruneCodexTrust()
  process.exit(failed.length ? 1 : 0)
}
