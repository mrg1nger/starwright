// The last look before a request is reported as done: whoever led it goes back over what the user
// asked for, point by point, in the project itself, and does what was missed. The automatic checks
// say the code works; this says it's what was asked for.

/** A reply agreeing to something set out earlier in the conversation ("yes, make the three changes"). */
const AGREES = /^\W*(yes|yep|yeah|ok(ay)?|sure|do (it|that|them|all)|go ahead|go with|build (it|that|them)|please do)\b/i

/** Whether a request has enough in it for something to be missed. One small thing isn't worth the extra pass. */
export function worthChecking(request: string): boolean {
  const text = request.trim()
  // A document came with it (withDocuments): what's asked for is in there.
  if (text.length > 200 || AGREES.test(text) || text.includes('\n(Attached with it: ')) return true
  const parts = text
    .split(/\n+|[.;!?]\s+|,\s+|\s+(?:and|also|then|plus)\s+/i)
    .filter((p) => (p.match(/[\p{L}\p{N}]+/gu) ?? []).length >= 3)
  return parts.length >= 2
}

const MAX_REQUEST_CHARS = 8000

/** What the leader is told. `conversation`: it can see the earlier messages (Claude and Codex can). */
export function requestCheckPrompt(request: string, conversation: boolean): string {
  const asked = request.trim()
  const shown = asked.length > MAX_REQUEST_CHARS ? `${asked.slice(0, MAX_REQUEST_CHARS)}\n(cut here: the rest is in the request itself)` : asked
  return `[Starwright note: this message is automatic, not from the user. Before this counts as done, check the work against what the user asked for:

<request>
${shown}
</request>

1. List every separate thing it asks for${conversation ? ', including what it refers to from earlier in this conversation' : ''}. Leave out anything the user didn't ask for.
2. Check each one in the project as it is now: look at the file or run the check, rather than going by memory or by a report (yours or another agent's).
3. Do what is missing or wrong. Change nothing else, and don't repeat anything that already went out (a commit, push, release, deploy or message). If something needs the user's answer or OK, leave it and say so.

Then reply with only a Markdown list, in plain words, one item for each thing asked for, starting with its mark:
- ✅ done
- 🔧 was missing or wrong, fixed now (say what)
- ⚠️ not done (say why)
The user has already seen your report, so don't repeat it. If you couldn't check something, say so on its line.]`
}
