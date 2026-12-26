import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AppSettings } from '@shared/types'
import {
  DEFAULT_FADERS,
  FADER_PRESETS,
  claudeAtZero,
  faderProblem,
  fadersOf,
  leanFromFaders,
  orderByFaders,
  likelyHelper,
  presetOf,
  workModeOf
} from '@shared/balance'
import { chooseRoutes, planHandoffNote, routeMessage } from '../../src/main/orchestrator/routing'
import { requestClassifier } from '../../src/main/orchestrator/classifier'

const all = { codex: true, api: true, local: true }

test('an old slider position carries over as Manual faders that lean the same way', () => {
  assert.equal(workModeOf({ agentBalance: 'auto' }), 'auto')
  assert.equal(workModeOf({ agentBalance: 'lean-codex' }), 'manual')
  assert.equal(workModeOf({ agentBalance: 'lean-codex', workMode: 'auto' }), 'auto', 'a saved mode wins')
  for (const [step, lean] of [['claude', -2], ['lean-claude', -1], ['balanced', 0], ['lean-codex', 1], ['codex', 2]] as const) {
    assert.equal(leanFromFaders(fadersOf({ agentBalance: step }), all), lean, step)
  }
  assert.deepEqual(fadersOf({ agentBalance: 'auto' }), DEFAULT_FADERS)
  assert.deepEqual(fadersOf({ workFaders: { claude: 9, codex: -1 } as never }), { claude: 4, codex: 0, api: 3, local: 3 }, 'kept in range')
})

test('Claude can be Off, but only with someone there to lead', () => {
  assert.ok(faderProblem({ claude: 0, codex: 0, api: 0, local: 0 }))
  assert.equal(faderProblem({ claude: 0, codex: 0, api: 4, local: 4 }), null, 'API model or the local model can lead')
  assert.equal(faderProblem({ claude: 0, codex: 1, api: 0, local: 0 }), null)
  assert.ok(claudeAtZero({ workMode: 'manual', workFaders: { claude: 0, codex: 3, api: 3, local: 3 } }))
  assert.ok(!claudeAtZero({ workMode: 'auto', workFaders: { claude: 0, codex: 3, api: 3, local: 3 } }), 'Auto ignores the faders')
  assert.ok(claudeAtZero({ workMode: 'manual', workFaders: { claude: 0, codex: 0, api: 3, local: 3 } }), 'API leads')
  assert.ok(!claudeAtZero({ workMode: 'manual', workFaders: { claude: 0, codex: 0, api: 0, local: 0 } }), 'never with nobody to lead')
})

test("how much Claude hands off comes from the strongest helper that can take work", () => {
  assert.equal(leanFromFaders({ claude: 3, codex: 3, api: 3, local: 3 }, all), 0)
  assert.equal(leanFromFaders({ claude: 1, codex: 4, api: 0, local: 0 }, all), 2)
  assert.equal(leanFromFaders({ claude: 2, codex: 4, api: 0, local: 0 }, { codex: false, api: true, local: true }), -2, 'Codex not there, others off')
  assert.equal(leanFromFaders({ claude: 2, codex: 0, api: 0, local: 4 }, all), 0, 'the local model counts for at most Sometimes')
})

test('the faders reorder hand-offs within the roles each agent can take', () => {
  const f = { claude: 2, codex: 1, api: 4, local: 2 }
  assert.deepEqual(orderByFaders(['local', 'api', 'codex'], f, 'simple'), ['api', 'local', 'codex'])
  assert.deepEqual(orderByFaders(['codex', 'api', 'local'], { ...f, local: 4 }, 'moderate'), ['api', 'codex', 'local'], 'local stays last above simple')
  assert.deepEqual(orderByFaders(['codex', 'api'], { ...f, api: 0 }, 'hard'), ['codex'], 'Off means never')
  const pick = (difficulty: 'simple' | 'moderate' | 'hard', faders = f, asked?: 'codex' | 'api' | 'local') =>
    chooseRoutes({ difficulty, kind: 'feature', available: all, codexLow: false, faders, asked })
  assert.deepEqual(pick('simple', DEFAULT_FADERS), ['local', 'api', 'codex'], 'equal faders keep the usual order')
  assert.deepEqual(pick('hard', { claude: 2, codex: 3, api: 3, local: 4 }), ['codex', 'api'], 'never the local model for hard work')
  assert.deepEqual(pick('simple', { ...f, local: 0 }, 'local'), ['api', 'codex'], 'an agent switched off is not used even when asked for')
})

test('equal faders share the work: the agent used least lately goes first', () => {
  const even = { claude: 1, codex: 3, api: 3, local: 3 }
  const pick = (difficulty: 'simple' | 'moderate' | 'hard', used?: Record<string, number>) =>
    chooseRoutes({ difficulty, kind: 'feature', available: all, codexLow: false, faders: even, used })
  assert.deepEqual(pick('moderate', { codex: 8, api: 0 }), ['api', 'codex', 'local'], '3/3/3 sent every hand-off to Codex before')
  assert.deepEqual(pick('hard', { codex: 2, api: 5 }), ['codex', 'api'])
  assert.deepEqual(pick('hard', { codex: 9, api: 0 }), ['codex', 'api'], "hard work isn't shared out: Codex first (API model ran out of time on it)")
  assert.deepEqual(pick('moderate'), ['codex', 'api', 'local'], 'no record: the usual order')
  assert.deepEqual(pick('simple', { local: 9, api: 1, codex: 4 }), ['api', 'codex', 'local'])
  assert.deepEqual(
    chooseRoutes({ difficulty: 'moderate', kind: 'feature', available: all, codexLow: false, faders: { ...even, codex: 4 }, used: { codex: 50 } }),
    ['codex', 'api', 'local'],
    'a higher fader still wins over how much it was used'
  )
})

test('presets are recognised, and none breaks the rules', () => {
  for (const p of FADER_PRESETS) {
    assert.equal(faderProblem(p.faders), null, p.id)
    assert.equal(presetOf({ ...p.faders })?.id, p.id)
  }
  assert.equal(presetOf({ claude: 2, codex: 1, api: 1, local: 1 }), undefined)
})

test("routing follows the faders on Manual: who's named, and how hard Claude leans", async () => {
  const base = { smartRouting: false, aiRouting: false, agentBalance: 'auto', claudeModel: null, workMode: 'manual' } as unknown as AppSettings
  const ready = { apiReady: true, localReady: true }
  const helpersOff = await routeMessage('Build a settings page with a dark mode toggle', { ...base, workFaders: { claude: 4, codex: 0, api: 0, local: 0 } }, ready)
  assert.doesNotMatch(helpersOff.note ?? '', /run_subtask/, 'nobody to hand to')
  assert.match(helpersOff.detail ?? '', /faders: Claude 4 · Codex 0/)

  const label = await routeMessage('Build a settings page with a dark mode toggle', { ...base, workFaders: { claude: 1, codex: 3, api: 3, local: 3 } }, { ...ready, used: { codex: 8 } })
  assert.equal(label.label, 'The API model', 'the tag names who a hand-off would go to now, not always Codex')
  assert.doesNotMatch(`${label.reason}`, /Codex/)

  const clineOnly = await routeMessage('Build a settings page with a dark mode toggle', { ...base, workFaders: { claude: 1, codex: 0, api: 4, local: 0 } }, ready)
  assert.match(clineOnly.note ?? '', /the API model/)
  assert.doesNotMatch(clineOnly.note ?? '', /Codex,|or Codex|the local model \(free/, 'Codex and the local model are off')
})

test('plan steps say who they would likely go to, and planning is told how much to hand off', async () => {
  const freeFirst = { workMode: 'manual' as const, workFaders: { claude: 2, codex: 2, api: 3, local: 4 } }
  assert.equal(likelyHelper('simple', freeFirst, all), 'local')
  assert.equal(likelyHelper('moderate', freeFirst, all), 'api')
  assert.equal(likelyHelper('hard', freeFirst, all), 'api')
  assert.equal(likelyHelper('simple', freeFirst, { codex: true, api: false, local: false }), 'codex')
  assert.equal(likelyHelper('moderate', { workMode: 'auto' }, all), 'codex', 'Auto: the usual order')

  const lots = planHandoffNote(1, all, freeFirst.workFaders)
  assert.match(lots, /scaffolding, boilerplate, tests and docs included/)
  assert.match(lots, /favour the free local model and the API model for simple work/)
  assert.match(planHandoffNote(-1, all), /only clearly separate/)
  assert.match(planHandoffNote(0, { codex: false, api: false, local: false }), /mark every step \(Claude\)/)

  const base = { smartRouting: false, aiRouting: false, agentBalance: 'auto', claudeModel: null, ...freeFirst } as unknown as AppSettings
  const planned = await routeMessage('Plan a Hyper-V MCP server', base, { apiReady: true, localReady: true, notQuick: true, planning: true })
  assert.match(planned.note ?? '', /For the plan:/)
  const built = await routeMessage('Plan a Hyper-V MCP server', base, { apiReady: true, localReady: true, notQuick: true })
  assert.doesNotMatch(built.note ?? '', /For the plan:/, 'only while planning')
})

test("Claude's fader at its lowest stops the step up to Opus for complex requests", async (t) => {
  // Stands in for the Haiku judge (the keyword rules never call a request complex).
  t.mock.method(requestClassifier, 'classify', async () => ({ size: 'complex', codex: 'most', reason: 'big build' }))
  const base = { smartRouting: true, aiRouting: true, agentBalance: 'auto', claudeModel: 'sonnet', stepUpForComplex: true, workMode: 'manual' } as unknown as AppSettings
  const ready = { apiReady: true, localReady: true, notQuick: true, used: {} }
  const low = await routeMessage('Build the whole inventory system', { ...base, workFaders: { claude: 1, codex: 3, api: 3, local: 3 } }, ready)
  const high = await routeMessage('Build the whole inventory system', { ...base, workFaders: { claude: 3, codex: 3, api: 3, local: 3 } }, ready)
  assert.equal(high.size, 'complex')
  assert.equal(high.model, 'opus')
  assert.notEqual(low.model, 'opus')
})
