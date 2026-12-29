import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  getBackground,
  initBackground,
  resolveBackground,
  startBackground,
  stopBackground,
  type BackgroundDeps,
  type HelperRun
} from '../../src/main/background/backgroundJobs'
import { restoreSnapshot } from '../../src/main/git/snapshots'
import type { BackgroundJob, VibeEvent } from '../../shared/types'
import { makeProject } from '../support/fixtures'

// A to-do done by a helper in a copy of the project (a git worktree), merged back in when it's done
// and the project is free; a clash waits for the user's choice.

const P = 'project-1'
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function quietDeps(root: string): BackgroundDeps {
  return {
    busy: () => false,
    chooseAgent: async () => 'codex',
    run: async () => ({ ok: true, report: '' }),
    chatEvent: () => undefined,
    userMessage: () => undefined,
    changed: () => undefined,
    todoDone: () => undefined,
    root
  }
}

function harness(work: (job: HelperRun) => Promise<{ ok: boolean; report: string }>) {
  let busy = false
  const events: Extract<VibeEvent, { type: 'background' }>[] = []
  const notes: string[] = []
  const messages: { text: string; snapshot: string }[] = []
  const done: string[] = []
  const states: (BackgroundJob | null)[] = []
  const root = mkdtempSync(join(tmpdir(), 'vibeapp-bg-root-'))
  const deps: BackgroundDeps = {
    busy: () => busy,
    chooseAgent: async () => 'codex',
    run: work,
    chatEvent: (_p, e) => (e.type === 'background' ? events.push(e) : e.type === 'note' && notes.push(e.text)),
    userMessage: (_p, text, snapshot) => messages.push({ text, snapshot }),
    changed: (_p, job) => states.push(job),
    todoDone: (_p, id) => done.push(id),
    root,
    pollMs: 20
  }
  initBackground(deps)
  /** Waits until the job reaches a phase. */
  const until = async (phase: string, ms = 20_000): Promise<Extract<VibeEvent, { type: 'background' }>> => {
    const end = Date.now() + ms
    for (;;) {
      const e = events.find((x) => x.phase === phase)
      if (e) return e
      if (Date.now() > end) throw new Error(`no ${phase}; got ${events.map((x) => x.phase).join(', ')} ${notes.join(' | ')}`)
      await wait(20)
    }
  }
  return { events, notes, messages, done, states, root, until, setBusy: (b: boolean) => (busy = b) }
}

test('a background to-do works in a copy, then comes in merged with what changed meanwhile, with its own Undo', async () => {
  const dir = makeProject({ 'shop.js': 'price = 10\n', 'about.txt': 'about us\n' })
  // Unsaved work at the start goes into the copy too.
  writeFileSync(join(dir, 'shop.js'), 'price = 12\n')
  let seen = ''
  let release!: () => void
  const held = new Promise<void>((r) => (release = r))
  const h = harness(async (job) => {
    seen = readFileSync(join(job.folder, 'shop.js'), 'utf-8')
    assert.notEqual(job.folder, dir)
    writeFileSync(join(job.folder, 'about.txt'), 'about us, with a typo fixed\n')
    writeFileSync(join(job.folder, 'faq.txt'), 'new page\n')
    await held
    return { ok: true, report: 'Fixed the typo and added an FAQ.' }
  })
  const job = await startBackground(P, dir, { text: 'fix the typo on About', todoId: 'todo-1' })
  assert.equal(job.agent, 'codex')
  assert.equal(getBackground(P)?.status, 'working')
  await assert.rejects(startBackground(P, dir, { text: 'another' }), /already running/)
  await h.until('started')
  // Meanwhile the user (with Claude) changes another file, and a request is running.
  writeFileSync(join(dir, 'shop.js'), 'price = 15\n')
  h.setBusy(true)
  release()
  // Ready once its work is saved and compared, which takes a varying moment; then it stays there.
  for (let i = 0; i < 500 && getBackground(P)?.status === 'working'; i++) await wait(20)
  await wait(300)
  assert.equal(getBackground(P)?.status, 'ready', 'waits while a request runs')
  assert.equal(readFileSync(join(dir, 'about.txt'), 'utf-8'), 'about us\n')
  h.setBusy(false)
  const applied = await h.until('applied')

  assert.equal(seen, 'price = 12\n', 'the copy started from the project as it was, unsaved work included')
  assert.equal(readFileSync(join(dir, 'about.txt'), 'utf-8'), 'about us, with a typo fixed\n')
  assert.equal(readFileSync(join(dir, 'faq.txt'), 'utf-8'), 'new page\n')
  assert.equal(readFileSync(join(dir, 'shop.js'), 'utf-8'), 'price = 15\n', "the user's own change is kept")
  assert.deepEqual(applied.files?.map((f) => f.path).sort(), ['about.txt', 'faq.txt'])
  assert.equal(applied.report, 'Fixed the typo and added an FAQ.')
  assert.deepEqual(h.done, ['todo-1'])
  assert.equal(h.messages.length, 1)
  assert.equal(h.messages[0].snapshot, applied.snapshot)
  assert.equal(getBackground(P), null)
  await wait(100)
  assert.deepEqual(readdirSync(h.root), [], 'the copy is removed')

  // Undo takes out the background work only.
  await restoreSnapshot(dir, applied.snapshot!)
  assert.equal(readFileSync(join(dir, 'about.txt'), 'utf-8'), 'about us\n')
  assert.equal(existsSync(join(dir, 'faq.txt')), false)
  assert.equal(readFileSync(join(dir, 'shop.js'), 'utf-8'), 'price = 15\n')
})

test('a clash waits for a choice: the background version, mine, or drop it', async () => {
  for (const choice of ['background', 'mine', 'discard'] as const) {
    const dir = makeProject({ 'shop.js': 'a\nprice = 10\nb\n' })
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const h = harness(async (job) => {
      writeFileSync(join(job.folder, 'shop.js'), 'a\nprice = 20\nb\n')
      writeFileSync(join(job.folder, 'extra.js'), 'x\n')
      await held
      return { ok: true, report: 'done' }
    })
    const job = await startBackground(P, dir, { text: 'raise the price', todoId: 't' })
    await h.until('started')
    writeFileSync(join(dir, 'shop.js'), 'a\nprice = 30\nb\n')
    release()
    const clash = await h.until('clash')
    assert.deepEqual(clash.clash, ['shop.js'])
    assert.equal(getBackground(P)?.status, 'clash')
    assert.equal(readFileSync(join(dir, 'shop.js'), 'utf-8'), 'a\nprice = 30\nb\n', 'nothing changes until the user chooses')
    await resolveBackground(P, job.id, choice)
    const price = readFileSync(join(dir, 'shop.js'), 'utf-8')
    if (choice === 'discard') {
      await h.until('discarded')
      assert.equal(price, 'a\nprice = 30\nb\n')
      assert.equal(existsSync(join(dir, 'extra.js')), false)
      assert.deepEqual(h.done, [], 'a dropped one stays on the list')
    } else {
      await h.until('applied')
      assert.equal(price, choice === 'background' ? 'a\nprice = 20\nb\n' : 'a\nprice = 30\nb\n')
      assert.equal(readFileSync(join(dir, 'extra.js'), 'utf-8'), 'x\n', 'what did not clash comes in either way')
      assert.deepEqual(h.done, ['t'])
    }
    assert.equal(getBackground(P), null)
    await assert.rejects(resolveBackground(P, job.id, 'mine'), /already been dealt with/)
  }
})

test('Stop drops the work, and a failed or empty run brings nothing in', async () => {
  const dir = makeProject({ 'a.js': 'v1\n' })
  const h = harness(async (job) => {
    writeFileSync(join(job.folder, 'a.js'), 'half done\n')
    await new Promise((_r, reject) => job.signal.addEventListener('abort', () => reject(new Error('cancelled'))))
    return { ok: false, report: '' }
  })
  await startBackground(P, dir, { text: 'stop me' })
  await h.until('started')
  await wait(50)
  stopBackground(P)
  await h.until('stopped')
  assert.equal(readFileSync(join(dir, 'a.js'), 'utf-8'), 'v1\n')
  assert.equal(getBackground(P), null)

  const failing = harness(async (job) => {
    writeFileSync(join(job.folder, 'a.js'), 'broken\n')
    return { ok: false, report: 'The tests failed.' }
  })
  await startBackground(P, dir, { text: 'break it', todoId: 'x' })
  const failed = await failing.until('failed')
  assert.match(failed.message ?? '', /did not finish/)
  assert.equal(readFileSync(join(dir, 'a.js'), 'utf-8'), 'v1\n')
  assert.deepEqual(failing.done, [])

  const idle = harness(async () => ({ ok: true, report: 'Nothing to change.' }))
  await startBackground(P, dir, { text: 'already done', todoId: 'y' })
  assert.equal((await idle.until('nothing')).report, 'Nothing to change.')
  assert.deepEqual(idle.done, [])
})

test("the copy shares node_modules through a link, and removing the copy never touches the real one", async () => {
  const dir = makeProject({ '.gitignore': 'node_modules/\n', 'a.js': 'v1\n' })
  mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true })
  writeFileSync(join(dir, 'node_modules', 'pkg', 'index.js'), 'dep\n')
  let reached = ''
  const h = harness(async (job) => {
    reached = readFileSync(join(job.folder, 'node_modules', 'pkg', 'index.js'), 'utf-8')
    writeFileSync(join(job.folder, 'a.js'), 'v2\n')
    return { ok: true, report: 'ok' }
  })
  await startBackground(P, dir, { text: 'edit a' })
  await h.until('applied')
  await wait(100)
  assert.equal(reached, 'dep\n')
  assert.equal(readFileSync(join(dir, 'node_modules', 'pkg', 'index.js'), 'utf-8'), 'dep\n', 'the real packages are still there')
  assert.deepEqual(readdirSync(h.root), [])
  assert.equal(readFileSync(join(dir, 'a.js'), 'utf-8'), 'v2\n')

  // A copy left by a Starwright that closed mid-job is cleared at the next start, links first.
  const left = join(h.root, 'old-copy')
  mkdirSync(left)
  symlinkSync(join(dir, 'node_modules'), join(left, 'node_modules'), 'junction')
  initBackground(quietDeps(h.root))
  assert.equal(existsSync(left), false)
  assert.equal(readFileSync(join(dir, 'node_modules', 'pkg', 'index.js'), 'utf-8'), 'dep\n')
})

test('a project with no commit yet, or nobody to take it, is refused with why', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vibeapp-bg-nogit-'))
  harness(async () => ({ ok: true, report: '' }))
  await assert.rejects(startBackground(P, dir, { text: 'x' }), /git commit/)
  const proj = makeProject({ 'a.js': 'v1\n' })
  const askedFor: string[] = []
  initBackground({
    ...quietDeps(mkdtempSync(join(tmpdir(), 'vibeapp-bg-root-'))),
    chooseAgent: async (projectId) => {
      askedFor.push(projectId)
      return 'Neither Codex nor API model can take work right now.'
    }
  })
  await assert.rejects(startBackground(P, proj, { text: 'x' }), /Neither Codex nor API model/)
  assert.deepEqual(askedFor, [P], "the pick is made for this project (its own equalizer settings, when it has them)")
  assert.equal(getBackground(P), null)
})

test('the work is reviewed before it comes in, and real problems go back to the helper for one round first', async () => {
  const dir = makeProject({ 'shop.js': 'price = 10\n' })
  const runs: string[] = []
  // The harness gives the folder and the events; the helper and the review are set below.
  const h = harness(async () => ({ ok: true, report: '' }))
  let reviewedDiff = ''
  initBackground({
    ...quietDeps(h.root),
    run: async (job) => {
      runs.push(job.text)
      writeFileSync(join(job.folder, 'shop.js'), runs.length === 1 ? 'price = -5\n' : 'price = 5\n')
      return { ok: true, report: runs.length === 1 ? 'Set the price.' : 'Fixed the negative price.' }
    },
    review: async (_job, diff) => {
      reviewedDiff = diff
      return { note: 'Codex reviewed it: the price is negative.\nFound 1 issue', fix: 'Fix: the price must not be negative.' }
    },
    chatEvent: (_p, e) => {
      if (e.type === 'background') h.events.push(e)
    }
  })
  await startBackground(P, dir, { text: 'lower the price' })
  const applied = await h.until('applied')
  assert.match(reviewedDiff, /price = -5/, 'the review saw the work from where it started')
  assert.deepEqual(runs, ['lower the price', 'Fix: the price must not be negative.'])
  assert.equal(readFileSync(join(dir, 'shop.js'), 'utf-8'), 'price = 5\n', 'what came in is the fixed version')
  assert.match(applied.review ?? '', /^Codex reviewed it: the price is negative\.[\s\S]*fixed them before it came in\.$/)
  assert.match(applied.report ?? '', /Set the price\.[\s\S]*After the review:\nFixed the negative price\./)

  // A clean review (or none) brings it in as it is, with what the review said.
  const dir2 = makeProject({ 'a.js': 'v1\n' })
  const fixes: string[] = []
  const h2 = harness(async () => ({ ok: true, report: '' }))
  initBackground({
    ...quietDeps(h2.root),
    run: async (job) => {
      fixes.push(job.text)
      writeFileSync(join(job.folder, 'a.js'), 'v2\n')
      return { ok: true, report: 'ok' }
    },
    review: async () => ({ note: 'Not reviewed: Codex did it, and no agent reviews its own work.' }),
    chatEvent: (_p, e) => {
      if (e.type === 'background') h2.events.push(e)
    }
  })
  await startBackground(P, dir2, { text: 'bump a' })
  assert.match((await h2.until('applied')).review ?? '', /Not reviewed/)
  assert.deepEqual(fixes, ['bump a'], 'no fix round')
})
