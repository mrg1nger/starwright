import { readFileSync } from 'fs'
import { join } from 'path'
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk'

// The MCP servers a project lists in its own .mcp.json. Claude's session only gets the servers
// Starwright passes it (strictMcpConfig), so the user's own Claude Code connections (other computers,
// claude.ai connectors) stay out of their projects (2026-11-30); the project's own servers are read
// here and passed on, as Claude Code would have loaded them itself.

/** ${NAME} and ${NAME:-default}, as Claude Code expands them in .mcp.json. */
function expand(text: string, env: Record<string, string | undefined>): string {
  return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (whole, name: string, fallback?: string) => env[name] ?? fallback ?? whole)
}

function strings(value: unknown, env: Record<string, string | undefined>): string[] | undefined {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').map((v) => expand(v, env)) : undefined
}

function stringMap(value: unknown, env: Record<string, string | undefined>): Record<string, string> | undefined {
  if (!value || typeof value !== 'object') return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(value)) if (typeof v === 'string') out[k] = expand(v, env)
  return out
}

/** One server from .mcp.json, or undefined if it isn't one Claude Code could start. */
function serverConfig(raw: unknown, env: Record<string, string | undefined>): McpServerConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const s = raw as Record<string, unknown>
  const extra = {
    ...(typeof s.timeout === 'number' ? { timeout: s.timeout } : {}),
    ...(typeof s.alwaysLoad === 'boolean' ? { alwaysLoad: s.alwaysLoad } : {})
  }
  if ((s.type === 'http' || s.type === 'sse') && typeof s.url === 'string') {
    const headers = stringMap(s.headers, env)
    return { type: s.type, url: expand(s.url, env), ...(headers ? { headers } : {}), ...extra }
  }
  if ((s.type === undefined || s.type === 'stdio') && typeof s.command === 'string') {
    const args = strings(s.args, env)
    const serverEnv = stringMap(s.env, env)
    return { type: 'stdio', command: expand(s.command, env), ...(args ? { args } : {}), ...(serverEnv ? { env: serverEnv } : {}), ...extra }
  }
  return undefined
}

/** The servers in the project's .mcp.json ({} when there's none or it doesn't read). Never throws. */
export function projectMcpServers(projectPath: string, env: Record<string, string | undefined> = process.env): Record<string, McpServerConfig> {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(join(projectPath, '.mcp.json'), 'utf8'))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.warn("The project's .mcp.json didn't read:", (err as Error).message)
    return {}
  }
  const servers = (parsed as { mcpServers?: unknown })?.mcpServers
  if (!servers || typeof servers !== 'object') return {}
  const out: Record<string, McpServerConfig> = {}
  for (const [name, raw] of Object.entries(servers)) {
    const config = serverConfig(raw, env)
    if (config) out[name] = config
  }
  return out
}
