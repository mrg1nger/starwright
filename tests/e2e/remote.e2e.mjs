// End-to-end test of Remote access: the real app with Remote access on, used
// through its HTTP API, from a real browser (headless Edge or Chrome), and
// through VibeApp's MCP server, then switched to local-network mode (HTTPS).
//
//   npm run e2e:remote              (builds first)
//   npm run e2e:remote -- --no-build
//   npm run e2e:remote -- --packaged   (the installed-style build in release/win-unpacked)
//
// Your own projects, memory and settings are never touched. Screenshots go
// to test-results/e2e-remote/.

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpsRequest } from 'node:https'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pruneCodexTrust, removeTempRoot, useTempRoot } from '../../scripts/test-cleanup.mjs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
// Everything this run makes in the temp folder lands in one folder, removed at the end.
const runTemp = useTempRoot('e2e-remote')
const shots = join(root, 'test-results', 'e2e-remote')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const PORT = 7800 + Math.floor(Math.random() * 600)
const APP_DEBUG = PORT + 700
const BROWSER_DEBUG = PORT + 701

const packaged = process.argv.includes('--packaged')
const exe = join(root, 'release', 'win-unpacked', 'Starwright.exe')
if (!packaged && !process.argv.includes('--no-build')) {
  console.log('Building the app...')
  const built = spawnSync('npx', ['electron-vite', 'build'], { cwd: root, stdio: 'inherit', shell: true })
  if (built.status !== 0) process.exit(built.status ?? 1)
}
rmSync(shots, { recursive: true, force: true })
mkdirSync(shots, { recursive: true })

// ---- a test project and a fresh data folder ------------------------------------------

const project = mkdtempSync(join(tmpdir(), 'vibeapp-remote-project-'))
writeFileSync(join(project, 'shop.js'), '// Shop prices: potion costs 25 gold, sword costs 140 gold.\nmodule.exports = { potion: 25, sword: 140 }\n')
writeFileSync(join(project, 'index.html'), '<!doctype html><html><head><title>Remote Shop</title></head><body><h1 id="title">Remote Shop</h1></body></html>\n')
for (const args of [['init'], ['add', '-A'], ['-c', 'user.email=e2e@example.com', '-c', 'user.name=e2e', 'commit', '-m', 'start']]) {
  execFileSync('git', args, { cwd: project, stdio: 'ignore' })
}
const data = mkdtempSync(join(tmpdir(), 'vibeapp-remote-data-'))
const PROJECT_ID = 'remote-project'
writeFileSync(join(data, 'projects.json'), JSON.stringify({ projects: [{ id: PROJECT_ID, path: project, name: 'remote-game', lastOpened: new Date().toISOString() }] }))
writeFileSync(
  join(data, 'settings.json'),
  JSON.stringify({ claudeModel: 'haiku', autoMemory: false, codeMap: false, smartRouting: false, remoteAccess: 'local', remotePort: PORT })
)
const code = () => JSON.parse(readFileSync(join(data, 'remote.json'), 'utf-8')).pairingCode

const env = { ...process.env, VIBEAPP_USER_DATA: data }
delete env.ELECTRON_RUN_AS_NODE
const app = packaged
  ? spawn(exe, [`--remote-debugging-port=${APP_DEBUG}`], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
  : spawn(createRequire(import.meta.url)('electron'), ['.', `--remote-debugging-port=${APP_DEBUG}`], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
let appLog = ''
app.stdout.on('data', (d) => (appLog += d))
app.stderr.on('data', (d) => (appLog += d))

// ---- helpers ----------------------------------------------------------------------------

const base = `http://127.0.0.1:${PORT}`
async function api(path, { method = 'GET', body, token, headers = {} } = {}) {
  const r = await fetch(base + path, {
    method,
    redirect: 'manual',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  let json = null
  try {
    json = await r.json()
  } catch {
    // not JSON
  }
  return { status: r.status, json, headers: r.headers }
}

async function attach(port, match) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  const target = targets.find(match)
  if (!target) return null
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)))
  let nextId = 0
  const pending = new Map()
  ws.onmessage = (raw) => {
    const m = JSON.parse(raw.data)
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m)
      pending.delete(m.id)
    }
  }
  // Every command has a time limit, so a browser that stops answering fails the step instead of hanging the run.
  const send = (method, params = {}, timeoutMs = 30_000) =>
    new Promise((res, rej) => {
      const id = ++nextId
      const timer = setTimeout(() => {
        pending.delete(id)
        rej(new Error(`The browser did not answer ${method} within ${timeoutMs / 1000}s`))
      }, timeoutMs)
      pending.set(id, (m) => {
        clearTimeout(timer)
        res(m)
      })
      try {
        ws.send(JSON.stringify({ id, method, params }))
      } catch (err) {
        clearTimeout(timer)
        rej(err)
      }
    })
  await send('Runtime.enable')
  await send('Page.enable').catch(() => undefined)
  return {
    send,
    async evaluate(expression) {
      const m = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      if (m.result?.exceptionDetails) throw new Error(m.result.exceptionDetails.exception?.description ?? 'evaluate failed')
      return m.result?.result?.value
    },
    close: () => ws.close()
  }
}

async function waitFor(page, expression, what, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    try {
      if (await page.evaluate(expression)) return
    } catch {
      // mid-navigation
    }
    await sleep(400)
  }
  throw new Error(`Timed out waiting for: ${what}`)
}

async function until(fn, what, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    try {
      if (await fn()) return
    } catch {
      // not yet
    }
    await sleep(500)
  }
  throw new Error(`Timed out waiting for: ${what}`)
}

const results = []
async function step(name, fn, page, limitMs = 300_000) {
  const start = Date.now()
  try {
    let timer
    await Promise.race([
      fn(),
      new Promise((_, rej) => (timer = setTimeout(() => rej(new Error(`step took longer than ${limitMs / 1000}s`)), limitMs)))
    ]).finally(() => clearTimeout(timer))
    results.push({ name, ok: true })
    console.log(`✔ ${name} (${((Date.now() - start) / 1000).toFixed(1)}s)`)
  } catch (err) {
    results.push({ name, ok: false, error: err.message })
    console.log(`✖ ${name}: ${err.message}`)
  }
  if (page) {
    const m = await page.send('Page.captureScreenshot', { format: 'png' }).catch(() => null)
    if (m?.result?.data) writeFileSync(join(shots, `${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`), Buffer.from(m.result.data, 'base64'))
  }
}

// ---- the steps ----------------------------------------------------------------------------

let desktop
let browser
let browserProc
let token
let mcp

try {
  await until(async () => (await fetch(`${base}/login`)).status === 200, 'the Remote access server', 60_000)
  for (let i = 0; i < 60 && !desktop; i++) {
    desktop = await attach(APP_DEBUG, (t) => t.type === 'page' && /index\.html/.test(t.url)).catch(() => null)
    if (!desktop) await sleep(500)
  }

  await step('nothing works without pairing', async () => {
    if ((await api('/api/status')).status !== 401) throw new Error('status answered without a token')
    if ((await api('/api/invoke', { method: 'POST', body: { channel: 'vibe:project:list', args: [] } })).status !== 401) throw new Error('invoke worked without a token')
    const page = await fetch(`${base}/`, { redirect: 'manual' })
    if (page.status !== 302 || page.headers.get('location') !== '/login') throw new Error(`the app page answered ${page.status}`)
    if ((await api('/api/pair', { method: 'POST', body: { code: '123', name: 'x' } })).status !== 401) throw new Error('a wrong code was accepted')
  })

  await step('pairing gives a token that works, and the code changes', async () => {
    const first = code()
    const r = await api('/api/pair', { method: 'POST', body: { code: first, name: 'API test' } })
    if (r.status !== 200 || !r.json?.token) throw new Error(`pairing failed: ${JSON.stringify(r.json)}`)
    token = r.json.token
    if (!/HttpOnly/.test(r.headers.get('set-cookie') ?? '')) throw new Error('the session cookie is not HttpOnly')
    if (code() === first) throw new Error('the pairing code was not replaced')
    const list = await api('/api/invoke', { method: 'POST', token, body: { channel: 'vibe:project:list', args: [] } })
    if (!list.json?.result?.some((p) => p.name === 'remote-game')) throw new Error(`projects: ${JSON.stringify(list.json)}`)
  })

  await step('a remote caller cannot change Remote access or use another site\'s cookies', async () => {
    const revoke = await api('/api/invoke', { method: 'POST', token, body: { channel: 'vibe:remote:revokeAll', args: [] } })
    if (revoke.status !== 403) throw new Error(`revokeAll answered ${revoke.status}`)
    const settings = await api('/api/invoke', { method: 'POST', token, body: { channel: 'vibe:settings:update', args: [{ remoteAccess: 'off', autoAsk: false }] } })
    if (settings.json?.result?.remoteAccess !== 'local' || settings.json?.result?.autoAsk !== false) throw new Error(`settings: ${JSON.stringify(settings.json?.result)}`)
    const csrf = await fetch(`${base}/api/invoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `vibeapp_session=${token}`, Origin: 'http://evil.example' },
      body: JSON.stringify({ channel: 'vibe:project:list', args: [] })
    })
    if (csrf.status !== 403) throw new Error(`a cross-site request answered ${csrf.status}`)
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?token=${token}`, { headers: { Origin: 'http://evil.example' } })
    const opened = await new Promise((r) => {
      ws.onopen = () => r(true)
      ws.onerror = () => r(false)
      ws.onclose = () => r(false)
    })
    if (opened) throw new Error('a WebSocket from another site was accepted')
  })

  await step('read-only mode blocks actions but allows reading', async () => {
    await desktop.evaluate(`window.vibe.settings.update({ remoteReadOnly: true })`)
    const send = await api('/api/invoke', { method: 'POST', token, body: { channel: 'vibe:chat:ask', args: [PROJECT_ID, project, 'hi'] } })
    if (send.status !== 403) throw new Error(`a read-only ask answered ${send.status}`)
    const read = await api('/api/invoke', { method: 'POST', token, body: { channel: 'vibe:chat:loadTranscript', args: [PROJECT_ID] } })
    if (read.status !== 200) throw new Error(`reading answered ${read.status}`)
    await desktop.evaluate(`window.vibe.settings.update({ remoteReadOnly: false })`)
  })

  await step('a paired device downloads a project file; secrets, paths outside and read-only are refused', async () => {
    mkdirSync(join(project, 'reports'), { recursive: true })
    const body = 'Sales report: 12 potions, 3 swords.\n'
    writeFileSync(join(project, 'reports', 'sales 2026.txt'), body)
    writeFileSync(join(project, '.env'), 'API_KEY=not-for-download\n')
    const url = (path) => `/api/download?project=${PROJECT_ID}&path=${encodeURIComponent(path)}`
    const get = (path, method = 'GET', withToken = true) => fetch(base + url(path), { method, headers: withToken ? { Authorization: `Bearer ${token}` } : {} })

    const file = await get('reports/sales 2026.txt')
    if (file.status !== 200) throw new Error(`the download answered ${file.status}`)
    if ((await file.text()) !== body) throw new Error('the downloaded file differs')
    const disposition = file.headers.get('content-disposition') ?? ''
    if (!/^attachment;/.test(disposition) || !/filename\*=UTF-8''sales%202026\.txt/.test(disposition)) throw new Error(`Content-Disposition: ${disposition}`)
    const head = await get('reports/sales 2026.txt', 'HEAD')
    if (head.status !== 200 || head.headers.get('content-length') !== String(Buffer.byteLength(body))) throw new Error(`HEAD answered ${head.status}, length ${head.headers.get('content-length')}`)

    const secret = await get('.env', 'HEAD')
    const reason = decodeURIComponent(secret.headers.get('x-starwright-error') ?? '')
    if (secret.status !== 403 || !/passwords or keys/.test(reason)) throw new Error(`.env answered ${secret.status}: ${reason}`)
    if ((await get('.env')).status !== 403) throw new Error('.env was downloaded')
    for (const outside of ['../outside.txt', join(project, 'shop.js'), '.git/config']) {
      if ((await get(outside)).status !== 403) throw new Error(`${outside} was not refused`)
    }
    if ((await get('reports/sales 2026.txt', 'GET', false)).status !== 401) throw new Error('downloaded without pairing')

    // A folder, and the whole project, as a .zip (without the .env).
    const zipUrl = (folder) => `/api/download-zip?project=${PROJECT_ID}&folder=${encodeURIComponent(folder)}`
    const folderZip = await fetch(base + zipUrl('reports'), { headers: { Authorization: `Bearer ${token}` } })
    const zipBytes = Buffer.from(await folderZip.arrayBuffer())
    if (folderZip.status !== 200 || zipBytes.readUInt32LE(0) !== 0x04034b50) throw new Error(`the folder zip answered ${folderZip.status}`)
    if (!/filename="reports\.zip"/.test(folderZip.headers.get('content-disposition') ?? '')) throw new Error(`zip name: ${folderZip.headers.get('content-disposition')}`)
    if (!zipBytes.includes(Buffer.from('sales 2026.txt'))) throw new Error('the zip lacks the file')
    const whole = await fetch(base + zipUrl(''), { method: 'HEAD', headers: { Authorization: `Bearer ${token}` } })
    if (whole.status !== 200 || whole.headers.get('x-starwright-left-out') !== '1') throw new Error(`whole project: ${whole.status}, left out ${whole.headers.get('x-starwright-left-out')}`)
    const wholeBytes = Buffer.from(await (await fetch(base + zipUrl(''), { headers: { Authorization: `Bearer ${token}` } })).arrayBuffer())
    if (wholeBytes.includes(Buffer.from('not-for-download')) || wholeBytes.includes(Buffer.from('.env'))) throw new Error('the .env went into the zip')
    if ((await fetch(base + zipUrl('../'), { headers: { Authorization: `Bearer ${token}` } })).status !== 403) throw new Error('a folder outside was zipped')

    // The hang log is there to read, and empty on a healthy start.
    const hangs = await api('/api/invoke', { method: 'POST', token, body: { channel: 'vibe:diagnostics:hangs', args: [] } })
    if (hangs.status !== 200 || !Array.isArray(hangs.json?.result)) throw new Error(`hang log: ${hangs.status} ${JSON.stringify(hangs.json)}`)

    await desktop.evaluate(`window.vibe.settings.update({ remoteReadOnly: true })`)
    try {
      if ((await fetch(base + zipUrl(''), { method: 'HEAD', headers: { Authorization: `Bearer ${token}` } })).status !== 403) throw new Error('a read-only device got a zip')
      const readOnly = await get('reports/sales 2026.txt', 'HEAD')
      const why = decodeURIComponent(readOnly.headers.get('x-starwright-error') ?? '')
      if (readOnly.status !== 403 || !/read-only[\s\S]*full access/.test(why)) throw new Error(`read-only answered ${readOnly.status}: ${why}`)
    } finally {
      await desktop.evaluate(`window.vibe.settings.update({ remoteReadOnly: false })`)
    }
  })

  // ---- a real browser ----

  const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find((p) => existsSync(p))
  const profile = mkdtempSync(join(tmpdir(), 'vibeapp-remote-browser-'))
  browserProc = spawn(edge, ['--headless=new', `--remote-debugging-port=${BROWSER_DEBUG}`, `--user-data-dir=${profile}`, '--window-size=1400,900', '--no-first-run', 'about:blank'], { stdio: 'ignore' })
  for (let i = 0; i < 60 && !browser; i++) {
    browser = await attach(BROWSER_DEBUG, (t) => t.type === 'page').catch(() => null)
    if (!browser) await sleep(500)
  }

  /** Starts a headless browser with a profile folder (kept between restarts, like a real one). */
  async function openBrowser(dir, port) {
    const proc = spawn(edge, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, '--window-size=1400,900', '--no-first-run', 'about:blank'], { stdio: 'ignore' })
    let page = null
    for (let i = 0; i < 60 && !page; i++) {
      page = await attach(port, (t) => t.type === 'page').catch(() => null)
      if (!page) await sleep(500)
    }
    return { proc, page }
  }
  /** Closes the browser the way a person would, letting it save its cookies, and waits for it to exit. */
  async function closeBrowser(b) {
    const exited = new Promise((r) => b.proc.once('exit', r))
    await Promise.race([b.page?.send('Browser.close').catch(() => undefined), sleep(3000)])
    await Promise.race([exited, sleep(20_000)])
    b.proc.kill()
    await sleep(1000)
  }
  async function pairIn(page, remember, name) {
    await page.send('Page.navigate', { url: `http://localhost:${PORT}/` })
    await waitFor(page, `location.pathname === '/login' && !!document.getElementById('code')`, 'the pairing page')
    await page.evaluate(`document.getElementById('code').value = ${JSON.stringify(code())}; document.getElementById('name').value = ${JSON.stringify(name)}; document.getElementById('remember').checked = ${remember}; document.getElementById('f').requestSubmit(); 1`)
    await waitFor(page, `window.vibe?.host === 'browser'`, 'the app in the browser', 30_000)
  }

  await step('a browser is sent to the pairing page, pairs, and gets the app', async () => {
    await pairIn(browser, true, 'Main browser')
    await waitFor(browser, `[...document.querySelectorAll('.app-nav-tabs button')].some((b) => b.textContent === 'Projects' && !b.disabled)`, 'the app to be ready', 60_000)
    await browser.send('Network.enable')
    const { result } = await browser.send('Network.getCookies', { urls: [`http://localhost:${PORT}/`] })
    const cookie = result?.cookies?.find((c) => c.name === 'vibeapp_session')
    if (!cookie || cookie.session || cookie.expires * 1000 < Date.now() + 300 * 86_400_000) {
      throw new Error(`a remembered device should get a long-lasting cookie: ${JSON.stringify(cookie)}`)
    }
  }, browser)

  await step('a remembered browser is still paired after it is closed and opened again', async () => {
    await closeBrowser({ proc: browserProc, page: browser })
    ;({ proc: browserProc, page: browser } = await openBrowser(profile, BROWSER_DEBUG))
    await browser.send('Page.navigate', { url: `http://localhost:${PORT}/` })
    await waitFor(browser, `window.vibe?.host === 'browser' || location.pathname === '/login'`, 'the page to load', 30_000)
    if (await browser.evaluate(`location.pathname === '/login'`)) throw new Error('it asked for a pairing code again')
    await waitFor(browser, `[...document.querySelectorAll('.app-nav-tabs button')].some((b) => b.textContent === 'Projects' && !b.disabled)`, 'the app to be ready', 60_000)
  }, browser)

  await step('a browser that was not remembered asks again after a restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vibeapp-remote-borrowed-'))
    let other = await openBrowser(dir, BROWSER_DEBUG + 1)
    await pairIn(other.page, false, 'Borrowed browser')
    const status = await desktop.evaluate(`window.vibe.remote.status()`)
    if (status.devices.find((d) => d.name === 'Borrowed browser')?.remember !== false) throw new Error('not marked as "until its browser closes"')
    await closeBrowser(other)
    other = await openBrowser(dir, BROWSER_DEBUG + 1)
    await other.page.send('Page.navigate', { url: `http://localhost:${PORT}/` })
    await waitFor(other.page, `location.pathname === '/login'`, 'the pairing page', 20_000)
    await closeBrowser(other)
  })

  await step('the desktop app shows the browser as connected', async () => {
    await until(async () => (await desktop.evaluate(`window.vibe.remote.status()`)).devices.some((d) => d.online && d.name === 'Main browser'), 'the device to show as online', 15_000)
  })

  await step('changing the equalizer in the browser shows on the desktop app too, and back', async () => {
    const label = (on) => on.evaluate(`document.querySelector('.eq-label')?.textContent ?? ''`)
    const before = await desktop.evaluate(`window.vibe.settings.get()`)
    try {
      // Start from Auto, so the preset is a change whatever this computer's settings are.
      await desktop.evaluate(`window.vibe.settings.update({ workMode: 'auto' })`)
      await until(async () => (await label(browser)) === 'Auto', 'the browser to show Auto', 5000)
      await browser.evaluate(`document.querySelector('.eq-toggle').click()`)
      await waitFor(browser, `!!document.querySelector('.eq-panel')`, "the browser's equalizer panel")
      await browser.evaluate(`[...document.querySelectorAll('.eq-presets button')].find((b) => b.textContent.includes('Save Claude')).click()`)
      await until(async () => (await label(browser)) === 'Save Claude', "the browser's equalizer to change", 5000)
      await until(async () => (await label(desktop)) === 'Save Claude', 'the desktop app to show the same', 5000)
      const saved = await desktop.evaluate(`window.vibe.settings.get()`)
      if (saved.workMode !== 'manual' || saved.workFaders?.claude !== 1) throw new Error(`saved: ${saved.workMode} ${JSON.stringify(saved.workFaders)}`)
      await browser.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
      // And the other way: the desktop puts it back on Auto, and the browser follows.
      await desktop.evaluate(`window.vibe.settings.update({ workMode: 'auto' })`)
      await until(async () => (await label(browser)) === 'Auto', 'the browser to follow', 5000)
    } finally {
      await desktop
        .evaluate(`window.vibe.settings.update(${JSON.stringify({ workMode: before.workMode ?? 'auto', workFaders: before.workFaders ?? { claude: 3, codex: 3, cline: 3, local: 3 } })})`)
        .catch(() => undefined)
    }
  })

  await step('the browser opens the project and shows its live preview', async () => {
    await browser.evaluate(`[...document.querySelectorAll('.app-nav-tabs button')].find((b) => b.textContent === 'Projects').click()`)
    await waitFor(browser, `!!document.querySelector('button.project-row')`, 'the project list')
    await browser.evaluate(`document.querySelector('button.project-row').click()`)
    await waitFor(browser, `!!document.querySelector('textarea.chat-input')`, 'the chat')
    await waitFor(browser, `!!document.querySelector('iframe.preview-frame')`, 'the preview frame', 60_000)
    const frame = await until(async () => {
      const targets = await (await fetch(`http://127.0.0.1:${BROWSER_DEBUG}/json`)).json()
      return targets.some((t) => t.type === 'iframe' && /^http:\/\/localhost:\d+\/$/.test(t.url)) || (await browser.evaluate(`!!document.querySelector('iframe.preview-frame')?.src`))
    }, 'the relayed preview', 20_000)
    void frame
  }, browser)

  await step('in the browser, the Files pane has a ⬇ on each file and folder and one for the whole project, and a file downloads from its row', async () => {
    const downloads = mkdtempSync(join(tmpdir(), 'vibeapp-remote-downloads-'))
    await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true }).catch(() =>
      browser.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads })
    )
    await browser.evaluate(`[...document.querySelectorAll('.chat-header button')].find((b) => b.textContent.trim().endsWith('Files'))?.click()`)
    await waitFor(browser, `[...document.querySelectorAll('.files-tree .file-line')].some((l) => l.textContent.includes('shop.js') && l.querySelector('.file-download'))`, 'a ⬇ on the file rows', 15_000)
    await waitFor(browser, `[...document.querySelectorAll('.files-tree .file-line')].some((l) => l.querySelector('.file-folder') && l.textContent.includes('reports') && l.querySelector('.file-download'))`, 'a ⬇ on the folder rows', 5000)
    if (!(await browser.evaluate(`[...document.querySelectorAll('.files-bar button')].some((b) => b.textContent.includes('.zip'))`))) throw new Error('no whole-project .zip button')
    await browser.evaluate(`[...document.querySelectorAll('.files-tree .file-line')].find((l) => l.textContent.includes('shop.js')).querySelector('.file-download').click()`)
    await until(async () => existsSync(join(downloads, 'shop.js')) && readFileSync(join(downloads, 'shop.js'), 'utf8').includes('potion costs 25 gold'), 'shop.js saved by the browser', 15_000)
    await browser.evaluate(`[...document.querySelectorAll('.files-bar button')].find((b) => b.textContent.includes('.zip')).click()`)
    await waitFor(browser, `/Downloading \\d+ files as a \\.zip \\(1 left out/.test(document.querySelector('.files-download-note')?.textContent ?? '')`, 'the zip note', 15_000)
    await until(async () => readdirSync(downloads).some((f) => f.endsWith('.zip') && !f.endsWith('.crdownload')), 'the project zip saved by the browser', 20_000)
    // Back to the preview, for the steps after.
    await browser.evaluate(`[...document.querySelectorAll('.chat-header button')].find((b) => b.textContent.trim().endsWith('Preview'))?.click()`)
    await waitFor(browser, `!!document.querySelector('iframe.preview-frame')`, 'the preview again', 20_000)
  }, browser)

  await step('Point works in the relayed preview', async () => {
    await sleep(1500)
    await browser.evaluate(`[...document.querySelectorAll('.preview-toolbar button')].find((b) => b.textContent.includes('Point')).click()`)
    await sleep(800)
    const box = await browser.evaluate(`(() => { const r = document.querySelector('iframe.preview-frame').getBoundingClientRect(); return { x: r.x + 60, y: r.y + 30 } })()`)
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await browser.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 })
    }
    await waitFor(browser, `/Remote Shop/.test(document.querySelector('.picked-chip')?.innerText ?? '')`, 'the picked element', 10_000)
    await browser.evaluate(`document.querySelector('.picked-chip button').click()`)
  }, browser)

  await step('a question asked in the browser is answered (and the work happens on the computer)', async () => {
    await browser.evaluate(`[...document.querySelectorAll('.chat-mode-switch button')].find((b) => b.textContent.includes('Ask')).click()`)
    await browser.evaluate(`document.querySelector('textarea.chat-input').focus()`)
    await browser.send('Input.insertText', { text: 'What does the sword cost in shop.js? Answer with the number.' })
    await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    await waitFor(browser, `/140/.test([...document.querySelectorAll('.chat-item-assistant_text')].at(-1)?.innerText ?? '')`, 'the answer', 180_000)
    const transcript = await api('/api/invoke', { method: 'POST', token, body: { channel: 'vibe:chat:loadTranscript', args: [PROJECT_ID] } })
    if (!JSON.stringify(transcript.json).includes('What does the sword cost')) throw new Error('the question is not in the saved chat')
  }, browser)

  await step('the browser can browse folders to open a project', async () => {
    await browser.evaluate(`[...document.querySelectorAll('.app-nav-tabs button')].find((b) => b.textContent === 'Projects').click()`)
    await waitFor(browser, `[...document.querySelectorAll('button')].some((b) => b.textContent === 'Open a folder')`, 'the projects screen')
    await browser.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Open a folder').click()`)
    await waitFor(browser, `[...document.querySelectorAll('.folder-list button')].some((b) => /Home/.test(b.textContent))`, 'the folder list')
    await browser.evaluate(`[...document.querySelectorAll('.folder-list button')].find((b) => /Home/.test(b.textContent)).click()`)
    await waitFor(browser, `document.querySelector('.folder-path')?.textContent.length > 3 && document.querySelectorAll('.folder-list button').length > 1`, 'the home folder contents')
    await browser.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
  }, browser)

  // ---- the MCP server (what Claude Code would use) ----

  await step('the MCP server lists projects and gets an answer through VibeApp', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(data, 'vibeapp-mcp.cjs')],
      env: { ...process.env, VIBEAPP_API_FILE: join(data, 'remote-api.json') }
    })
    mcp = new Client({ name: 'vibeapp-e2e', version: '1.0.0' })
    await mcp.connect(transport)
    const tools = (await mcp.listTools()).tools.map((t) => t.name)
    for (const t of ['list_projects', 'send_message', 'wait_for_reply', 'answer_prompt', 'read_chat', 'memory', 'usage', 'stop', 'compact']) {
      if (!tools.includes(t)) throw new Error(`missing tool ${t}`)
    }
    const text = (r) => r.content.map((c) => c.text).join('\n')
    const list = text(await mcp.callTool({ name: 'list_projects', arguments: {} }))
    if (!/remote-game/.test(list)) throw new Error(list)
    const reply = text(await mcp.callTool({ name: 'send_message', arguments: { project: 'remote-game', message: 'How much does the potion cost in shop.js? Number only.', mode: 'ask', timeout_seconds: 180 } }))
    if (!/25/.test(reply) || !/Finished/.test(reply)) throw new Error(reply)
    const chat = text(await mcp.callTool({ name: 'read_chat', arguments: { project: 'remote-game', last: 10 } }))
    if (!/potion/.test(chat)) throw new Error(chat)
    const usage = text(await mcp.callTool({ name: 'usage', arguments: {} }))
    if (!/claude:/.test(usage) || !/codex:/.test(usage)) throw new Error(usage)
  })

  await step('a message sent through the MCP server while a request runs waits in line, and the reply is its own', async () => {
    const text = (r) => r.content.map((c) => c.text).join('\n')
    const first = 'Run this command: node -e "setTimeout(() => {}, 20000)" (it waits 20 seconds; run it in the foreground and wait for it, not in the background). Then reply with the single word SLEPT.'
    await desktop.evaluate(`void window.vibe.chat.send(${JSON.stringify(PROJECT_ID)}, ${JSON.stringify(project)}, ${JSON.stringify(first)}, undefined, undefined, true); 1`)
    await until(() => desktop.evaluate(`window.vibe.chat.busy(${JSON.stringify(PROJECT_ID)})`), 'the first request to start', 60_000)
    const reply = text(
      await mcp.callTool({ name: 'send_message', arguments: { project: 'remote-game', message: 'How much does the sword cost in shop.js? Number only.', mode: 'ask', timeout_seconds: 300 } })
    )
    if (!/waited in line/.test(reply) || !/140/.test(reply) || !/Finished/.test(reply)) {
      const recent = await desktop.evaluate(`window.vibe.chat.loadRecent(${JSON.stringify(PROJECT_ID)}, 4)`)
      const trail = recent.entries.map((e) => (e.direction === 'user' ? `USER ${e.text?.slice(0, 40)}` : `${e.event?.type} ${(e.event?.text ?? e.event?.label ?? '').slice(0, 40)}`))
      throw new Error(`${reply}\n--- the chat's last events:\n${trail.join('\n')}`)
    }
    if (/SLEPT/.test(reply)) throw new Error(`the reply includes the request before it:\n${reply}`)
    const chat = text(await mcp.callTool({ name: 'read_chat', arguments: { project: 'remote-game', last: 20 } }))
    if (chat.indexOf('SLEPT') === -1 || chat.indexOf('SLEPT') > chat.lastIndexOf('sword cost')) throw new Error(`not in order:\n${chat}`)
  })

  await step('disconnecting the browser in the desktop app sends it back to pairing', async () => {
    const status = await desktop.evaluate(`window.vibe.remote.status()`)
    const device = status.devices.find((d) => d.name === 'Main browser')
    await desktop.evaluate(`window.vibe.remote.revoke(${JSON.stringify(device.id)})`)
    await waitFor(browser, `location.pathname === '/login'`, 'the browser to be sent to pairing', 20_000)
  }, browser)

  // ---- local-network mode: HTTPS ----

  await step('local-network mode serves HTTPS with its own certificate, and the MCP server still works', async () => {
    await desktop.evaluate(`window.vibe.settings.update({ remoteAccess: 'lan' })`)
    const api = () => JSON.parse(readFileSync(join(data, 'remote-api.json'), 'utf-8'))
    await until(() => api().url.startsWith('https://') && !!api().ca, 'the HTTPS address', 30_000)
    const status = await new Promise((done, fail) => {
      const req = httpsRequest(`https://127.0.0.1:${PORT}/login`, { ca: api().ca }, (res) => done(res.statusCode))
      req.on('error', fail)
      req.end()
    })
    if (status !== 200) throw new Error(`HTTPS answered ${status}`)
    const plain = await fetch(`http://127.0.0.1:${PORT}/login`).then((r) => r.status).catch(() => 'refused')
    if (plain === 200) throw new Error('plain HTTP still answers in local-network mode')
    const remote = await desktop.evaluate(`window.vibe.remote.status()`)
    if (!remote.urls.some((u) => u.startsWith('https://'))) throw new Error(`addresses: ${remote.urls}`)
    // A new MCP process picks up the new address and certificate.
    await mcp.close()
    mcp = new Client({ name: 'vibeapp-e2e-2', version: '1.0.0' })
    await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [join(data, 'vibeapp-mcp.cjs')], env: { ...process.env, VIBEAPP_API_FILE: join(data, 'remote-api.json') } }))
    const list = (await mcp.callTool({ name: 'list_projects', arguments: {} })).content.map((c) => c.text).join('\n')
    if (!/remote-game/.test(list)) throw new Error(list)
    // What a browser needs to offer "Install app" is public; the app itself still isn't.
    const get = (path) =>
      new Promise((done, fail) => {
        const req = httpsRequest(`https://127.0.0.1:${PORT}${path}`, { ca: api().ca }, (res) => {
          let body = ''
          res.on('data', (c) => (body += c))
          res.on('end', () => done({ status: res.statusCode, type: res.headers['content-type'], body }))
        })
        req.on('error', fail)
        req.end()
      })
    const manifest = await get('/manifest.webmanifest')
    if (manifest.status !== 200 || JSON.parse(manifest.body).display !== 'standalone') throw new Error(`manifest: ${manifest.status} ${manifest.body}`)
    for (const icon of JSON.parse(manifest.body).icons) {
      const r = await get(icon.src)
      if (r.status !== 200 || r.type !== 'image/png') throw new Error(`${icon.src}: ${r.status} ${r.type}`)
    }
    if ((await get('/sw.js')).status !== 200) throw new Error('no service worker')
    if ((await get('/')).status !== 302) throw new Error('the app page answered without pairing')
  })

  await step('with Tailscale, the trusted address loads with no warning and Chrome can install VibeApp', async () => {
    let status
    await until(async () => {
      status = await desktop.evaluate(`window.vibe.remote.status()`)
      return status.trustedUrl || status.trustedProblem
    }, 'Tailscale to give a certificate (or say why not)', 150_000).catch(() => undefined)
    if (!status?.trustedUrl) {
      console.log(`  (skipped: ${status?.trustedProblem ?? 'Tailscale is not set up on this computer'})`)
      return
    }
    if (status.urls[0] !== status.trustedUrl) throw new Error(`the trusted address should be listed first: ${status.urls}`)
    console.log(`  (trusted address: ${status.trustedUrl})`)
    const other = await openBrowser(mkdtempSync(join(tmpdir(), 'vibeapp-remote-pwa-')), BROWSER_DEBUG + 2)
    try {
      const page = other.page
      // No certificate exceptions in this browser: a warning page would stop it here.
      await page.send('Page.navigate', { url: `${status.trustedUrl}/` })
      await waitFor(page, `location.pathname === '/login' && !!document.getElementById('code')`, 'the pairing page over the trusted address')
      await page.evaluate(`document.getElementById('code').value = ${JSON.stringify(code())}; document.getElementById('name').value = 'Phone app'; document.getElementById('f').requestSubmit(); 1`)
      await waitFor(page, `window.vibe?.host === 'browser'`, 'the app over the trusted address', 30_000)
      await waitFor(page, `[...document.querySelectorAll('.app-nav-tabs button')].some((b) => b.textContent === 'Projects' && !b.disabled)`, 'the app to be ready', 60_000)
      await waitFor(page, `navigator.serviceWorker.getRegistration().then((r) => !!r?.active)`, 'the offline helper', 30_000)
      // Opening the installed app (or a link from another app) is a navigation from outside, which leaves
      // the session cookie behind: a paired device must still go straight in, not be asked for a code.
      const devicesBefore = (await desktop.evaluate(`window.vibe.remote.status()`)).devices.length
      await page.send('Page.navigate', { url: `data:text/html,<a id="go" href="${status.trustedUrl}/">open</a>` })
      await waitFor(page, `!!document.getElementById('go')`, 'the outside page')
      await page.evaluate(`document.getElementById('go').click(); 1`)
      await waitFor(page, `location.pathname === '/' && window.vibe?.host === 'browser'`, 'the app, without pairing again', 20_000)
      if ((await desktop.evaluate(`window.vibe.remote.status()`)).devices.length !== devicesBefore) throw new Error('it paired again')
      let errors
      await until(async () => {
        const m = await page.send('Page.getInstallabilityErrors')
        errors = m.result?.installabilityErrors ?? m.error
        return Array.isArray(errors) && errors.length === 0
      }, 'Chrome to see VibeApp as installable', 30_000).catch(() => undefined)
      if (!Array.isArray(errors) || errors.length) throw new Error(`not installable: ${JSON.stringify(errors)}`)
      const m = await page.send('Page.getAppManifest')
      if (m.result?.errors?.length) throw new Error(`manifest problems: ${JSON.stringify(m.result.errors)}`)
      const shot = await page.send('Page.captureScreenshot', { format: 'png' })
      if (shot.result?.data) writeFileSync(join(shots, 'trusted-address-app.png'), Buffer.from(shot.result.data, 'base64'))
      // The computer out of reach: a friendly page, not the browser's error.
      await desktop.evaluate(`window.vibe.settings.update({ remoteAccess: 'local' })`)
      await sleep(1000)
      await page.send('Page.reload')
      await waitFor(page, `document.body?.innerText.includes("Can't reach Starwright")`, 'the offline page', 20_000)
      const off = await page.send('Page.captureScreenshot', { format: 'png' })
      if (off.result?.data) writeFileSync(join(shots, 'trusted-address-offline.png'), Buffer.from(off.result.data, 'base64'))
      await desktop.evaluate(`window.vibe.settings.update({ remoteAccess: 'lan' })`)
    } finally {
      await closeBrowser(other)
    }
  })

  await step('switching Remote access off closes the server', async () => {
    await desktop.evaluate(`window.vibe.settings.update({ remoteAccess: 'off' })`)
    await until(async () => {
      const r = await new Promise((done) => {
        const req = httpsRequest(`https://127.0.0.1:${PORT}/login`, { rejectUnauthorized: false }, (res) => done(res.statusCode))
        req.on('error', () => done('refused'))
        req.end()
      })
      return r === 'refused'
    }, 'the server to close', 15_000)
  })
} catch (err) {
  console.log(`✖ ${err.message}`)
  results.push({ name: 'setup', ok: false, error: err.message })
} finally {
  await mcp?.close().catch(() => undefined)
  try {
    await Promise.race([browser?.send('Browser.close'), sleep(2000)])
  } catch {
    // gone
  }
  browserProc?.kill()
  try {
    await Promise.race([desktop?.send('Browser.close'), sleep(2000)])
  } catch {
    // gone
  }
  app.kill()
  await sleep(1500)
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} remote steps passed. Screenshots: ${shots}`)
  writeFileSync(join(shots, 'app-log.txt'), appLog)
  for (const dir of [data, project]) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // still held by a process; it's in the temp folder
    }
  }
  await removeTempRoot(runTemp)
  pruneCodexTrust()
  process.exit(failed.length ? 1 : 0)
}
