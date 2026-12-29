import type { DashboardCard, DashboardCardId } from './types'

// The Dashboard's cards: what there is to choose from, and the edits (kept in settings, so every device shows the same).

export interface CardInfo {
  id: DashboardCardId
  title: string
  /** Shown when choosing cards to add. */
  about: string
}

export const DASHBOARD_CARDS: CardInfo[] = [
  { id: 'stats', title: 'At a glance', about: 'Requests, hand-offs, tokens and working time in the period' },
  { id: 'projects', title: 'Recent projects', about: 'The projects you opened last, to open with one click' },
  { id: 'tokens', title: 'Tokens used', about: 'Tokens per day, by who used them' },
  { id: 'versions', title: 'Versions', about: 'Starwright, Codex and the Claude Agent SDK, and whether newer ones are out' },
  { id: 'activity', title: 'Latest requests', about: 'What you asked for last, in every project, and how it went' },
  { id: 'todos', title: 'Open to-dos', about: "What's left on every project's to-do list" },
  { id: 'schedules', title: 'Coming up', about: 'The next scheduled jobs' },
  { id: 'work', title: 'Who did the work', about: "Claude's, Codex's, the API model's and the local model's share of the building" },
  { id: 'backup', title: 'Backups', about: 'When Starwright last backed itself up, and whether it worked' }
]

const DEFAULT_CARDS: DashboardCard[] = [{ id: 'stats', wide: true }, { id: 'projects' }, { id: 'tokens' }, { id: 'versions' }]

export function cardInfo(id: DashboardCardId): CardInfo {
  return DASHBOARD_CARDS.find((c) => c.id === id)!
}

/** The saved cards, without ones this version doesn't know or that are there twice; never changed, the usual four. */
export function dashboardCards(saved: unknown): DashboardCard[] {
  if (!Array.isArray(saved)) return DEFAULT_CARDS
  const seen = new Set<string>()
  return (saved as (Partial<DashboardCard> | null)[]).flatMap((c) => {
    if (!c?.id || seen.has(c.id) || !DASHBOARD_CARDS.some((k) => k.id === c.id)) return []
    seen.add(c.id)
    return [{ id: c.id, ...(c.wide ? { wide: true } : {}) }]
  })
}

/** Moves a card one place earlier (-1) or later (1). */
export function moveCard(cards: DashboardCard[], id: DashboardCardId, by: -1 | 1): DashboardCard[] {
  const from = cards.findIndex((c) => c.id === id)
  const to = from + by
  if (from < 0 || to < 0 || to >= cards.length) return cards
  const next = [...cards]
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

/** Drops a dragged card onto another one's place. */
export function dropCard(cards: DashboardCard[], id: DashboardCardId, onto: DashboardCardId): DashboardCard[] {
  const from = cards.findIndex((c) => c.id === id)
  const to = cards.findIndex((c) => c.id === onto)
  if (from < 0 || to < 0 || from === to) return cards
  const next = [...cards]
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}
