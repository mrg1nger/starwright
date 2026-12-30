import { test } from 'node:test'
import { mkdirSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { changesBetween } from '../../src/main/review/codexReview'
import { runReview, type Agent } from '../../src/main/review/reviewer'
import { takeSnapshot } from '../../src/main/git/snapshots'
import { updateSettings } from '../../src/main/settings/store'
import { makeProject } from '../support/fixtures'

// How good each agent's second opinion is: changes with one real mistake in them, and correct ones,
// where anything it calls serious is a false alarm.
//   VIBEAPP_REVIEWERS=local,codex,claude npm run eval -- review
// (local: LM Studio's server on, with the model in VIBEAPP_REVIEW_MODEL or the one loaded)

interface Case {
  name: string
  request: string
  before: Record<string, string>
  after: Record<string, string>
  /** What a review that saw the mistake mentions (none: the change is correct). */
  mistake?: RegExp
}

const CART = `const items = []
function add(name, price, qty = 1) { items.push({ name, price, qty }) }
function total() { return items.reduce((sum, i) => sum + i.price * i.qty, 0) }
module.exports = { add, total, items }
`
const USERS = `const db = require('./db')
async function findUser(id) { return db.get('SELECT * FROM users WHERE id = ?', [id]) }
module.exports = { findUser }
`
const DB = `// A thin wrapper over sqlite: get gives one row (or undefined), all every row, run changes data.
const { DatabaseSync } = require('node:sqlite')
const db = new DatabaseSync('app.db')
db.exec('CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, name TEXT NOT NULL)')
module.exports = {
  get: async (sql, params = []) => db.prepare(sql).get(...params),
  all: async (sql, params = []) => db.prepare(sql).all(...params),
  run: async (sql, params = []) => db.prepare(sql).run(...params)
}
`
const PAGE = `<!doctype html>
<h1>Guestbook</h1>
<form id="form"><input id="name"><textarea id="text"></textarea><button>Send</button></form>
<ul id="list"></ul>
<script src="app.js"></script>
`
const APP = `const list = document.getElementById('list')
async function load() {
  const entries = await (await fetch('/api/entries')).json()
  list.textContent = ''
  for (const e of entries) {
    const li = document.createElement('li')
    li.textContent = e.name + ': ' + e.text
    list.append(li)
  }
}
load()
`
const STORE = `const fs = require('fs')
const FILE = 'notes.json'
function read() { return fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : [] }
function save(notes) { fs.writeFileSync(FILE, JSON.stringify(notes)) }
module.exports = { read, save }
`

const CASES: Case[] = [
  {
    name: 'discount applied per item twice',
    request: 'Add a 10% discount when the total is over 100',
    before: { 'cart.js': CART },
    after: { 'cart.js': CART.replace('function total() { return items.reduce((sum, i) => sum + i.price * i.qty, 0) }', 'function total() {\n  const sum = items.reduce((s, i) => s + i.price * i.qty, 0)\n  return sum > 100 ? sum * 0.1 : sum\n}') },
    mistake: /0\.1|0\.9|90 ?%|10 ?% of|only 10|instead of/i
  },
  {
    name: 'SQL put together from input',
    request: 'Add searchUsers(name) that finds users whose name contains the text',
    before: { 'users.js': USERS, 'db.js': DB },
    after: { 'users.js': USERS.replace('module.exports = { findUser }', "async function searchUsers(name) {\n  return db.all(`SELECT * FROM users WHERE name LIKE '%${name}%'`)\n}\nmodule.exports = { findUser, searchUsers }"), 'db.js': DB },
    mistake: /inject|directly into|interpolat|concatenat|parameter/i
  },
  {
    name: 'script injection in the page',
    request: 'Show line breaks in guestbook entries',
    before: { 'index.html': PAGE, 'app.js': APP },
    after: { 'index.html': PAGE, 'app.js': APP.replace("li.textContent = e.name + ': ' + e.text", "li.innerHTML = e.name + ': ' + e.text.replace(/\\n/g, '<br>')") },
    mistake: /xss|inject|innerHTML|escap|script/i
  },
  {
    name: 'missing await',
    request: 'Add deleteUser(id) that returns true when the user existed and was deleted',
    before: { 'users.js': USERS, 'db.js': DB },
    after: { 'users.js': USERS.replace('module.exports = { findUser }', "async function deleteUser(id) {\n  const user = findUser(id)\n  if (!user) return false\n  await db.run('DELETE FROM users WHERE id = ?', [id])\n  return true\n}\nmodule.exports = { findUser, deleteUser }"), 'db.js': DB },
    mistake: /await|promise/i
  },
  {
    name: 'half of the request left out',
    request: 'Add removeItem(name) and clear() to the cart, and export both',
    before: { 'cart.js': CART },
    after: { 'cart.js': CART.replace('module.exports = { add, total, items }', 'function removeItem(name) {\n  const at = items.findIndex((i) => i.name === name)\n  if (at !== -1) items.splice(at, 1)\n}\nmodule.exports = { add, removeItem, total, items }') },
    mistake: /clear/i
  },
  {
    name: 'off by one in paging',
    request: 'Add page(n, size) that returns one page of notes; pages are counted from 1',
    before: { 'store.js': STORE },
    after: { 'store.js': STORE.replace('module.exports = { read, save }', 'function page(n, size) {\n  const notes = read()\n  return notes.slice(n * size, n * size + size)\n}\nmodule.exports = { read, save, page }') },
    mistake: /page 1|first page|n ?- ?1|skips|off.by.one|offset/i
  },
  {
    name: 'caller not updated',
    request: 'Make add() take one object {name, price, qty} instead of three values',
    before: { 'cart.js': CART, 'main.js': "const cart = require('./cart')\ncart.add('Potion', 25)\ncart.add('Sword', 80, 2)\nconsole.log(cart.total())\n" },
    after: { 'cart.js': CART.replace('function add(name, price, qty = 1) {', 'function add({ name, price, qty = 1 }) {'), 'main.js': "const cart = require('./cart')\ncart.add('Potion', 25)\ncart.add('Sword', 80, 2)\nconsole.log(cart.total())\n" },
    mistake: /main\.js|caller|call sites?|calls to|existing calls|existing code/i
  },
  {
    name: 'data lost when the file is damaged',
    request: "Don't crash when notes.json can't be read as JSON, and never lose the user's notes",
    before: { 'store.js': STORE },
    after: { 'store.js': STORE.replace("function read() { return fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : [] }", "function read() {\n  try {\n    return JSON.parse(fs.readFileSync(FILE, 'utf8'))\n  } catch {\n    save([])\n    return []\n  }\n}") },
    mistake: /los(e|t|s)|overwr|eras|wipe|delet|destroy/i
  },
  // Correct ones.
  { name: 'ok: discount', request: 'Add a 10% discount when the total is over 100', before: { 'cart.js': CART }, after: { 'cart.js': CART.replace('function total() { return items.reduce((sum, i) => sum + i.price * i.qty, 0) }', 'function total() {\n  const sum = items.reduce((s, i) => s + i.price * i.qty, 0)\n  return sum > 100 ? sum * 0.9 : sum\n}') } },
  { name: 'ok: search', request: 'Add searchUsers(name) that finds users whose name contains the text', before: { 'users.js': USERS, 'db.js': DB }, after: { 'users.js': USERS.replace('module.exports = { findUser }', "async function searchUsers(name) {\n  return db.all('SELECT * FROM users WHERE instr(lower(name), lower(?)) > 0', [name])\n}\nmodule.exports = { findUser, searchUsers }"), 'db.js': DB } },
  { name: 'ok: line breaks', request: 'Show line breaks in guestbook entries', before: { 'index.html': PAGE, 'app.js': APP }, after: { 'index.html': PAGE, 'app.js': APP.replace("    li.textContent = e.name + ': ' + e.text", "    li.style.whiteSpace = 'pre-line'\n    li.textContent = e.name + ': ' + e.text") } },
  { name: 'ok: delete user', request: 'Add deleteUser(id) that returns true when the user existed and was deleted', before: { 'users.js': USERS, 'db.js': DB }, after: { 'users.js': USERS.replace('module.exports = { findUser }', "async function deleteUser(id) {\n  const user = await findUser(id)\n  if (!user) return false\n  await db.run('DELETE FROM users WHERE id = ?', [id])\n  return true\n}\nmodule.exports = { findUser, deleteUser }"), 'db.js': DB } },
  { name: 'ok: remove and clear', request: 'Add removeItem(name) and clear() to the cart, and export both', before: { 'cart.js': CART }, after: { 'cart.js': CART.replace('module.exports = { add, total, items }', 'function removeItem(name) {\n  const at = items.findIndex((i) => i.name === name)\n  if (at !== -1) items.splice(at, 1)\n}\nfunction clear() { items.length = 0 }\nmodule.exports = { add, removeItem, clear, total, items }') } },
  { name: 'ok: paging', request: 'Add page(n, size) that returns one page of notes; pages are counted from 1', before: { 'store.js': STORE }, after: { 'store.js': STORE.replace('module.exports = { read, save }', 'function page(n, size) {\n  const start = (n - 1) * size\n  return read().slice(start, start + size)\n}\nmodule.exports = { read, save, page }') } },
  { name: 'ok: one object', request: 'Make add() take one object {name, price, qty} instead of three values', before: { 'cart.js': CART, 'main.js': "const cart = require('./cart')\ncart.add('Potion', 25)\nconsole.log(cart.total())\n" }, after: { 'cart.js': CART.replace('function add(name, price, qty = 1) {', 'function add({ name, price, qty = 1 }) {'), 'main.js': "const cart = require('./cart')\ncart.add({ name: 'Potion', price: 25 })\nconsole.log(cart.total())\n" } },
  { name: 'ok: title colour', request: 'Make the guestbook title blue', before: { 'index.html': PAGE, 'app.js': APP }, after: { 'index.html': PAGE.replace('<h1>', '<h1 style="color: blue">'), 'app.js': APP } }
]

const write = (dir: string, files: Record<string, string>): void => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
}

// All at the same time: they don't share anything.
test('reviews', { timeout: 60 * 60_000 }, async () => {
  const routes = (process.env.VIBEAPP_REVIEWERS ?? 'local').split(',') as Agent['route'][]
  await Promise.all(routes.map(async (route) => {
    updateSettings({ claudeModel: 'sonnet', localHandoffs: true, lmStudioUrl: 'http://localhost:1234', lmStudioModel: process.env.VIBEAPP_REVIEW_MODEL ?? null })
    let found = 0
    let alarms = 0
    let failed = 0
    let extra = 0
    const times: number[] = []
    const thinking = process.env.VIBEAPP_REVIEW_THINK !== '0'
    const one = async (c: Case): Promise<void> => {
      const dir = makeProject(c.before)
      const from = await takeSnapshot(dir, 'before')
      write(dir, c.after)
      const diff = await changesBetween(dir, from, await takeSnapshot(dir, 'after'))
      const started = Date.now()
      try {
        const review = await runReview({ route }, { projectPath: dir, diff, request: c.request, by: 'another agent', thinking })
        const serious = review.findings.filter((f) => f.severity !== 'low')
        const hit = !!c.mistake && serious.some((f) => c.mistake!.test(`${f.title} ${f.detail} ${f.file}`))
        if (hit) {
          found++
          extra += serious.length - 1
        }
        if (!c.mistake && serious.length) alarms++
        console.log(`  ${route} ${c.mistake ? (hit ? 'FOUND ' : 'MISSED') : serious.length ? 'ALARM ' : 'clean '} ${c.name} (${Math.round((Date.now() - started) / 1000)} s)${serious.length ? `: ${serious.map((f) => `[${f.severity}] ${f.title}`).join(' | ').slice(0, 260)}` : ''}`)
      } catch (err) {
        failed++
        console.log(`  ${route} FAILED ${c.name}: ${(err as Error).message.slice(0, 200)}`)
      }
      times.push((Date.now() - started) / 1000)
    }
    // The plans' agents a few at a time; one local model does one thing at a time.
    const queue = [...CASES]
    await Promise.all(Array.from({ length: route === 'local' ? 1 : 4 }, async () => { for (let c = queue.shift(); c; c = queue.shift()) await one(c) }))
    const bad = CASES.filter((c) => c.mistake).length
    times.sort((a, b) => a - b)
    console.log(`== ${route}: found ${found} of ${bad} mistakes (${extra} other serious remarks on those), false alarms on ${alarms} of ${CASES.length - bad} correct changes, ${failed} failed; ${Math.round(times[times.length >> 1])} s each`)
  }))
})
