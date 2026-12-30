import { query, type HookCallback, type PreToolUseHookInput } from '@anthropic-ai/claude-agent-sdk'
import { app } from 'electron'
import { isAbsolute, relative, resolve } from 'path'
import type { DelegationActivity, LiveTokens } from '@shared/types'
import { resolveClaudeExecutable } from '../cli/claudeBinary'
import { NOT_IN_STARWRIGHT, STARWRIGHT_CLAUDE_SETTINGS } from '../cli/claudeOptions'
import type { ActiveExtension } from '../extensions/store'
import { OUTSIDE_PROJECT, commandDanger } from '../guard/commandPolicy'
import { projectPath } from '../local/localAgent'
import { friendlyToolLabel } from '../orchestrator/eventSchema'
import { claudeTrouble } from '../usage/claudeTrouble'
import { countsFromSdkResult, type TokenCounts } from '../usage/tokens'

// One piece of work done by Claude for another agent that leads the request: a run of its own, apart
// from the project's Claude conversation, held to the same rules as the other helpers. It can't hand
// the work on, start helper agents or ask the user questions.

const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const LOOK_TOOLS = ['Read', 'Glob', 'Grep']
const NOT_FOR_A_HELPER = ['Agent', 'Task', 'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode', 'Skill', 'SendMessage']

export interface ClaudeRunArgs {
  /** The whole task, background included. */
  prompt: string
  cwd: string
  timeoutMs: number
  signal?: AbortSignal
  goNutz: boolean
  /** Only looking (a review): it can read and search the project, nothing else. */
  readOnly?: boolean
  /** The project's secrets and the private temp folder, on top of the environment. */
  env?: Record<string, string | undefined>
  /** Alias or model id; omitted means the account's default. */
  model?: string
  web: boolean
  /** Image files the user attached: it may read these though they're outside the project. */
  images: string[]
  extensions: ActiveExtension[]
  memory?: { scriptPath: string; dbPath: string; projectId: string; projectPath: string }
  /** Asks the user about a command that only failed the folder check. */
  ask?: (command: string) => Promise<boolean>
  onActivity?: (activity: DelegationActivity) => void
  onTokens?: (tokens: LiveTokens) => void
}

export interface ClaudeRunResult {
  ok: boolean
  report: string
  counts: TokenCounts
  model?: string
  /** Claude itself can't work now: its plan is used up, or its service is down. */
  trouble?: 'limit' | 'outage'
}

const under = (path: string, folder: string): boolean => {
  const rel = relative(resolve(folder), resolve(path))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** Why a tool call isn't allowed in this run, or null. The rules Starwright's own agent is held to. */
export async function claudeToolDanger(
  tool: string,
  input: Record<string, unknown>,
  run: Pick<ClaudeRunArgs, 'cwd' | 'goNutz' | 'images' | 'ask' | 'readOnly'>,
  dataPath: string
): Promise<string | null> {
  if (run.readOnly && !LOOK_TOOLS.includes(tool)) return 'anything but reading the project'
  if (SHELL_TOOLS.has(tool)) {
    const command = String(input.command ?? '')
    const danger = commandDanger(command, { projectPath: run.cwd, goNutz: run.goNutz, dataPaths: [dataPath] })
    if (danger === OUTSIDE_PROJECT && run.ask && (await run.ask(command).catch(() => false))) return null
    return danger
  }
  const path = input.file_path ?? input.notebook_path ?? input.path
  if (typeof path !== 'string' || !path.trim()) return null
  const full = resolve(run.cwd, path.trim())
  if (tool === 'Read' && run.images.some((i) => resolve(i) === full)) return null
  if (projectPath(run.cwd, path)) return null
  if (under(full, dataPath)) return "Starwright's own data"
  return run.goNutz ? null : OUTSIDE_PROJECT
}

export async function runClaudeTask(args: ClaudeRunArgs): Promise<ClaudeRunResult> {
  const abort = new AbortController()
  const stop = (): void => abort.abort()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    stop()
  }, args.timeoutMs)
  args.signal?.addEventListener('abort', stop, { once: true })
  if (args.signal?.aborted) stop()

  const refused = new Set<string>()
  const judge = async (tool: string, input: Record<string, unknown>): Promise<string | null> => {
    const danger = await claudeToolDanger(tool, input, args, app.getPath('userData'))
    if (!danger) return null
    refused.add(danger)
    return `Starwright: ${danger} is not allowed in this run. Don't try another way round it; say in your report that it needs the user.`
  }
  const gate: HookCallback = async (event) => {
    if (event.hook_event_name !== 'PreToolUse') return { continue: true }
    const { tool_name, tool_input } = event as PreToolUseHookInput
    const why = await judge(tool_name, (tool_input ?? {}) as Record<string, unknown>)
    return {
      continue: true,
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: why ? 'deny' : 'allow', ...(why ? { permissionDecisionReason: why } : {}) }
    }
  }

  const counts: TokenCounts = { fresh: 0, cached: 0, output: 0, steps: 0 }
  /** Each reply arrives in several messages with the same id: counted once. */
  const seen = new Set<string>()
  const open = new Map<string, DelegationActivity>()
  let trouble: ClaudeRunResult['trouble']
  let last = ''
  const failed = (report: string): ClaudeRunResult => ({
    ok: false,
    report: [report, last && last !== report ? `Its last words: ${last.slice(0, 1500)}` : ''].filter(Boolean).join('\n'),
    counts,
    model: counts.model,
    ...(trouble ? { trouble } : {})
  })

  try {
    const run = query({
      prompt: args.prompt,
      options: {
        cwd: args.cwd,
        pathToClaudeCodeExecutable: resolveClaudeExecutable(),
        abortController: abort,
        model: args.model,
        env: { ...process.env, ...args.env, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' },
        permissionMode: args.readOnly ? 'default' : 'acceptEdits',
        ...(args.readOnly ? { tools: LOOK_TOOLS } : {}),
        systemPrompt: { type: 'preset', preset: 'claude_code' },
        disallowedTools: [...NOT_IN_STARWRIGHT, ...NOT_FOR_A_HELPER, ...(args.web ? [] : ['WebSearch', 'WebFetch'])],
        strictMcpConfig: true,
        settings: { ...STARWRIGHT_CLAUDE_SETTINGS, disableClaudeAiConnectors: true },
        mcpServers: {
          ...Object.fromEntries(args.extensions.map((e) => [e.server, { type: 'stdio' as const, command: e.command, args: e.args, env: e.env }])),
          ...(args.memory
            ? {
                vibe_memory: {
                  type: 'stdio' as const,
                  command: process.execPath,
                  args: [args.memory.scriptPath, args.memory.dbPath, args.memory.projectId, 'claude', args.memory.projectPath],
                  env: { ELECTRON_RUN_AS_NODE: '1' }
                }
              }
            : {})
        },
        hooks: { PreToolUse: [{ hooks: [gate] }] },
        // What Claude Code would still ask about by itself: the same rules, and no prompt.
        canUseTool: async (tool, input) => {
          const why = await judge(tool, input)
          return why ? { behavior: 'deny', message: why } : { behavior: 'allow', updatedInput: input }
        }
      }
    })
    for await (const message of run) {
      trouble = claudeTrouble(message) ?? trouble
      if (message.type === 'assistant') {
        const reply = message.message as { id?: string; model?: string; usage?: { input_tokens?: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null; output_tokens?: number }; content: { type: string; text?: string; id?: string; name?: string; input?: unknown }[] }
        if (reply.id && reply.usage && !seen.has(reply.id)) {
          seen.add(reply.id)
          counts.fresh += (reply.usage.input_tokens ?? 0) + (reply.usage.cache_creation_input_tokens ?? 0)
          counts.cached += reply.usage.cache_read_input_tokens ?? 0
          counts.output += reply.usage.output_tokens ?? 0
          counts.steps++
          counts.model = reply.model
          args.onTokens?.({ read: counts.fresh + counts.cached, written: counts.output, steps: counts.steps })
        }
        for (const block of reply.content) {
          if (block.type === 'text' && block.text?.trim()) {
            last = block.text.trim()
            args.onActivity?.({ id: `claude-${counts.steps}-${last.length}`, step: 'say', text: last.split('\n')[0].slice(0, 160), done: true, ok: true })
          } else if (block.type === 'tool_use' && block.id && block.name) {
            const input = (block.input ?? {}) as Record<string, unknown>
            const command = SHELL_TOOLS.has(block.name) ? String(input.command ?? '') : ''
            const activity: DelegationActivity = {
              id: block.id,
              step: command ? 'run' : EDIT_TOOLS.has(block.name) ? 'edit' : 'tool',
              text: command ? command.split('\n')[0].slice(0, 120) : friendlyToolLabel(block.name, input).slice(0, 160),
              ...(command ? { full: command } : {}),
              done: false
            }
            open.set(block.id, activity)
            args.onActivity?.(activity)
          }
        }
      } else if (message.type === 'user' && Array.isArray(message.message.content)) {
        for (const block of message.message.content) {
          if (typeof block !== 'object' || block.type !== 'tool_result') continue
          const activity = open.get(block.tool_use_id)
          if (!activity) continue
          open.delete(block.tool_use_id)
          args.onActivity?.({ ...activity, done: true, ok: !block.is_error })
        }
      } else if (message.type === 'result') {
        const result = message as { is_error?: boolean; subtype?: string; result?: string }
        Object.assign(counts, countsFromSdkResult(message as Parameters<typeof countsFromSdkResult>[0]))
        const text = String(result.result ?? '').trim()
        if (result.is_error || result.subtype !== 'success') return failed(text || `Claude stopped with an error (${result.subtype ?? 'unknown'}).`)
        const blocked = refused.size ? `\n[Starwright refused ${refused.size === 1 ? 'one thing' : `${refused.size} things`} Claude tried: ${[...refused].join('; ')}.]` : ''
        return { ok: true, report: `${text || '(Claude finished with no report.)'}${blocked}`, counts, model: counts.model }
      }
    }
    return failed('Claude finished without a report.')
  } catch (err) {
    if (args.signal?.aborted) throw new Error('Claude run was cancelled')
    if (timedOut) return failed(`Claude ran out of time (timed out after ${Math.round(args.timeoutMs / 60_000)} minutes).`)
    const message = (err as Error).message
    if (!trouble && /hit your|session limit|usage limit|\b429\b/i.test(message)) trouble = 'limit'
    return failed(message)
  } finally {
    clearTimeout(timer)
    args.signal?.removeEventListener('abort', stop)
    abort.abort()
  }
}

/** Called through this, so tests can put a stand-in here (the real one uses the user's plan). */
export const claudeHelper = { run: runClaudeTask }
