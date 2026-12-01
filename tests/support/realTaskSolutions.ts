import { REAL_TASKS } from '../../src/main/calibrate/realTasks'

// A correct solution for each real-size task (files to write over the project), so the calibration's
// free self-test can show each hidden check passes good work, not only that it fails untouched work.

const base = (task: number, file: string): string => REAL_TASKS[task].files[file]

export const REAL_SOLUTIONS: Record<string, Record<string, string>> = {
  'real: a discount code over three files': {
    'src/discounts.js': `// Discount codes: each gives the discount in cents for a subtotal in cents (and the cart's lines).
const CODES = {
  SAVE10: (subtotal) => Math.round(subtotal * 0.1),
  FIVEOFF: (subtotal) => (subtotal >= 2000 ? 500 : 0),
  STUDENT: (subtotal, lines = []) =>
    Math.round(lines.filter((l) => (l.tags || []).includes('textbook')).reduce((sum, l) => sum + l.lineCents, 0) * 0.15)
}

function discountFor(code, subtotalCents, lines = []) {
  if (!code) return 0
  const rule = CODES[String(code).trim().toUpperCase()]
  if (!rule) throw new Error(\`Unknown discount code: \${code}\`)
  return Math.min(rule(subtotalCents, lines), subtotalCents)
}

module.exports = { CODES, discountFor }
`,
    'src/checkout.js': base(0, 'src/checkout.js').replace('discountFor(code, subtotal)', 'discountFor(code, subtotal, cartLines(cart))'),
    'README.md': base(0, 'README.md').replace('- FIVEOFF:', '- STUDENT: 15% off textbooks.\n- FIVEOFF:'),
    'tests/checkout.test.js': `${base(0, 'tests/checkout.test.js')}
test('STUDENT takes 15% off textbooks only', () => {
  const cart = addToCart(addToCart(createCart(), 'b2'), 'b1')
  assert.strictEqual(totals(cart, { code: 'STUDENT', country: 'US' }).discount, 683)
})
`
  },
  'real: a bug two files away from the test': {
    'src/validate.js': base(0, 'src/validate.js')
  },
  'real: tests that catch bugs': {
    'tests/discounts.test.js': `const test = require('node:test')
const assert = require('node:assert')
const { discountFor } = require('../src/discounts')

test('SAVE10', () => assert.strictEqual(discountFor('SAVE10', 2599), 260))
test('FIVEOFF from exactly $20', () => {
  assert.strictEqual(discountFor('FIVEOFF', 2000), 500)
  assert.strictEqual(discountFor('FIVEOFF', 1999), 0)
})
test('any letter case', () => assert.strictEqual(discountFor(' save10 ', 1000), 100))
test('no code, unknown code', () => {
  assert.strictEqual(discountFor(undefined, 1000), 0)
  assert.throws(() => discountFor('NOPE', 1000))
})
`
  },
  'real: remove duplicated money formatting': {
    'src/orders.js': base(0, 'src/orders.js')
      .replace("const log = require('./log')", "const log = require('./log')\nconst { formatMoney } = require('./money')")
      .replace(/function formatCents\(cents\) \{\n {2}return '\$' \+ \(cents \/ 100\)\.toFixed\(2\)\n\}\n\n/, '')
      .replace(/formatCents\(/g, 'formatMoney('),
    'src/report.js': base(0, 'src/report.js')
      .replace(/function dollars\(cents\) \{[\s\S]*?\n\}\n/, "const { formatMoney } = require('./money')\n")
      .replace('dollars(r.cents)', 'formatMoney(r.cents)')
  },
  'real: fix the catalog page': {
    'public/app.js': `// The catalog page. Runs in the browser; renderBook and renderCatalog are also exported for Node.
function price(cents) {
  return '$' + Math.floor(cents / 100) + '.' + String(cents % 100).padStart(2, '0')
}

function escape(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function renderBook(book) {
  const action = book.stock > 0 ? \`<button data-id="\${escape(book.id)}">Add to cart</button>\` : '<span class="soldout">Out of stock</span>'
  return \`<li class="book"><h3>\${escape(book.title)}</h3><p class="author">\${escape(book.author)}</p><p class="price">\${price(book.priceCents)}</p>\${action}</li>\`
}

function renderCatalog(books) {
  return \`<ul class="catalog">\${books.map(renderBook).join('')}</ul>\`
}

if (typeof module !== 'undefined') module.exports = { renderBook, renderCatalog }
else document.getElementById('catalog').innerHTML = renderCatalog(window.BOOKS || [])
`
  }
}
