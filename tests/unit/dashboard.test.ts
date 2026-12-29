import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DASHBOARD_CARDS, dashboardCards, dropCard, moveCard } from '../../shared/dashboard'
import { memoryDb } from '../../src/main/memory/paths'
import { startHandoff } from '../../src/main/memory/store'
import { dashboardStats } from '../../src/main/usage/dashboard'
import { checkRemoteCall } from '../../src/main/remote/auth'

const ids = (cards: { id: string }[]): string => cards.map((c) => c.id).join(' ')

test('the cards: the usual four until changed, and only known ones once each', () => {
  assert.equal(ids(dashboardCards(null)), 'stats projects tokens versions')
  assert.equal(ids(dashboardCards('nonsense')), 'stats projects tokens versions')
  assert.deepEqual(dashboardCards([]), [], 'all removed stays empty')
  assert.deepEqual(dashboardCards([{ id: 'work', wide: true }, { id: 'gone' }, null, { id: 'work' }, { id: 'todos', wide: false }]), [
    { id: 'work', wide: true },
    { id: 'todos' }
  ])
  assert.equal(new Set(DASHBOARD_CARDS.map((c) => c.id)).size, DASHBOARD_CARDS.length)
})

test('moving and dropping cards', () => {
  const cards = dashboardCards(null)
  assert.equal(ids(moveCard(cards, 'tokens', -1)), 'stats tokens projects versions')
  assert.equal(moveCard(cards, 'stats', -1), cards, 'already first')
  assert.equal(moveCard(cards, 'versions', 1), cards, 'already last')
  assert.equal(ids(dropCard(cards, 'versions', 'stats')), 'versions stats projects tokens')
  assert.equal(ids(dropCard(cards, 'stats', 'tokens')), 'projects tokens stats versions')
  assert.equal(ids(cards), 'stats projects tokens versions', 'the list itself is untouched')
})

test('the numbers: whole days on this computer, by who did it, with old days and removed projects handled', () => {
  const db = memoryDb()
  for (const t of ['usage_log', 'request_log', 'handoffs', 'todos']) db.exec(`DELETE FROM ${t}`)
  const now = new Date(2026, 5, 15, 12)
  const at = (back: number, hour: number, minute = 0): string => new Date(2026, 5, 15 - back, hour, minute).toISOString()
  const usage = (when: string, agent: string, fresh: number, cached: number, output: number): void => {
    db.prepare("INSERT INTO usage_log (at, project_id, kind, agent, fresh, cached, output) VALUES (?, 'a', 'request', ?, ?, ?, ?)").run(when, agent, fresh, cached, output)
  }
  usage(at(0, 9), 'claude', 100, 5000, 20)
  usage(at(0, 10), 'lmstudio', 7, 0, 1)
  usage(at(6, 0, 1), 'codex', 50, 10, 5) // just after midnight, on the first day shown
  usage(at(7, 23, 59), 'claude', 9999, 0, 0) // two minutes earlier: the day before it
  usage(at(1, 12), 'cline', 3, 0, 1)
  const request = (when: string, project: string, text: string, seconds: number): void => {
    db.prepare("INSERT INTO request_log (at, project_id, mode, text, outcome, seconds) VALUES (?, ?, 'build', ?, 'done', ?)").run(when, project, text, seconds)
  }
  request(at(0, 9), 'a', 'add\n  a sword', 90)
  request(at(2, 9), 'gone', 'old one', 30)
  request(at(20, 9), 'a', 'long ago', 1000)
  startHandoff(db, 'a', 'codex', 'x', null)
  db.prepare('UPDATE handoffs SET started_at = ?').run(at(1, 9))
  const todo = db.prepare("INSERT INTO todos (id, project_id, text, done, position, created_at, updated_at) VALUES (?, ?, ?, ?, 1, '', '')")
  todo.run('1', 'a', 'open', 0)
  todo.run('2', 'a', 'finished', 1)
  todo.run('3', 'gone', 'of a removed project', 0)

  const s = dashboardStats(db, 7, new Map([['a', 'Alpha'], ['b', 'Beta']]), now)
  assert.equal(s.days.length, 7)
  assert.equal(s.days[0].day, '2026-06-09')
  assert.deepEqual(s.days[0].tokens, { claude: 0, codex: 55, api: 0, local: 0 })
  assert.deepEqual(s.days[5].tokens, { claude: 0, codex: 0, api: 4, local: 0 })
  assert.deepEqual(s.days[6].tokens, { claude: 120, codex: 0, api: 0, local: 8 })
  assert.deepEqual(s.tokens, { fresh: 160, cached: 5010, output: 27 })
  assert.deepEqual([s.projects, s.activeProjects, s.requests, s.handoffs, s.seconds], [2, 2, 2, 1, 120])
  assert.deepEqual(s.latest.map((r) => [r.projectName, r.text]), [['Alpha', 'add a sword'], ['a removed project', 'old one'], ['Alpha', 'long ago']])
  assert.deepEqual(s.openTodos, { count: 1, first: [{ projectId: 'a', projectName: 'Alpha', text: 'open' }] })
  assert.equal(dashboardStats(db, 30, new Map(), now).requests, 3)
  assert.equal(dashboardStats(db, Number.NaN, new Map(), now).days.length, 7)
})

test('a read-only device can see the Dashboard but not change it', () => {
  assert.equal(checkRemoteCall('vibe:dashboard:stats', [7], true).allowed, true)
  assert.equal(checkRemoteCall('vibe:settings:update', [{ dashboard: [] }], true).allowed, false)
})
