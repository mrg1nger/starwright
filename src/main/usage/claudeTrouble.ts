/** Why Claude can't take work: its plan is used up, or its service is down or can't be reached. */
export type ClaudeTrouble = 'limit' | 'outage'

/**
 * What an SDK message says is wrong with Claude, or null. Claude Code retries an outage itself for a few
 * minutes first; what arrives here is it giving up (a refused connection counts as a server_error too).
 */
export function claudeTrouble(message: unknown): ClaudeTrouble | null {
  const m = message as { type?: string; error?: string; is_error?: boolean; api_error_status?: number | null; parent_tool_use_id?: string | null }
  if (m.type === 'assistant') {
    if (m.error === 'rate_limit') return 'limit'
    // A helper agent's own failure isn't the end of the request: the main conversation may go on.
    if ((m.error === 'server_error' || m.error === 'overloaded') && !m.parent_tool_use_id) return 'outage'
    return null
  }
  if (m.type === 'result' && m.is_error === true) {
    if (m.api_error_status === 429) return 'limit'
    if ((m.api_error_status ?? 0) >= 500) return 'outage'
  }
  return null
}
