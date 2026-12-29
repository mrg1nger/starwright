// Help for the agent at the moment an edit goes wrong (2026-12-29): where the text it meant really is,
// when the text it gave isn't in the file, or is there more than once.

/** The longest passage compared, and the most work done looking for it (lines of the file × lines of the text). */
const MAX_LINES = 60
const MAX_COMPARED = 2_000_000
/** How alike a passage must be to be shown: below this it's more likely something else. */
const ALIKE = 0.6
/** How much of the file is shown back. */
const MAX_SHOWN = 4_000

/** A line as compared: spacing evened out, and typographic quotes, dashes and spaces as plain ones. */
function plain(line: string): string {
  return line
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
}

const words = (line: string): string[] => line.match(/\w+|[^\w\s]/g) ?? []

/** 0 to 1: how many of the two lines' words they share. */
function alike(a: string, b: string): number {
  if (a === b) return 1
  const x = words(a)
  const y = words(b)
  if (!x.length || !y.length) return 0
  const left = new Map<string, number>()
  for (const w of x) left.set(w, (left.get(w) ?? 0) + 1)
  let same = 0
  for (const w of y) {
    const n = left.get(w) ?? 0
    if (n > 0) {
      same++
      left.set(w, n - 1)
    }
  }
  return (2 * same) / (x.length + y.length)
}

/**
 * The passage of the file most like the text that wasn't found, with its line numbers, ready to add to
 * the error; '' when nothing is close. Says so when only the spacing or the quotes differ, which the
 * model can't see from its own copy.
 */
export function nearestText(content: string, oldText: string): string {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const asked = oldText.replace(/\r\n/g, '\n').replace(/^\n+|\s+$/g, '').split('\n').slice(0, MAX_LINES)
  const want = asked.map(plain)
  if (!want.some((l) => l.length > 3) || lines.length * want.length > MAX_COMPARED) return ''
  const have = lines.map(plain)
  // The same pair of lines comes up again and again in a file of look-alikes.
  const known = new Map<string, number>()
  const score = (a: string, b: string): number => {
    if (a === b) return 1
    const key = `${a}\u0000${b}`
    let s = known.get(key)
    if (s === undefined) known.set(key, (s = alike(a, b)))
    return s
  }
  // Long lines count for more: a passage isn't found by its closing brackets.
  const weight = want.map((l) => Math.min(l.length, 80) + 1)
  const total = weight.reduce((a, b) => a + b, 0)
  let best = { at: -1, score: 0 }
  let ties = 0
  for (let i = 0; i < lines.length; i++) {
    let sum = 0
    for (let j = 0; j < want.length && i + j < lines.length; j++) sum += score(want[j], have[i + j]) * weight[j]
    const s = sum / total
    if (s > best.score + 1e-9) {
      best = { at: i, score: s }
      ties = 0
    } else if (best.at >= 0 && Math.abs(s - best.score) <= 1e-9) ties++
  }
  if (best.at < 0 || best.score < ALIKE) return ''
  const end = Math.min(lines.length, best.at + want.length)
  const passage = lines.slice(best.at, end).join('\n')
  if (passage.length > MAX_SHOWN) return `\nThe closest text is at lines ${best.at + 1}-${end}: read that part again.`
  const where = end - best.at === 1 ? `line ${best.at + 1}` : `lines ${best.at + 1}-${end}`
  const why = best.score > 1 - 1e-9 ? ' (only its spacing, tabs or quotes differ from yours)' : ''
  return `\nThe closest text is at ${where}${ties ? `, and ${ties === 1 ? 'one other place is' : `${ties} other places are`} just as close` : ''}${why}. The file has:\n${passage}`
}

/** The lines where the text starts, for "appears 3 times" ('' when it isn't there as it stands). */
export function placesOf(content: string, oldText: string): string {
  const body = content.replace(/\r\n/g, '\n')
  const from = oldText.replace(/\r\n/g, '\n')
  if (!from) return ''
  const at: number[] = []
  let line = 1
  let counted = 0
  for (let i = body.indexOf(from); i >= 0 && at.length < 13; i = body.indexOf(from, i + from.length)) {
    for (; counted < i; counted++) if (body[counted] === '\n') line++
    at.push(line)
  }
  if (at.length < 2) return ''
  return `\nIt starts at lines ${at.slice(0, 12).join(', ')}${at.length > 12 ? ' and more' : ''}.`
}
