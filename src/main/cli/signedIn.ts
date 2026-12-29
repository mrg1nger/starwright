import type { CliName, CliStatus } from '@shared/types'

// Whether Claude Code and Codex are known to be missing (not installed, or signed out), from the last
// check that gave an answer. Unknown (nothing checked yet, or a check cut off) counts as there.

const missing: Record<CliName, boolean> = { claude: false, codex: false }

/** Notes a check's answer, and passes it on. */
export function noteStatus(status: CliStatus): CliStatus {
  if (status.status === 'logged_in') missing[status.cli] = false
  else if (status.status === 'not_installed' || status.status === 'logged_out') missing[status.cli] = true
  return status
}

/** Claude Code isn't installed or signed in here: another agent leads every request, as with Claude's fader at Off. */
export const claudeMissing = (): boolean => missing.claude
export const codexMissing = (): boolean => missing.codex

/** Why Claude isn't leading, for the chat. */
export function claudeOffReason(): string {
  return missing.claude ? "Claude isn't signed in" : "Claude's fader is at Off"
}
