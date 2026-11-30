import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { projectMcpServers, projectSkills } from '../../src/main/orchestrator/projectMcp'
import { NOT_IN_STARWRIGHT, STARWRIGHT_CLAUDE_SETTINGS } from '../../src/main/cli/claudeOptions'

function project(mcp?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'vibeapp-project-mcp-'))
  if (mcp !== undefined) writeFileSync(join(dir, '.mcp.json'), mcp)
  return dir
}

test("a project's .mcp.json servers are read the way Claude Code reads them", (t) => {
  const dir = project(
    JSON.stringify({
      mcpServers: {
        local: { command: 'node', args: ['${TOOL_DIR}/server.js', '--port', '${PORT:-4000}'], env: { KEY: '${API_KEY}' } },
        remote: { type: 'http', url: 'https://example.com/${PATH_PART}', headers: { Authorization: 'Bearer ${TOKEN}' } },
        events: { type: 'sse', url: 'https://example.com/sse', timeout: 30000 },
        broken: { args: ['no command'] },
        notAnObject: 5
      }
    })
  )
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const servers = projectMcpServers(dir, { TOOL_DIR: 'C:/tools', API_KEY: 'k1', PATH_PART: 'mcp', TOKEN: 't1' })
  assert.deepEqual(Object.keys(servers), ['local', 'remote', 'events'])
  assert.deepEqual(servers.local, { type: 'stdio', command: 'node', args: ['C:/tools/server.js', '--port', '4000'], env: { KEY: 'k1' } })
  assert.deepEqual(servers.remote, { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer t1' } })
  assert.deepEqual(servers.events, { type: 'sse', url: 'https://example.com/sse', timeout: 30000 })
})

test('an unknown variable is left as written, not blanked', (t) => {
  const dir = project(JSON.stringify({ mcpServers: { s: { command: '${NOPE}/run' } } }))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.equal((projectMcpServers(dir, {}).s as { command: string }).command, '${NOPE}/run')
})

test('no .mcp.json, a broken one, or one without servers gives none', (t) => {
  const dirs = [project(), project('{ not json'), project('{"other": 1}'), project('null')]
  t.after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))
  for (const dir of dirs) assert.deepEqual(projectMcpServers(dir, {}), {})
})

test("Claude Code's own memory is off and its scheduling and worktree tools aren't offered", () => {
  assert.equal(STARWRIGHT_CLAUDE_SETTINGS.autoMemoryEnabled, false)
  for (const tool of ['ScheduleWakeup', 'CronCreate', 'RemoteTrigger', 'EnterWorktree', 'Monitor']) assert.ok(NOT_IN_STARWRIGHT.includes(tool), tool)
  // Still needed in Starwright.
  for (const tool of ['SendMessage', 'Agent', 'Bash', 'PowerShell', 'WebSearch', 'Skill']) assert.ok(!NOT_IN_STARWRIGHT.includes(tool), tool)
})

test("only the project's own skills are offered, by their front-matter name", (t) => {
  const dir = project()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.deepEqual(projectSkills(dir), [], 'no .claude/skills folder')
  const skill = (folder: string, text?: string): void => {
    mkdirSync(join(dir, '.claude', 'skills', folder), { recursive: true })
    if (text !== undefined) writeFileSync(join(dir, '.claude', 'skills', folder, 'SKILL.md'), text)
  }
  skill('deploy-check', '---\nname: deploy-check\ndescription: Checks the deploy.\n---\nBody')
  skill('folder-name', '---\r\ndescription: No name given.\r\n---\r\nBody')
  skill('renamed', '---\nname: "Shelf report"\n---\n')
  skill('empty-folder')
  assert.deepEqual(projectSkills(dir).sort(), ['Shelf report', 'deploy-check', 'folder-name'])
})
