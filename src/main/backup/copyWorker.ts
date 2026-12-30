import { Worker } from 'worker_threads'

// The slow part of a backup, on a thread of its own. It used to run on the main thread, which does
// everything else too: on Lazarus the daily backup stopped the whole app, Remote access included, for
// over two minutes (seen in the hang log, 2026-12-20 to 12-30).

export type CopyStep =
  /** A consistent copy of a database that's in use. */
  | { do: 'database'; from: string; to: string }
  /** A file, or a folder with everything in it. `skip`: names left out at the top of the folder. */
  | { do: 'copy'; name: string; from: string; to: string; skip?: string[] }
  | { do: 'remove'; path: string }
  /** Adds up a folder's size. */
  | { do: 'size'; path: string }

export interface CopyResult {
  bytes: number
  /** How long each copied part took, and how many files it had. */
  parts: { name: string; ms: number; files: number }[]
}

/** The thread's code (CommonJS, run with eval: nothing to bundle). */
const COPIER = String.raw`
const { parentPort, workerData } = require('worker_threads')
const fs = require('fs')
const path = require('path')
const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
let files = 0
let bytes = 0

// The app goes on writing while this copies: a file that changed meanwhile is copied again, and one
// that was deleted meanwhile is left out.
function copyFile(from, to) {
  for (let attempt = 1; ; attempt++) {
    try {
      const before = fs.statSync(from)
      fs.copyFileSync(from, to)
      const after = fs.statSync(from)
      if ((before.size === after.size && before.mtimeMs === after.mtimeMs) || attempt >= 5) break
    } catch (err) {
      if (!fs.existsSync(from)) { fs.rmSync(to, { force: true }); return }
      if (attempt >= 5) throw err
    }
    wait(100 * attempt)
  }
  files++
}

function copy(from, to, skip) {
  let stat
  try { stat = fs.lstatSync(from) } catch (err) { if (err.code === 'ENOENT') return; throw err }
  if (stat.isDirectory()) {
    let names
    try { names = fs.readdirSync(from) } catch (err) { if (err.code === 'ENOENT') return; throw err }
    fs.mkdirSync(to, { recursive: true })
    for (const name of names) if (!skip || !skip.includes(name)) copy(path.join(from, name), path.join(to, name))
  } else if (stat.isFile()) copyFile(from, to)
  else { fs.cpSync(from, to, { recursive: true }); files++ }
}

function size(dir) {
  let total = 0
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    total += e.isDirectory() ? size(p) : fs.statSync(p).size
  }
  return total
}

const parts = []
for (const step of workerData) {
  const started = Date.now()
  files = 0
  if (step.do === 'database') {
    const { DatabaseSync } = require('node:sqlite')
    const db = new DatabaseSync(step.from, { readOnly: true })
    try {
      db.exec('PRAGMA busy_timeout = 15000')
      db.exec("VACUUM INTO '" + step.to.replace(/'/g, "''") + "'")
    } finally { db.close() }
    parts.push({ name: 'memory.db', ms: Date.now() - started, files: 1 })
  } else if (step.do === 'copy') {
    copy(step.from, step.to, step.skip)
    parts.push({ name: step.name, ms: Date.now() - started, files })
  } else if (step.do === 'remove') fs.rmSync(step.path, { recursive: true, force: true })
  else bytes += size(step.path)
}
parentPort.postMessage({ bytes, parts })
`

/** Runs the steps in order on their own thread. Fails with the first step that fails. */
export function runCopy(steps: CopyStep[]): Promise<CopyResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(COPIER, { eval: true, workerData: steps })
    let result: CopyResult | undefined
    worker.on('message', (r: CopyResult) => (result = r))
    worker.on('error', reject)
    // Settled once the thread is gone, so nothing still has the files open.
    worker.on('exit', (code) => (result ? resolve(result) : reject(new Error(`The copying stopped (code ${code}).`))))
  })
}
