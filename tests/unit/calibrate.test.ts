import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scoreRuns, suggestFaders, type CalibrateAgent, type CalibrateRun } from '@shared/calibrate'
import { DEFAULT_FADERS, faderProblem } from '@shared/balance'

const run = (agent: CalibrateAgent, size: 'small' | 'real', pass: boolean, seconds = 30, extra: Partial<CalibrateRun> = {}): CalibrateRun => ({
  agent,
  task: `${size} task`,
  size,
  run: 1,
  pass,
  seconds,
  tokens: 10_000,
  timedOut: false,
  carriedOn: false,
  ...extra
})

const many = (n: number, make: (i: number) => CalibrateRun): CalibrateRun[] => Array.from({ length: n }, (_, i) => make(i))

test('scoreRuns: pass rate, median and worst time per agent and size', () => {
  const scores = scoreRuns([run('codex', 'small', true, 10), run('codex', 'small', false, 30), run('codex', 'small', true, 20), run('codex', 'real', true, 50)])
  const small = scores.find((s) => s.agent === 'codex' && s.size === 'small')
  assert.deepEqual({ passed: small?.passed, total: small?.total, median: small?.medianSeconds, max: small?.maxSeconds }, { passed: 2, total: 3, median: 20, max: 30 })
  assert.equal(scores.find((s) => s.size === 'real')?.passed, 1)
})

test('scoreRuns keeps Cline models apart', () => {
  const scores = scoreRuns([run('cline', 'small', true, 10, { model: 'a' }), run('cline', 'small', false, 10, { model: 'b' })])
  assert.equal(scores.length, 2)
})

test('suggestFaders: the 2026-11-30 calibration keeps the local model on simple hand-offs', () => {
  const runs = [
    ...many(20, () => run('codex', 'small', true, 45)),
    ...many(20, () => run('cline', 'small', true, 25)),
    ...many(10, (i) => run('local', 'small', true, i === 0 ? 123 : 22)),
    ...many(10, (i) => run('local', 'real', i < 6, 87))
  ]
  const { faders, why } = suggestFaders(runs, { claude: 2, codex: 1, cline: 1, local: 0 })
  assert.deepEqual(faders, { claude: 2, codex: 3, cline: 3, local: 3 })
  assert.match(why.local, /real-size 6\/10/)
  assert.match(why.claude, /left as it is/)
})

test('suggestFaders: the local model goes to background jobs when the agreed rule fails', () => {
  const slow = suggestFaders([...many(5, () => run('local', 'small', true, 200))], DEFAULT_FADERS)
  assert.equal(slow.faders.local, 0)
  assert.match(slow.why.local, /3 minutes or more/)
  const failing = suggestFaders([...many(3, () => run('local', 'small', true)), ...many(2, () => run('local', 'small', false))], DEFAULT_FADERS)
  assert.equal(failing.faders.local, 0)
  const timedOut = suggestFaders([...many(5, () => run('local', 'small', true)), run('local', 'real', false, 900, { timedOut: true })], DEFAULT_FADERS)
  assert.equal(timedOut.faders.local, 0)
})

test('suggestFaders: pass rate sets Codex and Cline, a timeout costs a step, unmeasured stay put', () => {
  const { faders } = suggestFaders([...many(7, () => run('cline', 'real', true)), ...many(3, () => run('cline', 'real', false))], { ...DEFAULT_FADERS, codex: 4 })
  assert.equal(faders.cline, 2)
  assert.equal(faders.codex, 4, 'Codex was not measured')
  const out = suggestFaders([...many(9, () => run('cline', 'real', true)), run('cline', 'real', false, 900, { timedOut: true })], DEFAULT_FADERS)
  assert.equal(out.faders.cline, 2)
})

test('suggestFaders never suggests faders the equalizer refuses', () => {
  const { faders } = suggestFaders(many(5, () => run('codex', 'small', false)), { claude: 0, codex: 3, cline: 3, local: 3 })
  assert.equal(faderProblem(faders), null)
  assert.ok(faders.codex + faders.cline + faders.local >= 1, 'someone leads with Claude off')
  // Everyone failing: one is kept on (Codex), as the equalizer won't take them all off.
  const none = suggestFaders([...many(5, () => run('codex', 'small', false)), ...many(5, () => run('cline', 'small', false)), ...many(5, () => run('local', 'small', false))], { claude: 0, codex: 3, cline: 3, local: 3 })
  assert.equal(faderProblem(none.faders), null)
})
