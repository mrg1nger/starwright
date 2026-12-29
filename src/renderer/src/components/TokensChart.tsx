import { useState } from 'react'
import type { DashboardStats, WorkRoute } from '@shared/types'

const ROUTES: { id: WorkRoute; label: string }[] = [
  { id: 'claude', label: 'Claude' },
  { id: 'codex', label: 'Codex' },
  { id: 'api', label: 'API model' },
  { id: 'local', label: 'Local model' }
]

/** 1,284 / 12.9K / 4.2M */
export function compact(n: number): string {
  if (n < 10_000) return Math.round(n).toLocaleString()
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n)
}

/** A round number at or above the biggest day, for the top of the axis. */
function niceTop(max: number): number {
  if (max <= 0) return 1
  const unit = 10 ** Math.floor(Math.log10(max))
  return [1, 2, 3, 4, 5, 6, 8, 10].map((m) => m * unit).find((t) => t >= max)!
}

const dayOf = (day: string): Date => new Date(`${day}T00:00`)
const longDay = (day: string): string => dayOf(day).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })

/** Tokens per day, stacked by who used them. Point at a day (or tab to it) for its numbers; all of them are in the table. */
function TokensChart({ stats }: { stats: DashboardStats }) {
  const [at, setAt] = useState<number | null>(null)
  const { days } = stats
  const total = (d: DashboardStats['days'][number]): number => ROUTES.reduce((n, r) => n + d.tokens[r.id], 0)
  const max = Math.max(...days.map(total))
  const used = ROUTES.filter((r) => days.some((d) => d.tokens[r.id] > 0))
  if (!used.length) return <p className="memory-hint">Nothing recorded in this period yet. Usage is logged as you work.</p>
  const top = niceTop(max)
  const shown = at === null ? null : days[at]
  // A label under every day for a week, about six for longer.
  const every = days.length <= 7 ? 1 : Math.ceil(days.length / 6)

  return (
    <div className="tokens-chart">
      <ul className="tokens-legend">
        {used.map((r) => (
          <li key={r.id}>
            <span className={`tokens-key tokens-${r.id}`} />
            {r.label} <strong>{compact(days.reduce((n, d) => n + d.tokens[r.id], 0))}</strong>
          </li>
        ))}
      </ul>
      <div className="tokens-plot" onMouseLeave={() => setAt(null)}>
        <div className="tokens-axis" aria-hidden="true">
          <span>{compact(top)}</span>
          <span>{compact(top / 2)}</span>
          <span>0</span>
        </div>
        <div className="tokens-days">
          {days.map((d, i) => (
            <div
              key={d.day}
              className={`tokens-day${at === i ? ' at' : ''}`}
              tabIndex={0}
              role="img"
              aria-label={`${longDay(d.day)}: ${compact(total(d))} tokens`}
              onMouseEnter={() => setAt(i)}
              onClick={() => setAt(i)}
              onFocus={() => setAt(i)}
              onBlur={() => setAt(null)}
            >
              <div className="tokens-stack" style={{ height: `${(total(d) / top) * 100}%` }}>
                {[...used].reverse().map((r) =>
                  d.tokens[r.id] > 0 ? <span key={r.id} className={`tokens-${r.id}`} style={{ flexGrow: d.tokens[r.id] }} /> : null
                )}
              </div>
            </div>
          ))}
          {shown && at !== null && (
            <div className={`tokens-tip${at >= days.length / 2 ? ' left' : ''}`} style={{ '--at': (at + 0.5) / days.length } as React.CSSProperties}>
              <strong>{longDay(shown.day)}</strong>
              {used.map((r) => (
                <span key={r.id}>
                  <span className={`tokens-key tokens-${r.id}`} /> {r.label} <b>{compact(shown.tokens[r.id])}</b>
                </span>
              ))}
              {used.length > 1 && (
                <span>
                  Total <b>{compact(total(shown))}</b>
                </span>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="tokens-labels" aria-hidden="true">
        {days.map((d, i) => (
          <span key={d.day}>
            {(days.length - 1 - i) % every === 0
              ? dayOf(d.day).toLocaleDateString(undefined, days.length <= 7 ? { weekday: 'short' } : { day: 'numeric', month: 'short' })
              : ''}
          </span>
        ))}
      </div>
      <p className="dash-note">
        {compact(stats.tokens.fresh)} new + {compact(stats.tokens.output)} written. Another {compact(stats.tokens.cached)} were re-read from the cache, which
        costs far less, so the chart leaves them out.
      </p>
      <details className="tokens-table">
        <summary>Show as a table</summary>
        <div>
          <table className="usage-table">
            <thead>
              <tr>
                <th>Day</th>
                {used.map((r) => (
                  <th key={r.id}>{r.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...days].reverse().map((d) => (
                <tr key={d.day}>
                  <td>{longDay(d.day)}</td>
                  {used.map((r) => (
                    <td key={r.id}>{d.tokens[r.id].toLocaleString()}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  )
}

export default TokensChart
