import { takesText, type TeamAgent } from '@shared/team'

/** Who can take a hand-off from an agent leading a request. */
export interface LeaderHelpers {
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
    helpers.codex ? 'Codex (strong; harder work)' : '',
    helpers.api ? 'the API model' : '',
    helpers.local ? 'the local model (free; simple work only)' : '',
    ...helpers.team.map((a) => `${a.name} (${takesText(a).toLowerCase()}${a.about ? `; "${a.about.slice(0, 120)}"` : ''})`)
  ].filter(Boolean)
  if (!who.length) return null
  return `Handing work off: you lead this request, and run_subtask gives a piece of it to another agent. Who can take work now: ${who.join(', ')}. Starwright picks one from the kind and difficulty you give; set agent or member only when the user asked for that one.
- A small request (a change or two in one or two files, a question, a command to run): do it yourself. Handing it off costs more than doing it.
- A bigger one (a feature with its tests and docs, several separate parts): look at the project first and decide the pieces and how they fit (names, exports, file formats). Then hand off each self-contained piece, one at a time, in the order they depend on each other. Keep for yourself what ties them together.
- The other agent doesn't see this conversation. Give it the exact files, names and behaviour you decided, what "done" looks like, and how to check it.
- Judge each result by its files, diff and checks. Read the code when something looks off. Fix small problems yourself; hand a piece back at most once.
- If the user says who should do what, follow it.
- You answer for the whole request. Before your report, run the project's tests and make sure every part the user asked for is there. In the report, say which agent did which piece.`
}
