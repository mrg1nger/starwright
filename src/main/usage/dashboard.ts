import type { DatabaseSync } from 'node:sqlite'
import type { DashboardStats, WorkRoute } from '@shared/types'
import { routeOf } from '../memory/store'

const LATEST = 6
const TODOS = 6

const dayKey = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** The Dashboard's numbers, from the usage, request, hand-off and to-do logs. Days are this computer's own. */
export function dashboardStats(
  db: DatabaseSync,
  span: number,
  names: Map<string, string>,
  now = new Date()
): Omit<DashboardStats, 'working'> {
  const count = Math.max(1, Math.min(90, Math.round(Number(span)) || 7))
  // Built from the calendar, not 24-hour steps: a day is 23 or 25 hours long when the clocks change.
  const start = (back: number): Date => new Date(now.getFullYear(), now.getMonth(), now.getDate() - back)
  const since = start(count - 1).toISOString()

  const days: DashboardStats['days'] = []
  for (let back = count - 1; back >= 0; back--) days.push({ day: dayKey(start(back)), tokens: { claude: 0, codex: 0, api: 0, local: 0 } })
  const byDay = new Map(days.map((d) => [d.day, d.tokens]))

  const tokens = { fresh: 0, cached: 0, output: 0 }
  const usage = db
    .prepare(
      `SELECT date(at, 'localtime') AS day, agent, SUM(fresh) AS fresh, SUM(cached) AS cached, SUM(output) AS output
       FROM usage_log WHERE at >= ? GROUP BY day, agent`
    )
    .all(since) as { day: string; agent: string; fresh: number; cached: number; output: number }[]
  for (const u of usage) {
    // Cline had the API model's place up to 0.51.
    const route: WorkRoute | null = u.agent === 'cline' ? 'api' : routeOf(u.agent)
    const into = byDay.get(u.day)
    if (!route || !into) continue
    into[route] += Number(u.fresh) + Number(u.output)
    tokens.fresh += Number(u.fresh)
    tokens.cached += Number(u.cached)
    tokens.output += Number(u.output)
  }

  const asked = db
    .prepare('SELECT COUNT(*) AS n, COALESCE(SUM(seconds), 0) AS seconds, COUNT(DISTINCT project_id) AS projects FROM request_log WHERE at >= ?')
    .get(since) as { n: number; seconds: number; projects: number }
  const handoffs = db.prepare('SELECT COUNT(*) AS n FROM handoffs WHERE started_at >= ?').get(since) as { n: number }
  const latest = db
    .prepare('SELECT at, project_id AS projectId, text, outcome, seconds FROM request_log ORDER BY at DESC LIMIT ?')
    .all(LATEST) as { at: string; projectId: string; text: string; outcome: string; seconds: number }[]
  const name = (id: string): string => names.get(id) ?? 'a removed project'

  // A project taken off the list keeps its to-dos, but they aren't waiting for anyone.
  const todos = (
    db.prepare('SELECT project_id AS projectId, text FROM todos WHERE done = 0 ORDER BY updated_at DESC').all() as { projectId: string; text: string }[]
  ).filter((t) => names.has(t.projectId))

  return {
    days,
    tokens,
    requests: Number(asked.n),
    handoffs: Number(handoffs.n),
    seconds: Number(asked.seconds),
    activeProjects: Number(asked.projects),
    projects: names.size,
    latest: latest.map((r) => ({
      at: r.at,
      projectId: r.projectId,
      projectName: name(r.projectId),
      text: String(r.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 160),
      outcome: r.outcome,
      seconds: Number(r.seconds)
    })),
    openTodos: {
      count: todos.length,
      first: todos.slice(0, TODOS).map((t) => ({ projectId: t.projectId, projectName: name(t.projectId), text: t.text }))
    }
  }
}
