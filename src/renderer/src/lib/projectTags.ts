import type { ProjectRecord } from '@shared/types'

/** The "No tags" filter: the projects still to sort. Not a name a tag can have. */
export const NO_TAGS = ''

/** Every tag in use with how many projects have it, by name; then "No tags", when only some have none. */
export function tagCounts(projects: ProjectRecord[]): { tag: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const p of projects) for (const t of p.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1)
  const list = [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => a.tag.localeCompare(b.tag, undefined, { sensitivity: 'base' }))
  const none = projects.filter((p) => !p.tags?.length).length
  if (list.length && none) list.push({ tag: NO_TAGS, count: none })
  return list
}

/** The chosen filters after clicking one: tags add up (a project needs all of them); "No tags" stands alone. */
export function toggleTag(chosen: string[], tag: string): string[] {
  if (chosen.includes(tag)) return chosen.filter((t) => t !== tag)
  return tag === NO_TAGS ? [NO_TAGS] : [...chosen.filter((t) => t !== NO_TAGS), tag]
}

/** The projects with all the chosen tags whose name, folder or tags hold every word typed. */
export function filterProjects(projects: ProjectRecord[], chosen: string[], search: string): ProjectRecord[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)
  return projects.filter((p) => {
    const tags = p.tags ?? []
    if (!chosen.every((t) => (t === NO_TAGS ? !tags.length : tags.includes(t)))) return false
    const text = [p.name, p.path, ...tags].join('\n').toLowerCase()
    return words.every((w) => text.includes(w))
  })
}

/** "today", "yesterday", "5 days ago", then the date. */
export function openedText(iso: string, now = new Date()): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  const day = (d: Date): number => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000
  const days = day(now) - day(at)
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 14) return `${days} days ago`
  return at.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) })
}
