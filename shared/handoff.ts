// Hand-offs Starwright routes (run_subtask): Claude describes the task, Starwright picks the agent.
// The chat card learns who got it from the progress note, written and read here.

/** 'Cline' only in hand-offs made up to 0.51, before the API model took its place. */
export type HandoffAgent = 'Claude' | 'Codex' | 'API model' | 'Local model' | 'Cline'

/** The routed hand-off tool, as the chat sees it. */
export const SUBTASK_TOOL_NAME = 'mcp__vibe_tools__run_subtask'

/** The agent's name in a sentence ("the local model"). */
export function agentName(agent: HandoffAgent): string {
  return agent === 'Local model' ? 'the local model' : agent === 'API model' ? 'the API model' : agent
}

/** The progress note when Starwright gives a routed hand-off to an agent. */
export function routedNote(agent: HandoffAgent, difficulty: string, kind: string, member?: string): string {
  if (member) return `Handed to ${member} (${agent}; ${difficulty} ${kind})`
  return `Handed to ${agentName(agent)} (${difficulty} ${kind})`
}

const TEAM_NOTE = /^Handed to ([^()]+) \((API model|Local model); /

/** The team agent a routed hand-off's progress note names, if it's one's. */
export function memberOfRoutedNote(note: string): string | undefined {
  return TEAM_NOTE.exec(note)?.[1]
}

/** Which agent a routed hand-off's progress note names, if it's one. */
export function agentOfRoutedNote(note: string): HandoffAgent | null {
  const team = TEAM_NOTE.exec(note)
  if (team) return team[2] as HandoffAgent
  const m = /^Handed to (Claude|Codex|Cline|the API model|the local model) \(/.exec(note)
  if (!m) return null
  return m[1] === 'the local model' ? 'Local model' : m[1] === 'the API model' ? 'API model' : (m[1] as HandoffAgent)
}

/** The id hand-off records use for an agent ("local", "api", "codex"). */
export function agentId(agent: HandoffAgent): string {
  return agent === 'Local model' ? 'local' : agent === 'API model' ? 'api' : agent.toLowerCase()
}
