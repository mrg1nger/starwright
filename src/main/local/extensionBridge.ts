import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { killTree, trackChild } from '../cli/codexExec'
import type { ActiveExtension } from '../extensions/store'

// The user's extensions for the local model. Its tools are Starwright's own (see localAgent), so
// Starwright starts each extension the user gave it, offers the model the extension's tools next to
// its own, and passes each call on: a plain MCP client over stdio, as the extension check does.

/** Waiting for an extension to start (an npx one may download its package the first time). */
const START_TIMEOUT_MS = 60_000
/** One tool call. */
const CALL_TIMEOUT_MS = 120_000
/** Tools offered in all: each one's description and schema are read on every step of a small context. */
export const MAX_EXTENSION_TOOLS = 24
const DESCRIPTION_CHARS = 400

export interface BridgeTool {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export interface ExtensionBridge {
  /** The tools to offer the model, named <server>__<tool>. */
  tools: BridgeTool[]
  /** Whether a tool name is one of the extensions'. */
  has: (name: string) => boolean
  /** Which extension a tool name belongs to, and the tool's own name, for the activity line. */
  describe: (name: string) => { extension: string; tool: string } | undefined
  call: (name: string, args: Record<string, unknown>) => Promise<{ text: string; ok: boolean }>
  /** What couldn't be started or offered, for the model's task and the hand-off's feed. */
  problems: string[]
  close: () => void
}

interface ToolInfo {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
}

interface RpcMessage {
  id?: number
  result?: { tools?: ToolInfo[]; content?: { type: string; text?: string }[]; isError?: boolean }
  error?: { message?: string }
}

/** One running extension, spoken to with JSON-RPC lines over its stdin and stdout. */
class Connection {
  private nextId = 1
  private buffer = ''
  private stderr = ''
  private waiting = new Map<number, { resolve: (m: RpcMessage) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()
  private ended: string | undefined

  constructor(private child: ChildProcessWithoutNullStreams) {
    child.stdout.on('data', (chunk: Buffer) => {
      this.buffer += chunk.toString('utf-8')
      const lines = this.buffer.split('\n')
      this.buffer = lines.pop() ?? ''
      for (const line of lines) {
        let message: RpcMessage
        try {
          message = JSON.parse(line)
        } catch {
          continue // not protocol output (a banner, say)
        }
        const waiter = message.id !== undefined ? this.waiting.get(message.id) : undefined
        if (!waiter) continue
        clearTimeout(waiter.timer)
        this.waiting.delete(message.id!)
        waiter.resolve(message)
      }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString('utf-8')).slice(-1500)
    })
    const end = (why: string): void => {
      this.ended ??= why
      for (const [id, waiter] of this.waiting) {
        clearTimeout(waiter.timer)
        waiter.reject(new Error(this.endedText()))
        this.waiting.delete(id)
      }
    }
    child.once('error', (err) => end(err.message))
    child.once('exit', (code) => end(`it stopped (exit code ${code})`))
  }

  private endedText(): string {
    // The error line itself when there is one (Node puts it above the stack and below the code).
    const lines = this.stderr.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    const tail = (lines.find((l) => /^\w*Error\b|^Error:/.test(l)) ?? lines.slice(-2).join(' ')).slice(0, 300)
    return `${this.ended ?? 'it stopped'}${tail ? `: ${tail}` : ''}`
  }

  request(method: string, params: object, timeoutMs: number): Promise<RpcMessage> {
    if (this.ended) return Promise.reject(new Error(this.endedText()))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        reject(new Error(`no answer within ${Math.round(timeoutMs / 1000)} s`))
      }, timeoutMs)
      this.waiting.set(id, { resolve, reject, timer })
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  }

  notify(method: string): void {
    if (!this.ended) this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n')
  }

  close(): void {
    killTree(this.child)
  }
}

/** The name the model calls a tool by: letters, digits, _ and - only, at most 64 characters. */
export function bridgeToolName(server: string, tool: string): string {
  return `${server}__${tool}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)
}

/** A tool call's result as text for the model (pictures can't be read by it, so they're named). */
export function resultText(result: RpcMessage['result']): string {
  const parts = (result?.content ?? []).map((c) => (c.type === 'text' ? (c.text ?? '') : `[${c.type} left out]`))
  return parts.join('\n').trim() || '(no output)'
}

/**
 * Starts the extensions and lists their tools. Never throws: one that won't start is left out and
 * named in `problems`, and the others are still offered.
 */
export async function startExtensionBridge(
  extensions: ActiveExtension[],
  options: { cwd: string; env?: Record<string, string>; signal?: AbortSignal; startTimeoutMs?: number }
): Promise<ExtensionBridge> {
  const connections: Connection[] = []
  const tools: BridgeTool[] = []
  const routes = new Map<string, { connection: Connection; tool: string; extension: string }>()
  const problems: string[] = []

  await Promise.all(
    extensions.map(async (ext) => {
      let connection: Connection | undefined
      try {
        const child = trackChild(
          spawn(ext.command, ext.args, {
            cwd: options.cwd,
            env: { ...process.env, ...(options.env ?? {}), ...ext.env },
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe']
          })
        )
        connection = new Connection(child)
        connections.push(connection)
        const wait = options.startTimeoutMs ?? START_TIMEOUT_MS
        const started = await connection.request(
          'initialize',
          { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'starwright-local-model', version: '1' } },
          wait
        )
        if (started.error) throw new Error(started.error.message ?? 'it refused to start')
        connection.notify('notifications/initialized')
        const listed = await connection.request('tools/list', {}, wait)
        if (listed.error) throw new Error(listed.error.message ?? "it didn't list its tools")
        for (const tool of listed.result?.tools ?? []) {
          const name = bridgeToolName(ext.server, tool.name)
          if (routes.has(name)) continue
          routes.set(name, { connection, tool: tool.name, extension: ext.name })
          tools.push({
            type: 'function',
            function: {
              name,
              description: `(${ext.name}) ${(tool.description ?? '').slice(0, DESCRIPTION_CHARS)}`.trim(),
              parameters: tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : { type: 'object', properties: {} }
            }
          })
        }
      } catch (err) {
        connection?.close()
        problems.push(`${ext.name} couldn't be started (${(err as Error).message})`)
      }
    })
  )

  // Kept to a size the local model can carry on every step.
  if (tools.length > MAX_EXTENSION_TOOLS) {
    for (const dropped of tools.splice(MAX_EXTENSION_TOOLS)) routes.delete(dropped.function.name)
    problems.push(`only the first ${MAX_EXTENSION_TOOLS} extension tools are offered, to leave room in the local model's context`)
  }

  const close = (): void => {
    for (const c of connections) c.close()
  }
  options.signal?.addEventListener('abort', close, { once: true })

  return {
    tools,
    problems,
    has: (name) => routes.has(name),
    describe: (name) => {
      const route = routes.get(name)
      return route ? { extension: route.extension, tool: route.tool } : undefined
    },
    call: async (name, args) => {
      const route = routes.get(name)
      if (!route) return { text: `There is no extension tool called ${name}.`, ok: false }
      try {
        const answer = await route.connection.request('tools/call', { name: route.tool, arguments: args }, CALL_TIMEOUT_MS)
        if (answer.error) return { text: `${route.extension} refused: ${answer.error.message ?? 'an error'}`, ok: false }
        return { text: resultText(answer.result), ok: !answer.result?.isError }
      } catch (err) {
        return { text: `${route.extension} didn't answer: ${(err as Error).message}`, ok: false }
      }
    },
    close
  }
}
