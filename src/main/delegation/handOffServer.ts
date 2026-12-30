import { randomBytes, timingSafeEqual } from 'crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { SUBTASK_TOOL, subtaskArgs, type SubtaskArgs } from '../local/localAgent'

// run_subtask for Codex when it leads a request: a small tool server (MCP over HTTP) on this computer
// only, there for that one request and answering only to its random key. The other leaders get the
// tool inside Starwright; Codex is a program of its own, so it calls back.

export interface HandOffServer {
  url: string
  /** What the caller has to send as its bearer token. */
  key: string
  close: () => void
}

export type RunSubtask = (args: SubtaskArgs) => Promise<{ text: string; ok: boolean }>

const MAX_BODY = 1_000_000
/** Something is sent this often while a hand-off runs, so the connection isn't dropped for being quiet. */
const KEEP_ALIVE_MS = 15_000

interface RpcRequest {
  id?: string | number | null
  method?: string
  params?: { protocolVersion?: string; name?: string; arguments?: Record<string, unknown> }
}

async function answer(message: RpcRequest, run: RunSubtask): Promise<object> {
  switch (message.method) {
    case 'initialize':
      return { result: { protocolVersion: message.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'starwright_team', version: '1.0.0' } } }
    case 'ping':
      return { result: {} }
    case 'tools/list':
      return { result: { tools: [{ name: SUBTASK_TOOL.function.name, description: SUBTASK_TOOL.function.description, inputSchema: SUBTASK_TOOL.function.parameters }] } }
    case 'tools/call': {
      if (message.params?.name !== SUBTASK_TOOL.function.name) return { error: { code: -32602, message: 'No such tool.' } }
      const args = subtaskArgs(message.params.arguments ?? {})
      const done = typeof args === 'string' ? { text: args, ok: false } : await run(args).catch((err: Error) => ({ text: `The hand-off failed: ${err.message}`, ok: false }))
      return { result: { content: [{ type: 'text', text: done.text }], isError: !done.ok } }
    }
    default:
      return { error: { code: -32601, message: 'Not supported.' } }
  }
}

export async function startHandOffServer(run: RunSubtask): Promise<HandOffServer> {
  const key = randomBytes(32).toString('hex')
  const wanted = Buffer.from(`Bearer ${key}`)
  const allowed = (req: IncomingMessage): boolean => {
    const given = Buffer.from(req.headers.authorization ?? '')
    return given.length === wanted.length && timingSafeEqual(given, wanted)
  }
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const end = (status: number): void => void res.writeHead(status).end()
    // A web page has no business here (it always says where it's from).
    if (!allowed(req) || req.headers.origin) return end(401)
    if (req.method !== 'POST') return end(405)
    let raw = ''
    for await (const chunk of req) {
      raw += String(chunk)
      if (raw.length > MAX_BODY) return end(413)
    }
    let message: RpcRequest
    try {
      message = JSON.parse(raw) as RpcRequest
    } catch {
      return end(400)
    }
    // A notification gets no answer.
    if (message.id === undefined || message.id === null) return end(202)
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    const alive = setInterval(() => res.write(': working\n\n'), KEEP_ALIVE_MS)
    try {
      const reply = await answer(message, run)
      res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, ...reply })}\n\n`)
    } finally {
      clearInterval(alive)
    }
  }
  const server = createServer((req, res) => {
    handle(req, res).catch(() => res.destroy())
  })
  await new Promise<void>((done, fail) => {
    server.once('error', fail)
    server.listen(0, '127.0.0.1', done)
  })
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    key,
    close: () => {
      server.close()
      server.closeAllConnections()
    }
  }
}
