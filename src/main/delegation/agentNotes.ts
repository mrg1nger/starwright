import type { HandoffAgent } from '@shared/handoff'

// Remembered conventions are added to a hand-off's result for Claude to check the change against.
// Some are about one agent ("When Codex tool times out mid-task, check git diff…", "Codex's first
// pass produces mojibake…"): on Lazarus (2026-12-02) those came with the local model's hand-offs,
// where they don't apply.

const MENTIONS: Partial<Record<HandoffAgent, RegExp>> = {
  Codex: /\bcodex\b/i,
  'API model': /\bapi model\b/i,
  Cline: /\bcline\b/i,
  'Local model': /\blocal (model|llm|agent)\b|\blm ?studio\b/i
}

/** Whether a remembered note is about a different agent than the one that did the hand-off (and not about this one too). */
export function aboutOtherAgent(text: string, agent: HandoffAgent): boolean {
  if (MENTIONS[agent]?.test(text)) return false
  return (Object.keys(MENTIONS) as HandoffAgent[]).some((other) => other !== agent && MENTIONS[other]!.test(text))
}
