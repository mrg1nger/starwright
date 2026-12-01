import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'child_process'
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { runCodexExec } from '../../src/main/cli/codexExec'
import { codexRunModel } from '../../src/main/cli/codexSessions'
import { runCline } from '../../src/main/cli/clineExec'
import { clineModelFor, listClineModels, stopHostedCline } from '../../src/main/cli/clineAcp'
import { runLocalAgent } from '../../src/main/local/localAgent'
import { lmStudioStatus } from '../../src/main/cli/lmStudio'
import { CLINE_INSTRUCTIONS, HANDOFF_TIMEOUT_MS, carryOnPrompt } from '../../src/main/delegation/codexTool'
import { NO_BROWSER_RULE } from '../../src/main/memory/context'
import { countsFromCodexEvents } from '../../src/main/usage/tokens'
import { updateSettings } from '../../src/main/settings/store'
import type { VibeEvent } from '@shared/types'
import { makeProject, projectId, testSession, turn } from '../support/fixtures'
import { CODING_TASKS, type CodingTask } from '../support/codingTasks'
import { BUGGY_VALIDATE, DISCOUNT_MUTANTS, REAL_TASKS } from '../support/realTasks'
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
//   VIBEAPP_CALIBRATE_ONLY=real                     only tasks whose name matches
//
// Results: test-results/eval/calibrate-<time>.jsonl (one line per run, written as it goes) and a
// summary at the end.

const MINUTES = 60_000
const TASKS: (CodingTask & { size: 'small' | 'real' })[] = [
  ...CODING_TASKS.map((t) => ({ ...t, size: 'small' as const })),
  ...REAL_TASKS.map((t) => ({ ...t, size: 'real' as const }))
].filter((t) => !process.env.VIBEAPP_CALIBRATE_ONLY || new RegExp(process.env.VIBEAPP_CALIBRATE_ONLY, 'i').test(t.name))

interface Run {
  agent: string
  model?: string
  task: string
  size: 'small' | 'real'
  run: number
  pass: boolean
  problem?: string
  seconds: number
  tokens: number
  timedOut: boolean
  carriedOn: boolean
  /** Claude only: it handed the task off after all (so the run doesn't measure Claude). */
  handedOff?: boolean
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const outDir = join(process.cwd(), 'test-results', 'eval')
const outFile = join(outDir, `calibrate-${stamp}.jsonl`)
const runs: Run[] = []

function record(run: Run): void {
  runs.push(run)
  mkdirSync(outDir, { recursive: true })
  appendFileSync(outFile, `${JSON.stringify(run)}\n`)
  console.log(`  ${run.agent}${run.model ? ` (${run.model})` : ''} · ${run.task} #${run.run}: ${run.pass ? 'pass' : `FAIL ${run.problem}`} · ${run.seconds.toFixed(0)} s · ${Math.round(run.tokens / 1000)}k tokens${run.timedOut ? ' · timed out' : ''}${run.carriedOn ? ' · carried on' : ''}${run.handedOff ? ' · handed off' : ''}`)
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0
}

after(() => {
  stopHostedCline()
  if (!runs.length) return
  const lines: string[] = ['', 'Calibration:']
  const keys = [...new Set(runs.map((r) => `${r.agent}${r.model ? ` (${r.model})` : ''}`))]
  for (const key of keys) {
    for (const size of ['small', 'real'] as const) {
      const rs = runs.filter((r) => `${r.agent}${r.model ? ` (${r.model})` : ''}` === key && r.size === size)
      if (!rs.length) continue
      lines.push(
        `- ${key}, ${size}: ${rs.filter((r) => r.pass).length}/${rs.length} passed · median ${median(rs.map((r) => r.seconds)).toFixed(0)} s · ${Math.round(rs.reduce((n, r) => n + r.tokens, 0) / rs.length / 1000)}k tokens a task · ${rs.filter((r) => r.timedOut).length} timed out`
      )
    }
  }
  const summary = lines.join('\n')
  console.log(summary)
  writeFileSync(outFile.replace(/\.jsonl$/, '-summary.txt'), summary.trim())
  console.log(`Saved to ${outFile}`)
})

function changedFiles(dir: string): boolean {
  try {
    return execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' }).trim().length > 0
  } catch {
    return false
  }
}

const RAN_OUT = /\b(timed out after|ran out of time)\b/i

// ---- The free self-test: every check fails untouched work and passes a correct solution. ----

test('each task fails before any work, and each real task passes a correct solution', () => {
  // Every planted bug really changes the code (a text replacement that missed would plant nothing).
  const discounts = REAL_TASKS[0].files['src/discounts.js']
  for (const mutant of DISCOUNT_MUTANTS) assert.notEqual(mutant.text, discounts, mutant.name)
  assert.equal(new Set(DISCOUNT_MUTANTS.map((m) => m.text)).size, DISCOUNT_MUTANTS.length, 'the planted bugs differ')
  assert.notEqual(BUGGY_VALIDATE, REAL_TASKS[0].files['src/validate.js'], 'the shipping bug is planted')
  for (const task of TASKS) {
    const dir = makeProject(task.files)
    try {
      assert.ok(task.check(dir), `${task.name}: should fail before any work`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  for (const task of REAL_TASKS) {
    const solution = REAL_SOLUTIONS[task.name]
    assert.ok(solution, `${task.name} has a reference solution`)
    const dir = makeProject({ ...task.files, ...solution })
    try {
      assert.equal(task.check(dir), null, `${task.name}: the reference solution should pass`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

// ---- The real thing (only with VIBEAPP_CALIBRATE=1). ----

type Attempt = { ok: boolean; tokens: number; model?: string; error?: string; handedOff?: boolean }

async function runAgent(agent: string, model: string | undefined, prompt: string, dir: string, t: { after: (fn: () => void) => void }): Promise<Attempt> {
  if (agent === 'codex') {
    const result = await runCodexExec({ prompt, cwd: dir, timeoutMs: HANDOFF_TIMEOUT_MS })
    const counts = countsFromCodexEvents(result.events)
    const used = await codexRunModel(result.threadId).catch(() => null)
    return { ok: result.exitCode === 0, tokens: counts.fresh + counts.cached + counts.output, model: used?.model, error: result.exitCode === 0 ? undefined : result.finalMessage.slice(0, 200) }
  }
  if (agent === 'cline') {
    const result = await runCline({ prompt: [CLINE_INSTRUCTIONS, `Task from Claude:\n${prompt}`, NO_BROWSER_RULE].join('\n\n'), mode: 'build', cwd: dir, model, timeoutMs: HANDOFF_TIMEOUT_MS })
    stopHostedCline()
    return { ok: result.ok, tokens: result.usage.fresh + result.usage.cached + result.usage.output, model: result.model ?? model, error: result.error }
  }
  if (agent === 'local') {
    const result = await runLocalAgent({ task: [`Task from Claude:\n${prompt}`, NO_BROWSER_RULE].join('\n\n'), cwd: dir, timeoutMs: HANDOFF_TIMEOUT_MS })
    return { ok: result.ok, tokens: result.usage.fresh + result.usage.cached + result.usage.output, model: result.model, error: result.error }
  }
  // Claude, doing it itself in a build session.
  const session = testSession(t, projectId('calibrate'), dir)
  let events: VibeEvent[]
  try {
    events = await turn(session, `${prompt}\n\nDo this yourself: don't hand it to another agent.`, HANDOFF_TIMEOUT_MS)
  } finally {
    // Closed now, not at the end of the test: its Claude Code holds the project folder open.
    session.dispose()
  }
  const usage = events.filter((e): e is Extract<VibeEvent, { type: 'usage' }> => e.type === 'usage')
  return {
    ok: events.some((e) => e.type === 'turn_complete'),
    tokens: usage.reduce((n, u) => n + u.fresh + u.cached + u.output, 0),
    model: usage.at(-1)?.model,
    handedOff: events.some((e) => e.type === 'tool_call' && /run_subtask|run_codex|run_cline|run_local/.test(e.name))
  }
}

test('calibrate: the coding tasks on each agent', { timeout: 12 * 60 * MINUTES }, async (t) => {
  if (process.env.VIBEAPP_CALIBRATE !== '1') return t.skip('uses plan usage: set VIBEAPP_CALIBRATE=1')
  const agents = (process.env.VIBEAPP_CALIBRATE_AGENTS ?? 'claude,codex,cline,local').split(',').map((a) => a.trim())
  const times = Math.max(1, Number(process.env.VIBEAPP_CALIBRATE_RUNS) || 2)
  updateSettings({ claudeModel: 'sonnet', autoMemory: false })

  // Which models: Cline's hand-off model, Kimi and deepseek (Lazarus's hand-off model; there deepseek failed 7 of 11 features, Kimi 1 of 6).
  const setups: { agent: string; model?: string }[] = []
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

  for (const setup of setups) {
    for (let n = 1; n <= times; n++) {
      for (const task of TASKS) {
        const dir = makeProject(task.files)
        const started = Date.now()
        let attempt: Attempt
        let carriedOn = false
        try {
          attempt = await runAgent(setup.agent, setup.model, task.prompt, dir, t)
          // As a hand-off does: Cline or the local model out of time with files changed get one more go.
          if (!attempt.ok && setup.agent !== 'codex' && setup.agent !== 'claude' && RAN_OUT.test(attempt.error ?? '') && changedFiles(dir)) {
            const first = attempt
            attempt = await runAgent(setup.agent, setup.model, carryOnPrompt(task.prompt), dir, t)
            attempt.tokens += first.tokens
            carriedOn = true
          }
        } catch (err) {
          attempt = { ok: false, tokens: 0, error: (err as Error).message.slice(0, 200) }
        }
        const seconds = (Date.now() - started) / 1000
        let problem = task.check(dir)
        if (problem && attempt.error) problem = `${problem} (${attempt.error.replace(/\s+/g, ' ').slice(0, 120)})`
        record({
          agent: setup.agent,
          model: attempt.model ?? setup.model,
          task: task.name,
          size: task.size,
          run: n,
          pass: !problem,
          problem: problem ?? undefined,
          seconds,
          tokens: attempt.tokens,
          timedOut: RAN_OUT.test(attempt.error ?? '') || seconds >= HANDOFF_TIMEOUT_MS / 1000,
          carriedOn,
          handedOff: attempt.handedOff || undefined
        })
        try {
          rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
        } catch {
          // Still held open by a process that's ending: the run's temp folder goes at the end anyway.
        }
      }
    }
  }
})
