import { startName } from '@shared/leader'
import { takesText, type TeamAgent } from '@shared/team'

/** Who can take a hand-off from an agent leading a request. */
export interface LeaderHelpers {
  claude?: boolean
  codex: boolean
  /** The API model and the local model from Settings. */
  api: boolean
  local: boolean
  team: TeamAgent[]
}

/** Most pieces one request is split into: another agent's time isn't on the leader's clock, so something else has to end it. */
export const MAX_HAND_OFFS = 12

/**
 * What a leading agent is told about handing work off, or null when nobody can take any (then it isn't
 * offered the tool). Small requests are said to be its own: a hand-off costs more than a small change.
 */
export function leadingNote(helpers: LeaderHelpers): string | null {
  const who = [
    helpers.claude ? "Claude (strongest; for the hard pieces: it uses the user's Claude plan)" : '',
    helpers.codex ? 'Codex (strong; harder work)' : '',
    helpers.api ? 'the API model' : '',
    helpers.local ? 'the local model (free; simple work only)' : '',
    ...helpers.team.map((a) => `${a.name} (${takesText(a).toLowerCase()}${a.about ? `; "${a.about.slice(0, 120)}"` : ''})`)
  ].filter(Boolean)
  if (!who.length) return null
  return `Handing work off: you lead this request, and run_subtask gives a piece of it to another agent. Who can take work now: ${who.join(', ')}. Starwright picks one from the kind and difficulty you give; when the user asked for one of them, set agent or member (naming it in the prompt does nothing).
- A small request (a change or two in one or two files, a question, a command to run): do it yourself. Handing it off costs more than doing it.
- A bigger one (a feature with its tests and docs, several separate parts): look at the project first and decide the pieces and how they fit (names, exports, file formats). Then hand off each self-contained piece, one at a time, in the order they depend on each other. Keep for yourself what ties them together.
- The other agent doesn't see this conversation. Give it the exact files, names and behaviour you decided, what "done" looks like, and how to check it.
- Judge each result by its files, diff and checks. Read the code when something looks off. Fix small problems yourself; hand a piece back at most once.
- If the user says who should do what, follow it.
- You answer for the whole request. Before your report, run the project's tests and make sure every part the user asked for is there. Don't say in the report who did which piece: Starwright adds that from its records.`
}

/** One piece of a request that was handed out, from Starwright's own records. */
export interface HandedPiece {
  /** Who did it (or tried last), as named in a sentence. */
  by: string
  kind: string
  files: string[]
  ok: boolean
}

/**
 * Who did what, for the end of the leader's report. From the records, not the leader: on Lazarus
 * (2026-12-29) Kimi reported a piece as its own that the local model had written.
 */
export function whoDidWhat(leader: string, pieces: HandedPiece[]): string {
  if (!pieces.length) return ''
  const line = (p: HandedPiece): string => {
    const files = p.files.length ? `: ${p.files.slice(0, 6).join(', ')}${p.files.length > 6 ? ` and ${p.files.length - 6} more` : ''}` : p.ok ? ' (no files changed)' : ''
    return `- ${startName(p.by)}, ${p.kind}${files}${p.ok ? '' : " (couldn't finish)"}`
  }
  return `**Who did what** (from Starwright's records)\n${pieces.map(line).join('\n')}\n- ${startName(leader)}: led the request, and the rest`
}

/**
 * The team agent a piece is meant for when the leader wrote its name in the task but didn't set
 * member: one the user named in the request too. Null when none or more than one fits.
 */
export function namedInTask(prompt: string, request: string, team: TeamAgent[], leader: string): string | null {
  const has = (text: string, name: string, flags: string): boolean => new RegExp(`(^|[^\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, `u${flags}`).test(text)
  const found = team.filter((a) => a.on && a.name !== leader && has(prompt, a.name, '') && has(request, a.name, 'i'))
  return found.length === 1 ? found[0].name : null
}
