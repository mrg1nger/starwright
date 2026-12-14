import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { clineModelFor, listClineModels, stopHostedCline } from '../../src/main/cli/clineAcp'
import { lmStudioStatus } from '../../src/main/cli/lmStudio'
import { updateSettings } from '../../src/main/settings/store'
import { CALIBRATE_TASKS, makeTaskProject, runTask, type LocalVariant } from '../../src/main/calibrate/calibrate'
import { BUGGY_VALIDATE, DISCOUNT_MUTANTS, REAL_TASKS } from '../../src/main/calibrate/realTasks'
import { scoreRuns, type CalibrateAgent, type CalibrateRun } from '@shared/calibrate'
import { REAL_SOLUTIONS } from '../support/realTaskSolutions'

// Calibration (roadmap item 4, 2026-11-30): the same coding tasks on each agent, scored by checks the
// agent never sees, to decide whether the local model keeps coding hand-offs and what each agent is
// good for. Each agent is run as a hand-off runs it (the same instructions, the 15-minute limit, one
// more go for Cline or the local model when they run out of time part-way), but alone: no fallback to
// another agent. Claude does the task itself, as the reference.
//
//   npm run eval -- calibrate                       the free self-test only (the tasks and their checks)
//   VIBEAPP_CALIBRATE=1 npm run eval -- calibrate   the real thing: uses plan usage (Claude, Codex,
//                                                   ClinePass) and a few hours, mostly the local model
//   VIBEAPP_CALIBRATE_AGENTS=codex,local            only these (claude, codex, cline, local)
//   VIBEAPP_CALIBRATE_RUNS=1                        each task once (default twice)
//   VIBEAPP_CALIBRATE_CLINE_MODELS=a,b              Cline's models (default: its hand-off model, Kimi and deepseek)
//   VIBEAPP_CALIBRATE_LOCAL=off|think               the local model without sending work back, or with
//                                                   thinking while it fixes (default: sent back, no thinking)
//   VIBEAPP_CALIBRATE_ONLY=real                     only tasks whose name matches
//
// The runner is the Calibrate button's (src/main/calibrate/calibrate.ts); this adds a choice of
// Cline models and saves every run.
//
// Results: test-results/eval/calibrate-<time>.jsonl (one line per run, written as it goes) and a
// summary at the end.

const MINUTES = 60_000
const LOCAL: LocalVariant = process.env.VIBEAPP_CALIBRATE_LOCAL === 'off' ? { fixRounds: 0 } : process.env.VIBEAPP_CALIBRATE_LOCAL === 'think' ? { thinkWhenFixing: true } : {}
const TASKS = CALIBRATE_TASKS.filter((t) => !process.env.VIBEAPP_CALIBRATE_ONLY || new RegExp(process.env.VIBEAPP_CALIBRATE_ONLY, 'i').test(t.name))

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const outDir = join(process.cwd(), 'test-results', 'eval')
const outFile = join(outDir, `calibrate-${stamp}.jsonl`)
const runs: CalibrateRun[] = []

function record(run: CalibrateRun): void {
  runs.push(run)
  mkdirSync(outDir, { recursive: true })
  appendFileSync(outFile, `${JSON.stringify(run)}\n`)
  console.log(`  ${run.agent}${run.model ? ` (${run.model})` : ''} · ${run.task} #${run.run}: ${run.pass ? 'pass' : `FAIL ${run.problem}`} · ${run.seconds.toFixed(0)} s · ${Math.round(run.tokens / 1000)}k tokens${run.timedOut ? ' · timed out' : ''}${run.carriedOn ? ' · carried on' : ''}${run.fixRounds ? ` · sent back ${run.fixRounds}×` : ''}${run.handedOff ? ' · handed off' : ''}`)
}

after(() => {
  stopHostedCline()
  if (!runs.length) return
  const lines: string[] = ['', 'Calibration:']
  for (const s of scoreRuns(runs)) {
    lines.push(`- ${s.agent}${s.model ? ` (${s.model})` : ''}, ${s.size}: ${s.passed}/${s.total} passed · median ${s.medianSeconds.toFixed(0)} s · ${Math.round(s.tokens / 1000)}k tokens a task · ${s.timedOut} timed out`)
  }
  const summary = lines.join('\n')
  console.log(summary)
  writeFileSync(outFile.replace(/\.jsonl$/, '-summary.txt'), summary.trim())
  console.log(`Saved to ${outFile}`)
})

// ---- The free self-test: every check fails untouched work and passes a correct solution. ----

test('each task fails before any work, and each real task passes a correct solution', () => {
  // Every planted bug really changes the code (a text replacement that missed would plant nothing).
  const discounts = REAL_TASKS[0].files['src/discounts.js']
  for (const mutant of DISCOUNT_MUTANTS) assert.notEqual(mutant.text, discounts, mutant.name)
  assert.equal(new Set(DISCOUNT_MUTANTS.map((m) => m.text)).size, DISCOUNT_MUTANTS.length, 'the planted bugs differ')
  assert.notEqual(BUGGY_VALIDATE, REAL_TASKS[0].files['src/validate.js'], 'the shipping bug is planted')
  for (const task of TASKS) {
    const dir = makeTaskProject(task.files)
    try {
      assert.ok(task.check(dir), `${task.name}: should fail before any work`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  for (const task of REAL_TASKS) {
    const solution = REAL_SOLUTIONS[task.name]
    assert.ok(solution, `${task.name} has a reference solution`)
    const dir = makeTaskProject({ ...task.files, ...solution })
    try {
      assert.equal(task.check(dir), null, `${task.name}: the reference solution should pass`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

// ---- The real thing (only with VIBEAPP_CALIBRATE=1): the same runner as the Calibrate button. ----

test('calibrate: the coding tasks on each agent', { timeout: 12 * 60 * MINUTES }, async (t) => {
  if (process.env.VIBEAPP_CALIBRATE !== '1') return t.skip('uses plan usage: set VIBEAPP_CALIBRATE=1')
  const agents = (process.env.VIBEAPP_CALIBRATE_AGENTS ?? 'claude,codex,cline,local').split(',').map((a) => a.trim() as CalibrateAgent)
  const times = Math.max(1, Number(process.env.VIBEAPP_CALIBRATE_RUNS) || 2)
  updateSettings({ claudeModel: 'sonnet', autoMemory: false })

  // Which models: Cline's hand-off model, Kimi and deepseek (Lazarus's hand-off model; there deepseek failed 7 of 11 features, Kimi 1 of 6).
  const setups: { agent: CalibrateAgent; model?: string }[] = []
  for (const agent of agents) {
    if (agent === 'cline') {
      const offered = new Set((await listClineModels(true).catch(() => ({ models: [] as { id: string }[] }))).models.map((m) => m.id))
      const wanted = process.env.VIBEAPP_CALIBRATE_CLINE_MODELS?.split(',').map((m) => m.trim()) ?? [(await clineModelFor('handoff')) ?? '', 'cline-pass/kimi-k3.1-pro', 'cline-pass/deepseek-v4-pro']
      for (const model of [...new Set(wanted)]) {
        if (model && offered.size && !offered.has(model)) console.log(`  (Cline doesn't offer ${model} now: skipped)`)
        else setups.push({ agent, model: model || undefined })
      }
    } else if (agent === 'local') {
      const status = await lmStudioStatus('http://localhost:1234')
      const model = status.models.find((m) => m.loaded)?.id
      if (!status.running || !model) console.log('  (LM Studio is not running with a model loaded: the local model is skipped)')
      else {
        // As Lazarus uses it (this PC's LM Studio, 96k context).
        updateSettings({ lmStudioUrl: 'http://localhost:1234', lmStudioModel: model, lmStudioContextLength: 96_000 })
        setups.push({ agent })
      }
    } else setups.push({ agent })
  }
  console.log(`  ${setups.map((s) => `${s.agent}${s.model ? ` (${s.model})` : ''}`).join(', ')} · ${TASKS.length} tasks × ${times} → ${outFile}`)

  try {
    for (const setup of setups) {
      for (let n = 1; n <= times; n++) {
        for (const task of TASKS) record(await runTask(setup.agent, setup.model, task, n, undefined, LOCAL))
      }
    }
  } finally {
    stopHostedCline()
  }
})
