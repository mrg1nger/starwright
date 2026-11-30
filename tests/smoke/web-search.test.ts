import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { askClaude, askCodex } from '../../src/main/chat/ask'
import { WEB_RULE } from '../../src/main/memory/context'

// Claude and Codex search the web on their own when an answer needs it. The question doesn't say
// "search": only the web knows the newest version of a package that changes every few days, and each
// answer is checked against what npm says now. Uses a little of each plan. (Cline can't search when
// run without a window: its "yolo" tool set has no web tools.)

const MINUTES = 60_000
const PACKAGE = '@openai/codex'
const QUESTION = `What is the newest published version of the npm package ${PACKAGE} right now? Reply with just the version number.`
const SYSTEM = `You are a helpful assistant answering in a chat.\n\n${WEB_RULE}`

async function latest(): Promise<string> {
  const res = await fetch(`https://registry.npmjs.org/${encodeURIComponent(PACKAGE).replace('%40', '@')}/latest`)
  return ((await res.json()) as { version: string }).version
}

function checkAnswer(answer: string, version: string): void {
  // Close enough: a release can land between the search and this check.
  const [major, minor] = version.split('.').map(Number)
  const found = /(\d+)\.(\d+)\.(\d+)/.exec(answer)
  assert.ok(found, answer)
  assert.equal(Number(found[1]), major, answer)
  assert.ok(Math.abs(Number(found[2]) - minor) <= 1, `${answer} (npm says ${version})`)
}

test('Claude searches the web for a current answer without being told to', { timeout: 5 * MINUTES }, async () => {
  const version = await latest()
  const answer = await askClaude({ prompt: QUESTION, cwd: mkdtempSync(join(tmpdir(), 'web-claude-')), system: SYSTEM, model: 'haiku', abort: new AbortController(), web: true })
  checkAnswer(answer.text, version)
})

test('Codex searches the web in a read-only chat', { timeout: 6 * MINUTES }, async () => {
  const version = await latest()
  const answer = await askCodex({ prompt: `${SYSTEM}\n\n${QUESTION}`, cwd: mkdtempSync(join(tmpdir(), 'web-codex-')), abort: new AbortController(), web: true })
  checkAnswer(answer.text, version)
})
