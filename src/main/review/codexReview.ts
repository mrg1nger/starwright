import type { ReviewFinding } from '@shared/types'
import { codexFailure, runCodexExec } from '../cli/codexExec'
import { countsFromCodexEvents, recordUsage } from '../usage/tokens'
import { diffSnapshots } from '../git/snapshots'
import { getSettings } from '../settings/store'

const MAX_DIFF_CHARS = 80_000

// Strict-mode structured output: every property required, no extras.
const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['high', 'medium', 'low'] },
          file: { type: 'string' },
          line: { type: ['integer', 'null'] },
          title: { type: 'string' },
          detail: { type: 'string' }
        },
        required: ['severity', 'file', 'line', 'title', 'detail'],
        additionalProperties: false
      }
    }
  },
  required: ['summary', 'findings'],
  additionalProperties: false
}

export interface ReviewResult {
  summary: string
  findings: ReviewFinding[]
}

export function reviewPrompt(request: string, diff: string, who = 'Claude', maxDiff = MAX_DIFF_CHARS): string {
  const truncated = diff.length > maxDiff
  return `You are reviewing code changes that another AI coding agent (${who}) just made in this project. You can only look: read any files you need for context, but don't change anything.

What the user asked ${who} for:
${request.slice(0, 8000)}

The changes${truncated ? ' (diff truncated; read the files for the rest)' : ''}:
\`\`\`diff
${diff.slice(0, maxDiff)}
\`\`\`

Go through what the user asked for point by point: anything asked for that these changes leave out is a finding too (it may already have been there before, so look first). Something a diff can't show (a command run, a deploy, a question answered) isn't missing.

Report only real problems in these changes: bugs, crashes, broken or missing functionality the user asked for, security issues (exposed secrets or API keys, injection, unsafe handling of user input), and data loss. Don't report style preferences, naming, or matters of taste. Severity: high = broken, insecure, or loses data; medium = likely bug or edge case that will bite; low = minor. Use line: null when a problem isn't tied to one line.

If the changes look correct, return an empty findings list. The summary is one or two plain-English sentences for a non-programmer.`
}

/** The change between two snapshots, or '' when nothing changed. */
export function changesBetween(projectPath: string, before: string, after: string): Promise<string> {
  return diffSnapshots(projectPath, before, after)
}

/** Has Codex review a diff. Throws if Codex can't run or returns something unusable. */
export async function reviewChanges(
  projectPath: string,
  diff: string,
  request: string,
  signal?: AbortSignal,
  projectId?: string,
  /** Who made the changes (the prompt names them). */
  who?: string
): Promise<ReviewResult> {
  const result = await runCodexExec({
    signal,
    prompt: reviewPrompt(request, diff, who),
    cwd: projectPath,
    readOnly: true,
    ephemeral: true,
    outputSchema: REVIEW_SCHEMA,
    model: getSettings().codexModel ?? undefined,
    effort: getSettings().codexEffort ?? undefined,
    timeoutMs: 300_000
  })
  recordUsage(projectId, 'review', 'codex', countsFromCodexEvents(result.events))
  if (result.exitCode !== 0 && !result.finalMessage) {
    throw new Error(codexFailure(result) ?? `Codex exited with code ${result.exitCode}`)
  }
  return parseReview(result.finalMessage)
}

const MAX_FINDINGS = 20

/** A reviewer's answer. Only Codex is held to the format, so the others' is found in what they wrote around it. */
export function parseReview(text: string): ReviewResult {
  let parsed: { summary?: unknown; findings?: unknown } | undefined
  // From each "{" to the last "}": the first that reads as an answer.
  const end = text.lastIndexOf('}') + 1
  for (let at = text.indexOf('{'), tries = 0; at !== -1 && at < end && tries < 50 && !parsed; at = text.indexOf('{', at + 1), tries++) {
    try {
      const value = JSON.parse(text.slice(at, end)) as { summary?: unknown; findings?: unknown }
      if (Array.isArray(value.findings)) parsed = value
    } catch {
      // not from here
    }
  }
  if (!parsed) throw new Error("the review wasn't in the expected format")
  const findings = (parsed.findings as (Partial<ReviewFinding> | null)[]).flatMap((f): ReviewFinding[] => {
    if (!f || typeof f !== 'object' || !(f.title || f.detail)) return []
    const severity = String(f.severity ?? '').toLowerCase()
    return [
      {
        severity: severity === 'high' || severity === 'low' ? severity : 'medium',
        file: String(f.file ?? ''),
        line: Number.isInteger(f.line) ? (f.line as number) : null,
        title: String(f.title || f.detail).slice(0, 300),
        detail: String(f.detail ?? '').slice(0, 2000)
      }
    ]
  })
  return { summary: typeof parsed.summary === 'string' ? parsed.summary : '', findings: findings.slice(0, MAX_FINDINGS) }
}

/** The follow-up message asking whoever led to deal with the review. */
export function fixPrompt(findings: ReviewFinding[], reviewer = 'Codex'): string {
  const list = findings
    .map(
      (f, i) =>
        `${i + 1}. [${f.severity}] ${f.file}${f.line ? `:${f.line}` : ''}: ${f.title}. ${f.detail}`
    )
    .join('\n')
  return `[VibeApp note: this message is automatic, not from the user. ${reviewer.replace(/^the /, 'The ')} reviewed the changes you just made and flagged the issues below. Check each against the code: fix the real problems, and for any you believe are false alarms, say so in one line with the reason. Then briefly tell the user what you changed.]

${list}`
}
