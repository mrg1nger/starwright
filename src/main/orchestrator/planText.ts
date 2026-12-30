import { readFileSync } from 'fs'

// Claude Code has Claude write its plan to a file, then call ExitPlanMode, and puts the file's text
// in that call as it goes out. Claude often does both in one step: the text is then what the file
// held BEFORE the write (nothing, or an older plan), and the user got a blank or outdated card. By
// the time ExitPlanMode asks for permission the write has finished, so the file is read then.

/** The plan to show: what the plan file says now, or the text that came with the call if there's no such file. */
export function currentPlan(file: string | undefined, sent: unknown): string {
  if (file) {
    try {
      const text = readFileSync(file, 'utf-8').trim()
      if (text) return text
    } catch {
      // Gone (cleared once a plan is built or cancelled) or unreadable: use what was sent.
    }
  }
  return typeof sent === 'string' ? sent.trim() : ''
}

/** What Claude is told when there is no plan to show: the user sees no card until it's written out. */
export function noPlanReason(file: string | undefined): string {
  return `There is no plan to show: the plan file${file ? ` (${file})` : ''} is missing or empty (Starwright clears it once a plan is built or cancelled). The user has NOT seen a plan. Write the whole plan to the plan file again with the Write tool (not Edit), then call ExitPlanMode again.`
}
