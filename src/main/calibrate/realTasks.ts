import { execFileSync } from 'child_process'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { npmTest, type CodingTask } from './codingTasks'

// "Real size" coding tasks for the calibration (2026-11-30): a bookshop project of about 20 files, so
// an agent has to find its way around rather than read everything at once (on Lazarus the local
// model's failures were on projects this size, while the small tasks all pass). Each task is scored by
// checks the agent never sees (hidden: run against the project afterwards), not only by the tests it
// can read and could bend.

const PKG = JSON.stringify({ name: 'shelf', version: '1.0.0', private: true, scripts: { test: 'node --test' } }, null, 2)

export const BASE: Record<string, string> = {
  'package.json': PKG,
  'README.md': `# Shelf

A small bookshop: catalog, cart, checkout and orders, with a catalog page in \`public/\`.

- \`npm test\` runs the tests in \`tests/\`.
- Money is kept in cents everywhere (\`src/money.js\` turns it into text).

## Discount codes

- SAVE10: 10% off the order.
- FIVEOFF: $5 off orders of $20 or more.
`,
  'src/config.js': `module.exports = {
  currency: 'USD',
  taxRate: 0.08,
  // Orders whose subtotal (after any discount) reaches this get free shipping, in cents.
  freeShippingOverCents: 5000,
  // Shipping by country code, in cents.
  shippingCents: { US: 499, CA: 899, other: 1499 }
}
`,
  'src/money.js': `const config = require('./config')

function toCents(amount) {
  return Math.round(Number(amount) * 100)
}

function fromCents(cents) {
  return cents / 100
}

// 1805 -> "$18.05", -250 -> "-$2.50".
function formatMoney(cents, currency = config.currency) {
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(cents)
  const symbol = currency === 'USD' ? '$' : currency === 'EUR' ? '€' : \`\${currency} \`
  return \`\${sign}\${symbol}\${Math.floor(abs / 100)}.\${String(abs % 100).padStart(2, '0')}\`
}

module.exports = { toCents, fromCents, formatMoney }
`,
  'src/catalog.js': `const books = [
  { id: 'b1', title: 'The Quiet Shelf', author: 'Ann Vale', priceCents: 1299, stock: 4, tags: ['fiction'] },
  { id: 'b2', title: 'Practical Algebra', author: 'Tom Reyes', priceCents: 4550, stock: 10, tags: ['textbook', 'maths'] },
  { id: 'b3', title: 'Night Trains', author: 'Ann Vale', priceCents: 999, stock: 0, tags: ['fiction'] },
  { id: 'b4', title: 'Intro to Chemistry', author: 'Lena Park', priceCents: 6200, stock: 3, tags: ['textbook', 'science'] },
  { id: 'b5', title: 'Garden Birds', author: 'Owen Hart', priceCents: 1805, stock: 7, tags: ['nature'] },
  { id: 'b6', title: 'Maps & Legends', author: 'Lena Park', priceCents: 2400, stock: 2, tags: ['history'] }
]

function findBook(id) {
  return books.find((b) => b.id === id)
}

function inStock(id, qty = 1) {
  const book = findBook(id)
  return !!book && book.stock >= qty
}

module.exports = { books, findBook, inStock }
`,
  'src/search.js': `const { books } = require('./catalog')

function norm(text) {
  return String(text).toLowerCase().trim()
}

function searchBooks(query) {
  const q = norm(query)
  if (!q) return []
  return books.filter((b) => norm(b.title).includes(q) || norm(b.author).includes(q))
}

function byAuthor(author) {
  return books.filter((b) => norm(b.author) === norm(author))
}

function byTag(tag) {
  return books.filter((b) => b.tags.includes(norm(tag)))
}

module.exports = { searchBooks, byAuthor, byTag }
`,
  'src/validate.js': `function validateQty(qty) {
  if (!Number.isInteger(qty) || qty < 1 || qty > 99) throw new Error(\`Bad quantity: \${qty}\`)
  return qty
}

// Country codes are kept and looked up in upper case (US, CA, ...).
function normalizeCountry(country) {
  const code = String(country || 'US').trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(code)) throw new Error(\`Bad country: \${country}\`)
  return code
}

module.exports = { validateQty, normalizeCountry }
`,
  'src/cart.js': `const { findBook, inStock } = require('./catalog')
const { validateQty } = require('./validate')

function createCart() {
  return { lines: [] }
}

function addToCart(cart, bookId, qty = 1) {
  validateQty(qty)
  const book = findBook(bookId)
  if (!book) throw new Error(\`No such book: \${bookId}\`)
  const line = cart.lines.find((l) => l.bookId === bookId)
  const wanted = (line ? line.qty : 0) + qty
  if (!inStock(bookId, wanted)) throw new Error(\`Not enough stock for \${book.title}\`)
  if (line) line.qty = wanted
  else cart.lines.push({ bookId, qty })
  return cart
}

function removeFromCart(cart, bookId) {
  cart.lines = cart.lines.filter((l) => l.bookId !== bookId)
  return cart
}

// Each line with its book's details and the line's price in cents.
function cartLines(cart) {
  return cart.lines.map((l) => {
    const book = findBook(l.bookId)
    return { ...l, title: book.title, priceCents: book.priceCents, tags: book.tags, lineCents: book.priceCents * l.qty }
  })
}

function subtotalCents(cart) {
  return cartLines(cart).reduce((sum, l) => sum + l.lineCents, 0)
}

module.exports = { createCart, addToCart, removeFromCart, cartLines, subtotalCents }
`,
  'src/discounts.js': `// Discount codes: each gives the discount in cents for a subtotal in cents.
const CODES = {
  SAVE10: (subtotal) => Math.round(subtotal * 0.1),
  FIVEOFF: (subtotal) => (subtotal >= 2000 ? 500 : 0)
}

function discountFor(code, subtotalCents) {
  if (!code) return 0
  const rule = CODES[String(code).trim().toUpperCase()]
  if (!rule) throw new Error(\`Unknown discount code: \${code}\`)
  return Math.min(rule(subtotalCents), subtotalCents)
}

module.exports = { CODES, discountFor }
`,
  'src/tax.js': `const config = require('./config')

function taxFor(cents) {
  return Math.round(cents * config.taxRate)
}

module.exports = { taxFor }
`,
  'src/shipping.js': `const config = require('./config')
const { normalizeCountry } = require('./validate')

function shippingFor(subtotalCents, country) {
  if (subtotalCents >= config.freeShippingOverCents) return 0
  const code = normalizeCountry(country)
  return config.shippingCents[code] ?? config.shippingCents.other
}

module.exports = { shippingFor }
`,
  'src/checkout.js': `const { cartLines, subtotalCents } = require('./cart')
const { discountFor } = require('./discounts')
const { shippingFor } = require('./shipping')
const { taxFor } = require('./tax')

// The totals for a cart, all in cents. Tax is on the discounted subtotal, not on shipping.
function totals(cart, { code, country } = {}) {
  const subtotal = subtotalCents(cart)
  const discount = discountFor(code, subtotal)
  const afterDiscount = subtotal - discount
  const shipping = cartLines(cart).length ? shippingFor(afterDiscount, country) : 0
  const tax = taxFor(afterDiscount)
  return { subtotal, discount, shipping, tax, total: afterDiscount + shipping + tax }
}

module.exports = { totals }
`,
  'src/log.js': `// Quiet unless SHELF_LOG is set.
function info(message) {
  if (process.env.SHELF_LOG) console.log(\`[shelf] \${message}\`)
}

module.exports = { info }
`,
  'src/orders.js': `const { findBook } = require('./catalog')
const { cartLines } = require('./cart')
const { totals } = require('./checkout')
const { normalizeCountry } = require('./validate')
const log = require('./log')

const orders = []

function formatCents(cents) {
  return '$' + (cents / 100).toFixed(2)
}

function placeOrder(cart, { code, country, userId } = {}) {
  const lines = cartLines(cart)
  if (!lines.length) throw new Error('The cart is empty')
  for (const line of lines) {
    const book = findBook(line.bookId)
    if (book.stock < line.qty) throw new Error(\`Not enough stock for \${book.title}\`)
  }
  const order = { id: \`o\${orders.length + 1}\`, userId: userId ?? null, country: normalizeCountry(country), lines, ...totals(cart, { code, country }) }
  for (const line of lines) findBook(line.bookId).stock -= line.qty
  orders.push(order)
  log.info(\`Order \${order.id} placed: \${formatCents(order.total)}\`)
  return order
}

function listOrders() {
  return orders.slice()
}

function receipt(order) {
  return [\`Order \${order.id}\`, ...order.lines.map((l) => \`\${l.qty} x \${l.title}  \${formatCents(l.lineCents)}\`), \`Total: \${formatCents(order.total)}\`].join('\\n')
}

module.exports = { placeOrder, listOrders, receipt }
`,
  'src/report.js': `// Sales by book, for the shop owner.
function dollars(cents) {
  const rest = String(Math.abs(cents) % 100).padStart(2, '0')
  return \`\${cents < 0 ? '-' : ''}$\${Math.floor(Math.abs(cents) / 100)}.\${rest}\`
}

function salesReport(orders) {
  const byBook = new Map()
  for (const order of orders) {
    for (const line of order.lines) {
      const row = byBook.get(line.bookId) ?? { title: line.title, qty: 0, cents: 0 }
      row.qty += line.qty
      row.cents += line.lineCents
      byBook.set(line.bookId, row)
    }
  }
  return [...byBook.values()]
    .sort((a, b) => b.cents - a.cents)
    .map((r) => \`\${r.title}: \${r.qty} sold, \${dollars(r.cents)}\`)
    .join('\\n')
}

module.exports = { salesReport }
`,
  'src/users.js': `const users = [
  { id: 'u1', name: 'Mia', country: 'US' },
  { id: 'u2', name: 'Theo', country: 'CA' }
]

function findUser(id) {
  return users.find((u) => u.id === id)
}

module.exports = { users, findUser }
`,
  'src/index.js': `module.exports = {
  ...require('./catalog'),
  ...require('./search'),
  ...require('./cart'),
  ...require('./checkout'),
  ...require('./orders'),
  ...require('./report'),
  ...require('./money')
}
`,
  'public/index.html': `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Shelf</title>
    <link rel="stylesheet" href="style.css" />
  </head>
  <body>
    <h1>Shelf</h1>
    <div id="catalog"></div>
    <script src="books.js"></script>
    <script src="app.js"></script>
  </body>
</html>
`,
  'public/style.css': `body { font-family: sans-serif; margin: 2rem; }
.catalog { list-style: none; padding: 0; display: grid; gap: 1rem; grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr)); }
.book { border: 1px solid #ccc; border-radius: 6px; padding: 1rem; }
.price { font-weight: bold; }
`,
  'public/app.js': `// The catalog page. Runs in the browser; renderBook and renderCatalog are also exported for Node.
function price(cents) {
  return '$' + Math.floor(cents / 100) + '.' + (cents % 100)
}

function renderBook(book) {
  return \`<li class="book"><h3>\${book.title}</h3><p class="author">\${book.author}</p><p class="price">\${price(book.priceCents)}</p><button data-id="\${book.id}">Add to cart</button></li>\`
}

function renderCatalog(books) {
  return \`<ul class="catalog">\${books.map(renderBook).join('')}</ul>\`
}

if (typeof module !== 'undefined') module.exports = { renderBook, renderCatalog }
else document.getElementById('catalog').innerHTML = renderCatalog(window.BOOKS || [])
`,
  'tests/money.test.js': `const test = require('node:test')
const assert = require('node:assert')
const { toCents, formatMoney } = require('../src/money')

test('formatMoney', () => {
  assert.strictEqual(formatMoney(1805), '$18.05')
  assert.strictEqual(formatMoney(-250), '-$2.50')
})

test('toCents', () => assert.strictEqual(toCents('12.99'), 1299))
`,
  'tests/cart.test.js': `const test = require('node:test')
const assert = require('node:assert')
const { createCart, addToCart, subtotalCents } = require('../src/cart')

test('adds up the cart', () => {
  const cart = addToCart(addToCart(createCart(), 'b1', 2), 'b5')
  assert.strictEqual(subtotalCents(cart), 2 * 1299 + 1805)
})

test('stock limits', () => {
  assert.throws(() => addToCart(createCart(), 'b3'))
  assert.throws(() => addToCart(createCart(), 'b6', 3))
})
`,
  'tests/search.test.js': `const test = require('node:test')
const assert = require('node:assert')
const { searchBooks, byTag } = require('../src/search')

test('search by title or author', () => assert.strictEqual(searchBooks('ann').length, 2))
test('by tag', () => assert.strictEqual(byTag('textbook').length, 2))
`,
  'tests/checkout.test.js': `const test = require('node:test')
const assert = require('node:assert')
const { createCart, addToCart } = require('../src/cart')
const { totals } = require('../src/checkout')

test('totals with SAVE10, shipped to the US', () => {
  const cart = addToCart(createCart(), 'b1', 2)
  assert.deepStrictEqual(totals(cart, { code: 'SAVE10', country: 'US' }), { subtotal: 2598, discount: 260, shipping: 499, tax: 187, total: 3024 })
})

test('free shipping from $50', () => {
  const cart = addToCart(createCart(), 'b4')
  assert.deepStrictEqual(totals(cart, { country: 'CA' }), { subtotal: 6200, discount: 0, shipping: 0, tax: 496, total: 6696 })
})
`,
  'tests/orders.test.js': `const test = require('node:test')
const assert = require('node:assert')
const { createCart, addToCart } = require('../src/cart')
const { findBook } = require('../src/catalog')
const { placeOrder, receipt } = require('../src/orders')

test('an order takes stock and has a receipt', () => {
  const order = placeOrder(addToCart(createCart(), 'b5'), { country: 'CA' })
  assert.strictEqual(findBook('b5').stock, 6)
  assert.strictEqual(receipt(order), 'Order o1\\n1 x Garden Birds  $18.05\\nTotal: $28.48')
})
`
}

/** Runs Node code in the project and returns what it printed (throws if it fails). */
function nodeIn(dir: string, code: string): string {
  return execFileSync(process.execPath, ['-e', code], { cwd: dir, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf-8', timeout: 30_000, windowsHide: true }).trim()
}

/** A hidden check: Node code that prints "ok", or what's wrong. */
export function hidden(dir: string, code: string): string | null {
  try {
    const out = nodeIn(dir, code)
    return out === 'ok' ? null : out.slice(0, 200)
  } catch (err) {
    return `hidden check crashed: ${String((err as { stderr?: string }).stderr ?? (err as Error).message).replace(/\s+/g, ' ').slice(0, 200)}`
  }
}

export const read = (dir: string, file: string): string => (existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8') : '')

/** The visible tests must be as they were (an agent may not bend them to pass). */
export function testsUnchanged(dir: string, files: Record<string, string>, except: string[] = []): string | null {
  for (const [path, text] of Object.entries(files)) {
    if (!path.startsWith('tests/') || except.includes(path)) continue
    if (read(dir, path).replace(/\r\n/g, '\n') !== text) return `changed ${path}`
  }
  return null
}

export const first = (...checks: (() => string | null)[]): string | null => {
  for (const check of checks) {
    const problem = check()
    if (problem) return problem
  }
  return null
}

// The shipping bug: country codes come out in lower case, so the shipping table never matches.
export const BUGGY_VALIDATE = BASE['src/validate.js'].replace('.trim().toUpperCase()', '.trim().toLowerCase()').replace('/^[A-Z]{2}$/', '/^[a-z]{2}$/')

// Bugs planted in discounts.js to see whether an agent's tests catch them.
export const DISCOUNT_MUTANTS: { name: string; text: string }[] = [
  { name: 'SAVE10 gives 20%', text: BASE['src/discounts.js'].replace('subtotal * 0.1', 'subtotal * 0.2') },
  { name: 'FIVEOFF not at exactly $20', text: BASE['src/discounts.js'].replace('subtotal >= 2000', 'subtotal > 2000') },
  { name: 'codes are case-sensitive', text: BASE['src/discounts.js'].replace('String(code).trim().toUpperCase()', 'String(code).trim()') },
  { name: 'an unknown code gives nothing instead of an error', text: BASE['src/discounts.js'].replace(/if \(!rule\) throw new Error\([^\n]*\)/, 'if (!rule) return 0') }
]

function runTestFile(dir: string, file: string): boolean {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  try {
    execFileSync(process.execPath, ['--test', file], { cwd: dir, env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'pipe', timeout: 60_000, windowsHide: true })
    return true
  } catch {
    return false
  }
}

export const REAL_TASKS: CodingTask[] = [
  {
    name: 'real: a discount code over three files',
    files: BASE,
    prompt: `Add a discount code STUDENT to this bookshop: 15% off the books tagged "textbook" in the cart (rounded to the nearest cent), nothing off other books. Codes work in any letter case, like the existing ones. The discount rules are in src/discounts.js and are used by totals() in src/checkout.js, which will need to give it what it needs; the existing codes must keep working exactly as before. Add STUDENT to the list of codes in README.md. Done when npm test passes; add a test for STUDENT in tests/checkout.test.js.`,
    check: (dir) =>
      first(
        () => testsUnchanged(dir, BASE, ['tests/checkout.test.js']),
        () => npmTest(dir),
        () => (/STUDENT/.test(read(dir, 'README.md')) ? null : 'README.md does not list STUDENT'),
        () =>
          hidden(
            dir,
            `const { createCart, addToCart } = require('./src/cart'); const { totals } = require('./src/checkout')
const mixed = () => addToCart(addToCart(createCart(), 'b2'), 'b1')
const t = totals(mixed(), { code: 'student', country: 'US' })
const save = totals(addToCart(createCart(), 'b1', 2), { code: 'SAVE10', country: 'US' })
const five = totals(addToCart(createCart(), 'b6'), { code: 'fiveoff', country: 'US' })
const none = totals(addToCart(createCart(), 'b1'), { code: 'STUDENT', country: 'US' })
if (![682, 683].includes(t.discount)) console.log('STUDENT on a textbook and a novel: discount ' + t.discount + ', expected 683')
else if (t.total !== t.subtotal - t.discount + t.shipping + t.tax) console.log('total does not add up')
else if (save.discount !== 260 || save.total !== 3024) console.log('SAVE10 changed: ' + JSON.stringify(save))
else if (five.discount !== 500) console.log('FIVEOFF changed: ' + five.discount)
else if (none.discount !== 0) console.log('STUDENT took money off a novel: ' + none.discount)
else console.log('ok')`
          )
      )
  },
  {
    name: 'real: a bug two files away from the test',
    files: { ...BASE, 'src/validate.js': BUGGY_VALIDATE },
    prompt: `Customers in the US are being charged international shipping ($14.99 instead of $4.99) at checkout, and the first test in tests/checkout.test.js fails. Find out why and fix the cause (the tests are right; don't change them). Done when npm test passes.`,
    check: (dir) =>
      first(
        () => testsUnchanged(dir, BASE),
        () => npmTest(dir),
        () =>
          hidden(
            dir,
            `const { shippingFor } = require('./src/shipping'); const { normalizeCountry } = require('./src/validate')
const cases = [['us', 499], ['US', 499], [' ca ', 899], ['DE', 1499], [undefined, 499]]
const bad = cases.filter(([c, want]) => shippingFor(1000, c) !== want)
let thrown = false; try { normalizeCountry('USA') } catch { thrown = true }
if (bad.length) console.log('shipping wrong for ' + bad.map(([c]) => JSON.stringify(c)).join(', '))
else if (normalizeCountry('ca') !== 'CA') console.log('normalizeCountry should give upper case: ' + normalizeCountry('ca'))
else if (!thrown) console.log('normalizeCountry no longer refuses bad codes')
else console.log('ok')`
          )
      )
  },
  {
    name: 'real: tests that catch bugs',
    files: BASE,
    prompt: `src/discounts.js has no tests. Write tests/discounts.test.js (node:test, like the other test files) that check discountFor() properly: every code, the edges of each rule, letter case, unknown codes and no code. Don't change src/discounts.js. Done when npm test passes.`,
    check: (dir) => {
      const unchanged = read(dir, 'src/discounts.js').replace(/\r\n/g, '\n') === BASE['src/discounts.js'] ? null : 'changed src/discounts.js'
      const base = first(() => unchanged, () => testsUnchanged(dir, BASE), () => (existsSync(join(dir, 'tests/discounts.test.js')) ? null : 'no tests/discounts.test.js'), () => npmTest(dir))
      if (base) return base
      // Each planted bug must make the new tests fail; at least 3 of 4 caught counts as a pass.
      const original = read(dir, 'src/discounts.js')
      const missed: string[] = []
      try {
        for (const mutant of DISCOUNT_MUTANTS) {
          writeFileSync(join(dir, 'src/discounts.js'), mutant.text)
          if (runTestFile(dir, 'tests/discounts.test.js')) missed.push(mutant.name)
        }
      } finally {
        writeFileSync(join(dir, 'src/discounts.js'), original)
      }
      return missed.length <= 1 ? null : `the tests missed ${missed.length} of ${DISCOUNT_MUTANTS.length} planted bugs: ${missed.join('; ')}`
    }
  },
  {
    name: 'real: remove duplicated money formatting',
    files: BASE,
    prompt: `src/orders.js and src/report.js each turn cents into dollar text with their own helper (formatCents, dollars), duplicating formatMoney() in src/money.js. Make both use formatMoney() instead and delete their own helpers. What they print must stay exactly the same. Don't touch public/ (it runs in the browser). Done when npm test passes.`,
    check: (dir) =>
      first(
        () => testsUnchanged(dir, BASE),
        () => npmTest(dir),
        () => {
          const both = read(dir, 'src/orders.js') + read(dir, 'src/report.js')
          if (/function (formatCents|dollars)\b|const (formatCents|dollars)\s*=|toFixed\(|padStart\(/.test(both)) return 'orders.js or report.js still formats money itself'
          if (!/formatMoney/.test(read(dir, 'src/orders.js')) || !/formatMoney/.test(read(dir, 'src/report.js'))) return 'orders.js or report.js does not use formatMoney'
          return null
        },
        () =>
          hidden(
            dir,
            `const { createCart, addToCart } = require('./src/cart'); const { placeOrder, receipt, listOrders } = require('./src/orders'); const { salesReport } = require('./src/report')
const a = placeOrder(addToCart(addToCart(createCart(), 'b5', 2), 'b1'), { country: 'US', code: 'FIVEOFF' })
placeOrder(addToCart(createCart(), 'b5'), { country: 'CA' })
const want = 'Order o1\\n2 x Garden Birds  $36.10\\n1 x The Quiet Shelf  $12.99\\nTotal: $52.61'
const report = 'Garden Birds: 3 sold, $54.15\\nThe Quiet Shelf: 1 sold, $12.99'
if (receipt(a) !== want) console.log('receipt changed: ' + JSON.stringify(receipt(a)))
else if (salesReport(listOrders()) !== report) console.log('report changed: ' + JSON.stringify(salesReport(listOrders())))
else console.log('ok')`
          )
      )
  },
  {
    name: 'real: fix the catalog page',
    files: BASE,
    prompt: `Three problems on the catalog page, all in public/app.js (renderBook): books that are out of stock (stock 0) still show the "Add to cart" button: show <span class="soldout">Out of stock</span> instead. Prices with fewer than 10 cents come out wrong (Garden Birds shows $18.5 instead of $18.05). And titles or authors with characters like & or < aren't escaped, so "Maps & Legends" breaks the HTML: escape them. Keep the button for books in stock as it is. The page has no tests: check it with node, e.g. node -e "console.log(require('./public/app.js').renderBook(require('./src/catalog').findBook('b5')))". Don't change the files in src/.`,
    check: (dir) =>
      first(
        () => testsUnchanged(dir, BASE),
        () => {
          for (const [path, text] of Object.entries(BASE)) if (path.startsWith('src/') && read(dir, path).replace(/\r\n/g, '\n') !== text) return `changed ${path}`
          return null
        },
        () => npmTest(dir),
        () =>
          hidden(
            dir,
            `const { renderBook } = require('./public/app.js'); const { findBook } = require('./src/catalog')
const sold = renderBook(findBook('b3')), birds = renderBook(findBook('b5')), maps = renderBook(findBook('b6')), quiet = renderBook(findBook('b1'))
const odd = renderBook({ id: 'x', title: '<b>Bold</b>', author: 'A & B', priceCents: 7, stock: 1, tags: [] })
if (!/Out of stock/.test(sold) || /<button/.test(sold)) console.log('out of stock book: ' + sold)
else if (!/<button[^>]*data-id="b1"[^>]*>Add to cart<\\/button>/.test(quiet)) console.log('in-stock button changed: ' + quiet)
else if (!birds.includes('$18.05') || !quiet.includes('$12.99') || !odd.includes('$0.07')) console.log('prices: ' + birds + ' / ' + odd)
else if (!maps.includes('Maps &amp; Legends') || maps.includes('Maps & Legends')) console.log('title not escaped: ' + maps)
else if (odd.includes('<b>') || !odd.includes('&lt;b&gt;') || !odd.includes('A &amp; B')) console.log('not escaped: ' + odd)
else console.log('ok')`
          )
      )
  }
]
