import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { lmStudioStatus } from '../../src/main/cli/lmStudio'
import { getSettings, updateSettings } from '../../src/main/settings/store'
import { CALIBRATE_TASKS, makeTaskProject, runTask, type CalibrateTask, type LocalVariant } from '../../src/main/calibrate/calibrate'
import { BUGGY_VALIDATE, DISCOUNT_MUTANTS, REAL_TASKS } from '../../src/main/calibrate/realTasks'
import { scoreRuns, type CalibrateAgent, type CalibrateRun } from '@shared/calibrate'
import { REAL_SOLUTIONS } from '../support/realTaskSolutions'
import { HARD_TASKS } from '../support/hardTasks'
import type { DelegationActivity } from '@shared/types'

// Calibration (roadmap item 4, 2026-11-30): the same coding tasks on each agent, scored by checks the
// agent never sees, to decide whether the local model keeps coding hand-offs and what each agent is
// good for. Each agent is run as a hand-off runs it (the same instructions, the 15-minute limit, one
// more go for the API model or the local model when they run out of time part-way), but alone: no fallback to
// another agent. Claude does the task itself, as the reference.
//
//   npm run eval -- calibrate                       the free self-test only (the tasks and their checks)
//   VIBEAPP_CALIBRATE=1 npm run eval -- calibrate   the real thing: uses plan usage (Claude, Codex;
//                                                   the API model costs money) and a few hours, mostly the local model
//   VIBEAPP_CALIBRATE_AGENTS=codex,local            only these (claude, codex, api, local)
//   VIBEAPP_CALIBRATE_RUNS=1                        each task once (default twice)
//   VIBEAPP_CALIBRATE_API_MODELS=a,b                the API model's models (default: the one in Settings)
//   VIBEAPP_CALIBRATE_LOCAL=off|think|noedithelp    the local model without sending work back, with thinking
//                                                   while it fixes, or without help at each edit (default:
//                                                   sent back, no thinking, help)
//   VIBEAPP_CALIBRATE_ONLY=real                     only tasks whose name matches (^hard: the harder ones)
//   VIBEAPP_CALIBRATE_CONTEXT=32768                 the local model's context (default 96000, reloading it if needed)
//
// The runner is the Calibrate button's (src/main/calibrate/calibrate.ts); this adds a choice of
// API models and saves every run.
//
// Results: test-results/eval/calibrate-<time>.jsonl (one line per run, written as it goes) and a
// summary at the end.

const MINUTES = 60_000
const LOCAL: LocalVariant = process.env.VIBEAPP_CALIBRATE_LOCAL === 'off' ? { fixRounds: 0 } : process.env.VIBEAPP_CALIBRATE_LOCAL === 'think' ? { thinkWhenFixing: true } : process.env.VIBEAPP_CALIBRATE_LOCAL === 'noedithelp' ? { editHelp: false } : {}
const CONTEXT = Number(process.env.VIBEAPP_CALIBRATE_CONTEXT) || 96_000
// The harder tasks (tests/support/hardTasks.ts) aren't in the Calibrate button: they measure changes to our own agent.
const ALL_TASKS: CalibrateTask[] = [...CALIBRATE_TASKS, ...HARD_TASKS.map((t) => ({ ...t, size: 'real' as const }))]
const TASKS = ALL_TASKS.filter((t) => !process.env.VIBEAPP_CALIBRATE_ONLY || new RegExp(process.env.VIBEAPP_CALIBRATE_ONLY, 'i').test(t.name))

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const outDir = join(process.cwd(), 'test-results', 'eval')
const outFile = join(outDir, `calibrate-${stamp}.jsonl`)
const runs: CalibrateRun[] = []

/** What the local model did during one run: how many edits, how many didn't apply, and its commands. */
const seen = { edits: 0, missed: 0, broke: 0, commands: 0, log: [] as string[] }
function watch(a: DelegationActivity): void {
  if (!a.done) return
  if (a.step === 'edit') seen.edits++
  if (/didn't apply$/.test(a.text)) seen.missed++
  // Only told with the edit help on.
  if (a.step === 'edit' && /syntax error/.test(a.detail ?? '')) seen.broke++
  if (a.step === 'run') seen.commands++
  seen.log.push(`${a.ok === false ? 'x ' : ''}${a.text}`.slice(0, 160))
}

function record(run: CalibrateRun): void {
  runs.push(run)
  mkdirSync(outDir, { recursive: true })
  const did = { edits: seen.edits, missed: seen.missed, broke: seen.broke, commands: seen.commands, log: seen.log }
  appendFileSync(outFile, `${JSON.stringify({ ...run, ...(seen.log.length ? did : {}) })}\n`)
  if (seen.log.length) console.log(`    ${seen.edits} edits, ${seen.missed} didn't apply, ${seen.broke} broke the file, ${seen.commands} commands`)
  console.log(`  ${run.agent}${run.model ? ` (${run.model})` : ''} · ${run.task} #${run.run}: ${run.pass ? 'pass' : `FAIL ${run.problem}`} · ${run.seconds.toFixed(0)} s · ${Math.round(run.tokens / 1000)}k tokens${run.timedOut ? ' · timed out' : ''}${run.carriedOn ? ' · carried on' : ''}${run.fixRounds ? ` · sent back ${run.fixRounds}×` : ''}${run.handedOff ? ' · handed off' : ''}`)
}

after(() => {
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
  for (const task of [...REAL_TASKS, ...HARD_TASKS]) {
    const solution = 'solution' in task ? (task.solution as Record<string, string>) : REAL_SOLUTIONS[task.name]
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
  const agents = (process.env.VIBEAPP_CALIBRATE_AGENTS ?? 'claude,codex,local').split(',').map((a) => a.trim() as CalibrateAgent)
  const times = Math.max(1, Number(process.env.VIBEAPP_CALIBRATE_RUNS) || 2)
  updateSettings({ claudeModel: 'sonnet', autoMemory: false })

  // Which models: the API model's (Settings, or VIBEAPP_CALIBRATE_API_MODELS=a,b on the same service).
  const setups: { agent: CalibrateAgent; model?: string }[] = []
  for (const agent of agents) {
    if (agent === 'api') {
      const wanted = process.env.VIBEAPP_CALIBRATE_API_MODELS?.split(',').map((m) => m.trim()) ?? [getSettings().apiModel ?? '']
      for (const model of [...new Set(wanted)].filter(Boolean)) setups.push({ agent, model })
    } else if (agent === 'local') {
      const status = await lmStudioStatus('http://localhost:1234')
      const model = status.models.find((m) => m.loaded)?.id
      if (!status.running || !model) console.log('  (LM Studio is not running with a model loaded: the local model is skipped)')
      else {
        // As Lazarus uses it (this PC's LM Studio).
        updateSettings({ lmStudioUrl: 'http://localhost:1234', lmStudioModel: model, lmStudioContextLength: CONTEXT })
        setups.push({ agent })
      }
    } else setups.push({ agent })
  }
  console.log(`  ${setups.map((s) => `${s.agent}${s.model ? ` (${s.model})` : ''}`).join(', ')} · ${TASKS.length} tasks × ${times} → ${outFile}`)

  for (const setup of setups) {
    for (let n = 1; n <= times; n++) {
      for (const task of TASKS) {
        Object.assign(seen, { edits: 0, missed: 0, broke: 0, commands: 0, log: [] })
        record(await runTask(setup.agent, setup.model, task, n, undefined, { ...LOCAL, onActivity: watch }))
      }
    }
  }
})
