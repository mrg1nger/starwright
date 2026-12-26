import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'http'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { updateSettings } from '../../src/main/settings/store'
import { NOT_IN_STARWRIGHT } from '../../src/main/cli/claudeOptions'
import { makeProject, projectId, testSession } from '../support/fixtures'

// What Claude reads on every request in a build session: the system prompt and the tools sent in
// full. The session is pointed at a stand-in for Anthropic's API on this computer, which records the
// request and refuses it: nothing leaves the computer and no plan usage is spent.
//
// Fails when it grows past BUDGET_TOKENS, so growth is a decision, not an accident. A Claude Code update
// that adds tools trips it too: look at the breakdown it writes (PROMPT_SIZE_OUT, or prompt-size.json in
// the temp folder), then cut something or raise the budget on purpose.
//
// Counted: Claude Code's own instructions, its notes in the first message and its built-in tools, and
// Starwright's (instructions, vibe_memory, the vibe_tools sent in full). Not counted: the project's own
// MCP servers, which differ per project.
//
// Measured 2026-11-30. Claude Code 2.1.283: ~30,000 tokens (one real request on Haiku: 30,023); Claude
// Code's own file memory and the tools that don't work in Starwright took ~6,400 of it. Claude Code
// 2.1.332: 22,096 in a real request on Haiku, after its list of the user's skills (~6,000) was cut.
// Claude Code 2.1.358 (2026-12-25): ~29,300 counted after SavePlugin (~2,000) was cut; the rest of the
// growth is its own longer tool descriptions (Bash 1.3k -> 3.7k, Agent 1.0k -> 3.0k, ...). Accepted by the user.

const CHARS_PER_TOKEN = 3.2
const BUDGET_TOKENS = 29_500

interface Captured {
  model?: string
  system?: { text?: string }[] | string
  tools?: { name: string; description?: string; input_schema?: unknown; defer_loading?: boolean }[]
  messages?: { role: string; content: unknown }[]
}

const tokens = (chars: number): number => Math.round(chars / CHARS_PER_TOKEN)

test('what Claude reads on every request stays within its budget', { timeout: 180_000 }, async (t) => {
  const bodies: Captured[] = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      if (req.method === 'POST' && req.url?.startsWith('/v1/messages') && !req.url.includes('count_tokens')) {
        try {
          bodies.push(JSON.parse(raw) as Captured)
        } catch {
          // not JSON: ignore
        }
      }
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Starwright prompt-size capture' } }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  t.after(() => server.close())
  const port = (server.address() as { port: number }).port
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${port}`
  // Claude Code only holds tools back (loaded with ToolSearch when needed) when it talks to Anthropic
  // itself; for any other address it sends them all, unless told the address handles that too.
  process.env.ENABLE_TOOL_SEARCH ??= 'true'
  // Run from inside Claude Code (an editor, a terminal), its own settings would leak into the session
  // (entry point, extra tools): the installed app starts without them.
  for (const key of Object.keys(process.env)) if (/^CLAUDE(CODE$|_CODE_|_PID$|_EFFORT$|_AGENT_SDK)/.test(key)) delete process.env[key]

  updateSettings({ claudeModel: 'sonnet', autoMemory: true, webSearch: true })
  // A project with its own MCP server in .mcp.json (the smallest server that lists one tool), which
  // must still reach Claude now that only the servers Starwright passes do.
  const dir = makeProject()
  writeFileSync(
    join(dir, 'project-tool.cjs'),
    `require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.id === undefined) return
  const result = msg.method === 'initialize'
    ? { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'project-tool', version: '1.0.0' } }
    : msg.method === 'tools/list' ? { tools: [{ name: 'shelf_count', description: 'Counts the shelves.', inputSchema: { type: 'object', properties: {} } }] } : {}
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n')
})\n`
  )
  writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { project_tool: { command: 'node', args: ['${PROJECT_TOOL_DIR}/project-tool.cjs'], alwaysLoad: true } } }))
  process.env.PROJECT_TOOL_DIR = dir.replace(/\\/g, '/')
  const s = testSession(t, projectId('promptsize'), dir)
  s.send('Say OK.')
  const deadline = Date.now() + 120_000
  while (!bodies.some((b) => (b.tools?.length ?? 0) > 5) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 500))
  const body = bodies.filter((b) => (b.tools?.length ?? 0) > 5).sort((a, b) => JSON.stringify(b).length - JSON.stringify(a).length)[0]
  assert.ok(body, `captured a build request (got ${bodies.length} requests)`)

  const systemText = Array.isArray(body.system) ? body.system.map((b) => b.text ?? '').join('\n\n') : String(body.system ?? '')
  const group = (name: string): string =>
    name.startsWith('mcp__vibe_tools__')
      ? 'vibe_tools'
      : name.startsWith('mcp__vibe_memory__')
        ? 'vibe_memory'
        : name.startsWith('mcp__')
          ? 'not counted (this computer or account)'
          : 'Claude Code built-in'
  const sent = body.tools ?? []
  // Any other MCP server named anywhere in the request (deferred tools are named too).
  const others = [...new Set(JSON.stringify(body).match(/mcp__(?!vibe_tools__|vibe_memory__)[A-Za-z0-9_-]+?__/g) ?? [])]
  // Deferred tools (defer_loading) are only names until Claude loads them.
  // Talking to Anthropic, Claude Code also holds back Starwright's vibe_tools (all but leave_plan_mode,
  // marked alwaysLoad); since 2.1.332 it no longer does that for the stand-in, so they're left out here.
  const heldBack = (name: string): boolean => name.startsWith('mcp__vibe_tools__') && name !== 'mcp__vibe_tools__leave_plan_mode'
  const tools = sent
    .filter((tool) => !tool.defer_loading)
    .map((tool) => ({ name: tool.name, group: heldBack(tool.name) ? 'vibe_tools held back (not counted)' : group(tool.name), chars: JSON.stringify(tool).length }))
  const groups: Record<string, number> = {}
  for (const tool of tools) groups[tool.group] = (groups[tool.group] ?? 0) + tool.chars
  const ours = systemText.indexOf('# Project memory')
  // Since 2.1.332 part of Claude Code's instructions (environment, helper agents, skills) comes as a
  // message, with the notes it adds to the first one (git status and the like).
  const messageChars = JSON.stringify(body.messages ?? []).length
  const counted = systemText.length + messageChars + tools.filter((x) => !x.group.includes('not counted')).reduce((n, x) => n + x.chars, 0)
  const report = {
    model: body.model,
    countedTokens: tokens(counted),
    budgetTokens: BUDGET_TOKENS,
    systemTokens: { claudeCode: tokens(ours < 0 ? systemText.length : ours), starwright: tokens(ours < 0 ? 0 : systemText.length - ours), messages: tokens(messageChars) },
    toolTokens: Object.fromEntries(Object.entries(groups).map(([g, c]) => [g, tokens(c)])),
    tools: tools.sort((a, b) => b.chars - a.chars).map((x) => ({ name: x.name, tokens: tokens(x.chars) })),
    system: systemText
  }
  const out = process.env.PROMPT_SIZE_OUT ?? join(process.env.TEMP ?? '.', 'prompt-size.json')
  writeFileSync(out, JSON.stringify(report, null, 2))
  // The whole request as sent, for a closer look (stays on this computer).
  writeFileSync(out.replace(/.json$/, "") + ".request.json", JSON.stringify(body, null, 2))
  console.log(`~${report.countedTokens} tokens counted (budget ${BUDGET_TOKENS}): system ${JSON.stringify(report.systemTokens)}, tools ${JSON.stringify(report.toolTokens)}. Breakdown: ${out}`)

  assert.ok(ours >= 0, "Starwright's own instructions are in the system prompt")
  assert.ok(!/^# auto memory/m.test(systemText), "Claude Code's own file memory is off")
  const unwanted = sent.map((tool) => tool.name).filter((name) => NOT_IN_STARWRIGHT.includes(name))
  assert.deepEqual(unwanted, [], 'tools that do not work in Starwright are not offered')
  // This computer's own Claude Code servers and claude.ai connectors stay out; the project's own stays.
  assert.deepEqual(others, ['mcp__project_tool__'], `only the project's own MCP server besides Starwright's: ${others.join(' ')}`)
  // Nor the skills of the user's own Claude Code and account (the project has none of its own).
  assert.ok(!sent.some((tool) => tool.name === 'Skill') && !JSON.stringify(body.messages).includes('anthropic-skills:'), 'no skills offered')
  assert.ok(report.countedTokens <= BUDGET_TOKENS, `~${report.countedTokens} tokens is over the budget of ${BUDGET_TOKENS}: see ${out}`)
})
