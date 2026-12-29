import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nearestText, placesOf } from '../../src/main/local/editHelp'

const RULE = (name: string, base: number): string => `function rule${name}(order) {\r\n\tlet cents = ${base}\r\n\tif (order.value > 9000) {\r\n\t\tcents = 0\r\n\t}\r\n\treturn cents\r\n}\r\n`

test('the closest text: found with its lines, as the file has it', () => {
  const file = RULE('NO', 1200) + RULE('SE', 1300) + RULE('DK', 1400)
  const help = nearestText(file, 'function ruleSE(order) {\n\tlet cents = 1350\n\tif (order.value > 9000) {')
  assert.match(help, /closest text is at lines 8-10\. The file has:\nfunction ruleSE\(order\) \{\n\tlet cents = 1300\n/)
})

test('the closest text: says when only spacing or quotes differ', () => {
  assert.match(nearestText('a()\n\tgo(1)\nb()\n', '    go(1)'), /line 2 \(only its spacing, tabs or quotes differ from yours\)\. The file has:\n\tgo\(1\)/)
  assert.match(nearestText('say(\u201chello there\u201d)\n', 'say("hello there")'), /line 1 \(only its spacing/)
})

test('the closest text: says when other places are just as close', () => {
  const file = RULE('NO', 1200) + RULE('SE', 1300) + RULE('DK', 1400)
  assert.match(nearestText(file, '    if (order.value > 9000) {\n        cents = 0'), /lines 3-4, and 2 other places are just as close/)
})

test('the closest text: nothing when nothing is close, or there is too little to go by', () => {
  assert.equal(nearestText('one\ntwo\nthree\n', 'completely different words here'), '')
  assert.equal(nearestText('if (x) {\n}\n', '}'), '')
  assert.equal(nearestText('', 'something to find'), '')
})

test('the closest text in a big file is found quickly', () => {
  const file = Array.from({ length: 5000 }, (_, i) => `const value${i} = compute(${i}, 'item ${i}') // line ${i}`).join('\n')
  const started = Date.now()
  assert.match(nearestText(file, Array.from({ length: 20 }, (_, i) => `const value${3000 + i} = compute(${3000 + i}, 'item ${3000 + i}')`).join('\n')), /lines 3001-3020/)
  assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`)
})

test('text that is there more than once: the lines it starts at', () => {
  assert.equal(placesOf('x\r\ny\r\nx\r\nz\r\nx\r\n', 'x'), '\nIt starts at lines 1, 3, 5.')
  assert.equal(placesOf('x\ny\n', 'x'), '')
  assert.match(placesOf('x\n'.repeat(20), 'x\n'), /11, 12 and more\./)
})
