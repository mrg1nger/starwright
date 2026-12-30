#!/usr/bin/env node
// Standalone MCP stdio server for shared agent memory. Spawned as a child
// process so both Claude (via query()'s mcpServers stdio config) and Codex
// (via `-c mcp_servers...` + --approve-for-me) can call the same tools
// against the same storage, verified against the real codex CLI.
//
// Bundled on its own by esbuild (see electron.vite.config.ts), so it shares
// the SQLite memory store with the main process: several of these servers,
// plus the Memory screen, can read and write the database at once.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { join } from 'path'
import {
  GLOBAL_SCOPE,
  openMemory,
  searchFacts,
  keyFactsBlock,
  noteFactUses,
  rememberFact,
  updateFact,
  forgetFact,
  getFact,
  searchMessages,
  recentMessages,
  searchRuns,
  recentRuns,
  recentHandoffs,
  getHandoff,
  recentPlans,
  getPlan,
  searchFactsIn,
  searchRunsIn,
  searchRequestsIn,
  searchPlansIn,
  getPlanAnywhere,
  projectSummary,
  searchCode,
  factsByIds,
  codeFilesByPath,
  countCodeFiles,
  hashFile,
  listTodos,
  addTodo,
  updateTodo,
  getNotes,
  outdatedNotes,
  outdatedSuffix
} from './store'
import { askApp } from './searchClient'
import { documentsAnswer } from './documents'
import { existsSync, readdirSync, readFileSync } from 'fs'
import { dirname } from 'path'
import { checkPluginFolder, pluginWarnings, PROJECT_PLUGINS_DIR } from '../plugins/check'
import PLUGIN_GUIDE from '../../../docs/plugins.md'

/** Where a project's plugins go, as the agents write it. */
const PLUGINS_DIR = '.starwright/plugins'

// The arguments can also come as a JSON list in VIBE_MEMORY_ARGS: Cline starts
// tool servers through a shell, which splits paths with spaces in them.
const argv = process.env.VIBE_MEMORY_ARGS ? JSON.parse(process.env.VIBE_MEMORY_ARGS) : process.argv.slice(2)
const dbPath = argv[0]
const projectId = argv[1]
const agentSource = argv[2] ?? 'claude'
// Used to tell whether a file summary is out of date.
const projectPath = argv[3] ?? ''

if (!dbPath || !projectId) {
  process.stderr.write('Usage: memoryServer <dbPath> <projectId> <agentSource> [projectPath]\n')
  process.exit(1)
}

const oneLine = (value, max) => {
  const flat = String(value ?? '').replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

const db = openMemory(dbPath)
const CATEGORIES = ['about', 'setup', 'decision', 'preference', 'gotcha', 'other']
const text = (value) => ({ content: [{ type: 'text', text: value }] })
const describe = (f, outdated) => `- [${f.category}${f.key ? ', key' : ''}] ${f.text} (id ${f.id})${outdatedSuffix(outdated?.get(f.id))}`

// Searches go to the running app, which searches by meaning (it holds the language model).
// When it can't be asked, the keyword search here answers instead.
async function findFacts(query, limit) {
  const ids = await askApp(db, { kind: 'facts', projectId, text: query, limit })
  return ids ? factsByIds(db, projectId, ids) : searchFacts(db, projectId, query, limit)
}

async function findFiles(query, limit) {
  const paths = await askApp(db, { kind: 'code', projectId, text: query, limit })
  return paths ? codeFilesByPath(db, projectId, paths) : searchCode(db, projectId, query, limit)
}

/** Only facts from this project or the global scope may be changed from here. */
function ownFact(id) {
  const fact = getFact(db, id)
  if (!fact) return null
  const row = db.prepare('SELECT scope FROM facts WHERE id = ?').get(id)
  return row && (row.scope === projectId || row.scope === GLOBAL_SCOPE) ? fact : null
}

const server = new McpServer({ name: 'vibeapp-memory', version: '2.0.0' })

server.registerTool(
  'recall',
  {
    description:
      'Search the shared project memory (this project plus the user\'s global preferences). Pass a short query about what you need, e.g. "sprites", "deploy", "how to run tests". Without a query, lists the key facts.',    inputSchema: {
      query: z.string().optional().describe('A few words about what you are looking for.')
    }
  },
  async ({ query }) => {
    if (!query?.trim()) return text(`Key facts:\n${keyFactsBlock(db, projectId)}`)
    const found = await findFacts(query, 12)
    // What this agent looked up, so a fact the user later has to repeat can be told apart from one it never saw.
    noteFactUses(db, projectId, found.map((f) => f.id), 'recalled', agentSource)
    const outdated = outdatedNotes(db, found.map((f) => f.id))
    return text(found.length ? `Matches for "${query}":\n${found.map((f) => describe(f, outdated)).join('\n')}` : `Nothing remembered matches "${query}".`)
  }
)

server.registerTool(
  'remember',
  {
    description:
      'Save a lasting fact about this project (or, with global: true, a preference that applies to all the user\'s projects, or a tool installed on this computer and the command that runs it). One standalone sentence. If a very similar fact already exists it is updated instead of duplicated.',
    inputSchema: {
      fact: z.string().describe('The fact, as one standalone sentence.'),
      category: z
        .enum(CATEGORIES)
        .describe('about = what the project is; setup = how to run/build/test/deploy; decision = a choice made and why; preference = how the user likes things; gotcha = a non-obvious pitfall; other.'),
      key: z
        .boolean()
        .optional()
        .describe('True for facts needed on almost every request (shown up front in future sessions). Defaults to true for about/setup/preference.'),
      global: z.boolean().optional().describe('True only for preferences that apply to ALL projects, or a tool installed on this computer (where it is, how to run it). Defaults to false.')
    }
  },
  async ({ fact, category, key, global }) => {
    const result = rememberFact(db, global ? GLOBAL_SCOPE : projectId, fact, agentSource, { category, key })
    return text(
      result.mergedInto
        ? `Updated an existing, very similar fact (id ${result.fact.id}): ${result.fact.text}`
        : `Remembered (id ${result.fact.id}${result.fact.key ? ', key fact' : ''}): ${result.fact.text}`
    )
  }
)

server.registerTool(
  'update',
  {
    description: 'Correct a remembered fact that is wrong or out of date (use its id from recall or the key facts). Prefer this over saving a contradicting new fact.',
    inputSchema: {
      id: z.string(),
      fact: z.string().optional().describe('The corrected sentence.'),
      category: z.enum(CATEGORIES).optional(),
      key: z.boolean().optional()
    }
  },
  async ({ id, fact, category, key }) => {
    if (!ownFact(id)) return text(`No remembered fact with id ${id}.`)
    const updated = updateFact(db, id, { text: fact, category, key })
    return text(`Updated: ${describe(updated)}`)
  }
)

server.registerTool(
  'forget',
  {
    description: 'Retire a remembered fact that is no longer true or useful. The user can still restore it from the Memory screen.',
    inputSchema: {
      id: z.string(),
      reason: z.string().describe('Why, in a few words (e.g. "switched from npm start to Vite").')
    }
  },
  async ({ id, reason }) => {
    if (!ownFact(id)) return text(`No remembered fact with id ${id}.`)
    return text(forgetFact(db, id, `${agentSource}: ${reason}`) ? `Forgot ${id}.` : `${id} was already forgotten.`)
  }
)

server.registerTool(
  'history',
  {
    description:
      'Look back at this project\'s past. kind "conversation" (the default): what the user asked for and what was answered. kind "commands": what was actually run, by you or a hand-off (Codex, the API model, the local model): shell and server commands, other programs\' tools, the saved Deploy, each with whether it worked, the start of its output and the request it was for. kind "all": both. Pass a few words to search ("shop screen", "restart nginx", "vm clone"), or nothing for the most recent. Useful for the user\'s exact wording, earlier decisions, and how something was done before (a deploy, a restart, a server fix) instead of working it out again.',
    inputSchema: {
      query: z.string().optional().describe('A few words about what you want to find.'),
      kind: z.enum(['conversation', 'commands', 'all']).optional().describe('What to look in (default conversation).'),
      limit: z.number().int().min(1).max(20).optional().describe('How many of each (default 8).')
    }
  },
  async ({ query, kind, limit }) => {
    const max = limit ?? 8
    const q = query?.trim()
    const parts = []
    if (kind !== 'commands') {
      const found = q ? searchMessages(db, projectId, q, max) : recentMessages(db, projectId, max)
      const lines = found.map((m) => {
        const when = m.createdAt ? ` ${m.createdAt.slice(0, 10)}` : ''
        const note = m.note ? ` {${oneLine(m.note, 120)}}` : ''
        return `[${m.role}${when}]${note} ${oneLine(m.text, q ? 700 : 500)}`
      })
      parts.push(
        lines.length
          ? `${q ? `Messages matching "${q}"` : 'Most recent messages'} (oldest first):\n${lines.join('\n')}`
          : q
            ? `No past messages match "${q}".`
            : 'No conversation history yet.'
      )
    }
    if (kind === 'commands' || kind === 'all') {
      const runs = q ? searchRuns(db, projectId, q, max) : recentRuns(db, projectId, max)
      const lines = runs.map((r) => {
        const when = r.createdAt ? ` ${r.createdAt.slice(0, 10)}` : ''
        const result = r.ok === null ? '' : r.ok ? ' ok' : ' FAILED'
        const output = r.output ? `\n    → ${oneLine(r.output, 300)}` : ''
        const request = r.request ? `\n    (for: "${oneLine(r.request, 120)}")` : ''
        return `[${r.kind} by ${r.agent}${when}${result}] ${oneLine(r.text, 500)}${output}${request}`
      })
      parts.push(
        lines.length
          ? `${q ? `Things run matching "${q}"` : 'Most recently run'} (oldest first):\n${lines.join('\n')}`
          : q
            ? `Nothing run matches "${q}".`
            : 'Nothing has been run yet.'
      )
    }
    return text(parts.join('\n\n'))
  }
)

server.registerTool(
  'handoffs',
  {
    description:
      'See what earlier hand-offs from Claude to Codex did in this project: the task, the result, and which files changed. Pass an id (shown in a hand-off result as "#12") to get that hand-off\'s full saved report.',
    inputSchema: {
      limit: z.number().int().min(1).max(15).optional().describe('How many (default 5), newest last.'),
      id: z.number().int().optional().describe('A hand-off number, for its full report.')
    }
  },
  async ({ limit, id }) => {
    if (id !== undefined) {
      const h = getHandoff(db, projectId, id)
      if (!h) return text(`No hand-off #${id} in this project.`)
      return text(
        `#${h.id} [${h.status}] ${h.startedAt.slice(0, 16).replace('T', ' ')}\nTask:\n${h.brief}\n\nFull report:\n${h.report ?? '(none)'}${h.files?.length ? `\n\nFiles changed: ${h.files.join(', ')}` : ''}`
      )
    }
    const items = recentHandoffs(db, projectId, limit ?? 5)
    if (!items.length) return text('No hand-offs yet in this project.')
    return text(
      items
        .map((h) => {
          const files = h.files?.length ? `\n  files: ${h.files.slice(0, 12).join(', ')}${h.files.length > 12 ? '…' : ''}` : ''
          return `#${h.id} [${h.status}] ${h.startedAt.slice(0, 16).replace('T', ' ')} - task: ${oneLine(h.brief, 300)}\n  result: ${oneLine(h.report ?? '(none)', 900)}${files}`
        })
        .join('\n')
    )
  }
)

server.registerTool(
  'plans',
  {
    description:
      'The plans the user approved in this project. Without an id, lists the latest (number, date, title). Pass an id (a remembered fact names it as "plan #3") to read that plan in full: what was agreed and its steps.',
    inputSchema: {
      limit: z.number().int().min(1).max(15).optional().describe('How many (default 5), newest last.'),
      id: z.number().int().optional().describe('A plan number, for its full text.')
    }
  },
  async ({ limit, id }) => {
    if (id !== undefined) {
      const p = getPlan(db, projectId, id)
      if (!p) return text(`No plan #${id} in this project.`)
      return text(`Plan #${p.id}, approved ${p.approvedAt.slice(0, 16).replace('T', ' ')}: ${p.title}\n\n${p.text}`)
    }
    const items = recentPlans(db, projectId, limit ?? 5)
    if (!items.length) return text('No approved plans yet in this project.')
    return text(items.map((p) => `#${p.id} approved ${p.approvedAt.slice(0, 10)}: ${p.title}`).join('\n'))
  }
)

server.registerTool(
  'documents',
  {
    description:
      'The documents the user attached in this project (PDF, Word, Excel, PowerPoint, text), as text. Without arguments, lists them (number, name, date). Pass id to read one, a part at a time; pass search (with or without id) to find the lines that have those words, and which part they are in. A message only carries the start of a long document: read the rest here.',
    inputSchema: {
      id: z.number().int().optional().describe('A document number.'),
      part: z.number().int().min(1).optional().describe('Which part to read (default 1).'),
      search: z.string().optional().describe('Words that must all be in the line.')
    }
  },
  async (query) => text(documentsAnswer(db, projectId, query))
)

/** The user's other projects on this computer (id → name), from the app's project list next to the database. */
function otherProjects() {
  try {
    const list = JSON.parse(readFileSync(join(dirname(dbPath), 'projects.json'), 'utf-8')).projects ?? []
    return new Map(list.filter((p) => p?.id && p.id !== projectId).map((p) => [String(p.id), String(p.name || p.id)]))
  } catch {
    return new Map()
  }
}

server.registerTool(
  'other_projects',
  {
    description:
      "Look in the user's OTHER projects on this computer for how something similar was done before, so you don't research or work it out again: their remembered facts (setup, procedures, decisions, gotchas), approved plans, commands that worked (deploys, server setup, installs) and what the user asked for there. Use it when starting something this project hasn't done but another may have (a deploy to a VPS, a login system, a Hyper-V or Docker setup, an app with the same stack). Without a query, lists the other projects and what each is. Results name their project: another project's hosts, paths, ports and names are not this project's, so adapt the method, don't copy its details. Pass plan (a number from the results) to read that plan in full.",
    inputSchema: {
      query: z.string().optional().describe('A few words about the job, e.g. "deploy vps nginx", "stripe checkout", "hyper-v clone".'),
      project: z.string().optional().describe("Only this project (its name, or part of it)."),
      plan: z.number().int().optional().describe('A plan number from the results, to read it in full.')
    }
  },
  async ({ query, project, plan }) => {
    let others = otherProjects()
    if (project?.trim()) {
      const want = project.trim().toLowerCase()
      const picked = [...others].filter(([, name]) => name.toLowerCase().includes(want))
      if (!picked.length) return text(`No other project is called "${project}". The others: ${[...others.values()].join(', ') || 'none'}.`)
      others = new Map(picked)
    }
    if (plan !== undefined) {
      const found = getPlanAnywhere(db, plan)
      if (!found || !others.has(found.projectId)) return text(`No plan #${plan} in the other projects.`)
      const p = found.item
      return text(`[${others.get(found.projectId)}] Plan #${p.id}, approved ${p.approvedAt.slice(0, 10)}: ${p.title}\n\n${p.text}`)
    }
    if (!others.size) return text('There are no other projects on this computer.')
    const ids = [...others.keys()]
    const label = (id) => `[${others.get(id)}]`
    const q = query?.trim()
    if (!q) {
      return text(
        `The other projects:\n${ids.map((id) => `- ${others.get(id)}: ${projectSummary(db, id) || '(nothing remembered about it yet)'}`).join('\n')}`
      )
    }
    const facts = searchFactsIn(db, ids, q, 10)
    const plans = searchPlansIn(db, ids, q, 5)
    const runs = searchRunsIn(db, ids, q, 8)
    const asks = searchRequestsIn(db, ids, q, 5)
    if (!facts.length && !plans.length && !runs.length && !asks.length) return text(`Nothing in the other projects matches "${q}".`)
    const parts = []
    const named = new Set([...facts, ...plans, ...runs, ...asks].map((f) => f.projectId))
    parts.push(`Projects with matches:\n${[...named].map((id) => `- ${others.get(id)}: ${projectSummary(db, id, 200) || '(no summary)'}`).join('\n')}`)
    if (facts.length) parts.push(`Remembered:\n${facts.map(({ projectId: id, item: f }) => `${label(id)} [${f.category}] ${oneLine(f.text, 500)}`).join('\n')}`)
    if (plans.length) parts.push(`Approved plans (read one with plan: <number>):\n${plans.map(({ projectId: id, item: p }) => `${label(id)} #${p.id} ${p.approvedAt.slice(0, 10)}: ${oneLine(p.title, 160)}`).join('\n')}`)
    if (runs.length) {
      parts.push(
        `Run there (and didn't fail):\n${runs
          .map(({ projectId: id, item: r }) => {
            const output = r.output ? `\n    → ${oneLine(r.output, 200)}` : ''
            const request = r.request ? `\n    (for: "${oneLine(r.request, 120)}")` : ''
            return `${label(id)} [${r.kind} by ${r.agent}${r.createdAt ? ` ${r.createdAt.slice(0, 10)}` : ''}] ${oneLine(r.text, 400)}${output}${request}`
          })
          .join('\n')}`
      )
    }
    if (asks.length) parts.push(`Asked for there:\n${asks.map(({ projectId: id, item: m }) => `${label(id)}${m.createdAt ? ` ${m.createdAt.slice(0, 10)}` : ''} ${oneLine(m.text, 300)}`).join('\n')}`)
    parts.push("These are from other projects: adapt the method to this one; don't reuse their hosts, paths or names.")
    return text(parts.join('\n\n'))
  }
)

server.registerTool(
  'where',
  {
    description:
      'Find which files in this project hold something. Searches a map of the source files, each with a one-line summary. Use it before grepping the code: e.g. "collision", "login form", "enemy sprites". Summaries can lag behind recent edits; entries marked changed need a quick look at the file.',
    inputSchema: {
      query: z.string().describe('A few words about what you are looking for.')
    }
  },
  async ({ query }) => {
    const total = countCodeFiles(db, projectId)
    if (!total) return text('The code map is not built yet (it is built in the background after the first request). Search the files directly.')
    const found = await findFiles(query, 10)
    if (!found.length) return text(`No file summaries match "${query}" (${total} files mapped). Try other words, or search the files directly.`)
    const lines = found.map((f) => {
      const current = projectPath ? hashFile(join(projectPath, f.path)) : f.hash
      const stale = current !== null && current !== f.hash ? ' (changed since this summary was written)' : ''
      return `- ${f.path}: ${f.summary}${stale}`
    })
    return text(`Files matching "${query}":\n${lines.join('\n')}`)
  }
)

// The user's own to-do list and notes for this project (shown on its Notes tab).

const describeTodo = (t) => `- ${t.done ? '[done] ' : ''}${t.text} (id ${t.id}${t.source !== 'user' ? `, added by ${t.source}` : ''})`

server.registerTool(
  'todos',
  {
    description:
      "The user's to-do list for this project (their Notes tab). Look at it when the user mentions their to-do list or asks what's left, or before adding an item.",
    inputSchema: {}
  },
  async () => {
    const all = listTodos(db, projectId)
    const open = all.filter((t) => !t.done)
    const done = all.filter((t) => t.done)
    if (!all.length) return text('The to-do list is empty.')
    return text(
      `Open (${open.length}):\n${open.map(describeTodo).join('\n') || '(none)'}${
        done.length ? `\n\nRecently finished:\n${done.slice(0, 5).map(describeTodo).join('\n')}` : ''
      }`
    )
  }
)

server.registerTool(
  'add_todo',
  {
    description:
      "Put something on the user's to-do list for this project, so it isn't lost in the chat: follow-up work you noticed but are not doing now (out of scope for this request, a review issue left unfixed, a known limitation, an idea worth doing later). One short line saying what to do. Don't add what you are about to do yourself in this request.",
    inputSchema: {
      text: z.string().describe('What to do, as one short line (e.g. "Add a loading spinner to the shop screen").')
    }
  },
  async ({ text: item }) => {
    const { todo, duplicate } = addTodo(db, projectId, item, agentSource)
    return text(duplicate ? `Already on the list: ${todo.text} (id ${todo.id}).` : `Added to the to-do list: ${todo.text} (id ${todo.id}).`)
  }
)

server.registerTool(
  'complete_todo',
  {
    description: "Tick off an item on the user's to-do list once you have actually finished it (use its id from todos).",
    inputSchema: { id: z.string() }
  },
  async ({ id }) => {
    const todo = updateTodo(db, projectId, id, { done: true })
    return text(todo ? `Ticked off: ${todo.text}` : `No to-do with id ${id}.`)
  }
)

server.registerTool(
  'notes',
  {
    description:
      "Read the user's own notes for this project (their Notes tab: addresses, steps, ideas). Only when the user refers to their notes or asks you to check them.",
    inputSchema: {}
  },
  async () => {
    const notes = getNotes(db, projectId)
    return text(notes.text.trim() ? `The user's notes:\n${notes.text}` : 'The user has no notes for this project.')
  }
)

// ---- plugins: what the agents need to write one (the user approves it in Starwright) ----

server.registerTool(
  'plugin_guide',
  {
    description:
      "How to write a Starwright plugin: a folder in .starwright/plugins/<name> with a plugin.json, that adds something Starwright doesn't have to this project (a dashboard panel beside the chat, buttons that run a command, commands that run after each request, hand-off or deploy, or on a schedule). Read this before writing or changing a plugin.",
    inputSchema: {}
  },
  async () => text(PLUGIN_GUIDE)
)

function approvalOf(name, hash) {
  try {
    const approvals = JSON.parse(readFileSync(join(dirname(dbPath), 'plugins-approved.json'), 'utf-8'))
    const a = approvals[`${projectId}:${name}`]
    if (!a) return 'not approved yet: the user approves it in the 🧩 Plugins pane'
    if (a.hash !== hash) return 'changed since the user approved it: they approve it again in the 🧩 Plugins pane before it runs'
    return a.off ? 'approved, but turned off' : 'approved and on'
  } catch {
    return 'not approved yet: the user approves it in the 🧩 Plugins pane'
  }
}

server.registerTool(
  'plugin_check',
  {
    description:
      "Check a plugin in this project's .starwright/plugins folder after writing or changing it: whether plugin.json is right, the files it names are there, its scripts parse, and nothing it does will be blocked (like loading from the internet in a panel). Also says whether the user has approved it. Without a name, lists the project's plugins.",
    inputSchema: { name: z.string().optional().describe("The plugin's folder name, e.g. \"todo-finder\".") }
  },
  async ({ name }) => {
    const root = join(projectPath, PROJECT_PLUGINS_DIR)
    const names = existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name) : []
    if (!name) return text(names.length ? `This project's plugins: ${names.join(', ')}. Check one by name.` : `This project has no plugins yet (they go in ${PLUGINS_DIR}/<name>). See plugin_guide.`)
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) return text('A plugin name is lower-case letters, digits and dashes.')
    if (!names.includes(name)) return text(`There's no plugin "${name}" in ${PLUGINS_DIR}${names.length ? ` (there is: ${names.join(', ')})` : ''}.`)
    const checked = checkPluginFolder(join(root, name), name)
    const warnings = checked.files ? pluginWarnings(checked.files, checked.manifest) : []
    const lines = []
    if (checked.problems.length) lines.push(`Problems (Starwright shows it as broken until they're fixed):\n${checked.problems.map((p) => `- ${p}`).join('\n')}`)
    else {
      const m = checked.manifest
      lines.push(`plugin.json is fine: ${m.title} ${m.version}, ${m.panels.length} panel(s), ${m.commands.length} command(s), ${m.buttons.length} button(s), ${m.hooks.length} hook(s), ${m.schedules.length} schedule(s); asks for: ${m.permissions.join(', ') || 'nothing'}.`)
    }
    if (warnings.length) lines.push(`Worth fixing:\n${warnings.map((w) => `- ${w}`).join('\n')}`)
    else if (!checked.problems.length) lines.push('Its scripts parse and nothing it loads would be blocked.')
    if (checked.hash) lines.push(`Status: ${approvalOf(name, checked.hash)}.`)
    lines.push("You can't approve or run it yourself: tell the user what it does and that it's waiting in 🧩 Plugins.")
    return text(lines.join('\n\n'))
  }
)

const transport = new StdioServerTransport()
server.connect(transport).catch((err) => {
  process.stderr.write(`vibeapp-memory failed to start: ${err?.message ?? err}\n`)
  process.exit(1)
})
