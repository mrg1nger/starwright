import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import {
  addMessage,
  addRun,
  getPlanAnywhere,
  openMemory,
  projectSummary,
  rememberFact,
  savePlan,
  searchFactsIn,
  searchPlansIn,
  searchRequestsIn,
  searchRunsIn,
  setMeta
} from '../../src/main/memory/store'

// An agent can look in the user's other projects for how something similar was done before.

function seeded() {
  const db = openMemory(join(mkdtempSync(join(tmpdir(), 'vibe-other-')), 'memory.db'))
  rememberFact(db, 'shop', 'Procedure - Deploy: build, rsync dist to the VPS, restart nginx with systemctl.', 'claude', { category: 'setup' })
  rememberFact(db, 'shop', 'The user wants the shop in dark colours.', 'user', { category: 'preference' })
  rememberFact(db, 'shop', 'The shop is an online store for prints, built with Vite and Express.', 'claude', { category: 'about' })
  rememberFact(db, 'here', 'Procedure - Deploy here: push to the Vercel project.', 'claude', { category: 'setup' })
  rememberFact(db, 'removed', 'Procedure - Deploy to the old nginx box.', 'claude', { category: 'setup' })
  addRun(db, 'shop', { kind: 'server', agent: 'claude', text: 'ssh root@vps "systemctl restart nginx"', ok: true, output: 'ok', request: 'deploy the shop' })
  addRun(db, 'shop', { kind: 'server', agent: 'claude', text: 'ssh root@vps "service nginx restart"', ok: false, output: 'not found', request: 'deploy the shop' })
  addRun(db, 'shop', { kind: 'server', agent: 'claude', text: 'ssh root@vps "systemctl restart nginx"', ok: true, output: 'ok again', request: 'deploy again' })
  addMessage(db, 'shop', 'user', 'Put the shop on my VPS behind nginx')
  addMessage(db, 'shop', 'assistant', 'Done, nginx serves it now.')
  savePlan(db, 'shop', '# Deploy the shop to a VPS\n\n1. Install nginx\n2. Copy the build over rsync')
  savePlan(db, 'shop', '# Add a basket\n\n1. Basket state in the store')
  return db
}

test('facts, commands that worked, requests and plans are found in the projects asked for only', () => {
  const db = seeded()
  const facts = searchFactsIn(db, ['shop'], 'deploy nginx')
  assert.ok(facts.length >= 1)
  assert.ok(facts.every((f) => f.projectId === 'shop'))
  assert.ok(facts.some((f) => /rsync dist/.test(f.item.text)))
  assert.ok(!searchFactsIn(db, ['shop'], 'dark colours shop').some((f) => f.item.category === 'preference'), "another project's preferences stay there")
  assert.ok(!facts.some((f) => /Vercel|old nginx box/.test(f.item.text)), 'this project and unlisted ones are left out')

  const runs = searchRunsIn(db, ['shop'], 'restart nginx')
  assert.equal(runs.length, 1, 'one line per command, and the failed one is left out')
  assert.equal(runs[0].item.output, 'ok again', 'the latest run of it')

  const asks = searchRequestsIn(db, ['shop'], 'vps nginx')
  assert.deepEqual(asks.map((a) => a.item.text), ['Put the shop on my VPS behind nginx'], "the user's requests, not the answers")

  const plans = searchPlansIn(db, ['shop'], 'deploy vps')
  assert.equal(plans.length, 1)
  assert.match(plans[0].item.title, /Deploy the shop/)
  assert.equal(searchPlansIn(db, ['shop'], 'deploy kubernetes').length, 0, 'one shared word out of two is not enough')
  assert.equal(getPlanAnywhere(db, plans[0].item.id)?.projectId, 'shop')

  assert.deepEqual(searchFactsIn(db, [], 'deploy'), [])
  assert.deepEqual(searchRunsIn(db, ['shop'], '   '), [])
})

test("a project's summary is its brief's WHAT IT IS, or else its about facts", () => {
  const db = seeded()
  assert.match(projectSummary(db, 'shop'), /online store for prints/)
  setMeta(
    db,
    'brief:shop',
    JSON.stringify({ text: 'WHAT IT IS\nA print shop on a VPS.\nSells posters.\n\nHOW IT\'S BUILT\nVite.', updatedAt: '', basis: '' })
  )
  assert.equal(projectSummary(db, 'shop'), 'A print shop on a VPS. Sells posters.')
  setMeta(db, 'brief:shop', JSON.stringify({ text: 'WHAT IT IS: a print shop.\nHOW IT\'S BUILT\nVite.' }))
  assert.equal(projectSummary(db, 'shop'), 'a print shop.')
  assert.equal(projectSummary(db, 'nothing'), '')
})
