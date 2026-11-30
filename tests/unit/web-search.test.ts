import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decideToolCall, type ClinePolicy } from '../../src/main/cline/hookPolicy'
import { codexWebSearchArgs } from '../../src/main/cli/codexExec'
import { WEB_TOOLS } from '../../src/main/chat/ask'
import { WEB_RULE } from '../../src/main/memory/context'
import { getSettings, updateSettings } from '../../src/main/settings/store'

test('web search is on by default', () => {
  assert.equal(getSettings().webSearch, true)
})

test("Codex's web search: live, off, or its own default", () => {
  assert.deepEqual(codexWebSearchArgs(true), ['-c', 'web_search="live"'])
  assert.deepEqual(codexWebSearchArgs(false), ['-c', 'web_search="disabled"'])
  assert.deepEqual(codexWebSearchArgs(undefined), [])
})

test("Cline's web tools stay refused in every mode", () => {
  for (const mode of ['build', 'review', 'helper'] as const) {
    const policy: ClinePolicy = { mode, projectPath: process.cwd() }
    for (const name of ['web_search', 'fetch_web_content']) {
      assert.equal(decideToolCall(policy, { name, input: { query: 'x' } }).allow, false, `${mode} ${name}`)
    }
  }
})

test('Claude gets the two web tools and is told when to use them', () => {
  assert.deepEqual(WEB_TOOLS, ['WebSearch', 'WebFetch'])
  assert.match(WEB_RULE, /without asking/)
  assert.match(WEB_RULE, /Don't search for what you already know/)
  updateSettings({ webSearch: false })
  assert.equal(getSettings().webSearch, false)
  updateSettings({ webSearch: true })
})
