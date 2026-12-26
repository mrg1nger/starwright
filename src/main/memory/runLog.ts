import type { VibeEvent } from '@shared/types'
import { scrubSecrets } from '../cli/codexActivity'
import { cleanCommand, isTrivialCommand } from './commands'
import type { RunEntry, RunKind } from './store'

// What was run for each request, kept for the history tool ("how did we restart the VM last
// time?"): commands Claude ran, commands a hand-off ran (Codex, the API model, the local model), tools of
// other programs (a Hyper-V or SSH server, say) and the saved Deploy. Read from the chat's own
// events, which already have the project's secret values masked; commands are scrubbed again for
// keys that look like secrets. Commands that only look around (ls, cat, git status) are left out.

const SERVER_COMMAND = /\b(ssh|scp|rsync|sftp|plink|pscp)\b/i

/** Hand-off tools and who they go to; a routed one is decided later, so it stays "hand-off". */
const HANDOFF_AGENTS: [RegExp, string][] = [
  [/run_codex_subtask$/, 'codex'],
  [/run_cline_subtask$/, 'cline'],
  [/run_api_subtask$/, 'api'],
  [/run_local_subtask$/, 'local'],
  [/run_subtask$/, 'hand-off']
]

/** Starwright's own tools, memory and the browser: not "something run" in the project's world. */
const NOT_A_RUN = /^mcp__(vibe_|plugin_playwright|playwright)|browser_/i

const OUTPUT_CHARS = 800

type Run = Omit<RunEntry, 'createdAt'>

/** The approval Starwright sends for a plan, and replies like it: they say nothing about the work. */
const GO_AHEAD = /^(✅ Approved the plan\b.*|(yes|yep|ok(ay)?|sure|approved?|go ahead|do it|build it)([ ,.!]+(please|go ahead|do it|build it|thanks))*[ .!]*)$/i

/**
 * What a run is filed under when the user sends `text` after `previous`: the message itself, or,
 * for "✅ Approved the plan. Go ahead…" and short go-aheads, the request that led to it.
 */
export function requestLabel(previous: string, text: string): string {
  const t = text.trim()
  return previous && t.length < 80 && GO_AHEAD.test(t) ? previous : t
}

function commandKind(command: string): RunKind {
  return SERVER_COMMAND.test(command) ? 'server' : 'command'
}

/** A tool's output as text, secrets scrubbed, the start kept. */
function outputText(raw: unknown, fallback: string): string {
  let text: string
  if (typeof raw === 'string') text = raw
  else if (Array.isArray(raw)) {
    // Tool results are often [{ type: 'text', text }].
    text = raw.map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text: unknown }).text) : '')).join('\n')
  } else if (raw !== undefined && raw !== null) text = JSON.stringify(raw)
  else text = ''
  text = text.trim() || fallback
  return scrubSecrets(text.slice(0, OUTPUT_CHARS * 2)).slice(0, OUTPUT_CHARS)
}

/** "mcp__hyperv__vm_clone" → "hyperv: vm_clone {…}" */
function toolText(name: string, input: unknown): string {
  const short = name.replace(/^mcp__/, '').replace(/__/, ': ')
  let args = ''
  try {
    args = input && typeof input === 'object' && Object.keys(input as object).length ? ` ${JSON.stringify(input)}` : ''
  } catch {
    args = ''
  }
  return scrubSecrets(`${short}${args}`).slice(0, 600)
}

/**
 * Turns one project's chat events, in order, into what was run. `request` is the user's request
 * being worked on when the event came. One per project: it pairs each call with its result.
 */
export class RunCollector {
  private pending = new Map<string, Omit<Run, 'ok' | 'output'>>()
  /** Running hand-offs (tool call id → agent), latest last: a hand-off's commands are its agent's. */
  private handoffs = new Map<string, string>()
  private handoffCount = 0
  private seen = new Set<string>()

  constructor(private readonly request: () => string) {}

  take(event: VibeEvent): Run[] {
    switch (event.type) {
      case 'tool_call': {
        const handoff = HANDOFF_AGENTS.find(([re]) => re.test(event.name))
        if (handoff) {
          this.handoffs.set(event.toolUseId, handoff[1])
          this.handoffCount++
          return []
        }
        if (event.name === 'Bash' || event.name === 'PowerShell') {
          const command = String((event.input as { command?: unknown } | undefined)?.command ?? '')
          if (!command.trim() || isTrivialCommand(command)) return []
          this.pending.set(event.toolUseId, { kind: commandKind(command), agent: 'claude', text: cleanCommand(command), request: this.request() })
          return []
        }
        if (event.name.startsWith('mcp__') && !NOT_A_RUN.test(event.name)) {
          this.pending.set(event.toolUseId, { kind: 'tool', agent: 'claude', text: toolText(event.name, event.input), request: this.request() })
        }
        return []
      }
      case 'tool_result': {
        if (this.handoffs.delete(event.toolUseId)) return []
        const call = this.pending.get(event.toolUseId)
        if (!call) return []
        this.pending.delete(event.toolUseId)
        return [{ ...call, ok: event.ok, output: outputText(event.raw, event.summary) }]
      }
      case 'delegation_activity': {
        const a = event.activity
        if (a.step !== 'run' || !a.done) return []
        const key = `${this.handoffCount}:${a.id}`
        if (this.seen.has(key)) return []
        this.seen.add(key)
        const command = a.full ?? a.text
        if (!command?.trim() || isTrivialCommand(command)) return []
        // Outside a hand-off (Codex taking over while Claude is out), it's Codex's.
        const agent = [...this.handoffs.values()].at(-1) ?? 'codex'
        return [
          {
            kind: commandKind(command),
            agent,
            text: cleanCommand(command),
            ok: a.ok ?? null,
            output: a.detail ? scrubSecrets(a.detail).slice(0, OUTPUT_CHARS) : '',
            request: this.request()
          }
        ]
      }
      case 'deploy_result':
        return [
          {
            kind: 'deploy',
            agent: 'deploy',
            text: `Deploy "${event.name}"`,
            ok: event.ok,
            output: [
              event.ok ? `Done in ${event.seconds}s.` : event.stopped ? 'Stopped.' : `Failed at "${event.failedStep ?? '?'}".`,
              event.rolledBack ? 'The previous version was put back.' : '',
              event.detail ?? ''
            ]
              .filter(Boolean)
              .join(' '),
            request: this.request()
          }
        ]
      case 'turn_complete':
        this.pending.clear()
        this.handoffs.clear()
        this.seen.clear()
        return []
      default:
        return []
    }
  }
}
