import { npmTest, type CodingTask } from '../../src/main/calibrate/codingTasks'
import { BASE, first, hidden, read, testsUnchanged } from '../../src/main/calibrate/realTasks'

// Harder coding tasks (2026-12-29), for measuring changes to Starwright's own agent: the real-size ones
// (realTasks.ts) all pass now, so they can't show whether a change helps. Each is one way hand-offs went
// wrong in real projects: more files than fit in the context, near-identical code in one long file,
// nested code an edit easily breaks, a feature with exact rules, a cause far from its symptom.
// Not part of the Calibrate button. Run with VIBEAPP_CALIBRATE_ONLY=^hard (tests/eval/calibrate.test.ts).

export type HardTask = CodingTask & { /** A correct solution: the files to write over the project. */ solution: Record<string, string> }

const PKG = JSON.stringify({ name: 'press', version: '1.0.0', private: true, scripts: { test: 'node --test' } }, null, 2)
const lf = (text: string): string => text.replace(/\r\n/g, '\n')

// ---- 1. One change across many files ----

/** Resource, its required field, and how that handler is written (they differ, as real ones do). */
const HANDLERS: [string, string, number][] = [
  ['authors', 'name', 0], ['publishers', 'name', 1], ['series', 'title', 2], ['formats', 'label', 0],
  ['suppliers', 'name', 1], ['warehouses', 'city', 2], ['shelves', 'code', 0], ['coupons', 'code', 1],
  ['reviews', 'text', 2], ['notices', 'text', 0]
]

const HTTP_OLD = `// Every handler replies through these two.
function respond(res, status, body) {
  res.status = status
  res.body = body
  return res
}

function fail(res, status, message) {
  return respond(res, status, { error: message })
}

module.exports = { respond, fail }
`
const HTTP_NEW = `// Every handler replies through these two.
function respond(res, { status, body, requestId }) {
  res.status = status
  res.body = body
  res.requestId = requestId
  return res
}

function fail(res, { status, message, requestId }) {
  return respond(res, { status, body: { error: message }, requestId })
}

module.exports = { respond, fail }
`

function handler([name, field, style]: [string, string, number], after: boolean): string {
  const id = 'requestId: req.id'
  const respond = (status: string, body: string): string => (after ? `respond(res, { status: ${status}, body: ${body}, ${id} })` : `respond(res, ${status}, ${body})`)
  const fail = (status: string, message: string): string => (after ? `fail(res, { status: ${status}, message: ${message}, ${id} })` : `fail(res, ${status}, ${message})`)
  const spread = (status: string, body: string): string =>
    after ? `respond(res, {\n    status: ${status},\n    body: ${body},\n    ${id}\n  })` : `respond(\n    res,\n    ${status},\n    ${body}\n  )`
  const head = `const { respond, fail } = require('../http')
const db = require('../db')

// ${name}: list, get, create, update and remove. "${field}" is required.
const TABLE = '${name}'
const MAX_PAGE = ${20 + name.length}
`
  const checks = `
function problemWith(input) {
  if (!input || typeof input !== 'object') return 'Send an object'
  if (typeof input.${field} !== 'string' || !input.${field}.trim()) return '${field} is required'
  if (input.${field}.length > 200) return '${field} is too long'
  if (input.note !== undefined && typeof input.note !== 'string') return 'note must be text'
  return null
}

function clean(input) {
  const row = { ${field}: input.${field}.trim() }
  if (input.note) row.note = input.note.trim()
  return row
}
`
  const paging = `
function pageOf(query = {}) {
  const page = Math.max(1, Math.floor(Number(query.page) || 1))
  const size = Math.min(MAX_PAGE, Math.max(1, Math.floor(Number(query.size) || 10)))
  return { page, size, from: (page - 1) * size }
}
`
  const missing = style === 2 ? `\nfunction notFound(${after ? 'req, res, id' : 'res, id'}) {\n  return ${fail('404', '`No ${TABLE} with id ${id}`')}\n}\n` : ''
  const gone = (id2: string): string => (style === 2 ? `notFound(${after ? 'req, ' : ''}res, ${id2})` : fail('404', `\`No \${TABLE} with id \${${id2}}\``))
  const list =
    style === 1
      ? `  const { page, size, from } = pageOf(req.query)
  const all = db.all(TABLE)
  return ${spread('200', '{ items: all.slice(from, from + size), page, total: all.length }')}`
      : `  const { page, size, from } = pageOf(req.query)
  const all = db.all(TABLE)
  const body = { items: all.slice(from, from + size), page, total: all.length }
  return ${respond("all.length ? 200 : 204", 'body')}`
  return `${head}${checks}${paging}${missing}
function list(req, res) {
${list}
}

function get(req, res) {
  const row = db.find(TABLE, req.params.id)
  if (!row) return ${gone('req.params.id')}
  return ${respond('200', 'row')}
}

function create(req, res) {
  const problem = problemWith(req.body)
  if (problem) return ${fail('400', 'problem')}
  if (db.all(TABLE).some((row) => row.${field} === req.body.${field}.trim())) {
    return ${style === 1 ? fail('409', '`That ${TABLE} entry is already there`') : fail('409', "'Already there'")}
  }
  return ${style === 0 ? respond('201', 'db.insert(TABLE, clean(req.body))') : spread('201', 'db.insert(TABLE, clean(req.body))')}
}

function update(req, res) {
  const row = db.find(TABLE, req.params.id)
  if (!row) return ${gone('req.params.id')}
  const problem = problemWith({ ...row, ...req.body })
  if (problem) return ${fail('400', 'problem')}
  Object.assign(row, clean({ ...row, ...req.body }))
  return ${respond('200', 'row')}
}

function remove(req, res) {
  const removed = db.remove(TABLE, req.params.id)
  return removed ? ${respond('200', '{ removed: req.params.id }')} : ${gone('req.params.id')}
}

module.exports = { list, get, create, update, remove }
`
}

const DB = `// An in-memory database: tables of rows with ids.
const tables = {}

function all(table) {
  return (tables[table] ??= [])
}

function find(table, id) {
  return all(table).find((row) => row.id === id)
}

function insert(table, row) {
  const saved = { id: String(all(table).length + 1), ...row }
  all(table).push(saved)
  return saved
}

function remove(table, id) {
  const at = all(table).findIndex((row) => row.id === id)
  if (at < 0) return false
  all(table).splice(at, 1)
  return true
}

module.exports = { all, find, insert, remove }
`

const handlerFiles = (after: boolean): Record<string, string> => Object.fromEntries(HANDLERS.map((h) => [`src/handlers/${h[0]}.js`, handler(h, after)]))
const MANY_FILES: Record<string, string> = {
  'package.json': PKG,
  'README.md': '# Press\n\nThe back office of a small publisher. Handlers are in `src/handlers/`, one per table; `npm test` runs the tests.\n',
  'src/http.js': HTTP_OLD,
  'src/db.js': DB,
  'src/router.js': `// "GET /authors/3" -> the handler's function.
const NAMES = [${HANDLERS.map(([n]) => `'${n}'`).join(', ')}]
const handlers = Object.fromEntries(NAMES.map((name) => [name, require(\`./handlers/\${name}\`)]))
const { fail } = require('./http')

const ACTIONS = { GET: ['list', 'get'], POST: ['create'], PUT: [null, 'update'], DELETE: [null, 'remove'] }

function handle(req, res = {}) {
  const [, name, id] = req.path.split('/')
  const action = (ACTIONS[req.method] ?? [])[id ? 1 : 0]
  if (!handlers[name] || !action) return fail(res, 404, 'Not found')
  return handlers[name][action]({ ...req, params: { id } }, res)
}

module.exports = { handle }
`,
  ...handlerFiles(false),
  'tests/router.test.js': `const test = require('node:test')
const assert = require('node:assert')
const { handle } = require('../src/router')

test('creates, reads and removes an author', () => {
  assert.strictEqual(handle({ id: 'r1', method: 'POST', path: '/authors', body: { name: ' Ann ' } }).status, 201)
  assert.deepStrictEqual(handle({ id: 'r2', method: 'GET', path: '/authors/1' }).body, { id: '1', name: 'Ann' })
  assert.strictEqual(handle({ id: 'r3', method: 'DELETE', path: '/authors/1' }).status, 200)
})

test('says what is wrong', () => {
  assert.deepStrictEqual(handle({ id: 'r4', method: 'POST', path: '/coupons', body: {} }).body, { error: 'code is required' })
  assert.strictEqual(handle({ id: 'r5', method: 'GET', path: '/nothing' }).status, 404)
})
`
}

const manyFiles: HardTask = {
  name: 'hard: one change across 12 files',
  files: MANY_FILES,
  prompt: `Every reply this API sends must carry the id of the request it answers. In src/http.js change respond(res, status, body) to respond(res, { status, body, requestId }) and fail(res, status, message) to fail(res, { status, message, requestId }); respond also sets res.requestId. Then change every place that calls them (src/router.js and all the files in src/handlers/) to the new form, passing req.id as requestId. Don't keep the old form working, and change nothing else about the replies. Don't change the tests that are there. npm test must pass, but it only covers a few of the handlers, so make sure yourself that every call is changed.`,
  solution: {
    'src/http.js': HTTP_NEW,
    'src/router.js': MANY_FILES['src/router.js'].replace("fail(res, 404, 'Not found')", "fail(res, { status: 404, message: 'Not found', requestId: req.id })"),
    ...handlerFiles(true)
  },
  check: (dir) =>
    first(
      () => testsUnchanged(dir, MANY_FILES),
      () => npmTest(dir),
      () =>
        hidden(
          dir,
          `const { handle } = require('./src/router'); const { respond } = require('./src/http')
const H = ${JSON.stringify(HANDLERS.map(([n, f]) => [n, f]))}
const bad = []
let n = 0
const ask = (what, req, status, body) => {
  const id = 'q' + ++n
  let r
  try { r = handle({ id, ...req }) } catch (e) { return bad.push(what + ' crashed: ' + e.message) }
  if (r.status !== status || JSON.stringify(r.body) !== JSON.stringify(body)) bad.push(what + ' answered ' + r.status + ' ' + JSON.stringify(r.body))
  else if (r.requestId !== id) bad.push(what + ' has no request id')
}
for (const [name, field] of H) {
  const p = '/' + name
  const none = { error: 'No ' + name + ' with id 9' }
  ask(name + ' empty list', { method: 'GET', path: p }, name && ${JSON.stringify(HANDLERS.filter((h) => h[2] === 1).map((h) => h[0]))}.includes(name) ? 200 : 204, { items: [], page: 1, total: 0 })
  ask(name + ' bad create', { method: 'POST', path: p, body: {} }, 400, { error: field + ' is required' })
  ask(name + ' create', { method: 'POST', path: p, body: { [field]: 'x' } }, 201, { id: '1', [field]: 'x' })
  ask(name + ' same again', { method: 'POST', path: p, body: { [field]: 'x' } }, 409, { error: ${JSON.stringify(HANDLERS.filter((h) => h[2] === 1).map((h) => h[0]))}.includes(name) ? 'That ' + name + ' entry is already there' : 'Already there' })
  ask(name + ' get', { method: 'GET', path: p + '/1' }, 200, { id: '1', [field]: 'x' })
  ask(name + ' get missing', { method: 'GET', path: p + '/9' }, 404, none)
  ask(name + ' bad update', { method: 'PUT', path: p + '/1', body: { [field]: '' } }, 400, { error: field + ' is required' })
  ask(name + ' update missing', { method: 'PUT', path: p + '/9', body: {} }, 404, none)
  ask(name + ' remove missing', { method: 'DELETE', path: p + '/9' }, 404, none)
  ask(name + ' remove', { method: 'DELETE', path: p + '/1' }, 200, { removed: '1' })
}
ask('an unknown path', { method: 'GET', path: '/nope' }, 404, { error: 'Not found' })
let old = {}; try { old = respond({}, 200, 'x') } catch {}
if (old.status === 200) bad.push('respond still takes the old form')
console.log(bad.length ? bad.length + ' wrong: ' + bad.slice(0, 3).join('; ') : 'ok')`
        )
    )
}

// ---- 2. Near-identical code in one long file (tabs, Windows line endings) ----

const COUNTRIES: [string, string][] = [
  ['AR', 'Argentina'], ['AU', 'Australia'], ['AT', 'Austria'], ['BE', 'Belgium'], ['BR', 'Brazil'], ['BG', 'Bulgaria'], ['CA', 'Canada'], ['CL', 'Chile'],
  ['HR', 'Croatia'], ['CZ', 'Czechia'], ['DK', 'Denmark'], ['EE', 'Estonia'], ['FI', 'Finland'], ['FR', 'France'], ['DE', 'Germany'], ['GR', 'Greece'],
  ['HU', 'Hungary'], ['IN', 'India'], ['IE', 'Ireland'], ['IT', 'Italy'], ['JP', 'Japan'], ['LV', 'Latvia'], ['LT', 'Lithuania'], ['LU', 'Luxembourg'],
  ['MX', 'Mexico'], ['NL', 'Netherlands'], ['NZ', 'New Zealand'], ['NO', 'Norway'], ['PL', 'Poland'], ['PT', 'Portugal'], ['RO', 'Romania'], ['SK', 'Slovakia'],
  ['SI', 'Slovenia'], ['ZA', 'South Africa'], ['KR', 'South Korea'], ['ES', 'Spain'], ['SE', 'Sweden'], ['CH', 'Switzerland'], ['GB', 'United Kingdom'], ['US', 'United States']
]
interface Rule { base: number; per: number; step: number; free: number; days: number; customs?: number }
const ruleOf = (i: number): Rule => ({ base: 900 + (i % 5) * 100, per: 100 + (i % 3) * 50, step: 500, free: 8000 + (i % 4) * 1000, days: 3 + (i % 6) })

function ruleText(code: string, name: string, r: Rule): string {
  return `// ${name}
function rule${code}(order) {
\tif (!order || !Array.isArray(order.lines)) {
\t\tthrow new Error('That is not an order')
\t}
\tconst grams = order.lines.reduce((sum, line) => sum + line.grams * line.qty, 0)
\tconst value = order.lines.reduce((sum, line) => sum + line.cents * line.qty, 0)
\tlet cents = ${r.base}
\tif (grams > 2000) {
\t\tcents += Math.ceil((grams - 2000) / ${r.step}) * ${r.per}
\t}
\tif (value >= ${r.free}) {
\t\tcents = 0
\t}
${r.customs ? `\tcents += ${r.customs}\n` : ''}\treturn { country: '${code}', cents, days: ${r.days} }
}
`
}

function rulesFile(list: [string, string, Rule][]): string {
  return `// What it costs to send an order, in cents, and how many days it takes: one rule per country.
// Kept in order of the countries' names.

${list.map(([c, n, r]) => ruleText(c, n, r)).join('\n')}
const RULES = {
${list.map(([c]) => `\t${c}: rule${c}`).join(',\n')}
}

function quote(country, order) {
\tconst rule = RULES[String(country).toUpperCase()]
\tif (!rule) {
\t\tthrow new Error(\`We don't send to \${country}\`)
\t}
\treturn rule(order)
}

module.exports = { RULES, quote }
`.replace(/\n/g, '\r\n')
}

const RULES_BEFORE = COUNTRIES.map(([c, n], i): [string, string, Rule] => [c, n, ruleOf(i)])
const NORWAY = { ...ruleOf(COUNTRIES.findIndex(([c]) => c === 'NO')), free: 12500, step: 250 }
const RULES_AFTER = RULES_BEFORE.flatMap(([c, n, r]): [string, string, Rule][] => {
  if (c === 'IN') return [['IS', 'Iceland', { ...NORWAY, base: 1550, days: 9 }], [c, n, r]]
  return [[c, n, c === 'NO' ? NORWAY : c === 'CH' ? { ...r, customs: 850 } : r]]
})
const QUOTE_CASES = [[100, 1000, 1], [2000, 1000, 1], [2001, 1000, 1], [2251, 1000, 1], [2900, 4100, 1], [1300, 4000, 2], [400, 6249, 2], [400, 6250, 2], [5200, 12500, 1], [300, 11000, 1]]
/** What a rule gives for each case, worked out here rather than by running the file. */
const expectedQuotes = (list: [string, string, Rule][]): Record<string, [number, number][]> =>
  Object.fromEntries(
    list.map(([c, , r]) => [
      c,
      QUOTE_CASES.map(([grams, cents, qty]): [number, number] => {
        const g = grams * qty
        const cost = cents * qty >= r.free ? 0 : r.base + (g > 2000 ? Math.ceil((g - 2000) / r.step) * r.per : 0)
        return [cost + (r.customs ?? 0), r.days]
      })
    ])
  )

const LONG_FILE: Record<string, string> = {
  'package.json': PKG,
  'README.md': '# Press shipping\n\n`src/rules.js` has one rule per country. `npm test` runs the tests.\n',
  'src/rules.js': rulesFile(RULES_BEFORE),
  'tests/rules.test.js': `const test = require('node:test')
const assert = require('node:assert')
const { quote } = require('../src/rules')

test('Austria', () => assert.strictEqual(quote('at', { lines: [{ grams: 300, cents: 1500, qty: 2 }] }).cents, 1100))
test('nowhere', () => assert.throws(() => quote('XX', { lines: [] })))
`
}

const longFile: HardTask = {
  name: 'hard: three rules in a long file of look-alikes',
  files: LONG_FILE,
  prompt: `Shipping changes, all in src/rules.js (one long file with a rule per country):
1. Norway: free shipping starts at an order value of 125.00 (12500 cents), and the extra for heavy parcels is charged for every 250 g over 2 kg instead of every 500 g (the same amount each).
2. Switzerland: customs handling of 8.50 (850 cents) is added to every order, also when shipping itself is free.
3. We now send to Iceland (IS): the same rule as Norway's new one, but starting at 1550 cents instead of Norway's base, and 9 days. Keep the file in order of the countries' names, both the functions and the RULES table.
No other country may change. Keep the file's style (tabs, Windows line endings). Add tests for the three changes to tests/rules.test.js. npm test must pass.`,
  solution: { 'src/rules.js': rulesFile(RULES_AFTER) },
  check: (dir) =>
    first(
      () => npmTest(dir),
      () => {
        const text = read(dir, 'src/rules.js')
        if (/(?<!\r)\n/.test(text)) return 'the Windows line endings are gone'
        const at = (name: string): number => text.indexOf(`function rule${name}(`)
        if (at('IS') < 0) return 'there is no function ruleIS'
        const order = [...text.matchAll(/^function rule(\w+)\(/gm)].map((m) => m[1])
        const i = order.indexOf('IS')
        return at('HU') < at('IS') && at('IS') < at('IN') ? null : `Iceland is not between Hungary and India, but between ${order[i - 1] ?? 'nothing'} and ${order[i + 1] ?? 'nothing'}`
      },
      () =>
        hidden(
          dir,
          `const { quote, RULES } = require('./src/rules')
const want = ${JSON.stringify(expectedQuotes(RULES_AFTER))}; const cases = ${JSON.stringify(QUOTE_CASES)}
const bad = []
for (const [c, list] of Object.entries(want)) {
  try {
    const got = cases.map(([grams, cents, qty]) => { const q = quote(c, { lines: [{ grams, cents, qty }] }); if (q.country !== c) throw new Error('says it is ' + q.country); return [q.cents, q.days] })
    if (JSON.stringify(got) !== JSON.stringify(list)) bad.push(c)
  } catch (e) { bad.push(c + ' ' + e.message) }
}
if (Object.keys(RULES).join() !== Object.keys(want).join()) bad.push('the RULES table is not in order')
console.log(bad.length ? 'wrong: ' + bad.slice(0, 5).join(', ') : 'ok')`
        )
    )
}

// ---- 3. Nested code that an edit easily breaks ----

const STORE = `// The feed store: an old library with callbacks. Not ours to change.
// feeds[id] = { version, pages: [[rows]], busy, failAt }
const feeds = {}
const log = []

const later = (fn) => setImmediate(fn)

function step(name, conn, done, value) {
  log.push(name)
  const feed = conn.feed
  if (name === 'open' && feed.busy > 0) {
    feed.busy--
    return later(() => done(Object.assign(new Error('The store is busy'), { code: 'BUSY' })))
  }
  if ([].concat(feed.failAt ?? []).includes(name)) return later(() => done(new Error(\`\${name} failed\`)))
  later(() => done(null, value()))
}

function open(id, done) {
  if (!feeds[id]) return later(() => done(new Error(\`No feed \${id}\`)))
  const conn = { id, feed: feeds[id] }
  step('open', conn, done, () => conn)
}
const readHeader = (conn, done) => step('readHeader', conn, done, () => ({ version: conn.feed.version, pages: conn.feed.pages.length }))
const readPage = (conn, page, done) => step('readPage', conn, done, () => conn.feed.pages[page])
const save = (conn, rows, done) => step('save', conn, done, () => { conn.feed.saved = rows; return rows.length })
const close = (conn, done) => step('close', conn, done, () => undefined)

module.exports = { feeds, log, open, readHeader, readPage, save, close }
`

const IMPORTER_OLD = `const store = require('./store')

const MAX_TRIES = 3

// Imports one feed: opens it (trying again while the store is busy), checks its header, reads every
// page, keeps the good rows, saves them and closes it. done(err, { feedId, saved, skipped }).
function importFeed(feedId, done) {
  const attempt = (tries) => {
    store.open(feedId, (openErr, conn) => {
      if (openErr) {
        if (openErr.code === 'BUSY' && tries < MAX_TRIES) {
          return attempt(tries + 1)
        }
        return done(openErr)
      }
      store.readHeader(conn, (headerErr, header) => {
        if (headerErr) {
          return store.close(conn, () => done(headerErr))
        }
        if (header.version !== 2) {
          return store.close(conn, () => done(new Error(\`Feed \${feedId} has version \${header.version}, not 2\`)))
        }
        const rows = []
        const skipped = []
        const next = (page) => {
          if (page < header.pages) {
            return store.readPage(conn, page, (pageErr, items) => {
              if (pageErr) {
                return store.close(conn, () => done(pageErr))
              }
              items.forEach((item, i) => {
                if (item && typeof item.isbn === 'string' && item.isbn.trim()) {
                  rows.push({ ...item, isbn: item.isbn.trim() })
                } else {
                  skipped.push(\`\${page + 1}:\${i + 1}\`)
                }
              })
              next(page + 1)
            })
          }
          if (!rows.length) {
            return store.close(conn, (closeErr) => {
              if (closeErr) return done(closeErr)
              done(null, { feedId, saved: 0, skipped })
            })
          }
          store.save(conn, rows, (saveErr, saved) => {
            if (saveErr) {
              return store.close(conn, () => done(saveErr))
            }
            store.close(conn, (closeErr) => {
              if (closeErr) return done(closeErr)
              done(null, { feedId, saved, skipped })
            })
          })
        }
        next(0)
      })
    })
  }
  attempt(1)
}

module.exports = { importFeed, MAX_TRIES }
`

const IMPORTER_NEW = `const { promisify } = require('util')
const store = require('./store')

const MAX_TRIES = 3
const call = (name, ...args) => promisify(store[name])(...args)

async function openFeed(feedId) {
  for (let tries = 1; ; tries++) {
    try {
      return await call('open', feedId)
    } catch (err) {
      if (err.code !== 'BUSY' || tries >= MAX_TRIES) throw err
    }
  }
}

async function importOpen(conn, feedId) {
  const header = await call('readHeader', conn)
  if (header.version !== 2) throw new Error(\`Feed \${feedId} has version \${header.version}, not 2\`)
  const rows = []
  const skipped = []
  for (let page = 0; page < header.pages; page++) {
    const items = await call('readPage', conn, page)
    items.forEach((item, i) => {
      if (item && typeof item.isbn === 'string' && item.isbn.trim()) rows.push({ ...item, isbn: item.isbn.trim() })
      else skipped.push(\`\${page + 1}:\${i + 1}\`)
    })
  }
  const saved = rows.length ? await call('save', conn, rows) : 0
  return { feedId, saved, skipped }
}

async function importFeed(feedId) {
  const conn = await openFeed(feedId)
  let result
  try {
    result = await importOpen(conn, feedId)
  } catch (err) {
    await call('close', conn).catch(() => undefined)
    throw err
  }
  await call('close', conn)
  return result
}

module.exports = { importFeed, MAX_TRIES }
`

const NESTED: Record<string, string> = {
  'package.json': PKG,
  'README.md': '# Press imports\n\nReads book feeds from the store. `npm test` runs the tests.\n',
  'src/store.js': STORE,
  'src/importer.js': IMPORTER_OLD,
  'src/nightly.js': `const { importFeed } = require('./importer')

// Imports the feeds one after the other; one that fails doesn't stop the rest.
// done(null, { ok: [results], failed: [{ feedId, message }] })
function nightly(feedIds, done) {
  const ok = []
  const failed = []
  const next = (i) => {
    if (i >= feedIds.length) {
      return done(null, { ok, failed })
    }
    importFeed(feedIds[i], (err, result) => {
      if (err) {
        failed.push({ feedId: feedIds[i], message: err.message })
      } else {
        ok.push(result)
      }
      next(i + 1)
    })
  }
  next(0)
}

module.exports = { nightly }
`,
  'src/summary.js': `const { nightly } = require('./nightly')

// One line for the log: "2 feeds imported (5 books, 1 row skipped), 1 failed: b (No feed b)".
function summary(feedIds, done) {
  nightly(feedIds, (err, { ok, failed }) => {
    if (err) return done(err)
    const books = ok.reduce((n, r) => n + r.saved, 0)
    const skipped = ok.reduce((n, r) => n + r.skipped.length, 0)
    const tail = failed.length ? \`, \${failed.length} failed: \${failed.map((f) => \`\${f.feedId} (\${f.message})\`).join(', ')}\` : ''
    done(null, \`\${ok.length} feeds imported (\${books} books, \${skipped} \${skipped === 1 ? 'row' : 'rows'} skipped)\${tail}\`)
  })
}

module.exports = { summary }
`,
  'tests/importer.test.js': `const test = require('node:test')
const assert = require('node:assert')
const store = require('../src/store')
const { importFeed } = require('../src/importer')
const { summary } = require('../src/summary')

test('imports a feed', async () => {
  store.feeds.a = { version: 2, pages: [[{ isbn: ' 1 ' }, {}], [{ isbn: '2' }]] }
  assert.deepStrictEqual(await importFeed('a'), { feedId: 'a', saved: 2, skipped: ['1:2'] })
})

test('a feed that is not there', async () => {
  await assert.rejects(importFeed('zz'), /No feed zz/)
})

test('the summary', async () => {
  assert.strictEqual(await summary(['a', 'b']), '1 feeds imported (2 books, 1 row skipped), 1 failed: b (No feed b)')
})
`
}

const nested: HardTask = {
  name: 'hard: nested callbacks to async',
  files: NESTED,
  prompt: `Rewrite the callback code in src/importer.js, src/nightly.js and src/summary.js with async/await: importFeed(feedId), nightly(feedIds) and summary(feedIds) take no callback and return a promise of what the callback got (rejecting with the error it got). src/store.js is somebody else's library: leave it as it is, with its callbacks. Everything else must work exactly as now: trying again while the store is busy, the checks, the order things happen in, and closing: a feed that was opened is always closed exactly once, whatever fails; if something failed before closing, that error is the one reported even when closing fails too; if only closing fails, that is the error. tests/importer.test.js already uses the new form and fails now; don't change it. npm test must pass, but it doesn't cover all of the above.`,
  solution: {
    'src/importer.js': IMPORTER_NEW,
    'src/nightly.js': `const { importFeed } = require('./importer')

async function nightly(feedIds) {
  const ok = []
  const failed = []
  for (const feedId of feedIds) {
    try {
      ok.push(await importFeed(feedId))
    } catch (err) {
      failed.push({ feedId, message: err.message })
    }
  }
  return { ok, failed }
}

module.exports = { nightly }
`,
    'src/summary.js': `const { nightly } = require('./nightly')

async function summary(feedIds) {
  const { ok, failed } = await nightly(feedIds)
  const books = ok.reduce((n, r) => n + r.saved, 0)
  const skipped = ok.reduce((n, r) => n + r.skipped.length, 0)
  const tail = failed.length ? \`, \${failed.length} failed: \${failed.map((f) => \`\${f.feedId} (\${f.message})\`).join(', ')}\` : ''
  return \`\${ok.length} feeds imported (\${books} books, \${skipped} \${skipped === 1 ? 'row' : 'rows'} skipped)\${tail}\`
}

module.exports = { summary }
`
  },
  check: (dir) =>
    first(
      () => testsUnchanged(dir, NESTED),
      () => (lf(read(dir, 'src/store.js')) === STORE ? null : 'changed src/store.js'),
      () => npmTest(dir),
      () =>
        hidden(
          dir,
          `const store = require('./src/store'); const { importFeed } = require('./src/importer'); const { nightly } = require('./src/nightly')
const good = () => [[{ isbn: '1' }], [null, { isbn: ' ' }, { isbn: ' 7 ', t: 1 }]]
const bad = []
const run = async (what, feed, wantLog, want) => {
  store.feeds.f = { version: 2, pages: good(), ...feed }
  store.log.length = 0
  let got
  try { got = JSON.stringify(await importFeed('f')) } catch (e) { got = 'error: ' + e.message }
  await new Promise((r) => setTimeout(r, 5))
  if (got !== want) bad.push(what + ' gave ' + got)
  else if (store.log.join(' ') !== wantLog) bad.push(what + ' did: ' + store.log.join(' '))
}
const all = 'open readHeader readPage readPage save close'
const fine = JSON.stringify({ feedId: 'f', saved: 2, skipped: ['2:1', '2:2'] })
;(async () => {
  await run('a good feed', {}, all, fine)
  await run('busy twice', { busy: 2 }, 'open open ' + all, fine)
  await run('busy three times', { busy: 3 }, 'open open open', 'error: The store is busy')
  await run('open failing', { failAt: 'open' }, 'open', 'error: open failed')
  await run('an old version', { version: 1 }, 'open readHeader close', 'error: Feed f has version 1, not 2')
  await run('a header failing', { failAt: ['readHeader', 'close'] }, 'open readHeader close', 'error: readHeader failed')
  await run('a page failing', { failAt: ['readPage', 'close'] }, 'open readHeader readPage close', 'error: readPage failed')
  await run('saving failing', { failAt: ['save', 'close'] }, all, 'error: save failed')
  await run('only closing failing', { failAt: 'close' }, all, 'error: close failed')
  await run('nothing to save', { pages: [[{}]] }, 'open readHeader readPage close', JSON.stringify({ feedId: 'f', saved: 0, skipped: ['1:1'] }))
  store.feeds.f = { version: 2, pages: good() }
  store.feeds.g = { version: 2, pages: good(), failAt: 'save' }
  store.log.length = 0
  const night = await nightly(['g', 'f'])
  if (JSON.stringify(night) !== JSON.stringify({ ok: [JSON.parse(fine)], failed: [{ feedId: 'g', message: 'save failed' }] })) bad.push('nightly gave ' + JSON.stringify(night))
  if (store.log.join(' ') !== all + ' ' + all) bad.push('nightly did not go one after the other')
  console.log(bad.length ? bad.slice(0, 3).join('; ') : 'ok')
})()`
        )
    )
}

// ---- 4. A feature with exact rules ----

const REFUND_SOLUTION = `const { findBook } = require('./catalog')
const { orders } = require('./orders')

// What is still not refunded of each line: bookId -> qty.
function remaining(order) {
  const left = new Map(order.lines.map((l) => [l.bookId, l.qty]))
  for (const refund of order.refunds ?? []) for (const l of refund.lines) left.set(l.bookId, left.get(l.bookId) - l.qty)
  return left
}

function refundOrder(orderId, wanted) {
  const order = orders.find((o) => o.id === orderId)
  if (!order) throw new Error(\`No order \${orderId}\`)
  const left = remaining(order)
  if (![...left.values()].some((qty) => qty > 0)) throw new Error(\`Order \${orderId} is already refunded\`)
  const asked = new Map()
  for (const l of wanted ?? [...left].filter(([, qty]) => qty > 0).map(([bookId, qty]) => ({ bookId, qty }))) {
    if (!Number.isInteger(l.qty) || l.qty < 1) throw new Error(\`Bad quantity: \${l.qty}\`)
    asked.set(l.bookId, (asked.get(l.bookId) ?? 0) + l.qty)
  }
  if (!asked.size) throw new Error('Nothing to refund')
  for (const [bookId, qty] of asked) if (qty > (left.get(bookId) ?? 0)) throw new Error(\`Order \${orderId} has no \${qty} of \${bookId} left to refund\`)
  const lines = [...asked].map(([bookId, qty]) => ({ bookId, qty }))
  const last = [...left].every(([bookId, qty]) => qty === (asked.get(bookId) ?? 0))
  const before = (order.refunds ?? []).reduce((n, r) => n + r.cents, 0)
  const value = lines.reduce((n, l) => n + l.qty * order.lines.find((o) => o.bookId === l.bookId).priceCents, 0)
  const cents = last ? order.total - before : Math.round((value / order.subtotal) * (order.total - order.shipping))
  for (const l of lines) findBook(l.bookId).stock += l.qty
  const refund = { lines, cents }
  order.refunds = [...(order.refunds ?? []), refund]
  return refund
}

module.exports = { refundOrder, remaining }
`

const feature: HardTask = {
  name: 'hard: refunds with exact rules',
  files: BASE,
  prompt: `Add refunds to this bookshop. New file src/refunds.js with refundOrder(orderId, lines), also exported from src/index.js. lines is a list of { bookId, qty }; without it, everything not refunded yet is refunded.
- It returns { lines, cents } and adds the same to the order's refunds list (order.refunds).
- cents for part of an order: the refunded books' share of the order's subtotal (at the prices in the order), times what was paid without shipping (the order's total minus its shipping), rounded to the nearest cent. The refund that takes back the last of the order gives everything still not refunded, shipping included, so all its refunds together are exactly the order's total.
- The refunded books go back in stock.
- Errors (and then nothing at all may have changed): an order that doesn't exist, one that's fully refunded already, a quantity that isn't a whole number of 1 or more, an empty list, and more of a book than the order still has, also when the same book is in the list twice.
- receipt() in src/orders.js ends with a line "Refunded: $X.XX" with the sum of the refunds, only when there are any.
- salesReport() in src/report.js leaves refunded books out: quantities and money (quantity x price) are what's left, and a book with nothing left isn't listed.
Add tests in tests/refunds.test.js and don't change the tests that are there. npm test must pass.`,
  solution: {
    'src/refunds.js': REFUND_SOLUTION,
    'src/index.js': BASE['src/index.js'].replace("  ...require('./report'),", "  ...require('./refunds'),\n  ...require('./report'),"),
    'src/orders.js': BASE['src/orders.js']
      .replace('`Total: ${formatCents(order.total)}`]', "`Total: ${formatCents(order.total)}`, ...(order.refunds?.length ? [`Refunded: ${formatCents(order.refunds.reduce((n, r) => n + r.cents, 0))}`] : [])]")
      .replace('module.exports = { placeOrder,', 'module.exports = { orders, placeOrder,'),
    'src/report.js': BASE['src/report.js']
      .replace(
        "      const row = byBook",
        "      const back = (order.refunds ?? []).flatMap((r) => r.lines).filter((l) => l.bookId === line.bookId).reduce((n, l) => n + l.qty, 0)\n      const qty = line.qty - back\n      if (!qty) continue\n      const row = byBook"
      )
      .replace('row.qty += line.qty', 'row.qty += qty')
      .replace('row.cents += line.lineCents', 'row.cents += qty * line.priceCents'),
    'tests/refunds.test.js': `const test = require('node:test')
const assert = require('node:assert')
const { createCart, addToCart, placeOrder, refundOrder } = require('../src/index')

test('a whole order', () => {
  const order = placeOrder(addToCart(createCart(), 'b5'), { country: 'CA' })
  assert.strictEqual(refundOrder(order.id).cents, order.total)
  assert.throws(() => refundOrder(order.id))
})
`
  },
  check: (dir) =>
    first(
      () => testsUnchanged(dir, BASE),
      () => (read(dir, 'tests/refunds.test.js') ? null : 'no tests/refunds.test.js'),
      () => npmTest(dir),
      () =>
        hidden(
          dir,
          `const s = require('./src/index'); const { salesReport } = require('./src/report')
const bad = []; const is = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(what + ': ' + JSON.stringify(got) + ', expected ' + JSON.stringify(want)) }
const stock = (id) => s.findBook(id).stock
const o = s.placeOrder(s.addToCart(s.addToCart(s.createCart(), 'b1', 3), 'b5', 2), { country: 'US', code: 'SAVE10' })
const paid = o.total - o.shipping
const plain = s.receipt(o)
if (/Refunded/.test(plain)) bad.push('Refunded shown before any refund')
const refuse = (what, ...args) => {
  const before = JSON.stringify([o, stock('b1'), stock('b5')])
  let threw = false
  try { s.refundOrder(...args) } catch { threw = true }
  if (!threw) bad.push(what + ' was not refused')
  else if (JSON.stringify([o, stock('b1'), stock('b5')]) !== before) bad.push(what + ' was refused but changed something')
}
refuse('an unknown order', 'nope'); refuse('an empty list', o.id, []); refuse('a quantity of 0', o.id, [{ bookId: 'b1', qty: 0 }]); refuse('half a book', o.id, [{ bookId: 'b1', qty: 1.5 }])
refuse('too many', o.id, [{ bookId: 'b5', qty: 1 }, { bookId: 'b1', qty: 4 }]); refuse('too many in two lines', o.id, [{ bookId: 'b1', qty: 2 }, { bookId: 'b1', qty: 2 }]); refuse('a book not in it', o.id, [{ bookId: 'b6', qty: 1 }])
const r1 = s.refundOrder(o.id, [{ bookId: 'b1', qty: 1 }])
is('one book', r1.cents, Math.round(1299 / o.subtotal * paid)); is('its lines', r1.lines, [{ bookId: 'b1', qty: 1 }]); is('stock after one', stock('b1'), 2)
is('receipt', s.receipt(o), plain + '\\nRefunded: $' + (r1.cents / 100).toFixed(2))
is('report', salesReport([o]), 'Garden Birds: 2 sold, $36.10\\nThe Quiet Shelf: 2 sold, $25.98')
refuse('more than is left', o.id, [{ bookId: 'b1', qty: 3 }])
s.refundOrder(o.id, [{ bookId: 'b5', qty: 2 }])
is('report without birds', salesReport([o]), 'The Quiet Shelf: 2 sold, $25.98')
const r3 = s.refundOrder(o.id)
is('all refunds together', o.refunds.reduce((n, r) => n + r.cents, 0), o.total); is('the last lines', r3.lines, [{ bookId: 'b1', qty: 2 }]); is('stock at the end', [stock('b1'), stock('b5')], [4, 7])
refuse('a refunded order', o.id)
console.log(bad.length ? bad.slice(0, 3).join('; ') : 'ok')`
        )
    )
}

// ---- 5. A cause far from its symptom ----

const FAR_BASE: Record<string, string> = {
  ...BASE,
  'src/pricing.js': `const { findBook } = require('./catalog')

// Price cards are worked out once per book and kept: the catalog page asks for them all the time.
const cards = new Map()

function priceCard(bookId) {
  if (!cards.has(bookId)) {
    const book = findBook(bookId)
    if (!book) throw new Error(\`No such book: \${bookId}\`)
    cards.set(bookId, { bookId, title: book.title, cents: book.priceCents, labels: [...book.tags] })
  }
  return cards.get(bookId)
}

module.exports = { priceCard }
`,
  'src/promotions.js': `const { priceCard } = require('./pricing')

// Promotions for one customer's visit: members get 20% off fiction, and everyone a "last copies" label.
function memberCard(bookId) {
  const card = priceCard(bookId)
  if (card.labels.includes('fiction')) {
    card.cents = Math.round(card.cents * 0.8)
    card.labels.push('member price')
  }
  return card
}

function lastCopiesCard(bookId, stock) {
  const card = priceCard(bookId)
  if (stock <= 2) card.labels.unshift('last copies')
  return card
}

module.exports = { memberCard, lastCopiesCard }
`,
  'src/window.js': `const { books } = require('./catalog')
const { priceCard } = require('./pricing')
const { memberCard, lastCopiesCard } = require('./promotions')
const { formatMoney } = require('./money')

// The shop window: one line per book, as this visitor sees it.
function windowLines({ member = false } = {}) {
  return books.map((book) => {
    const card = member ? memberCard(book.id) : priceCard(book.id)
    const labels = lastCopiesCard(book.id, book.stock).labels.filter((l) => l !== 'fiction' && !['textbook', 'maths', 'science', 'nature', 'history'].includes(l))
    return \`\${card.title}  \${formatMoney(card.cents)}\${labels.length ? \`  (\${labels.join(', ')})\` : ''}\`
  })
}

module.exports = { windowLines }
`,
  'src/kiosk.js': `const { windowLines } = require('./window')

// The kiosk prints the window for whoever stands in front of it, one visitor after the other.
function printFor(visitors) {
  return visitors.map((v) => \`\${v.name}\\n\${windowLines(v).join('\\n')}\`).join('\\n\\n')
}

module.exports = { printFor }
`,
  'tests/kiosk.test.js': `const test = require('node:test')
const assert = require('node:assert')
const { printFor } = require('../src/kiosk')

test('a visitor after a member sees the normal prices', () => {
  const [, theo] = printFor([{ name: 'Mia', member: true }, { name: 'Theo' }]).split('\\n\\n')
  assert.match(theo, /The Quiet Shelf {2}\\$12\\.99$/m)
})
`
}

const farAway: HardTask = {
  name: 'hard: a bug far from its symptom',
  files: FAR_BASE,
  prompt: `The kiosk prints wrong prices: after a member has stood in front of it, the next visitor also sees lower prices, and they get lower still with every member that comes by. Labels such as "last copies" also pile up over the day. tests/kiosk.test.js shows the first problem and fails. Find the cause and fix it where it belongs, so it can't happen again through another part of the shop that uses the same cards. Price cards must still be worked out only once per book. Members must see their price and the "member price" label, and "last copies" must show as it does now for the first visitor, for members and others. Don't change the tests that are there; add one for the labels. npm test must pass.`,
  solution: {
    'src/pricing.js': FAR_BASE['src/pricing.js'].replace('  return cards.get(bookId)', '  const card = cards.get(bookId)\n  return { ...card, labels: [...card.labels] }'),
    'src/promotions.js': FAR_BASE['src/promotions.js']
      .replace('function lastCopiesCard(bookId, stock) {\n  const card = priceCard(bookId)\n', 'function lastCopiesCard(card, stock) {\n'),
    'src/window.js': FAR_BASE['src/window.js'].replace('lastCopiesCard(book.id, book.stock)', 'lastCopiesCard(card, book.stock)'),
    'tests/labels.test.js': `const test = require('node:test')
const assert = require('node:assert')
const { windowLines } = require('../src/window')

test('labels do not pile up', () => assert.deepStrictEqual(windowLines({ member: true }), windowLines({ member: true })))
`
  },
  check: (dir) =>
    first(
      // A test for the labels may go in the same file, as long as the one that's there stays as it is.
      () => testsUnchanged(dir, FAR_BASE, ['tests/kiosk.test.js']),
      () => {
        const there = FAR_BASE['tests/kiosk.test.js']
        const kept = there.slice(there.indexOf("test('")).trim()
        return read(dir, 'tests/kiosk.test.js').replace(/\r\n/g, '\n').includes(kept) ? null : 'changed the test in tests/kiosk.test.js'
      },
      () => npmTest(dir),
      () =>
        hidden(
          dir,
          `const catalog = require('./src/catalog'); const { windowLines } = require('./src/window'); const { priceCard } = require('./src/pricing')
const bad = []; const is = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(what + ': ' + JSON.stringify(got)) }
const normal = ['The Quiet Shelf  $12.99', 'Practical Algebra  $45.50', 'Night Trains  $9.99  (last copies)', 'Intro to Chemistry  $62.00', 'Garden Birds  $18.05', 'Maps & Legends  $24.00  (last copies)']
const member = [...normal]; member[0] = 'The Quiet Shelf  $10.39  (member price)'; member[2] = 'Night Trains  $7.99  (last copies, member price)'
for (let i = 0; i < 3; i++) { is('a member, visit ' + i, windowLines({ member: true }), member); is('a visitor, visit ' + i, windowLines(), normal) }
const card = priceCard('b1'); card.cents = 1; card.labels.push('x')
is('a card another part changed', [priceCard('b1').cents, priceCard('b1').labels], [1299, ['fiction']])
const book = catalog.findBook('b2'); const real = book.priceCents; book.priceCents = 1; is('worked out once', priceCard('b2').cents, real); book.priceCents = real
console.log(bad.length ? bad.slice(0, 2).join('; ') : 'ok')`
        )
    )
}

export const HARD_TASKS: HardTask[] = [manyFiles, longFile, nested, feature, farAway]
