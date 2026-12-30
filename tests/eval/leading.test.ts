import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import type { VibeEvent } from '@shared/types'
import { setApiKey } from '../../src/main/api/apiKey'
import { lmStudioStatus } from '../../src/main/cli/lmStudio'
import { memoryDb } from '../../src/main/memory/paths'
import { ClaudeSession } from '../../src/main/orchestrator/session'
import { runTakeover } from '../../src/main/orchestrator/takeover'
import { updateSettings } from '../../src/main/settings/store'
import { makeProject } from '../support/fixtures'

// Every leader handing a piece to every other agent, for real: small pieces, the right agent asked for by
// name each time, checked from Starwright's records and the files.
//
//   VIBEAPP_LEADING=1 npm run eval -- leading       uses plan usage (Claude, Codex) and LM Studio on this computer
//   VIBEAPP_LEADERS=codex,local                     only these leaders (claude, codex, api, local)
//
// The API model is stood in for by LM Studio's own OpenAI-style address: the same path as a paid
// service, without the money.

type Who = 'claude' | 'codex' | 'api' | 'local'
const ALL: Who[] = ['claude', 'codex', 'api', 'local']
const NAMES: Record<Who, string> = { claude: 'Claude', codex: 'Codex', api: 'the API model', local: 'the local model' }
const leaders = (process.env.VIBEAPP_LEADERS?.split(',') as Who[] | undefined) ?? ALL

after(() => setApiKey('custom', null))

for (const leader of leaders) {
  test(`${leader} leads and hands a piece to each of the others`, { timeout: 40 * 60_000 }, async (t) => {
    if (process.env.VIBEAPP_LEADING !== '1') return t.skip('uses plan usage: set VIBEAPP_LEADING=1')
    const status = await lmStudioStatus('http://localhost:1234')
    const model = status.models.find((m) => m.loaded)?.id
    assert.ok(model, 'LM Studio is running with a model loaded')
    setApiKey('custom', 'none-needed')
    updateSettings({
      claudeModel: 'sonnet', autoMemory: false, codexReview: false, localHandoffs: true, lmStudioUrl: 'http://localhost:1234', lmStudioModel: model,
      apiHandoffs: true, apiProvider: 'custom', apiUrl: 'http://localhost:1234/v1', apiModel: model, apiContext: 32_768, apiTaskLimit: 0, apiMonthlyLimit: 0,
      workMode: 'manual', workFaders: { claude: 3, codex: 3, api: 3, local: 3 }, leader
    })
    const others = ALL.filter((w) => w !== leader)
    const dir = makeProject({ 'package.json': JSON.stringify({ name: 'shapes', scripts: { test: 'node check.js' } }), 'check.js': "require('./index.js')\n", 'index.js': 'module.exports = {}\n' })
    const text = [
      'Build a small shapes module in CommonJS. Three separate pieces, each handed off with run_subtask to the agent I name (set agent to the id given), one at a time:',
      ...others.map((w) => `- ${w}.js, exporting a function area_${w}(a, b) that returns a * b: made by ${NAMES[w]} (agent "${w}").`),
      "Don't write those three files yourself. When all three are there, change index.js yourself so it exports the three functions, and run npm test."
    ].join('\n')
    const projectId = `leading-${leader}`
    const events: VibeEvent[] = []
    const started = Date.now()
    if (leader === 'claude') {
      const session = new ClaudeSession(projectId, dir)
      session.setRequestContext({ text, images: [] } as Parameters<ClaudeSession['setRequestContext']>[0])
      session.on('confirmation_request', (r: { id: string }) => session.resolveConfirmation(r.id, false))
      try {
        await new Promise<void>((done) => {
          session.on('event', (e: VibeEvent) => {
            events.push(e)
            if (e.type === 'turn_complete') done()
          })
          session.send(text)
        })
      } finally {
        session.dispose()
      }
    } else {
      await runTakeover({ projectId, projectPath: dir, text, images: [], resetsAt: null, why: 'chosen', unsandboxed: false, emit: (e) => events.push(e), signal: new AbortController().signal })
    }
    const rows = memoryDb().prepare('SELECT agent, status, checks_ok AS checks, model, brief AS prompt FROM handoffs WHERE project_id = ? ORDER BY id').all(projectId) as { agent: string; status: string; checks: number | null; model: string | null; prompt: string }[]
    console.log(`\n== ${leader} led, ${Math.round((Date.now() - started) / 1000)} s`)
    for (const r of rows) console.log(`   ${r.agent} · ${r.status} · checks ${r.checks} · ${r.model} · ${r.prompt.replace(/\s+/g, ' ').slice(0, 90)}`)
    for (const e of events) if (e.type === 'error' || (e.type === 'delegation_progress' && /^Handed to|couldn't|Undid/.test(e.note))) console.log(`   ${e.type}: ${'note' in e ? e.note : (e as { message: string }).message}`)
    const said = events.filter((e) => e.type === 'assistant_text').map((e) => (e as { text: string }).text)
    console.log(`   said: ${said.at(-1)?.slice(0, 1200).replace(/\n/g, '\n     ')}`)
    for (const w of others) {
      const row = rows.find((r) => r.agent === w && r.prompt !== text)
      assert.equal(row?.status, 'done', `${w} did its piece`)
      assert.ok(existsSync(join(dir, `${w}.js`)), `${w}.js is there`)
    }
    const index = readFileSync(join(dir, 'index.js'), 'utf8')
    for (const w of others) assert.match(index, new RegExp(`area_${w}|\\./${w}`), 'index.js has it')
  })
}
