import { existsSync, readFileSync } from 'fs'
import { Worker } from 'worker_threads'

// Notes what Starwright was doing when it stopped responding. On Lazarus (2026-12-05) it hung for
// minutes after updating to 0.40.0 and Windows closed it; Windows' report said only that it hung, so
// the cause couldn't be found. This watches from a background thread, which keeps running while the
// main one is stuck:
// - the main thread ticks a shared clock every half second;
// - every action the screens ask for (each IPC channel, from the window or Remote access) is reported
//   as it starts and ends, so the list of what was under way is known;
// - when the clock stops for HANG_MS, the thread writes a line to logs/hangs.log at once (the app may
//   be closed while hung, as it was then), then asks the main thread where it is (the inspector's
//   pause, answered as soon as it runs JavaScript again) and resumes it straight away;
// - when the clock moves again, a second line says how long it lasted.
// Nothing leaves the computer; the vibe:diagnostics:hangs action reads the log (Remote access too).

/** The main thread not ticking for this long is a hang (Windows calls a window hung after 5 s). */
export const HANG_MS = 5000
const TICK_MS = 500
/** The log is cut to its newer half past this size. */
const LOG_MAX_BYTES = 256 * 1024

let worker: Worker | undefined
let nextId = 0

/** The background thread's code (CommonJS, run with eval: nothing to bundle). */
const WATCHER = String.raw`
const { parentPort, workerData } = require('worker_threads')
const fs = require('fs')
const path = require('path')
const inspector = require('inspector')
const clock = new Float64Array(workerData.clock)
const { logFile, hangMs, logMax, version } = workerData
const busy = new Map()
parentPort.on('message', (m) => {
  if (m.t === 'b') busy.set(m.id, { what: m.what, at: m.at })
  else if (m.t === 'e') busy.delete(m.id)
})

function write(entry) {
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true })
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > logMax) {
      const lines = fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean)
      fs.writeFileSync(logFile, lines.slice(Math.floor(lines.length / 2)).join('\n') + '\n')
    }
    fs.appendFileSync(logFile, JSON.stringify(entry) + '\n')
  } catch {}
}

const shortUrl = (url) => String(url || '').replace(/^file:\/\/\/?/, '').replace(/^.*?[\\/](out|node_modules|src)[\\/]/, '$1/')

/** Where the main thread is: it's paused once it next runs JavaScript, its stack read, and resumed at once. */
function stackOfMain(episode) {
  let session
  try {
    session = new inspector.Session()
    session.connectToMainThread()
  } catch (err) {
    episode.stackError = String(err && err.message || err)
    return
  }
  let done = false
  const end = () => {
    if (done) return
    done = true
    try {
      session.post('Debugger.resume', () => {
        try { session.post('Debugger.disable', () => { try { session.disconnect() } catch {} }) } catch {}
      })
    } catch {
      try { session.disconnect() } catch {}
    }
  }
  session.once('Debugger.paused', ({ params }) => {
    const frames = (params.callFrames || []).slice(0, 24).map((f) => (f.functionName || '(anonymous)') + ' ' + shortUrl(f.url) + ':' + (f.location.lineNumber + 1) + ':' + (f.location.columnNumber + 1))
    end()
    write({ at: new Date().toISOString(), event: 'stack', version, hangStarted: episode.started, stuckForMs: Date.now() - episode.started, stillHung: !!current && current === episode, stack: frames })
  })
  try {
    session.post('Debugger.enable', (err) => {
      if (err) return end()
      session.post('Debugger.pause', (err2) => { if (err2) end() })
    })
  } catch { end() }
  // Never left paused: whatever happens, it's resumed and let go.
  setTimeout(end, 60000).unref()
}

let current = null
let lastTick = Date.now()
setInterval(() => {
  const now = Date.now()
  // This thread was held up too (the computer slept): not a hang of the main thread.
  const slept = now - lastTick > 3000
  lastTick = now
  if (slept) { current = null; return }
  const lag = now - clock[0]
  if (!current && lag >= hangMs) {
    current = { started: clock[0] }
    const underWay = [...busy.values()].map((b) => ({ what: b.what, forMs: now - b.at })).sort((a, b) => b.forMs - a.forMs)
    write({ at: new Date(now).toISOString(), event: 'hang', version, stuckForMs: lag, underWay })
    stackOfMain(current)
  } else if (current && lag < 1500) {
    write({ at: new Date(now).toISOString(), event: 'recovered', version, hangStarted: new Date(current.started).toISOString(), lastedMs: now - current.started - lag })
    current = null
  }
}, 1000)
`

/** Starts watching (once). The log goes to logFile. */
export function startHangWatch(logFile: string, version: string, hangMs = HANG_MS): void {
  if (worker) return
  const clock = new Float64Array(new SharedArrayBuffer(8))
  clock[0] = Date.now()
  const tick = setInterval(() => (clock[0] = Date.now()), TICK_MS)
  tick.unref()
  try {
    worker = new Worker(WATCHER, { eval: true, workerData: { clock: clock.buffer, logFile, hangMs, logMax: LOG_MAX_BYTES, version } })
    worker.unref()
    worker.on('error', (err: Error) => console.warn('The hang watch stopped:', err.message))
  } catch (err) {
    console.warn('The hang watch could not start:', (err as Error).message)
    clearInterval(tick)
  }
}

export function stopHangWatch(): void {
  void worker?.terminate()
  worker = undefined
}

/** Runs something the screens asked for, noting that it's under way (for the hang log). */
export function tracked<T>(what: string, run: () => T): T {
  if (!worker) return run()
  const id = ++nextId
  worker.postMessage({ t: 'b', id, what, at: Date.now() })
  const end = (): void => worker?.postMessage({ t: 'e', id })
  let result: T
  try {
    result = run()
  } catch (err) {
    end()
    throw err
  }
  if (result && typeof (result as { finally?: unknown }).finally === 'function') {
    return (result as unknown as Promise<unknown>).finally(end) as unknown as T
  }
  end()
  return result
}

/** The newest entries of the hang log, newest last. */
export function recentHangs(logFile: string, limit = 30): unknown[] {
  if (!existsSync(logFile)) return []
  return readFileSync(logFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .slice(-limit)
    .map((line) => {
      try {
        return JSON.parse(line)
      } catch {
        return { unreadable: line.slice(0, 200) }
      }
    })
}
