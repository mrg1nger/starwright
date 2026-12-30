import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'fs'
import { basename, dirname, join } from 'path'
import { MEMORY_CATEGORIES, type MemoryCategory, type MemoryFact, type RouteWork, type TodoItem, type WorkRoute } from '@shared/types'
import { approvedPlanFact, planTitle } from '@shared/plan'

// The shared memory: one SQLite file used by the app (Memory screen, key
// facts for prompts, tidy-up) and by every memory tool process (one per
// Claude session, one per Codex run). SQLite's WAL mode lets them all read
// and write at once. Uses Node's built-in SQLite, so there's nothing native
// to build. No Electron imports: the memory server bundles this file too.

/** Facts in the global scope apply to every project. */
export const GLOBAL_SCOPE = 'global'

const SCHEMA_VERSION = 10

const SCHEMA = `
CREATE TABLE IF NOT EXISTS facts (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  text TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'other',
  key INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL,
  classified INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_used_at TEXT,
  use_count INTEGER NOT NULL DEFAULT 0,
  forgotten_at TEXT,
  forgotten_reason TEXT
);
CREATE INDEX IF NOT EXISTS facts_scope ON facts(scope, forgotten_at);
CREATE VIRTUAL TABLE IF NOT EXISTS facts_fts USING fts5(
  text, content='facts', content_rowid='rowid', tokenize='porter unicode61'
);
CREATE TRIGGER IF NOT EXISTS facts_ai AFTER INSERT ON facts BEGIN
  INSERT INTO facts_fts(rowid, text) VALUES (new.rowid, new.text);
END;
CREATE TRIGGER IF NOT EXISTS facts_ad AFTER DELETE ON facts BEGIN
  INSERT INTO facts_fts(facts_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
END;
CREATE TRIGGER IF NOT EXISTS facts_au AFTER UPDATE OF text ON facts BEGIN
  INSERT INTO facts_fts(facts_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
  INSERT INTO facts_fts(rowid, text) VALUES (new.rowid, new.text);
END;
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- The conversation: what the user asked and what the agents answered.
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_project ON messages(project_id, id);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  text, note, content='messages', content_rowid='id', tokenize='porter unicode61'
);
CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, text, note) VALUES (new.id, new.text, new.note);
END;

-- Work handed from Claude to another agent, and what came back.
CREATE TABLE IF NOT EXISTS handoffs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  agent TEXT NOT NULL DEFAULT 'codex',
  brief TEXT NOT NULL,
  request TEXT,
  report TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  files TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS handoffs_project ON handoffs(project_id, id);

-- Plans the user approved, kept whole. Memory holds a one-line fact pointing at each.
CREATE TABLE IF NOT EXISTS plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  title TEXT NOT NULL,
  text TEXT NOT NULL,
  approved_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS plans_project ON plans(project_id, id);

-- The text of documents the user attached in the chat (see documents.ts).
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  added_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS documents_project ON documents(project_id, id);

-- A one-line summary of each source file, so agents can find where things live.
CREATE TABLE IF NOT EXISTS code_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  path TEXT NOT NULL,
  summary TEXT NOT NULL,
  hash TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, path)
);
CREATE VIRTUAL TABLE IF NOT EXISTS code_fts USING fts5(
  path, summary, content='code_files', content_rowid='id', tokenize='porter unicode61'
);
CREATE TRIGGER IF NOT EXISTS code_ai AFTER INSERT ON code_files BEGIN
  INSERT INTO code_fts(rowid, path, summary) VALUES (new.id, new.path, new.summary);
END;
CREATE TRIGGER IF NOT EXISTS code_ad AFTER DELETE ON code_files BEGIN
  INSERT INTO code_fts(code_fts, rowid, path, summary) VALUES ('delete', old.id, old.path, old.summary);
END;
CREATE TRIGGER IF NOT EXISTS code_au AFTER UPDATE OF summary, path ON code_files BEGIN
  INSERT INTO code_fts(code_fts, rowid, path, summary) VALUES ('delete', old.id, old.path, old.summary);
  INSERT INTO code_fts(rowid, path, summary) VALUES (new.id, new.path, new.summary);
END;

-- What each piece of work cost, so savings can be measured instead of guessed.
CREATE TABLE IF NOT EXISTS usage_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  project_id TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,
  agent TEXT NOT NULL,
  model TEXT,
  fresh INTEGER NOT NULL DEFAULT 0,
  cached INTEGER NOT NULL DEFAULT 0,
  output INTEGER NOT NULL DEFAULT 0,
  steps INTEGER NOT NULL DEFAULT 1,
  cost_usd REAL
);
CREATE INDEX IF NOT EXISTS usage_at ON usage_log(at);

-- One row per Build/Plan request: who did what (Claude's steps by kind, hand-offs) and what it cost.
CREATE TABLE IF NOT EXISTS request_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  project_id TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL,
  balance TEXT,
  route TEXT,
  size TEXT,
  model TEXT,
  text TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL,
  seconds INTEGER NOT NULL DEFAULT 0,
  claude_steps INTEGER NOT NULL DEFAULT 0,
  tools TEXT NOT NULL DEFAULT '{}',
  handoffs INTEGER NOT NULL DEFAULT 0,
  claude_fresh INTEGER NOT NULL DEFAULT 0,
  claude_cached INTEGER NOT NULL DEFAULT 0,
  claude_output INTEGER NOT NULL DEFAULT 0,
  codex_fresh INTEGER NOT NULL DEFAULT 0,
  codex_cached INTEGER NOT NULL DEFAULT 0,
  codex_output INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS request_at ON request_log(at);

-- Each review of a change: who built it, who reviewed it, and what was found (how good each route's work is).
CREATE TABLE IF NOT EXISTS review_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  project_id TEXT NOT NULL DEFAULT '',
  reviewer TEXT NOT NULL,
  built_by TEXT NOT NULL DEFAULT '[]',
  high INTEGER NOT NULL DEFAULT 0,
  medium INTEGER NOT NULL DEFAULT 0,
  low INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS review_at ON review_log(at);

-- What the user said when asked "Plan it first?": 'plan' or 'build' (examples of what they call big).
CREATE TABLE IF NOT EXISTS plan_answers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  project_id TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  answer TEXT NOT NULL
);

-- The user's own to-do list and notes for each project (the agents can add to-dos and read both).
CREATE TABLE IF NOT EXISTS todos (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  text TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  position REAL NOT NULL,
  source TEXT NOT NULL DEFAULT 'user',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  done_at TEXT
);
CREATE INDEX IF NOT EXISTS todos_project ON todos(project_id, done, position);
CREATE TABLE IF NOT EXISTS notes (
  project_id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Search by meaning: one vector per fact and per mapped file, written by the app (meaning.ts).
-- Ordinary tables, so every process can open and tidy the database without the sqlite-vec
-- add-on. A vector goes when its text changes or is deleted, and the app makes a new one.
CREATE TABLE IF NOT EXISTS fact_vectors (fact_id TEXT PRIMARY KEY, model TEXT NOT NULL, v BLOB NOT NULL);
CREATE TRIGGER IF NOT EXISTS fact_vectors_ad AFTER DELETE ON facts BEGIN
  DELETE FROM fact_vectors WHERE fact_id = old.id;
END;
CREATE TRIGGER IF NOT EXISTS fact_vectors_au AFTER UPDATE OF text ON facts WHEN old.text IS NOT new.text BEGIN
  DELETE FROM fact_vectors WHERE fact_id = old.id;
END;
CREATE TABLE IF NOT EXISTS code_vectors (file_id INTEGER PRIMARY KEY, model TEXT NOT NULL, v BLOB NOT NULL);
CREATE TRIGGER IF NOT EXISTS code_vectors_ad AFTER DELETE ON code_files BEGIN
  DELETE FROM code_vectors WHERE file_id = old.id;
END;
CREATE TRIGGER IF NOT EXISTS code_vectors_au AFTER UPDATE OF summary, path ON code_files
WHEN old.summary IS NOT new.summary OR old.path IS NOT new.path BEGIN
  DELETE FROM code_vectors WHERE file_id = old.id;
END;

-- Which files a fact is about, and how much each has changed since (lines added plus removed by
-- Starwright's requests). A fact whose file changed a lot, or is gone, may be out of date.
CREATE TABLE IF NOT EXISTS fact_files (
  fact_id TEXT NOT NULL,
  path TEXT NOT NULL,
  lines INTEGER NOT NULL DEFAULT 0,
  churn INTEGER NOT NULL DEFAULT 0,
  gone_at TEXT,
  linked_at TEXT NOT NULL,
  PRIMARY KEY (fact_id, path)
);
CREATE INDEX IF NOT EXISTS fact_files_path ON fact_files(path);
CREATE TRIGGER IF NOT EXISTS fact_files_ad AFTER DELETE ON facts BEGIN
  DELETE FROM fact_files WHERE fact_id = old.id;
END;
-- A fact reworded (by an agent, the note-taker or you) was said again with what is known now.
CREATE TRIGGER IF NOT EXISTS fact_files_au AFTER UPDATE OF text ON facts WHEN old.text IS NOT new.text BEGIN
  DELETE FROM fact_files WHERE fact_id = old.id AND gone_at IS NOT NULL;
  UPDATE fact_files SET churn = 0 WHERE fact_id = old.id;
END;

-- Facts that turned out to matter in the same requests (written in the same request, or about
-- the files a request changed), so one can bring the other along. One row per pair, a < b; the
-- weight fades with time since the pair last counted (see linkStrength).
CREATE TABLE IF NOT EXISTS fact_links (
  project_id TEXT NOT NULL,
  a TEXT NOT NULL,
  b TEXT NOT NULL,
  weight REAL NOT NULL,
  times INTEGER NOT NULL,
  last_at TEXT NOT NULL,
  PRIMARY KEY (a, b)
);
CREATE INDEX IF NOT EXISTS fact_links_b ON fact_links(b);
CREATE INDEX IF NOT EXISTS fact_links_project ON fact_links(project_id);
CREATE TRIGGER IF NOT EXISTS fact_links_ad AFTER DELETE ON facts BEGIN
  DELETE FROM fact_links WHERE a = old.id OR b = old.id;
END;

-- Each time a fact was put in front of an agent: pushed with a request (found for it), brought along
-- by a linked fact, or looked up by the agent with the recall tool. Key facts aren't listed: every
-- request has them. relevant is the note-taker's judgement afterwards (1 / 0; null: not judged).
CREATE TABLE IF NOT EXISTS fact_uses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  at TEXT NOT NULL,
  fact_id TEXT NOT NULL,
  how TEXT NOT NULL,
  agent TEXT NOT NULL DEFAULT '',
  relevant INTEGER
);
CREATE INDEX IF NOT EXISTS fact_uses_project_at ON fact_uses(project_id, at);
CREATE INDEX IF NOT EXISTS fact_uses_fact ON fact_uses(fact_id);

-- The user told an agent something memory already held. kind: missed (the fact wasn't put in front
-- of the agent: search let it down), ignored (it was, and the agent still got it wrong), restated
-- (the user said it up front; not a failure, but memory didn't save them saying it).
CREATE TABLE IF NOT EXISTS memory_misses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  at TEXT NOT NULL,
  fact_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  request TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS memory_misses_at ON memory_misses(at);

-- What was run for each request (a command, a tool of another program, the saved Deploy): what it
-- was, whether it worked and the start of its output, searchable by the history tool. Commands
-- live in the chat log too, but agents can't search that. kind: command | server | tool | deploy;
-- agent: claude | codex | api | local | hand-off | deploy (cline: up to 0.51).
CREATE TABLE IF NOT EXISTS run_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  agent TEXT NOT NULL,
  text TEXT NOT NULL,
  ok INTEGER,
  output TEXT NOT NULL DEFAULT '',
  request TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS run_log_project ON run_log(project_id, id);
CREATE VIRTUAL TABLE IF NOT EXISTS run_log_fts USING fts5(
  text, output, request, content='run_log', content_rowid='id', tokenize='porter unicode61'
);
CREATE TRIGGER IF NOT EXISTS run_log_ai AFTER INSERT ON run_log BEGIN
  INSERT INTO run_log_fts(rowid, text, output, request) VALUES (new.id, new.text, new.output, new.request);
END;
CREATE TRIGGER IF NOT EXISTS run_log_ad AFTER DELETE ON run_log BEGIN
  INSERT INTO run_log_fts(run_log_fts, rowid, text, output, request) VALUES ('delete', old.id, old.text, old.output, old.request);
END;
`

const databases = new Map<string, DatabaseSync>()

/** Connections with the sqlite-vec add-on loaded, which compares vectors inside the database. */
const comparesVectors = new WeakSet<DatabaseSync>()

/**
 * Opens the shared memory. `vectorExtension` is the path of the sqlite-vec add-on: only the app
 * passes it (the memory tool processes ask the app to search by meaning). Without it, or if it
 * fails to load, vectors are compared in JavaScript with the same result.
 */
export function openMemory(dbPath: string, vectorExtension?: string): DatabaseSync {
  const open = databases.get(dbPath)
  if (open) return open
  const dir = dirname(dbPath)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const db = vectorExtension ? new DatabaseSync(dbPath, { allowExtension: true }) : new DatabaseSync(dbPath)
  if (vectorExtension) {
    try {
      db.loadExtension(vectorExtension)
      comparesVectors.add(db)
    } catch (err) {
      console.warn('The sqlite-vec add-on did not load; comparing vectors without it:', (err as Error).message)
    }
    // Only that one add-on: nothing run later may load another.
    db.enableLoadExtension(false)
  }
  // Several processes share the file: wait for each other instead of failing.
  db.exec('PRAGMA busy_timeout = 5000')
  db.exec('PRAGMA journal_mode = WAL')
  db.exec(SCHEMA)
  // Columns added after a table first shipped.
  const requestColumns = new Set((db.prepare('PRAGMA table_info(request_log)').all() as { name: string }[]).map((c) => c.name))
  for (const column of ['cline_fresh', 'cline_cached', 'cline_output']) {
    if (!requestColumns.has(column)) db.exec(`ALTER TABLE request_log ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`)
  }
  const handoffColumns = new Set((db.prepare('PRAGMA table_info(handoffs)').all() as { name: string }[]).map((c) => c.name))
  // Whether the automatic checks passed after the hand-off (null: none ran); the kind of task and how
  // hard Claude said it was (routed hand-offs); whether it was redone (Claude or another hand-off
  // changed the same files later in the request).
  for (const [column, type] of [
    ['checks_ok', 'INTEGER'],
    ['task_kind', 'TEXT'],
    ['difficulty', 'TEXT'],
    ['reworked', 'INTEGER NOT NULL DEFAULT 0'],
    // The Starwright version that ran it (failures before a fix don't count against the agent), the
    // model that did the work and its reasoning effort (as the agent reports it), the order the
    // agents were offered it in, and, on the first try, which agents were moved down for their record.
    ['app_version', 'TEXT'],
    ['model', 'TEXT'],
    ['effort', 'TEXT'],
    ['order_note', 'TEXT'],
    ['moved_down', 'TEXT'],
    // The team agent's name, when one did it (null: the API model or the local model from Settings, or Codex).
    ['member', 'TEXT']
  ]) {
    if (!handoffColumns.has(column)) ignoreDuplicateColumn(() => db.exec(`ALTER TABLE handoffs ADD COLUMN ${column} ${type}`))
  }
  // Fingerprints of the lines a hand-off added (redone.ts), so "redone" means its lines were removed
  // or rewritten, not just that its files changed again. The marks made the old way were mostly plan
  // steps building on the same file, so they're cleared once, when the column arrives.
  if (!handoffColumns.has('added_lines')) {
    ignoreDuplicateColumn(() => db.exec('ALTER TABLE handoffs ADD COLUMN added_lines TEXT'))
    db.exec('UPDATE handoffs SET reworked = 0')
  }
  // Who built a request's changes, the snapshot Undo goes back to, the user's reaction, why it was or wasn't reviewed.
  for (const [column, type] of [
    ['built_by', "TEXT NOT NULL DEFAULT '[]'"],
    ['snapshot', 'TEXT'],
    ['complaint', 'INTEGER NOT NULL DEFAULT 0'],
    ['undone', 'INTEGER NOT NULL DEFAULT 0'],
    ['review', 'TEXT']
  ]) {
    if (!requestColumns.has(column)) ignoreDuplicateColumn(() => db.exec(`ALTER TABLE request_log ADD COLUMN ${column} ${type}`))
  }
  const reviewColumns = new Set((db.prepare('PRAGMA table_info(review_log)').all() as { name: string }[]).map((c) => c.name))
  // After a review-and-fix round: whether the automatic checks passed on the fixed code (null: not checked).
  if (!reviewColumns.has('fix_ok')) ignoreDuplicateColumn(() => db.exec('ALTER TABLE review_log ADD COLUMN fix_ok INTEGER'))
  // The models of the hand-offs that built it ("cline:model-x"), as their records have them.
  if (!reviewColumns.has('built_models')) ignoreDuplicateColumn(() => db.exec("ALTER TABLE review_log ADD COLUMN built_models TEXT NOT NULL DEFAULT '[]'"))
  // What the review found (JSON: severity, file, title, detail), from 0.66.0.
  if (!reviewColumns.has('findings')) ignoreDuplicateColumn(() => db.exec('ALTER TABLE review_log ADD COLUMN findings TEXT'))
  const factColumns = new Set((db.prepare('PRAGMA table_info(facts)').all() as { name: string }[]).map((c) => c.name))
  // Another process may add it between the look and the change.
  if (!factColumns.has('replaced_by')) ignoreDuplicateColumn(() => db.exec('ALTER TABLE facts ADD COLUMN replaced_by TEXT'))
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
  // Only the app (the memory tool processes come and go with every session).
  if (vectorExtension) {
    try {
      pruneFactUses(db)
    } catch (err) {
      console.warn('Dropping old memory-use records failed:', (err as Error).message)
    }
  }
  if (!getMeta(db, 'fixed_plan_facts_without_s')) {
    forgetDamagedPlanFacts(db)
    setMeta(db, 'fixed_plan_facts_without_s', now())
  }
  if (!getMeta(db, 'moved_plan_facts')) {
    // Checked again inside, so two processes opening at once don't both move them.
    transaction(db, () => {
      if (getMeta(db, 'moved_plan_facts')) return
      movePlanFacts(db)
      setMeta(db, 'moved_plan_facts', now())
    })
  }
  databases.set(dbPath, db)
  return db
}

function ignoreDuplicateColumn(change: () => void): void {
  try {
    change()
  } catch (err) {
    if (!/duplicate column/i.test((err as Error).message)) throw err
  }
}

/**
 * Before 0.5.4 an approved plan without numbered steps was saved with every "s" taken
 * out. The letters can't be put back, so those facts are forgotten (still restorable).
 * Plain text that long with no lowercase "s" doesn't happen otherwise.
 */
export function forgetDamagedPlanFacts(db: DatabaseSync): number {
  const prefix = 'Plan the user approved: '
  const result = db
    .prepare(
      `UPDATE facts SET forgotten_at = ?, forgotten_reason = ?
       WHERE forgotten_at IS NULL AND substr(text, 1, ?) = ? AND length(text) > ? AND instr(substr(text, ?), 's') = 0`
    )
    .run(now(), 'Saved with letters missing (a bug fixed in 0.5.4)', prefix.length, prefix, prefix.length + 60, prefix.length + 1)
  return Number(result.changes)
}

export function closeMemory(): void {
  for (const db of databases.values()) db.close()
  databases.clear()
}

interface FactRow {
  id: string
  scope: string
  text: string
  category: string
  key: number
  source: string
  classified: number
  created_at: string
  updated_at: string
  last_used_at: string | null
  use_count: number
  forgotten_at: string | null
  forgotten_reason: string | null
  replaced_by?: string | null
}

function toFact(row: FactRow): MemoryFact {
  return {
    id: row.id,
    text: row.text,
    category: (MEMORY_CATEGORIES as readonly string[]).includes(row.category) ? (row.category as MemoryCategory) : 'other',
    key: row.key === 1,
    source: row.source as MemoryFact['source'],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUsedAt: row.last_used_at,
    useCount: row.use_count,
    forgottenAt: row.forgotten_at,
    forgottenReason: row.forgotten_reason,
    replacedBy: row.replaced_by ?? null
  }
}

function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

function now(): string {
  return new Date().toISOString()
}

/** Facts needed on almost every request are key by default. */
export function defaultKey(category: MemoryCategory): boolean {
  return category === 'about' || category === 'setup' || category === 'preference'
}

export function normalizeCategory(category: unknown): MemoryCategory {
  return (MEMORY_CATEGORIES as readonly string[]).includes(category as string) ? (category as MemoryCategory) : 'other'
}

// ---- search -------------------------------------------------------------

const STOPWORDS = new Set(
  'a an and are as at be by for from has have in is it its of on or that the this to was were will with uses use using'.split(' ')
)

function words(text: string): string[] {
  // Numbers count even when short: "level 1" and "level 2" are different facts.
  return (text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).filter(
    (w) => (w.length > 1 || /\d/.test(w)) && !STOPWORDS.has(w)
  )
}

function numbers(text: string): string {
  return (text.match(/\d+(?:\.\d+)?/g) ?? []).sort().join(',')
}

/** Any-word match, ranked by relevance. User text is quoted so it can't break the FTS syntax. */
function ftsQuery(text: string): string | null {
  const unique = [...new Set(words(text))].slice(0, 12)
  return unique.length ? unique.map((w) => `"${w.replace(/"/g, '')}"`).join(' OR ') : null
}

function similarity(a: string, b: string): number {
  // Facts that differ in their numbers (sizes, versions, ports) are never the same fact.
  if (numbers(a) !== numbers(b)) return 0
  const setA = new Set(words(a))
  const setB = new Set(words(b))
  if (!setA.size || !setB.size) return a.trim().toLowerCase() === b.trim().toLowerCase() ? 1 : 0
  let shared = 0
  for (const w of setA) if (setB.has(w)) shared++
  return shared / (setA.size + setB.size - shared)
}

/**
 * Best matches for a search across a project and the global scope. Marks
 * them as used, which the tidy-up takes into account.
 */
export function searchFacts(db: DatabaseSync, projectId: string, text: string, limit = 10, used = true): MemoryFact[] {
  const match = ftsQuery(text)
  if (!match) return []
  const rows = db
    .prepare(
      `SELECT facts.* FROM facts_fts JOIN facts ON facts.rowid = facts_fts.rowid
       WHERE facts_fts MATCH ? AND facts.forgotten_at IS NULL AND facts.scope IN (?, ?)
       ORDER BY bm25(facts_fts) LIMIT ?`
    )
    .all(match, projectId, GLOBAL_SCOPE, limit) as unknown as FactRow[]
  if (used) markUsed(db, rows.map((r) => r.id))
  return rows.map(toFact)
}

export function markUsed(db: DatabaseSync, ids: string[]): void {
  if (!ids.length) return
  const stmt = db.prepare('UPDATE facts SET last_used_at = ?, use_count = use_count + 1 WHERE id = ?')
  const at = now()
  for (const id of ids) stmt.run(at, id)
}

// ---- what agents were given, and what memory missed ---------------------------------------------
//
// use_count says a fact was found, not that it helped. These say which facts were put in front of
// which agent and when, what the note-taker thought of them afterwards, and when the user had to
// tell an agent something memory already held (memory_misses).

/** How a fact got in front of an agent. */
export type FactUseHow = 'pushed' | 'brought' | 'recalled'
export const FACT_USE_HOWS: FactUseHow[] = ['pushed', 'brought', 'recalled']
export type MissKind = 'missed' | 'ignored' | 'restated'
/** What's given and what's missed is kept this long. */
export const FACT_USE_DAYS = 180

/** Notes that these facts were put in front of `agent` (key facts aren't noted: every request has them). Never throws. */
export function noteFactUses(db: DatabaseSync, projectId: string, ids: string[], how: FactUseHow, agent: string, at = now()): void {
  if (!projectId || !ids.length) return
  try {
    const isKey = db.prepare('SELECT key FROM facts WHERE id = ?')
    const put = db.prepare('INSERT INTO fact_uses (project_id, at, fact_id, how, agent) VALUES (?, ?, ?, ?, ?)')
    for (const id of new Set(ids)) {
      const row = isKey.get(id) as { key: number } | undefined
      if (row && !row.key) put.run(projectId, at, id, how, agent)
    }
  } catch (err) {
    console.warn('Noting which facts were given failed:', (err as Error).message)
  }
}

export interface FactUse {
  factId: string
  how: FactUseHow
  agent: string
}

/** The facts put in front of an agent in the project between two times (ISO), in order. */
export function factUsesBetween(db: DatabaseSync, projectId: string, from: string, to: string): FactUse[] {
  const rows = db
    .prepare('SELECT fact_id, how, agent FROM fact_uses WHERE project_id = ? AND at >= ? AND at <= ? ORDER BY id')
    .all(projectId, from, to) as { fact_id: string; how: FactUseHow; agent: string }[]
  return rows.map((r) => ({ factId: r.fact_id, how: r.how, agent: r.agent }))
}

/** The note-taker's judgement on what was given between two times: `relevant` mattered, the rest didn't. */
export function judgeFactUses(db: DatabaseSync, projectId: string, from: string, to: string, relevant: string[]): number {
  return Number(
    db
      .prepare(
        `UPDATE fact_uses SET relevant = CASE WHEN fact_id IN (SELECT value FROM json_each(?)) THEN 1 ELSE 0 END
         WHERE project_id = ? AND at >= ? AND at <= ? AND relevant IS NULL`
      )
      .run(JSON.stringify(relevant), projectId, from, to).changes
  )
}

export function recordMiss(db: DatabaseSync, projectId: string, factId: string, kind: MissKind, request: string, at = now()): void {
  db.prepare('INSERT INTO memory_misses (project_id, at, fact_id, kind, request) VALUES (?, ?, ?, ?, ?)').run(
    projectId,
    at,
    factId,
    kind,
    request.replace(/\s+/g, ' ').trim().slice(0, 200)
  )
}

/** Drops what's given and missed from before FACT_USE_DAYS. */
export function pruneFactUses(db: DatabaseSync, at = Date.now()): void {
  const cutoff = new Date(at - FACT_USE_DAYS * 86_400_000).toISOString()
  db.prepare('DELETE FROM fact_uses WHERE at < ?').run(cutoff)
  db.prepare('DELETE FROM memory_misses WHERE at < ?').run(cutoff)
}

type MissCounts = Record<MissKind, number>

/** For the usage report: what memory gave agents, how much of it mattered, and what it missed. */
export interface MemoryReport {
  misses: MissCounts
  /** By week (the Monday it starts on), oldest first. */
  weeks: ({ week: string } & MissCounts)[]
  /** Per way of being given: how many times, how many the note-taker judged, and how many of those mattered. */
  given: Record<FactUseHow, { total: number; judged: number; relevant: number }>
  /** Look-ups (recall) per agent. */
  recalls: Record<string, number>
  /** The facts most often missed or ignored. */
  top: { factId: string; text: string; missed: number; ignored: number }[]
}

export function memoryReport(db: DatabaseSync, since: string, projectId?: string): MemoryReport {
  const where = projectId ? 'AND project_id = ?' : ''
  const args = projectId ? [since, projectId] : [since]
  const misses: MissCounts = { missed: 0, ignored: 0, restated: 0 }
  const weeks = new Map<string, MissCounts>()
  const rows = db
    .prepare(`SELECT date(at, '-6 days', 'weekday 1') AS week, kind, COUNT(*) AS n FROM memory_misses WHERE at >= ? ${where} GROUP BY week, kind ORDER BY week`)
    .all(...args) as { week: string; kind: MissKind; n: number }[]
  for (const r of rows) {
    if (!(r.kind in misses)) continue
    misses[r.kind] += r.n
    const w = weeks.get(r.week) ?? { missed: 0, ignored: 0, restated: 0 }
    w[r.kind] += r.n
    weeks.set(r.week, w)
  }
  const given = Object.fromEntries(FACT_USE_HOWS.map((h) => [h, { total: 0, judged: 0, relevant: 0 }])) as MemoryReport['given']
  const uses = db
    .prepare(
      `SELECT how, COUNT(*) AS total, COUNT(relevant) AS judged, COALESCE(SUM(relevant), 0) AS relevant
       FROM fact_uses WHERE at >= ? ${where} GROUP BY how`
    )
    .all(...args) as { how: FactUseHow; total: number; judged: number; relevant: number }[]
  for (const u of uses) if (given[u.how]) given[u.how] = { total: u.total, judged: u.judged, relevant: u.relevant }
  const recalls: Record<string, number> = {}
  const byAgent = db
    .prepare(`SELECT agent, COUNT(*) AS n FROM fact_uses WHERE how = 'recalled' AND at >= ? ${where} GROUP BY agent`)
    .all(...args) as { agent: string; n: number }[]
  for (const r of byAgent) recalls[r.agent || 'unknown'] = r.n
  const top = (
    db
      .prepare(
        `SELECT m.fact_id, COALESCE(f.text, '') AS text, SUM(m.kind = 'missed') AS missed, SUM(m.kind = 'ignored') AS ignored
         FROM memory_misses m LEFT JOIN facts f ON f.id = m.fact_id
         WHERE m.kind != 'restated' AND m.at >= ? ${projectId ? 'AND m.project_id = ?' : ''}
         GROUP BY m.fact_id ORDER BY missed + ignored DESC, MAX(m.at) DESC LIMIT 5`
      )
      .all(...args) as { fact_id: string; text: string; missed: number; ignored: number }[]
  ).map((r) => ({ factId: r.fact_id, text: r.text, missed: r.missed, ignored: r.ignored }))
  return { misses, weeks: [...weeks].map(([week, c]) => ({ week, ...c })), given, recalls, top }
}

// ---- reading --------------------------------------------------------------

export function listFacts(db: DatabaseSync, scope: string, includeForgotten = false): MemoryFact[] {
  const rows = db
    .prepare(
      `SELECT * FROM facts WHERE scope = ? ${includeForgotten ? '' : 'AND forgotten_at IS NULL'}
       ORDER BY key DESC, category, created_at`
    )
    .all(scope) as unknown as FactRow[]
  return withFileNotes(db, rows.map(toFact))
}

export function getFact(db: DatabaseSync, id: string): MemoryFact | null {
  const row = db.prepare('SELECT * FROM facts WHERE id = ?').get(id) as unknown as FactRow | undefined
  return row ? toFact(row) : null
}

export function countFacts(db: DatabaseSync, scope: string): { active: number; unclassified: number } {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS active, SUM(CASE WHEN classified = 0 THEN 1 ELSE 0 END) AS unclassified
       FROM facts WHERE scope = ? AND forgotten_at IS NULL`
    )
    .get(scope) as { active: number; unclassified: number | null }
  return { active: row.active, unclassified: row.unclassified ?? 0 }
}

const KEY_FACT_LIMIT = 30
const KEY_FACT_CHARS = 3500

/**
 * The key facts for a project (and global preferences), formatted for an
 * agent's instructions, with ids so the agent can correct them.
 */
export function keyFactsBlock(db: DatabaseSync, projectId: string): string {
  const rows = db
    .prepare(
      `SELECT * FROM facts WHERE key = 1 AND forgotten_at IS NULL AND scope IN (?, ?)
       ORDER BY CASE scope WHEN ? THEN 0 ELSE 1 END, category, use_count DESC, created_at
       LIMIT ?`
    )
    .all(projectId, GLOBAL_SCOPE, projectId, KEY_FACT_LIMIT) as unknown as FactRow[]
  const lines: string[] = []
  let chars = 0
  const outdated = outdatedNotes(db, rows.map((r) => r.id))
  for (const row of rows) {
    const line = `- [${row.category}${row.scope === GLOBAL_SCOPE ? ', all projects' : ''}] ${row.text} (id ${row.id})${outdatedSuffix(outdated.get(row.id))}`
    if (chars + line.length > KEY_FACT_CHARS) break
    lines.push(line)
    chars += line.length
  }
  const total =
    countFacts(db, projectId).active + countFacts(db, GLOBAL_SCOPE).active - lines.length
  return [
    lines.length ? lines.join('\n') : '(No key facts yet.)',
    total > 0 ? `${total} more remembered fact${total === 1 ? ' is' : 's are'} searchable with recall.` : ''
  ]
    .filter(Boolean)
    .join('\n')
}

// ---- writing --------------------------------------------------------------

export interface RememberResult {
  fact: MemoryFact
  /** The new fact matched an existing one closely, which was updated instead of adding a duplicate. */
  mergedInto: boolean
}

/** How alike two facts must be (shared-word overlap) to count as the same fact. */
const DUPLICATE_THRESHOLD = 0.7

export function rememberFact(
  db: DatabaseSync,
  scope: string,
  text: string,
  source: MemoryFact['source'],
  options: { category?: MemoryCategory; key?: boolean; classified?: boolean } = {}
): RememberResult {
  const clean = text.trim().slice(0, 1000)
  if (!clean) throw new Error('The fact is empty.')
  // One step, so two agents saving the same fact at once can't both miss
  // each other's copy.
  return transaction(db, () => rememberInTransaction(db, scope, clean, source, options))
}

function rememberInTransaction(
  db: DatabaseSync,
  scope: string,
  clean: string,
  source: MemoryFact['source'],
  options: { category?: MemoryCategory; key?: boolean; classified?: boolean }
): RememberResult {
  const category = normalizeCategory(options.category)
  const at = now()

  // Same fact already known (reworded, or updated with new detail)? Keep one
  // copy, with the newest wording.
  const match = ftsQuery(clean)
  if (match) {
    const candidates = db
      .prepare(
        `SELECT facts.* FROM facts_fts JOIN facts ON facts.rowid = facts_fts.rowid
         WHERE facts_fts MATCH ? AND facts.forgotten_at IS NULL AND facts.scope = ?
         ORDER BY bm25(facts_fts) LIMIT 5`
      )
      .all(match, scope) as unknown as FactRow[]
    const duplicate = candidates.find((c) => similarity(c.text, clean) >= DUPLICATE_THRESHOLD)
    if (duplicate) {
      db.prepare(
        `UPDATE facts SET text = ?, updated_at = ?, category = CASE WHEN ? = 'other' THEN category ELSE ? END,
           key = MAX(key, ?), classified = 1 WHERE id = ?`
      ).run(clean, at, category, category, options.key ? 1 : 0, duplicate.id)
      return { fact: getFact(db, duplicate.id)!, mergedInto: true }
    }
  }

  const id = newId()
  db.prepare(
    `INSERT INTO facts (id, scope, text, category, key, source, classified, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    scope,
    clean,
    category,
    (options.key ?? defaultKey(category)) ? 1 : 0,
    source,
    options.classified === false ? 0 : 1,
    at,
    at
  )
  return { fact: getFact(db, id)!, mergedInto: false }
}

export function updateFact(
  db: DatabaseSync,
  id: string,
  patch: { text?: string; category?: MemoryCategory; key?: boolean }
): MemoryFact | null {
  const fact = getFact(db, id)
  if (!fact) return null
  db.prepare(
    `UPDATE facts SET text = ?, category = ?, key = ?, classified = 1, updated_at = ? WHERE id = ?`
  ).run(
    patch.text?.trim() ? patch.text.trim().slice(0, 1000) : fact.text,
    patch.category ? normalizeCategory(patch.category) : fact.category,
    (patch.key ?? fact.key) ? 1 : 0,
    now(),
    id
  )
  return getFact(db, id)
}

/** Soft delete: forgotten facts stay restorable from the Memory screen. `replacedBy`: the fact that says it now. */
export function forgetFact(db: DatabaseSync, id: string, reason: string, replacedBy?: string): boolean {
  const result = db
    .prepare('UPDATE facts SET forgotten_at = ?, forgotten_reason = ?, replaced_by = ? WHERE id = ? AND forgotten_at IS NULL')
    .run(now(), reason.slice(0, 200), replacedBy && replacedBy !== id ? replacedBy : null, id)
  return Number(result.changes) > 0
}

export function restoreFact(db: DatabaseSync, id: string): boolean {
  const result = db.prepare('UPDATE facts SET forgotten_at = NULL, forgotten_reason = NULL, replaced_by = NULL WHERE id = ?').run(id)
  return Number(result.changes) > 0
}

// ---- the files a fact is about ------------------------------------------------------
//
// A fact is linked to the files it is about: the files a request changed when the note-taker
// saved it, and any mapped file it names. Every later request adds the lines it changed in
// those files to the link (churn). A fact whose file has changed by about its own length since,
// or is gone, may be out of date: agents are told so, and the tidy-up checks it first.

/** A file this small still needs this many changed lines before its facts count as possibly out of date. */
const CHANGED_A_LOT_MIN_LINES = 20

export interface LinkedFile {
  path: string
  /** Lines the file had when linked. */
  lines: number
}

/** Links a fact to files as they are now (a link already there starts counting again). */
export function linkFactFiles(db: DatabaseSync, factId: string, files: LinkedFile[]): void {
  const stmt = db.prepare(
    `INSERT INTO fact_files (fact_id, path, lines, churn, gone_at, linked_at) VALUES (?, ?, ?, 0, NULL, ?)
     ON CONFLICT(fact_id, path) DO UPDATE SET lines = excluded.lines, churn = 0, gone_at = NULL, linked_at = excluded.linked_at`
  )
  const at = now()
  for (const f of files) stmt.run(factId, f.path, Math.max(0, Math.round(f.lines)), at)
}

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The mapped files a text names: by its path ("src/player.js"), or by its file name alone
 * ("player.js") when no other mapped file has that name.
 */
export function namedFiles(text: string, paths: string[]): string[] {
  const flat = text.replace(/\\/g, '/').toLowerCase()
  const byName = new Map<string, string[]>()
  for (const p of paths) {
    const name = p.split('/').pop()!.toLowerCase()
    byName.set(name, [...(byName.get(name) ?? []), p])
  }
  const named = (needle: string): boolean => new RegExp(`(?<![\\w/.-])${escapeRegex(needle)}(?![\\w/-])`).test(flat)
  return paths.filter((p) => {
    if (named(p.toLowerCase())) return true
    const name = p.split('/').pop()!.toLowerCase()
    // A bare name needs an extension and must be the only file called that ("index.js" in two folders says nothing).
    return name.includes('.') && name.length >= 6 && byName.get(name)!.length === 1 && named(name)
  })
}

/** Links each of the project's facts to the mapped files it names (links already there are left as they are). */
export function linkNamedFiles(db: DatabaseSync, projectId: string, paths: string[], linesOf: (path: string) => number): number {
  if (!paths.length) return 0
  const facts = db.prepare('SELECT id, text FROM facts WHERE scope = ? AND forgotten_at IS NULL').all(projectId) as { id: string; text: string }[]
  const insert = db.prepare('INSERT OR IGNORE INTO fact_files (fact_id, path, lines, churn, gone_at, linked_at) VALUES (?, ?, ?, 0, NULL, ?)')
  const at = now()
  let linked = 0
  transaction(db, () => {
    for (const fact of facts) {
      for (const path of namedFiles(fact.text, paths)) linked += Number(insert.run(fact.id, path, linesOf(path), at).changes)
    }
  })
  return linked
}

/**
 * A request changed these files (lines added and removed) and deleted these: counted against the
 * facts about them. Facts saved or reworded since `since` (the request's start) already say how
 * things are after it, so they are left out.
 */
export function noteFileChanges(
  db: DatabaseSync,
  projectId: string,
  changes: { path: string; added: number; removed: number }[],
  gone: string[],
  since?: string
): void {
  const ofProject = `fact_id IN (SELECT id FROM facts WHERE scope = ?${since ? ' AND updated_at < ?' : ''})`
  const grow = db.prepare(`UPDATE fact_files SET churn = churn + ?, gone_at = NULL WHERE path = ? AND ${ofProject}`)
  const goneNow = db.prepare(`UPDATE fact_files SET gone_at = ? WHERE path = ? AND gone_at IS NULL AND ${ofProject}`)
  const at = now()
  const deleted = new Set(gone)
  const scope = since ? [projectId, since] : [projectId]
  transaction(db, () => {
    for (const c of changes) if (!deleted.has(c.path)) grow.run(c.added + c.removed, c.path, ...scope)
    for (const path of deleted) goneNow.run(at, path, ...scope)
  })
}

interface LinkRow {
  fact_id: string
  path: string
  lines: number
  churn: number
  gone_at: string | null
}

function linksOf(db: DatabaseSync, ids: string[]): LinkRow[] {
  const out: LinkRow[] = []
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500)
    out.push(
      ...(db
        .prepare(`SELECT fact_id, path, lines, churn, gone_at FROM fact_files WHERE fact_id IN (${chunk.map(() => '?').join(',')}) ORDER BY path`)
        .all(...chunk) as unknown as LinkRow[])
    )
  }
  return out
}

const changedALot = (link: LinkRow): boolean => link.churn >= Math.max(CHANGED_A_LOT_MIN_LINES, link.lines)

function outdatedReason(links: LinkRow[]): string | null {
  const reasons = links.flatMap((l) =>
    l.gone_at ? [`${l.path} is gone`] : changedALot(l) ? [`${l.path} has changed a lot since (${l.churn} lines)`] : []
  )
  return reasons.length ? reasons.slice(0, 3).join('; ') : null
}

/** Why each of these facts may be out of date (only those that may be). */
export function outdatedNotes(db: DatabaseSync, ids: string[]): Map<string, string> {
  const byFact = new Map<string, LinkRow[]>()
  for (const link of linksOf(db, ids)) byFact.set(link.fact_id, [...(byFact.get(link.fact_id) ?? []), link])
  const out = new Map<string, string>()
  for (const [id, links] of byFact) {
    const reason = outdatedReason(links)
    if (reason) out.set(id, reason)
  }
  return out
}

/** The facts with their files and, where it applies, why they may be out of date. */
export function withFileNotes(db: DatabaseSync, facts: MemoryFact[]): MemoryFact[] {
  const byFact = new Map<string, LinkRow[]>()
  for (const link of linksOf(db, facts.map((f) => f.id))) byFact.set(link.fact_id, [...(byFact.get(link.fact_id) ?? []), link])
  return facts.map((f) => {
    const links = byFact.get(f.id) ?? []
    return { ...f, files: links.map((l) => l.path), mayBeOutdated: f.forgottenAt ? null : outdatedReason(links) }
  })
}

/** A fact's line for an agent, with the warning when it may be out of date. */
export function outdatedSuffix(note: string | undefined): string {
  return note ? ` [may be out of date: ${note}]` : ''
}

/** The facts in a scope that may be out of date. */
export function possiblyOutdatedFacts(db: DatabaseSync, scope: string): MemoryFact[] {
  return withFileNotes(db, listFacts(db, scope)).filter((f) => f.mayBeOutdated)
}

/** Checked and still true: the links start counting again, and links to files that are gone are dropped. */
export function confirmFactFiles(db: DatabaseSync, factId: string): void {
  db.prepare('DELETE FROM fact_files WHERE fact_id = ? AND gone_at IS NOT NULL').run(factId)
  db.prepare('UPDATE fact_files SET churn = 0, linked_at = ? WHERE fact_id = ?').run(now(), factId)
}

/** A correction is about the same files as the fact it replaces (counted afresh). */
export function carryFactFiles(db: DatabaseSync, fromId: string, toId: string): void {
  if (fromId === toId) return
  db.prepare(
    `INSERT OR IGNORE INTO fact_files (fact_id, path, lines, churn, gone_at, linked_at)
     SELECT ?, path, lines, 0, NULL, ? FROM fact_files WHERE fact_id = ? AND gone_at IS NULL`
  ).run(toId, now(), fromId)
}

// ---- facts that go together ------------------------------------------------------
//
// "Fire together, wire together": facts that keep mattering in the same requests are linked, and
// a fact found for a request brings its strongest partners along, even when they aren't worded
// like the request ("how do we release?" also gets "the build fails unless ELECTRON_RUN_AS_NODE
// is cleared"). Only signs that a fact really mattered count: it was written during the request
// (by an agent or the note-taker), or it is about a file the request changed. Being attached to
// a request or turning up in a search doesn't: that would link facts because they were shown
// together, and then show them together because they are linked.

/** A link loses half its weight in this many days without counting again. */
export const LINK_HALF_LIFE_DAYS = 60
/** A link brings a partner along at this weight, once it has counted at least LINK_MIN_TIMES. */
export const LINK_MIN_WEIGHT = 1.5
export const LINK_MIN_TIMES = 2
/** A request with more facts than this that mattered says little about which go together: skipped. */
export const LINK_MAX_FACTS = 24
/** A file more facts than this are about (a big shared file) doesn't link them: changing it says little. */
export const LINK_HUB_FILE_FACTS = 8
/** Links that have faded below this are removed. */
const LINK_PRUNE_WEIGHT = 0.1

const DAY_MS = 24 * 60 * 60 * 1000

interface FactLinkRow {
  a: string
  b: string
  weight: number
  times: number
  last_at: string
}

/** A link's weight now, after fading since it last counted. */
export function linkStrength(weight: number, lastAt: string, at: number = Date.now()): number {
  const days = Math.max(0, (at - Date.parse(lastAt)) / DAY_MS)
  return weight * Math.pow(0.5, days / LINK_HALF_LIFE_DAYS)
}

const isStrong = (row: FactLinkRow, at: number): boolean => row.times >= LINK_MIN_TIMES && linkStrength(row.weight, row.last_at, at) >= LINK_MIN_WEIGHT

/**
 * The project's facts that mattered in a request: written (saved or reworded) since `since`, or
 * about one of the `changed` files, unless that file has more than LINK_HUB_FILE_FACTS facts.
 */
export function factsThatMattered(db: DatabaseSync, projectId: string, since: string, changed: string[]): string[] {
  const ids = new Set<string>()
  const written = db
    .prepare('SELECT id FROM facts WHERE scope = ? AND forgotten_at IS NULL AND (created_at >= ? OR updated_at >= ?)')
    .all(projectId, since, since) as { id: string }[]
  for (const r of written) ids.add(r.id)
  const about = db.prepare(
    `SELECT ff.fact_id AS id FROM fact_files ff JOIN facts f ON f.id = ff.fact_id
     WHERE ff.path = ? AND ff.gone_at IS NULL AND f.scope = ? AND f.forgotten_at IS NULL`
  )
  for (const path of new Set(changed)) {
    const facts = about.all(path, projectId) as { id: string }[]
    if (facts.length <= LINK_HUB_FILE_FACTS) for (const r of facts) ids.add(r.id)
  }
  return [...ids]
}

/**
 * Strengthens the link between every two of these facts (which mattered in one request). Each
 * pair gains 1 when a handful of facts mattered, less when many did. Returns the pairs touched.
 */
export function strengthenLinks(db: DatabaseSync, projectId: string, factIds: string[], at: Date = new Date()): number {
  const ids = [...new Set(factIds)].sort()
  if (ids.length < 2 || ids.length > LINK_MAX_FACTS) return 0
  const gain = Math.min(1, 3 / (ids.length - 1))
  const atMs = at.getTime()
  const iso = at.toISOString()
  const get = db.prepare('SELECT a, b, weight, times, last_at FROM fact_links WHERE a = ? AND b = ?')
  const put = db.prepare(
    `INSERT INTO fact_links (project_id, a, b, weight, times, last_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(a, b) DO UPDATE SET weight = excluded.weight, times = excluded.times, last_at = excluded.last_at`
  )
  let pairs = 0
  transaction(db, () => {
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const old = get.get(ids[i], ids[j]) as unknown as FactLinkRow | undefined
        const weight = (old ? linkStrength(old.weight, old.last_at, atMs) : 0) + gain
        put.run(projectId, ids[i], ids[j], weight, (old?.times ?? 0) + 1, iso)
        pairs++
      }
    }
    pruneLinks(db, projectId, atMs)
  })
  return pairs
}

/** Removes the project's links that have faded to almost nothing. */
function pruneLinks(db: DatabaseSync, projectId: string, at: number): void {
  // Only links that haven't counted for a while can have faded that far (a fresh one weighs at least 3/23).
  const before = new Date(at - 30 * DAY_MS).toISOString()
  const rows = db.prepare('SELECT a, b, weight, times, last_at FROM fact_links WHERE project_id = ? AND last_at < ?').all(projectId, before) as unknown as FactLinkRow[]
  const drop = db.prepare('DELETE FROM fact_links WHERE a = ? AND b = ?')
  for (const r of rows) if (linkStrength(r.weight, r.last_at, at) < LINK_PRUNE_WEIGHT) drop.run(r.a, r.b)
}

/** A fact said again under a new id (a correction) or merged into another keeps its links. */
export function carryFactLinks(db: DatabaseSync, fromId: string, toId: string): void {
  if (fromId === toId) return
  const rows = db.prepare('SELECT project_id, a, b, weight, times, last_at FROM fact_links WHERE a = ? OR b = ?').all(fromId, fromId) as unknown as (FactLinkRow & {
    project_id: string
  })[]
  const get = db.prepare('SELECT a, b, weight, times, last_at FROM fact_links WHERE a = ? AND b = ?')
  const put = db.prepare(
    `INSERT INTO fact_links (project_id, a, b, weight, times, last_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(a, b) DO UPDATE SET weight = excluded.weight, times = excluded.times, last_at = excluded.last_at`
  )
  const at = Date.now()
  for (const r of rows) {
    const other = r.a === fromId ? r.b : r.a
    if (other === toId) continue
    const [a, b] = [toId, other].sort()
    const old = get.get(a, b) as unknown as FactLinkRow | undefined
    // Two links into one: their weights (as they are now) add up, and it counts from now.
    const weight = linkStrength(r.weight, r.last_at, at) + (old ? linkStrength(old.weight, old.last_at, at) : 0)
    put.run(r.project_id, a, b, weight, (old?.times ?? 0) + r.times, new Date(at).toISOString())
  }
}

export interface Partner {
  /** The partner fact's id. */
  id: string
  /** The found fact it is most strongly linked to. */
  with: string
  strength: number
}

/**
 * The facts strongly linked to `seeds` (one step out), strongest first, leaving out `exclude`.
 * A partner linked to several seeds adds their strengths up. Only ids: the caller reads the facts
 * (and so leaves out forgotten ones and other projects').
 */
export function linkPartners(db: DatabaseSync, seeds: string[], exclude: Set<string>, limit: number, at: number = Date.now()): Partner[] {
  if (!seeds.length || limit <= 0) return []
  const stmt = db.prepare('SELECT a, b, weight, times, last_at FROM fact_links WHERE a = ? OR b = ?')
  const found = new Map<string, Partner>()
  for (const seed of seeds) {
    for (const row of stmt.all(seed, seed) as unknown as FactLinkRow[]) {
      if (!isStrong(row, at)) continue
      const other = row.a === seed ? row.b : row.a
      if (exclude.has(other) || seeds.includes(other)) continue
      const strength = linkStrength(row.weight, row.last_at, at)
      const known = found.get(other)
      if (!known) found.set(other, { id: other, with: seed, strength })
      else found.set(other, { id: other, with: strength > known.strength ? seed : known.with, strength: known.strength + strength })
    }
  }
  return [...found.values()].sort((x, y) => y.strength - x.strength).slice(0, limit)
}

/** The facts with the ids of the facts each is strongly linked to (for the Memory screen). */
export function withGoesWith(db: DatabaseSync, facts: MemoryFact[]): MemoryFact[] {
  const links = strongLinksOf(db, facts.filter((f) => !f.forgottenAt).map((f) => f.id))
  return facts.map((f) => (links.has(f.id) ? { ...f, goesWith: links.get(f.id) } : f))
}

/** For each of these facts, the ids of the facts it is strongly linked to, strongest first. */
function strongLinksOf(db: DatabaseSync, ids: string[], at: number = Date.now()): Map<string, string[]> {
  const out = new Map<string, { id: string; s: number }[]>()
  if (!ids.length) return new Map()
  const wanted = new Set(ids)
  const rows: FactLinkRow[] = []
  for (let i = 0; i < ids.length; i += 400) {
    const chunk = ids.slice(i, i + 400)
    const marks = chunk.map(() => '?').join(',')
    rows.push(...(db.prepare(`SELECT a, b, weight, times, last_at FROM fact_links WHERE a IN (${marks}) OR b IN (${marks})`).all(...chunk, ...chunk) as unknown as FactLinkRow[]))
  }
  const seen = new Set<string>()
  for (const r of rows) {
    const pair = `${r.a}\n${r.b}`
    if (seen.has(pair) || !isStrong(r, at)) continue
    seen.add(pair)
    const s = linkStrength(r.weight, r.last_at, at)
    for (const [from, to] of [
      [r.a, r.b],
      [r.b, r.a]
    ]) {
      if (wanted.has(from)) out.set(from, [...(out.get(from) ?? []), { id: to, s }])
    }
  }
  return new Map([...out].map(([id, list]) => [id, list.sort((x, y) => y.s - x.s).map((l) => l.id)]))
}

// ---- facts nobody looks up -------------------------------------------------------------

/** A fact not looked up for this long, while the project was in use (see below), is retired. */
export const UNUSED_DAYS = 60
/** ...and over at least this many of the project's requests: a project left alone for a while loses nothing. */
export const UNUSED_REQUESTS = 30

/**
 * The project's facts that nobody has looked up (searched, or attached to a request) for
 * UNUSED_DAYS and UNUSED_REQUESTS since they were last used or saved. Never key facts, and never
 * the global ones (the user's preferences).
 */
export function unusedFacts(db: DatabaseSync, projectId: string, at = Date.now()): MemoryFact[] {
  const cutoff = new Date(at - UNUSED_DAYS * 24 * 60 * 60 * 1000).toISOString()
  const rows = db
    .prepare(
      `SELECT f.* FROM facts f
       WHERE f.scope = ? AND f.scope != ? AND f.key = 0 AND f.forgotten_at IS NULL
         AND COALESCE(f.last_used_at, f.updated_at) < ?
         AND (SELECT COUNT(*) FROM messages m WHERE m.project_id = f.scope AND m.role = 'user'
              AND m.created_at > COALESCE(f.last_used_at, f.updated_at)) >= ?
         -- A fact the user had to tell an agent again was needed: search missed it, not the project.
         AND NOT EXISTS (SELECT 1 FROM memory_misses x WHERE x.fact_id = f.id AND x.at >= ?)`
    )
    .all(projectId, GLOBAL_SCOPE, cutoff, UNUSED_REQUESTS, cutoff) as unknown as FactRow[]
  return rows.map(toFact)
}

/** Permanent delete (the user's Delete button). */
export function deleteFact(db: DatabaseSync, id: string): boolean {
  return Number(db.prepare('DELETE FROM facts WHERE id = ?').run(id).changes) > 0
}

export function getMeta(db: DatabaseSync, key: string): string | null {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined
  return row?.value ?? null
}

export function setMeta(db: DatabaseSync, key: string, value: string): void {
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    value
  )
}

/** Runs several writes as one: all of them happen, or none. */
export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

// ---- moving over from the JSON files ---------------------------------------

interface LegacyFact {
  id?: string
  text?: string
  createdAt?: string
  source?: string
}

/**
 * One-time move of the old JSON memory files into the database. The files
 * are left where they are as a backup. Imported facts are marked
 * unclassified, so the first tidy-up sorts them into categories.
 */
export function importLegacyMemory(db: DatabaseSync, globalJson: string, projectsDir: string): number {
  if (getMeta(db, 'legacy_imported')) return 0
  const sources: { scope: string; file: string }[] = []
  if (existsSync(globalJson)) sources.push({ scope: GLOBAL_SCOPE, file: globalJson })
  if (existsSync(projectsDir)) {
    for (const name of readdirSync(projectsDir).filter((f) => f.endsWith('.json'))) {
      sources.push({ scope: basename(name, '.json'), file: join(projectsDir, name) })
    }
  }
  let imported = 0
  transaction(db, () => {
    const insert = db.prepare(
      `INSERT OR IGNORE INTO facts (id, scope, text, category, key, source, classified, created_at, updated_at)
       VALUES (?, ?, ?, 'other', 0, ?, 0, ?, ?)`
    )
    for (const { scope, file } of sources) {
      let facts: LegacyFact[] = []
      try {
        facts = (JSON.parse(readFileSync(file, 'utf-8')) as { facts?: LegacyFact[] }).facts ?? []
      } catch {
        continue // unreadable file: leave it for the user, it's still on disk
      }
      for (const f of facts) {
        if (!f.text?.trim()) continue
        const at = f.createdAt ?? now()
        const source = ['claude', 'codex', 'user'].includes(f.source ?? '') ? f.source! : 'user'
        insert.run(f.id ?? newId(), scope, f.text.trim(), source, at, at)
        imported++
      }
    }
    setMeta(db, 'legacy_imported', now())
  })
  return imported
}

// ---- relevant facts, pre-fetched ---------------------------------------------

/**
 * Facts that look relevant to a request, for putting in front of an agent
 * so it doesn't have to spend a tool call searching. Key facts are left out
 * (they're already in the agent's instructions). A match must share at
 * least two meaningful words with the request (one, for very short ones):
 * a single common word shouldn't pull in unrelated facts.
 */
export function relevantFacts(db: DatabaseSync, projectId: string, text: string, limit = 5, used = true): MemoryFact[] {
  const match = ftsQuery(text)
  if (!match) return []
  const asked = new Set(stems(text))
  const rows = db
    .prepare(
      `SELECT facts.* FROM facts_fts JOIN facts ON facts.rowid = facts_fts.rowid
       WHERE facts_fts MATCH ? AND facts.forgotten_at IS NULL AND facts.key = 0 AND facts.scope IN (?, ?)
       ORDER BY bm25(facts_fts) LIMIT 20`
    )
    .all(match, projectId, GLOBAL_SCOPE) as unknown as FactRow[]
  if (!rows.length) return []
  const everything = db
    .prepare('SELECT text FROM facts WHERE forgotten_at IS NULL AND scope IN (?, ?)')
    .all(projectId, GLOBAL_SCOPE) as { text: string }[]
  const df = docFrequency(everything.map((r) => r.text))
  const picked = rows
    .filter((row) => strongMatch(asked, stems(row.text), df, everything.length))
    .slice(0, limit)
  if (used) markUsed(db, picked.map((r) => r.id))
  return picked.map(toFact)
}

// ---- the conversation --------------------------------------------------------

export interface StoredMessage {
  id: number
  role: 'user' | 'assistant'
  text: string
  note: string | null
  /** ISO time, or '' for messages moved over from older chat logs. */
  createdAt: string
}

interface MessageRow {
  id: number
  role: string
  text: string
  note: string | null
  created_at: string
}

function toMessage(row: MessageRow): StoredMessage {
  return {
    id: row.id,
    role: row.role as StoredMessage['role'],
    text: row.text,
    note: row.note,
    createdAt: row.created_at
  }
}

const MESSAGE_CHARS = 8000

export function addMessage(
  db: DatabaseSync,
  projectId: string,
  role: StoredMessage['role'],
  text: string,
  note?: string | null,
  createdAt: string = now()
): void {
  const clean = text.trim()
  if (!clean) return
  db.prepare('INSERT INTO messages (project_id, role, text, note, created_at) VALUES (?, ?, ?, ?, ?)').run(
    projectId,
    role,
    clean.slice(0, MESSAGE_CHARS),
    note?.slice(0, 1000) ?? null,
    createdAt
  )
}

export function searchMessages(db: DatabaseSync, projectId: string, text: string, limit = 8): StoredMessage[] {
  const match = ftsQuery(text)
  if (!match) return []
  const rows = db
    .prepare(
      `SELECT messages.* FROM messages_fts JOIN messages ON messages.id = messages_fts.rowid
       WHERE messages_fts MATCH ? AND messages.project_id = ?
       ORDER BY bm25(messages_fts) LIMIT ?`
    )
    .all(match, projectId, limit) as unknown as MessageRow[]
  // Newest last, as in a conversation.
  return rows.map(toMessage).sort((a, b) => a.id - b.id)
}

export function recentMessages(db: DatabaseSync, projectId: string, limit = 8): StoredMessage[] {
  const rows = db
    .prepare('SELECT * FROM messages WHERE project_id = ? ORDER BY id DESC LIMIT ?')
    .all(projectId, limit) as unknown as MessageRow[]
  return rows.map(toMessage).reverse()
}

export function countMessages(db: DatabaseSync, projectId: string): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM messages WHERE project_id = ?').get(projectId) as { n: number }).n
}

// ---- what was run ------------------------------------------------------------------

export type RunKind = 'command' | 'server' | 'tool' | 'deploy'

export interface RunEntry {
  kind: RunKind
  /** Who ran it: claude, codex, cline, local, hand-off (a routed one), deploy. */
  agent: string
  /** The command, or the tool and its arguments, or the Deploy's name. */
  text: string
  /** Whether it worked; null when it isn't known. */
  ok: boolean | null
  /** The start of its output. */
  output: string
  /** The user's request it was run for. */
  request: string
  /** ISO time, or '' for one moved over from an older chat log. */
  createdAt: string
}

export interface StoredRun extends RunEntry {
  id: number
}

interface RunRow {
  id: number
  kind: string
  agent: string
  text: string
  ok: number | null
  output: string
  request: string
  created_at: string
}

const RUN_TEXT_CHARS = 1500
const RUN_OUTPUT_CHARS = 800
const RUN_REQUEST_CHARS = 300

function toRun(row: RunRow): StoredRun {
  return {
    id: row.id,
    kind: row.kind as RunKind,
    agent: row.agent,
    text: row.text,
    ok: row.ok === null ? null : row.ok === 1,
    output: row.output,
    request: row.request,
    createdAt: row.created_at
  }
}

export function addRun(db: DatabaseSync, projectId: string, run: Omit<RunEntry, 'createdAt'> & { createdAt?: string }): void {
  const text = run.text.trim()
  if (!text) return
  db.prepare(
    'INSERT INTO run_log (project_id, kind, agent, text, ok, output, request, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    projectId,
    run.kind,
    run.agent,
    text.slice(0, RUN_TEXT_CHARS),
    run.ok === null ? null : run.ok ? 1 : 0,
    run.output.trim().slice(0, RUN_OUTPUT_CHARS),
    run.request.trim().slice(0, RUN_REQUEST_CHARS),
    run.createdAt ?? now()
  )
}

/** What was run that matches these words (newest last). */
export function searchRuns(db: DatabaseSync, projectId: string, text: string, limit = 8): StoredRun[] {
  const match = ftsQuery(text)
  if (!match) return []
  const rows = db
    .prepare(
      `SELECT run_log.* FROM run_log_fts JOIN run_log ON run_log.id = run_log_fts.rowid
       WHERE run_log_fts MATCH ? AND run_log.project_id = ?
       ORDER BY bm25(run_log_fts, 4.0, 1.0, 1.0) LIMIT ?`
    )
    // The command itself counts most; its output and the request help find it.
    .all(match, projectId, limit * 4) as unknown as RunRow[]
  // The same command run again (a retry, a loop of checks) is shown once: its latest run.
  const latest = new Map<string, RunRow>()
  for (const row of rows) {
    const same = latest.get(row.text)
    if (!same || row.id > same.id) latest.set(row.text, row)
  }
  const best = rows.filter((row) => latest.get(row.text) === row).slice(0, limit)
  return best.map(toRun).sort((a, b) => a.id - b.id)
}

/** The latest things run (newest last). */
export function recentRuns(db: DatabaseSync, projectId: string, limit = 8): StoredRun[] {
  const rows = db
    .prepare('SELECT * FROM run_log WHERE project_id = ? ORDER BY id DESC LIMIT ?')
    .all(projectId, limit) as unknown as RunRow[]
  return rows.map(toRun).reverse()
}

export function countRuns(db: DatabaseSync, projectId: string): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM run_log WHERE project_id = ?').get(projectId) as { n: number }).n
}

// ---- hand-offs ---------------------------------------------------------------

export interface Handoff {
  id: number
  agent: string
  brief: string
  request: string | null
  report: string | null
  status: 'running' | 'done' | 'error' | 'stopped'
  files: string[] | null
  startedAt: string
  finishedAt: string | null
}

interface HandoffRow {
  id: number
  agent: string
  brief: string
  request: string | null
  report: string | null
  status: string
  files: string | null
  started_at: string
  finished_at: string | null
}

function toHandoff(row: HandoffRow): Handoff {
  let files: string[] | null = null
  try {
    files = row.files ? (JSON.parse(row.files) as string[]) : null
  } catch {
    files = null
  }
  return {
    id: row.id,
    agent: row.agent,
    brief: row.brief,
    request: row.request,
    report: row.report,
    status: row.status as Handoff['status'],
    files,
    startedAt: row.started_at,
    finishedAt: row.finished_at
  }
}

export function startHandoff(
  db: DatabaseSync,
  projectId: string,
  agent: string,
  brief: string,
  request: string | null,
  task?: { kind?: string; difficulty?: string; version?: string; order?: string; movedDown?: string; member?: string }
): number {
  const result = db
    .prepare(
      'INSERT INTO handoffs (project_id, agent, brief, request, started_at, task_kind, difficulty, app_version, order_note, moved_down, member) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(
      projectId,
      agent,
      brief.slice(0, 6000),
      request?.slice(0, 2000) ?? null,
      now(),
      task?.kind ?? null,
      task?.difficulty ?? null,
      task?.version ?? null,
      task?.order ?? null,
      task?.movedDown || null,
      task?.member ?? null
    )
  return Number(result.lastInsertRowid)
}

/** One hand-off as the hand-off log shows it (the remote `handoffs` tool): what was asked and how it went. */
export interface HandoffLogRow {
  id: number
  projectId: string
  agent: string
  /** The team agent's name, when one did it. */
  member: string | null
  model: string | null
  kind: string | null
  difficulty: string | null
  status: string
  checksOk: boolean | null
  redone: boolean
  startedAt: string
  finishedAt: string | null
  task: string
  report: string
}

/**
 * Hand-offs since a time, newest first: to see why an agent's hand-offs fail without opening the
 * computer they ran on. Reports were masked when saved; both texts are clipped.
 */
export function handoffLog(
  db: DatabaseSync,
  sinceIso: string,
  options: { projectId?: string; agent?: string; failedOnly?: boolean; limit?: number } = {}
): HandoffLogRow[] {
  const where = ['started_at >= ?', "status != 'running'"]
  const args: string[] = [sinceIso]
  if (options.projectId) (where.push('project_id = ?'), args.push(options.projectId))
  if (options.agent) (where.push('agent = ?'), args.push(options.agent))
  if (options.failedOnly) where.push("status = 'error'")
  const limit = Math.max(1, Math.min(100, Math.floor(options.limit ?? 30)))
  const rows = db
    .prepare(
      `SELECT id, project_id, agent, member, model, task_kind, difficulty, status, checks_ok, reworked, started_at, finished_at, brief, report
       FROM handoffs WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ${limit}`
    )
    .all(...args) as Record<string, string | number | null>[]
  const cut = (text: unknown, max: number): string => {
    const s = String(text ?? '').trim()
    return s.length > max ? `${s.slice(0, max)}…` : s
  }
  return rows.map((r) => ({
    id: Number(r.id),
    projectId: String(r.project_id),
    agent: String(r.agent),
    member: r.member === null ? null : String(r.member),
    model: r.model === null ? null : String(r.model),
    kind: r.task_kind === null ? null : String(r.task_kind),
    difficulty: r.difficulty === null ? null : String(r.difficulty),
    status: String(r.status),
    checksOk: r.checks_ok === null ? null : r.checks_ok === 1,
    redone: r.reworked === 1,
    startedAt: String(r.started_at),
    finishedAt: r.finished_at === null ? null : String(r.finished_at),
    task: cut(r.brief, 300),
    report: cut(r.report, 2000)
  }))
}

/** A request's finished hand-offs not yet marked redone, with the fingerprints of the lines they added. */
export function redoneCandidates(db: DatabaseSync, projectId: string, sinceIso: string): { id: number; added: Record<string, string[]> }[] {
  const rows = db
    .prepare(
      "SELECT id, added_lines AS added FROM handoffs WHERE project_id = ? AND started_at >= ? AND status = 'done' AND reworked = 0 AND added_lines IS NOT NULL"
    )
    .all(projectId, sinceIso) as { id: number; added: string }[]
  const out: { id: number; added: Record<string, string[]> }[] = []
  for (const row of rows) {
    try {
      out.push({ id: row.id, added: JSON.parse(row.added) as Record<string, string[]> })
    } catch {
      // unreadable: can't be judged
    }
  }
  return out
}

/** Marks a hand-off as redone: what it added was removed or rewritten later in the same request. */
export function markRedone(db: DatabaseSync, id: number): void {
  db.prepare('UPDATE handoffs SET reworked = 1 WHERE id = ?').run(id)
}

/** Which agents carried out hand-offs (or took over) for a project since a time, with how many each. */
export function handoffAgentsSince(db: DatabaseSync, projectId: string, sinceIso: string): Record<string, number> {
  const rows = db
    .prepare('SELECT agent, COUNT(*) AS n FROM handoffs WHERE project_id = ? AND started_at >= ? GROUP BY agent')
    .all(projectId, sinceIso) as { agent: string; n: number }[]
  return Object.fromEntries(rows.map((r) => [r.agent, r.n]))
}

/** Hand-offs each agent took since then, across all projects (equal faders share by this). */
export function handoffCountsSince(db: DatabaseSync, sinceIso: string): Record<string, number> {
  const rows = db.prepare('SELECT agent, COUNT(*) AS n FROM handoffs WHERE started_at >= ? GROUP BY agent').all(sinceIso) as { agent: string; n: number }[]
  return Object.fromEntries(rows.map((r) => [r.agent, r.n]))
}

/** The same per team agent and all-rounder: "api Builder" for a team agent, "api " for the one from Settings. */
export function memberCountsSince(db: DatabaseSync, sinceIso: string): Record<string, number> {
  const rows = db.prepare('SELECT agent, member, COUNT(*) AS n FROM handoffs WHERE started_at >= ? GROUP BY agent, member').all(sinceIso) as { agent: string; member: string | null; n: number }[]
  return Object.fromEntries(rows.map((r) => [`${r.agent} ${r.member ?? ''}`, r.n]))
}

/** How the team's hand-offs went since then, by agent. */
export function teamWorkSince(db: DatabaseSync, sinceIso: string, projectId?: string): { name: string; model: string | null; total: number; failed: number; checksFailed: number; reworked: number }[] {
  const rows = db
    .prepare(
      `SELECT member AS name, model, COUNT(*) AS total, SUM(status = 'error') AS failed, SUM(COALESCE(checks_ok, 1) = 0) AS checksFailed, SUM(reworked = 1) AS reworked
       FROM handoffs WHERE started_at >= ? AND member IS NOT NULL AND status != 'running'${projectId ? ' AND project_id = ?' : ''} GROUP BY member, model ORDER BY total DESC, name`
    )
    .all(...(projectId ? [sinceIso, projectId] : [sinceIso])) as { name: string; model: string | null; total: number; failed: number; checksFailed: number; reworked: number }[]
  return rows.map((r) => ({ ...r }))
}

const handoffListeners: ((id: number) => void)[] = []

/** Called with a hand-off's id each time one finishes (plugins listen for it). */
export function onHandoffFinished(listener: (id: number) => void): void {
  handoffListeners.push(listener)
}

export function finishHandoff(
  db: DatabaseSync,
  id: number,
  result: {
    status: Handoff['status']
    report: string
    files: string[] | null
    checksOk?: boolean | null
    model?: string | null
    effort?: string | null
    /** Fingerprints of the lines it added, by file (redone.ts). */
    addedLines?: Record<string, string[]> | null
  }
): void {
  db.prepare(
    'UPDATE handoffs SET status = ?, report = ?, files = ?, finished_at = ?, checks_ok = ?, model = COALESCE(?, model), effort = COALESCE(?, effort), added_lines = ? WHERE id = ?'
  ).run(
    result.status,
    result.report.slice(0, 12000),
    result.files ? JSON.stringify(result.files.slice(0, 200)) : null,
    now(),
    result.checksOk === undefined || result.checksOk === null ? null : result.checksOk ? 1 : 0,
    result.model ?? null,
    result.effort ?? null,
    result.addedLines && Object.keys(result.addedLines).length ? JSON.stringify(result.addedLines) : null,
    id
  )
  for (const listener of handoffListeners) {
    try {
      listener(id)
    } catch (err) {
      console.warn('A hand-off listener failed:', (err as Error).message)
    }
  }
}

// ---- track record: how each agent and model has done on each kind of task ----

/** An agent's finished hand-offs of a kind since then, newest first (for the track record). */
export function trackRows(
  db: DatabaseSync,
  agent: string,
  kind: string,
  sinceIso: string,
  /** Only this model's (an agent with several models in use, its own and the team's). */
  model?: string
): { status: string; checksOk: number | null; reworked: number; report: string | null; version: string | null; model: string | null }[] {
  return db
    .prepare(
      `SELECT status, checks_ok AS checksOk, reworked, report, app_version AS version, model FROM handoffs
       WHERE agent = ? AND task_kind = ? AND started_at >= ? AND status != 'running'${model ? ' AND model = ?' : ''} ORDER BY id DESC LIMIT 50`
    )
    .all(...(model ? [agent, kind, sinceIso, model] : [agent, kind, sinceIso])) as { status: string; checksOk: number | null; reworked: number; report: string | null; version: string | null; model: string | null }[]
}

/** The model an agent's latest hand-off used: what it runs now, as far as the records know (a team agent's has its own). */
export function latestHandoffModel(db: DatabaseSync, agent: string): string | null {
  const row = db.prepare('SELECT model FROM handoffs WHERE agent = ? AND model IS NOT NULL AND member IS NULL ORDER BY id DESC LIMIT 1').get(agent) as
    | { model: string }
    | undefined
  return row?.model ?? null
}

/** The kinds of task each agent was handed since then (for the report's track record). */
export function trackKindsSince(db: DatabaseSync, sinceIso: string): { agent: string; kind: string }[] {
  return db
    .prepare("SELECT DISTINCT agent, task_kind AS kind FROM handoffs WHERE started_at >= ? AND task_kind IS NOT NULL AND status != 'running'")
    .all(sinceIso) as { agent: string; kind: string }[]
}

/** Hand-offs whose order was changed by the track record, with who took the task (the first try) and how it went. */
export function movedHandoffsSince(db: DatabaseSync, sinceIso: string, projectId?: string): { agent: string; status: string; movedDown: string }[] {
  return db
    .prepare(
      `SELECT agent, status, moved_down AS movedDown FROM handoffs
       WHERE started_at >= ? AND moved_down IS NOT NULL AND status != 'running'${projectId ? ' AND project_id = ?' : ''} ORDER BY id`
    )
    .all(...(projectId ? [sinceIso, projectId] : [sinceIso])) as { agent: string; status: string; movedDown: string }[]
}

/** "cline:model-x" for each hand-off in a project since then (who built a request's changes, by model). */
export function handoffModelsSince(db: DatabaseSync, projectId: string, sinceIso: string): string[] {
  const rows = db
    .prepare('SELECT DISTINCT agent, model FROM handoffs WHERE project_id = ? AND started_at >= ?')
    .all(projectId, sinceIso) as { agent: string; model: string | null }[]
  return rows.map((r) => (r.model ? `${r.agent}:${r.model}` : r.agent))
}

/** The track-record moves made for a project's hand-offs since then ("cline:model-x feature 3/5"). */
export function handoffMovesSince(db: DatabaseSync, projectId: string, sinceIso: string): string[] {
  const rows = db
    .prepare('SELECT moved_down AS movedDown FROM handoffs WHERE project_id = ? AND started_at >= ? AND moved_down IS NOT NULL ORDER BY id')
    .all(projectId, sinceIso) as { movedDown: string }[]
  return [...new Set(rows.flatMap((r) => r.movedDown.split('; ')))]
}

/**
 * Hand-offs recorded before the model was: Cline's and the local model's from the token log, where
 * each run's usage was saved with the model it reported (while the hand-off ran). Returns how many.
 */
export function fillHandoffModelsFromUsage(db: DatabaseSync): number {
  const result = db
    .prepare(
      `UPDATE handoffs SET model = (
         SELECT u.model FROM usage_log u
         WHERE u.kind = 'handoff' AND u.model IS NOT NULL AND u.project_id = handoffs.project_id
           AND u.agent = CASE handoffs.agent WHEN 'local' THEN 'lmstudio' ELSE handoffs.agent END
           AND u.at >= handoffs.started_at AND u.at <= handoffs.finished_at
         ORDER BY u.at LIMIT 1)
       WHERE model IS NULL AND agent IN ('cline', 'api', 'local') AND finished_at IS NOT NULL`
    )
    .run()
  return Number(result.changes)
}

/** Codex hand-offs with no model recorded, for matching to Codex's own session files. */
export function codexHandoffsWithoutModel(db: DatabaseSync): { id: number; startedAt: string }[] {
  return db.prepare("SELECT id, started_at AS startedAt FROM handoffs WHERE agent = 'codex' AND model IS NULL ORDER BY id").all() as {
    id: number
    startedAt: string
  }[]
}

export function setHandoffModel(db: DatabaseSync, id: number, model: string, effort?: string | null): void {
  db.prepare('UPDATE handoffs SET model = ?, effort = COALESCE(?, effort) WHERE id = ? AND model IS NULL').run(model, effort ?? null, id)
}

// ---- who did the work (for the work equalizer's meters and the usage report) ----

export type { WorkRoute, RouteWork }
export const WORK_ROUTES: WorkRoute[] = ['claude', 'codex', 'api', 'local']

/** A usage_log / handoffs agent name as a route ("lmstudio" is the local model). */
export function routeOf(agent: string): WorkRoute | null {
  if (agent === 'lmstudio' || agent === 'local') return 'local'
  return (WORK_ROUTES as string[]).includes(agent) ? (agent as WorkRoute) : null
}

/** Records a review of a change: who built it and what the reviewer found. */
export function recordReview(
  db: DatabaseSync,
  entry: {
    projectId: string
    reviewer: WorkRoute
    builtBy: WorkRoute[]
    /** The hand-offs' models ("cline:model-x"). */
    builtModels?: string[]
    /** Kept as they are: anything secret is masked by the caller. */
    findings: { severity: 'high' | 'medium' | 'low'; file?: string; title?: string; detail?: string }[]
  }
): number {
  const count = (severity: string): number => entry.findings.filter((f) => f.severity === severity).length
  const result = db.prepare('INSERT INTO review_log (at, project_id, reviewer, built_by, built_models, high, medium, low, findings) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    now(),
    entry.projectId,
    entry.reviewer,
    JSON.stringify([...new Set(entry.builtBy)]),
    JSON.stringify([...new Set(entry.builtModels ?? [])]),
    count('high'),
    count('medium'),
    count('low'),
    JSON.stringify(entry.findings.map(({ severity, file, title, detail }) => ({ severity, file, title, detail })))
  )
  return Number(result.lastInsertRowid)
}

/** The user's answer to "Plan it first?" for a request. */
export function recordPlanAnswer(db: DatabaseSync, projectId: string, text: string, answer: 'plan' | 'build'): void {
  db.prepare('INSERT INTO plan_answers (at, project_id, text, answer) VALUES (?, ?, ?, ?)').run(now(), projectId, text.slice(0, 4000), answer)
}

/** After a review's fixes: whether the automatic checks passed on the fixed code. */
export function setReviewFixResult(db: DatabaseSync, reviewId: number, ok: boolean): void {
  db.prepare('UPDATE review_log SET fix_ok = ? WHERE id = ?').run(ok ? 1 : 0, reviewId)
}

/**
 * The user's reaction to a request: "complaint" (the next message said its result was wrong or broken)
 * goes on the project's latest request; "undone" on the request whose snapshot Undo went back to.
 */
export function markRequest(db: DatabaseSync, projectId: string, what: 'complaint' | 'undone', snapshot?: string): void {
  const row = (
    snapshot
      ? db.prepare('SELECT id FROM request_log WHERE project_id = ? AND snapshot = ? ORDER BY id DESC LIMIT 1').get(projectId, snapshot)
      : db.prepare("SELECT id FROM request_log WHERE project_id = ? AND mode != 'plan' ORDER BY id DESC LIMIT 1").get(projectId)
  ) as { id: number } | undefined
  if (row) db.prepare(`UPDATE request_log SET ${what === 'complaint' ? 'complaint' : 'undone'} = 1 WHERE id = ?`).run(row.id)
}

const BACKGROUND_KINDS = ['route', 'scribe', 'tidy', 'brief', 'codemap', 'summary']
const LEAD_KINDS = ['request', 'takeover', 'chat']

/** Who did what since a time: the meters' numbers, per route. */
export function workSummary(db: DatabaseSync, sinceIso: string, projectId?: string): Record<WorkRoute, RouteWork> {
  const out = Object.fromEntries(
    WORK_ROUTES.map((r) => [
      r,
      {
        lead: 0,
        build: 0,
        review: 0,
        background: 0,
        handoffs: { total: 0, failed: 0, checksRun: 0, checksFailed: 0, reworked: 0 },
        reviewed: { total: 0, serious: 0, fixesChecked: 0, fixesFailed: 0 },
        requests: { built: 0, complaints: 0, undone: 0 }
      }
    ])
  ) as Record<WorkRoute, RouteWork>
  const where = `at >= ?${projectId ? ' AND project_id = ?' : ''}`
  const args = projectId ? [sinceIso, projectId] : [sinceIso]

  const usage = db.prepare(`SELECT agent, kind, COUNT(*) AS n FROM usage_log WHERE ${where} GROUP BY agent, kind`).all(...args) as {
    agent: string
    kind: string
    n: number
  }[]
  for (const u of usage) {
    const route = routeOf(u.agent)
    if (!route) continue
    if (LEAD_KINDS.includes(u.kind)) out[route].lead += u.n
    else if (u.kind === 'review') out[route].review += u.n
    else if (BACKGROUND_KINDS.includes(u.kind)) out[route].background += u.n
  }

  // Claude's own building: Build/Plan requests where it edited files itself.
  const edited = db.prepare(`SELECT tools, built_by, complaint, undone FROM request_log WHERE ${where}`).all(...args) as {
    tools: string
    built_by: string | null
    complaint: number
    undone: number
  }[]
  for (const row of edited) {
    try {
      if ((JSON.parse(row.tools) as Record<string, number>).edit > 0) out.claude.build++
    } catch {
      // no breakdown
    }
    // The user's reaction counts against everyone who built the request's changes.
    let builders: string[] = []
    try {
      builders = JSON.parse(row.built_by ?? '[]') as string[]
    } catch {
      // none recorded
    }
    for (const b of new Set(builders.map(routeOf).filter((x): x is WorkRoute => !!x))) {
      out[b].requests.built++
      if (row.complaint) out[b].requests.complaints++
      if (row.undone) out[b].requests.undone++
    }
  }

  const handoffWhere = `started_at >= ? AND status != 'running'${projectId ? ' AND project_id = ?' : ''}`
  const handoffs = db
    .prepare(
      `SELECT agent, COUNT(*) AS total, SUM(status = 'error') AS failed, SUM(checks_ok IS NOT NULL) AS checksRun, SUM(checks_ok = 0) AS checksFailed,
              SUM(reworked = 1) AS reworked
       FROM handoffs WHERE ${handoffWhere} GROUP BY agent`
    )
    .all(...args) as { agent: string; total: number; failed: number; checksRun: number; checksFailed: number; reworked: number }[]
  for (const h of handoffs) {
    const route = routeOf(h.agent)
    if (!route) continue
    out[route].build += h.total
    const was = out[route].handoffs
    out[route].handoffs = {
      total: was.total + h.total,
      failed: was.failed + (h.failed ?? 0),
      checksRun: was.checksRun + (h.checksRun ?? 0),
      checksFailed: was.checksFailed + (h.checksFailed ?? 0),
      reworked: was.reworked + (h.reworked ?? 0)
    }
  }

  const reviews = db.prepare(`SELECT built_by, high, medium, fix_ok FROM review_log WHERE ${where}`).all(...args) as {
    built_by: string
    high: number
    medium: number
    fix_ok: number | null
  }[]
  for (const rv of reviews) {
    let builders: string[] = []
    try {
      builders = JSON.parse(rv.built_by) as string[]
    } catch {
      continue
    }
    for (const b of builders) {
      const route = routeOf(b)
      if (!route) continue
      out[route].reviewed.total++
      if (rv.high + rv.medium > 0) out[route].reviewed.serious++
      if (rv.fix_ok !== null) {
        out[route].reviewed.fixesChecked++
        if (rv.fix_ok === 0) out[route].reviewed.fixesFailed++
      }
    }
  }
  return out
}

/** How each route's hand-offs went, per kind of task (routed hand-offs say what kind they are). */
export function workByKind(
  db: DatabaseSync,
  sinceIso: string,
  projectId?: string
): { route: WorkRoute; model?: string; kind: string; total: number; failed: number; checksFailed: number; reworked: number }[] {
  const rows = db
    .prepare(
      `SELECT agent, model, COALESCE(task_kind, 'unlabelled') AS kind, COUNT(*) AS total, SUM(status = 'error') AS failed,
              SUM(checks_ok = 0) AS checksFailed, SUM(reworked = 1) AS reworked
       FROM handoffs WHERE started_at >= ? AND status != 'running'${projectId ? ' AND project_id = ?' : ''}
       GROUP BY agent, model, kind ORDER BY total DESC`
    )
    .all(...(projectId ? [sinceIso, projectId] : [sinceIso])) as {
    agent: string
    model: string | null
    kind: string
    total: number
    failed: number
    checksFailed: number
    reworked: number
  }[]
  const out: { route: WorkRoute; model?: string; kind: string; total: number; failed: number; checksFailed: number; reworked: number }[] = []
  for (const r of rows) {
    const route = routeOf(r.agent)
    if (route) {
      out.push({ route, ...(r.model ? { model: r.model } : {}), kind: r.kind, total: r.total, failed: r.failed ?? 0, checksFailed: r.checksFailed ?? 0, reworked: r.reworked ?? 0 })
    }
  }
  return out
}

/** Why requests were or weren't reviewed, with how many of each. */
export function reviewOutcomes(db: DatabaseSync, sinceIso: string, projectId?: string): Record<string, number> {
  const rows = db
    .prepare(
      `SELECT review, COUNT(*) AS n FROM request_log WHERE at >= ? AND review IS NOT NULL${projectId ? ' AND project_id = ?' : ''} GROUP BY review`
    )
    .all(...(projectId ? [sinceIso, projectId] : [sinceIso])) as { review: string; n: number }[]
  return Object.fromEntries(rows.map((r) => [r.review, r.n]))
}

export function recentHandoffs(db: DatabaseSync, projectId: string, limit = 3): Handoff[] {
  const rows = db
    .prepare("SELECT * FROM handoffs WHERE project_id = ? AND status != 'running' ORDER BY id DESC LIMIT ?")
    .all(projectId, limit) as unknown as HandoffRow[]
  return rows.map(toHandoff).reverse()
}

/** The project's hand-offs that finished between two times (ISO), oldest first. */
export function handoffsFinishedBetween(db: DatabaseSync, projectId: string, start: string, end: string): Handoff[] {
  const rows = db
    .prepare("SELECT * FROM handoffs WHERE project_id = ? AND status != 'running' AND finished_at >= ? AND finished_at <= ? ORDER BY id LIMIT 20")
    .all(projectId, start, end) as unknown as HandoffRow[]
  return rows.map(toHandoff)
}

/** Hand-offs per agent since a time (all projects, or one). */
export function handoffCounts(db: DatabaseSync, since: string, projectId?: string): Record<string, number> {
  const rows = db
    .prepare(`SELECT agent, COUNT(*) AS n FROM handoffs WHERE started_at >= ?${projectId ? ' AND project_id = ?' : ''} GROUP BY agent`)
    .all(...(projectId ? [since, projectId] : [since])) as { agent: string; n: number }[]
  return Object.fromEntries(rows.map((r) => [r.agent, r.n]))
}

export function getHandoff(db: DatabaseSync, projectId: string, id: number): Handoff | null {
  const row = db.prepare('SELECT * FROM handoffs WHERE id = ? AND project_id = ?').get(id, projectId) as
    | HandoffRow
    | undefined
  return row ? toHandoff(row) : null
}

/** A run left "running" by a crash or quit is closed off at startup. */
export function closeStaleHandoffs(db: DatabaseSync): void {
  db.prepare(
    "UPDATE handoffs SET status = 'stopped', report = 'Interrupted before it finished.', finished_at = ? WHERE status = 'running'"
  ).run(now())
}

// ---- approved plans ------------------------------------------------------------

export interface SavedPlan {
  id: number
  title: string
  text: string
  approvedAt: string
}

interface PlanRow {
  id: number
  title: string
  text: string
  approved_at: string
}

const toPlan = (row: PlanRow): SavedPlan => ({ id: row.id, title: row.title, text: row.text, approvedAt: row.approved_at })

export function savePlan(db: DatabaseSync, projectId: string, text: string, approvedAt = now()): SavedPlan {
  const plan = { title: planTitle(text), text: text.trim().slice(0, 30_000), approvedAt }
  const result = db
    .prepare('INSERT INTO plans (project_id, title, text, approved_at) VALUES (?, ?, ?, ?)')
    .run(projectId, plan.title, plan.text, approvedAt)
  return { id: Number(result.lastInsertRowid), ...plan }
}

/** Keeps an approved plan whole, and a one-line fact that says where it is. */
export function rememberPlan(db: DatabaseSync, projectId: string, text: string): SavedPlan {
  const plan = savePlan(db, projectId, text)
  rememberFact(db, projectId, approvedPlanFact(plan), 'user', { category: 'decision' })
  return plan
}

export function recentPlans(db: DatabaseSync, projectId: string, limit = 5): SavedPlan[] {
  const rows = db
    .prepare('SELECT * FROM plans WHERE project_id = ? ORDER BY id DESC LIMIT ?')
    .all(projectId, limit) as unknown as PlanRow[]
  return rows.map(toPlan).reverse()
}

export function getPlan(db: DatabaseSync, projectId: string, id: number): SavedPlan | null {
  const row = db.prepare('SELECT * FROM plans WHERE id = ? AND project_id = ?').get(id, projectId) as PlanRow | undefined
  return row ? toPlan(row) : null
}

/**
 * Before 0.5.5 an approved plan was a fact holding its steps on one line, cut at
 * 950 characters. Each becomes a plan record, and the fact its one-line pointer.
 */
export function movePlanFacts(db: DatabaseSync): number {
  const prefix = 'Plan the user approved: '
  const rows = db
    .prepare('SELECT id, scope, text, created_at FROM facts WHERE forgotten_at IS NULL AND substr(text, 1, ?) = ?')
    .all(prefix.length, prefix) as { id: string; scope: string; text: string; created_at: string }[]
  const reword = db.prepare('UPDATE facts SET text = ? WHERE id = ?')
  for (const row of rows) {
    // The steps were joined with spaces: one per line again.
    let text = row.text.slice(prefix.length)
    for (let n = 2; /^1\. /.test(text) && text.includes(` ${n}. `); n++) text = text.replace(` ${n}. `, `\n${n}. `)
    if (row.text.length >= 950) text += '… (cut short when it was saved)'
    reword.run(approvedPlanFact(savePlan(db, row.scope, text, row.created_at)), row.id)
  }
  return rows.length
}

// ---- code map -----------------------------------------------------------------

export interface CodeFile {
  path: string
  summary: string
  hash: string
}

export function hashFile(fullPath: string): string | null {
  try {
    if (statSync(fullPath).size > 400_000) return null
    return createHash('sha1').update(readFileSync(fullPath)).digest('hex')
  } catch {
    return null
  }
}

export function codeHashes(db: DatabaseSync, projectId: string): Map<string, string> {
  const rows = db.prepare('SELECT path, hash FROM code_files WHERE project_id = ?').all(projectId) as {
    path: string
    hash: string
  }[]
  return new Map(rows.map((r) => [r.path, r.hash]))
}

export function saveCodeSummaries(db: DatabaseSync, projectId: string, files: CodeFile[]): void {
  const stmt = db.prepare(
    `INSERT INTO code_files (project_id, path, summary, hash, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(project_id, path) DO UPDATE SET summary = excluded.summary, hash = excluded.hash, updated_at = excluded.updated_at`
  )
  const at = now()
  transaction(db, () => {
    for (const f of files) stmt.run(projectId, f.path, f.summary.slice(0, 240), f.hash, at)
  })
}

export function removeCodeFiles(db: DatabaseSync, projectId: string, paths: string[]): void {
  const stmt = db.prepare('DELETE FROM code_files WHERE project_id = ? AND path = ?')
  transaction(db, () => {
    for (const p of paths) stmt.run(projectId, p)
  })
}

/** One-line descriptions of the given files from the code map (files not mapped are left out). */
export function codeSummariesFor(db: DatabaseSync, projectId: string, paths: string[]): Map<string, string> {
  const out = new Map<string, string>()
  const stmt = db.prepare('SELECT summary FROM code_files WHERE project_id = ? AND path = ?')
  for (const path of paths) {
    const row = stmt.get(projectId, path) as { summary: string } | undefined
    if (row?.summary) out.set(path, row.summary)
  }
  return out
}

/** The first `limit` mapped files, by path, with their one-line descriptions. */
export function listCodeFiles(db: DatabaseSync, projectId: string, limit = 60): { path: string; summary: string }[] {
  return db
    .prepare('SELECT path, summary FROM code_files WHERE project_id = ? ORDER BY path LIMIT ?')
    .all(projectId, limit) as unknown as { path: string; summary: string }[]
}

export function countCodeFiles(db: DatabaseSync, projectId: string): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM code_files WHERE project_id = ?').get(projectId) as { n: number }).n
}

export function searchCode(db: DatabaseSync, projectId: string, text: string, limit = 8): CodeFile[] {
  const match = ftsQuery(text)
  if (!match) return []
  return db
    .prepare(
      `SELECT code_files.path, code_files.summary, code_files.hash FROM code_fts
       JOIN code_files ON code_files.id = code_fts.rowid
       WHERE code_fts MATCH ? AND code_files.project_id = ? ORDER BY bm25(code_fts) LIMIT ?`
    )
    .all(match, projectId, limit) as unknown as CodeFile[]
}

/** Files from a search that really relate to the request (same bar as relevantFacts). */
export function relevantCode(db: DatabaseSync, projectId: string, text: string, limit = 5): CodeFile[] {
  const asked = new Set(stems(text))
  const candidates = searchCode(db, projectId, text, 15)
  if (!candidates.length) return []
  const describe = (f: { path: string; summary: string }): string => `${f.path.replace(/[\\/._-]+/g, ' ')} ${f.summary}`
  const everything = db
    .prepare('SELECT path, summary FROM code_files WHERE project_id = ?')
    .all(projectId) as { path: string; summary: string }[]
  const df = docFrequency(everything.map(describe))
  return candidates
    .filter((f) => strongMatch(asked, stems(describe(f)), df, everything.length))
    .slice(0, limit)
}

// ---- search by meaning: the stored vectors -----------------------------------------
//
// The app turns each fact and each file summary into a vector (meaning.ts) and keeps it
// here. `model` names what made a vector: one made by another model counts as missing.

const blob = (v: Float32Array): Uint8Array => new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
const floats = (b: Uint8Array): Float32Array => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))

/** How alike two vectors are: 1 = the same direction (sqlite-vec's cosine distance is 1 minus this). */
function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0
  let aa = 0
  let bb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    aa += a[i] * a[i]
    bb += b[i] * b[i]
  }
  return aa && bb ? dot / Math.sqrt(aa * bb) : 0
}

export function comparesVectorsInDatabase(db: DatabaseSync): boolean {
  return comparesVectors.has(db)
}

/** Facts with no vector from this model yet: everywhere, or only in the given scopes. */
export function factsMissingVectors(db: DatabaseSync, model: string, scopes: string[] | null, limit = 500): { id: string; text: string }[] {
  const within = scopes ? `AND facts.scope IN (${scopes.map(() => '?').join(', ')})` : ''
  return db
    .prepare(
      `SELECT facts.id, facts.text FROM facts LEFT JOIN fact_vectors fv ON fv.fact_id = facts.id AND fv.model = ?
       WHERE fv.fact_id IS NULL AND facts.forgotten_at IS NULL ${within} LIMIT ?`
    )
    .all(model, ...(scopes ?? []), limit) as unknown as { id: string; text: string }[]
}

/** Saved only if the fact still says `text`: one edited while its vector was being made gets a new one later. */
export function saveFactVector(db: DatabaseSync, model: string, fact: { id: string; text: string }, vector: Float32Array): void {
  db.prepare('INSERT OR REPLACE INTO fact_vectors (fact_id, model, v) SELECT id, ?, ? FROM facts WHERE id = ? AND text = ?').run(
    model,
    blob(vector),
    fact.id,
    fact.text
  )
}

export interface NearFact {
  fact: MemoryFact
  /** 1 = means the same, 0 = unrelated. */
  similarity: number
}

/** The facts (this project's and the global ones) closest in meaning to `query`, closest first. */
export function nearestFacts(
  db: DatabaseSync,
  projectId: string,
  model: string,
  query: Float32Array,
  limit: number,
  withoutKey = false
): NearFact[] {
  const where = `fv.model = ? AND facts.forgotten_at IS NULL AND facts.scope IN (?, ?)${withoutKey ? ' AND facts.key = 0' : ''}`
  if (comparesVectors.has(db)) {
    const rows = db
      .prepare(
        `SELECT facts.*, vec_distance_cosine(fv.v, ?) AS distance FROM fact_vectors fv JOIN facts ON facts.id = fv.fact_id
         WHERE ${where} ORDER BY distance LIMIT ?`
      )
      .all(blob(query), model, projectId, GLOBAL_SCOPE, limit) as unknown as (FactRow & { distance: number })[]
    return rows.map((r) => ({ fact: toFact(r), similarity: 1 - r.distance }))
  }
  const rows = db
    .prepare(`SELECT facts.*, fv.v FROM fact_vectors fv JOIN facts ON facts.id = fv.fact_id WHERE ${where}`)
    .all(model, projectId, GLOBAL_SCOPE) as unknown as (FactRow & { v: Uint8Array })[]
  return rows
    .map((r) => ({ fact: toFact(r), similarity: cosine(floats(r.v), query) }))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, limit)
}

/** A fact with its vector and where it is kept (a project id, or "global"). */
export interface ScopedVector {
  fact: MemoryFact
  scope: string
  v: Float32Array
}

/** Every remembered fact's vector from this model, in the given scopes (null: everywhere). */
export function factVectors(db: DatabaseSync, model: string, scopes: string[] | null): ScopedVector[] {
  const within = scopes ? `AND facts.scope IN (${scopes.map(() => '?').join(', ')})` : ''
  const rows = db
    .prepare(`SELECT facts.*, fv.v FROM fact_vectors fv JOIN facts ON facts.id = fv.fact_id WHERE fv.model = ? AND facts.forgotten_at IS NULL ${within}`)
    .all(model, ...(scopes ?? [])) as unknown as (FactRow & { v: Uint8Array })[]
  return rows.map((r) => ({ fact: toFact(r), scope: r.scope, v: floats(r.v) }))
}

/** How alike two facts' vectors are (1 = means the same). */
export function vectorSimilarity(a: Float32Array, b: Float32Array): number {
  return cosine(a, b)
}

/** Where each fact is kept (a project id, or "global"). */
export function scopesOf(db: DatabaseSync, ids: string[]): Map<string, string> {
  if (!ids.length) return new Map()
  const rows = db.prepare(`SELECT id, scope FROM facts WHERE id IN (${ids.map(() => '?').join(', ')})`).all(...ids) as { id: string; scope: string }[]
  return new Map(rows.map((r) => [r.id, r.scope]))
}

export interface MappedFile {
  id: number
  path: string
  summary: string
}

/** What a mapped file's vector is made from. */
export function codeText(file: { path: string; summary: string }): string {
  return `${file.path}: ${file.summary}`
}

export function filesMissingVectors(db: DatabaseSync, model: string, projectId: string | null, limit = 500): MappedFile[] {
  return db
    .prepare(
      `SELECT cf.id, cf.path, cf.summary FROM code_files cf LEFT JOIN code_vectors cv ON cv.file_id = cf.id AND cv.model = ?
       WHERE cv.file_id IS NULL ${projectId === null ? '' : 'AND cf.project_id = ?'} LIMIT ?`
    )
    .all(model, ...(projectId === null ? [] : [projectId]), limit) as unknown as MappedFile[]
}

export function saveCodeVector(db: DatabaseSync, model: string, file: MappedFile, vector: Float32Array): void {
  db.prepare(
    'INSERT OR REPLACE INTO code_vectors (file_id, model, v) SELECT id, ?, ? FROM code_files WHERE id = ? AND path = ? AND summary = ?'
  ).run(model, blob(vector), file.id, file.path, file.summary)
}

export interface NearFile {
  file: CodeFile
  similarity: number
}

/** The project's mapped files closest in meaning to `query`, closest first. */
export function nearestCode(db: DatabaseSync, projectId: string, model: string, query: Float32Array, limit: number): NearFile[] {
  type Row = CodeFile & { distance?: number; v?: Uint8Array }
  const file = (r: Row): CodeFile => ({ path: r.path, summary: r.summary, hash: r.hash })
  if (comparesVectors.has(db)) {
    const rows = db
      .prepare(
        `SELECT cf.path, cf.summary, cf.hash, vec_distance_cosine(cv.v, ?) AS distance FROM code_vectors cv
         JOIN code_files cf ON cf.id = cv.file_id WHERE cv.model = ? AND cf.project_id = ? ORDER BY distance LIMIT ?`
      )
      .all(blob(query), model, projectId, limit) as unknown as Row[]
    return rows.map((r) => ({ file: file(r), similarity: 1 - r.distance! }))
  }
  const rows = db
    .prepare(
      `SELECT cf.path, cf.summary, cf.hash, cv.v FROM code_vectors cv JOIN code_files cf ON cf.id = cv.file_id
       WHERE cv.model = ? AND cf.project_id = ?`
    )
    .all(model, projectId) as unknown as Row[]
  return rows
    .map((r) => ({ file: file(r), similarity: cosine(floats(r.v!), query) }))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, limit)
}

/** How many facts and mapped files there are, and how many have a vector from this model. */
export function vectorCoverage(db: DatabaseSync, model: string): { facts: number; factsDone: number; files: number; filesDone: number } {
  const n = (sql: string, ...args: string[]): number => (db.prepare(sql).get(...args) as { n: number }).n
  return {
    facts: n('SELECT COUNT(*) AS n FROM facts WHERE forgotten_at IS NULL'),
    factsDone: n(
      'SELECT COUNT(*) AS n FROM fact_vectors fv JOIN facts ON facts.id = fv.fact_id WHERE fv.model = ? AND facts.forgotten_at IS NULL',
      model
    ),
    files: n('SELECT COUNT(*) AS n FROM code_files'),
    filesDone: n('SELECT COUNT(*) AS n FROM code_vectors WHERE model = ?', model)
  }
}

/** The facts with these ids that an agent in this project may see (its own and the global ones), in the order given. */
export function factsByIds(db: DatabaseSync, projectId: string, ids: string[]): MemoryFact[] {
  const stmt = db.prepare('SELECT * FROM facts WHERE id = ? AND forgotten_at IS NULL AND scope IN (?, ?)')
  return ids.flatMap((id) => {
    const row = stmt.get(id, projectId, GLOBAL_SCOPE) as unknown as FactRow | undefined
    return row ? [toFact(row)] : []
  })
}

/** The project's mapped files with these paths, in the order given. */
export function codeFilesByPath(db: DatabaseSync, projectId: string, paths: string[]): CodeFile[] {
  const stmt = db.prepare('SELECT path, summary, hash FROM code_files WHERE project_id = ? AND path = ?')
  return paths.flatMap((path) => {
    const row = stmt.get(projectId, path) as unknown as CodeFile | undefined
    return row ? [{ path: row.path, summary: row.summary, hash: row.hash }] : []
  })
}

// ---- erasing a project ----------------------------------------------------------

/** Removes everything the database holds for one project. Returns what was removed. */
export function eraseProjectFromMemory(
  db: DatabaseSync,
  projectId: string
): { facts: number; messages: number; handoffs: number; files: number } {
  return transaction(db, () => {
    // The search index for messages has no delete trigger, so clear it row by row.
    const rows = db
      .prepare('SELECT id, text, note FROM messages WHERE project_id = ?')
      .all(projectId) as { id: number; text: string; note: string | null }[]
    const unindex = db.prepare("INSERT INTO messages_fts(messages_fts, rowid, text, note) VALUES ('delete', ?, ?, ?)")
    for (const r of rows) unindex.run(r.id, r.text, r.note)

    const count = (sql: string): number => Number(db.prepare(sql).run(projectId).changes)
    const messages = count('DELETE FROM messages WHERE project_id = ?')
    const facts = count('DELETE FROM facts WHERE scope = ?')
    const handoffs = count('DELETE FROM handoffs WHERE project_id = ?')
    count('DELETE FROM plans WHERE project_id = ?')
    count('DELETE FROM documents WHERE project_id = ?')
    const files = count('DELETE FROM code_files WHERE project_id = ?')
    count('DELETE FROM usage_log WHERE project_id = ?')
    count('DELETE FROM request_log WHERE project_id = ?')
    count('DELETE FROM review_log WHERE project_id = ?')
    count('DELETE FROM plan_answers WHERE project_id = ?')
    count('DELETE FROM todos WHERE project_id = ?')
    count('DELETE FROM notes WHERE project_id = ?')
    count('DELETE FROM fact_links WHERE project_id = ?')
    count('DELETE FROM run_log WHERE project_id = ?')
    db.prepare('DELETE FROM meta WHERE key IN (?, ?, ?, ?, ?)').run(
      `history_imported:${projectId}`,
      `runs_imported:${projectId}`,
      `tidy:${projectId}`,
      `catchup:${projectId}`,
      `linked_named_files:${projectId}`
    )
    return { facts, messages, handoffs, files }
  })
}

// ---- the user's to-do list and notes -------------------------------------------------

/** Longest to-do (one line) and notes (a page or two) kept. */
export const TODO_MAX_CHARS = 300
export const NOTES_MAX_CHARS = 50_000

interface TodoRow {
  id: string
  text: string
  done: number
  source: string
  created_at: string
  done_at: string | null
}

function toTodo(row: TodoRow): TodoItem {
  return {
    id: row.id,
    text: row.text,
    done: row.done === 1,
    source: row.source === 'claude' || row.source === 'codex' ? row.source : 'user',
    createdAt: row.created_at,
    doneAt: row.done_at
  }
}

/** Open items in the user's order, then finished ones (newest first). */
export function listTodos(db: DatabaseSync, projectId: string): TodoItem[] {
  const rows = db
    .prepare(
      'SELECT id, text, done, source, created_at, done_at FROM todos WHERE project_id = ? ORDER BY done, CASE WHEN done = 1 THEN done_at END DESC, position'
    )
    .all(projectId) as unknown as TodoRow[]
  return rows.map(toTodo)
}

function oneLineTodo(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, TODO_MAX_CHARS)
}

/**
 * Adds a to-do at the end (or the top). An open item with the same words
 * isn't added twice: the agents may report the same leftover more than once.
 */
export function addTodo(
  db: DatabaseSync,
  projectId: string,
  text: string,
  source: string,
  opts: { top?: boolean } = {}
): { todo: TodoItem; duplicate: boolean } {
  const clean = oneLineTodo(text)
  if (!clean) throw new Error('A to-do needs some text.')
  const open = listTodos(db, projectId).filter((t) => !t.done)
  const same = open.find((t) => t.text.toLowerCase() === clean.toLowerCase() || similarity(t.text, clean) >= 0.85)
  if (same) return { todo: same, duplicate: true }
  const edge = db
    .prepare(`SELECT ${opts.top ? 'MIN' : 'MAX'}(position) AS p FROM todos WHERE project_id = ? AND done = 0`)
    .get(projectId) as { p: number | null }
  const position = edge.p === null ? 0 : opts.top ? edge.p - 1 : edge.p + 1
  const id = newId()
  const at = now()
  db.prepare(
    'INSERT INTO todos (id, project_id, text, done, position, source, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?, ?)'
  ).run(id, projectId, clean, position, source === 'claude' || source === 'codex' ? source : 'user', at, at)
  return { todo: listTodos(db, projectId).find((t) => t.id === id) as TodoItem, duplicate: false }
}

/** Changes a to-do's text or ticks it on/off. Returns null if it isn't in this project. */
export function updateTodo(
  db: DatabaseSync,
  projectId: string,
  id: string,
  patch: { text?: string; done?: boolean }
): TodoItem | null {
  const row = db.prepare('SELECT id, done FROM todos WHERE id = ? AND project_id = ?').get(id, projectId) as
    | { id: string; done: number }
    | undefined
  if (!row) return null
  const at = now()
  if (patch.text !== undefined) {
    const clean = oneLineTodo(patch.text)
    if (!clean) throw new Error('A to-do needs some text.')
    db.prepare('UPDATE todos SET text = ?, updated_at = ? WHERE id = ?').run(clean, at, id)
  }
  if (patch.done !== undefined && patch.done !== (row.done === 1)) {
    // Un-ticking puts it back at the end of the open list.
    const end = db.prepare('SELECT MAX(position) AS p FROM todos WHERE project_id = ? AND done = 0').get(projectId) as { p: number | null }
    db.prepare('UPDATE todos SET done = ?, done_at = ?, position = ?, updated_at = ? WHERE id = ?').run(
      patch.done ? 1 : 0,
      patch.done ? at : null,
      patch.done ? 0 : (end.p ?? 0) + 1,
      at,
      id
    )
  }
  return listTodos(db, projectId).find((t) => t.id === id) ?? null
}

export function deleteTodo(db: DatabaseSync, projectId: string, id: string): boolean {
  return Number(db.prepare('DELETE FROM todos WHERE id = ? AND project_id = ?').run(id, projectId).changes) > 0
}

/** Clears the finished items. */
export function clearDoneTodos(db: DatabaseSync, projectId: string): number {
  return Number(db.prepare('DELETE FROM todos WHERE project_id = ? AND done = 1').run(projectId).changes)
}

/** Puts the open items in this order (ids not listed keep their place after them). */
export function reorderTodos(db: DatabaseSync, projectId: string, ids: string[]): void {
  transaction(db, () => {
    const set = db.prepare('UPDATE todos SET position = ?, updated_at = ? WHERE id = ? AND project_id = ? AND done = 0')
    const at = now()
    ids.forEach((id, i) => set.run(i, at, id, projectId))
    const rest = db
      .prepare(`SELECT id FROM todos WHERE project_id = ? AND done = 0 AND id NOT IN (${ids.map(() => '?').join(',') || "''"}) ORDER BY position`)
      .all(projectId, ...ids) as { id: string }[]
    rest.forEach((r, i) => set.run(ids.length + i, at, r.id, projectId))
  })
}

export function getNotes(db: DatabaseSync, projectId: string): { text: string; updatedAt: string | null } {
  const row = db.prepare('SELECT text, updated_at FROM notes WHERE project_id = ?').get(projectId) as
    | { text: string; updated_at: string }
    | undefined
  return { text: row?.text ?? '', updatedAt: row?.updated_at ?? null }
}

export function setNotes(db: DatabaseSync, projectId: string, text: string): string {
  const at = now()
  db.prepare(
    'INSERT INTO notes (project_id, text, updated_at) VALUES (?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at'
  ).run(projectId, text.slice(0, NOTES_MAX_CHARS), at)
  return at
}

/** Changes whenever any project's to-dos change (including from an agent's own process). */
export function todosSignature(db: DatabaseSync): Map<string, string> {
  const rows = db
    .prepare('SELECT project_id, COUNT(*) AS n, MAX(updated_at) AS at FROM todos GROUP BY project_id')
    .all() as { project_id: string; n: number; at: string }[]
  return new Map(rows.map((r) => [r.project_id, `${r.n}:${r.at}`]))
}

// ---- usage log ---------------------------------------------------------------

export type UsageKind =
  | 'request' // Claude working on the user's request
  | 'handoff' // Codex doing a hand-off
  | 'review' // an agent reviewing another's change
  | 'route' // Haiku judging the request
  | 'scribe' // Haiku saving memory
  | 'tidy' // Haiku tidying memory
  | 'codemap' // Haiku summarising files
  | 'summary' // Haiku summarising a conversation for a fresh session
  | 'takeover' // Codex handling a request directly because Claude was out
  | 'chat' // a question answered without building (Ask mode or the Chat tab)
  | 'brief' // Haiku writing the project brief
  | 'compact' // Claude compacting a long conversation (estimated: the SDK doesn't report it)
// (A background job's agent is "claude" when Haiku did it, "api" when the API model did ("cline" up to 0.51), "lmstudio" when the local model did.)

export interface UsageRecord {
  projectId?: string
  kind: UsageKind
  agent: 'claude' | 'codex' | 'api' | 'lmstudio'
  model?: string
  /** Tokens that were newly processed (not served from the cache), input side. */
  fresh: number
  /** Input tokens served from the prompt cache. */
  cached: number
  output: number
  steps?: number
  costUsd?: number
}

export function logUsage(db: DatabaseSync, record: UsageRecord): void {
  db.prepare(
    `INSERT INTO usage_log (at, project_id, kind, agent, model, fresh, cached, output, steps, cost_usd)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    now(),
    record.projectId ?? '',
    record.kind,
    record.agent,
    record.model ?? null,
    Math.round(record.fresh),
    Math.round(record.cached),
    Math.round(record.output),
    record.steps ?? 1,
    record.costUsd ?? null
  )
}

/** Totals by kind of work since a time, for the Settings screen. */
export function usageSummary(
  db: DatabaseSync,
  sinceIso: string,
  projectId?: string
): { kind: string; runs: number; fresh: number; cached: number; output: number }[] {
  return db
    .prepare(
      `SELECT kind || ' (' || agent || ')' AS kind, COUNT(*) AS runs, SUM(fresh) AS fresh,
              SUM(cached) AS cached, SUM(output) AS output
       FROM usage_log WHERE at >= ? ${projectId ? 'AND project_id = ?' : ''}
       GROUP BY kind, agent ORDER BY fresh + output DESC`
    )
    .all(...(projectId ? [sinceIso, projectId] : [sinceIso])) as {
    kind: string
    runs: number
    fresh: number
    cached: number
    output: number
  }[]
}

/** Totals by project and agent since a time (for the usage report). */
export function usageByProject(
  db: DatabaseSync,
  sinceIso: string
): { projectId: string; agent: string; kind: string; model: string | null; runs: number; fresh: number; cached: number; output: number }[] {
  return db
    .prepare(
      `SELECT project_id AS projectId, agent, kind, model, COUNT(*) AS runs, SUM(fresh) AS fresh,
              SUM(cached) AS cached, SUM(output) AS output
       FROM usage_log WHERE at >= ? GROUP BY project_id, agent, kind, model`
    )
    .all(sinceIso) as { projectId: string; agent: string; kind: string; model: string | null; runs: number; fresh: number; cached: number; output: number }[]
}

/** Codex tokens for one project since a time (a request's hand-offs, for its request_log row). */
export function codexUsageSince(db: DatabaseSync, projectId: string, sinceIso: string): { fresh: number; cached: number; output: number } {
  return agentUsageSince(db, projectId, sinceIso, 'codex')
}

/** One agent's tokens for one project since a time (the API model: its hand-offs only, not background jobs). */
export function agentUsageSince(
  db: DatabaseSync,
  projectId: string,
  sinceIso: string,
  agent: 'codex' | 'api'
): { fresh: number; cached: number; output: number } {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(fresh), 0) AS fresh, COALESCE(SUM(cached), 0) AS cached, COALESCE(SUM(output), 0) AS output
       FROM usage_log WHERE project_id = ? AND agent = ? AND at >= ? ${agent === 'api' ? "AND kind = 'handoff'" : ''}`
    )
    .get(projectId, agent, sinceIso) as { fresh: number; cached: number; output: number }
  return { fresh: Number(row.fresh), cached: Number(row.cached), output: Number(row.output) }
}

export interface RequestLogRow {
  at: string
  projectId: string
  /** build, plan (making one), plan_build (building an approved one), takeover (Codex alone). */
  mode: string
  balance: string | null
  route: string | null
  size: string | null
  model: string | null
  text: string
  /** done, stopped or error. */
  outcome: string
  seconds: number
  /** Claude's model calls (each re-reads the conversation). */
  claudeSteps: number
  /** Claude's own tool calls by kind (see stepKind). */
  tools: Record<string, number>
  handoffs: number
  claude: { fresh: number; cached: number; output: number }
  codex: { fresh: number; cached: number; output: number }
  /** The API model's hand-off tokens (stored in the cline_* columns, Cline's up to 0.51). */
  api: { fresh: number; cached: number; output: number }
  /** Who changed files for it: "claude" for its own edits, and the agents of its hand-offs. */
  builtBy?: string[]
  /** The snapshot from before it (what Undo goes back to). */
  snapshot?: string | null
  /** Reviewed ("reviewed"), or why not. */
  review?: string | null
  /** The user's reaction: said the result was wrong, or pressed Undo. */
  complaint?: boolean
  undone?: boolean
}

export function logRequest(db: DatabaseSync, row: RequestLogRow): void {
  db.prepare(
    `INSERT INTO request_log (at, project_id, mode, balance, route, size, model, text, outcome, seconds, claude_steps, tools, handoffs,
       claude_fresh, claude_cached, claude_output, codex_fresh, codex_cached, codex_output, cline_fresh, cline_cached, cline_output,
       built_by, snapshot, review)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    row.at,
    row.projectId,
    row.mode,
    row.balance,
    row.route,
    row.size,
    row.model,
    row.text.slice(0, 300),
    row.outcome,
    Math.round(row.seconds),
    row.claudeSteps,
    JSON.stringify(row.tools),
    row.handoffs,
    Math.round(row.claude.fresh),
    Math.round(row.claude.cached),
    Math.round(row.claude.output),
    Math.round(row.codex.fresh),
    Math.round(row.codex.cached),
    Math.round(row.codex.output),
    Math.round(row.api.fresh),
    Math.round(row.api.cached),
    Math.round(row.api.output),
    JSON.stringify(row.builtBy ?? []),
    row.snapshot ?? null,
    row.review ?? null
  )
}

export function listRequests(db: DatabaseSync, sinceIso: string, projectId?: string): RequestLogRow[] {
  const rows = db
    .prepare(`SELECT * FROM request_log WHERE at >= ? ${projectId ? 'AND project_id = ?' : ''} ORDER BY at`)
    .all(...(projectId ? [sinceIso, projectId] : [sinceIso])) as Record<string, unknown>[]
  return rows.map((r) => {
    let tools: Record<string, number> = {}
    try {
      tools = JSON.parse(String(r.tools ?? '{}'))
    } catch {
      // an unreadable row just has no breakdown
    }
    return {
      at: String(r.at),
      projectId: String(r.project_id),
      mode: String(r.mode),
      balance: (r.balance as string | null) ?? null,
      route: (r.route as string | null) ?? null,
      size: (r.size as string | null) ?? null,
      model: (r.model as string | null) ?? null,
      text: String(r.text ?? ''),
      outcome: String(r.outcome),
      seconds: Number(r.seconds),
      claudeSteps: Number(r.claude_steps),
      tools,
      handoffs: Number(r.handoffs),
      claude: { fresh: Number(r.claude_fresh), cached: Number(r.claude_cached), output: Number(r.claude_output) },
      codex: { fresh: Number(r.codex_fresh), cached: Number(r.codex_cached), output: Number(r.codex_output) },
      api: { fresh: Number(r.cline_fresh ?? 0), cached: Number(r.cline_cached ?? 0), output: Number(r.cline_output ?? 0) },
      builtBy: (() => {
        try {
          return JSON.parse(String(r.built_by ?? '[]')) as string[]
        } catch {
          return []
        }
      })(),
      snapshot: (r.snapshot as string | null) ?? null,
      review: (r.review as string | null) ?? null,
      complaint: Number(r.complaint ?? 0) === 1,
      undone: Number(r.undone ?? 0) === 1
    }
  })
}

// ---- deciding what counts as relevant -------------------------------------------

/** Crude plural/verb folding, for comparing words ("enemies" ~ "enemy", "sprites" ~ "sprite"). */
function stem(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`
  if (word.length > 4 && /(sses|xes|ches|shes)$/.test(word)) return word.slice(0, -2)
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1)
  return word
}

function stems(text: string): string[] {
  return words(text).map(stem)
}

/** In how many of these texts each word appears. */
function docFrequency(texts: string[]): Map<string, number> {
  const df = new Map<string, number>()
  for (const t of texts) for (const w of new Set(stems(t))) df.set(w, (df.get(w) ?? 0) + 1)
  return df
}

/**
 * Whether an item really relates to the request: it shares two meaningful
 * words, or one that's distinctive here (rare among this project's own
 * facts or files) -- "slime" counts, "game" doesn't. A one- or two-word
 * request is taken at its word.
 */
function strongMatch(asked: Set<string>, item: string[], df: Map<string, number>, total: number): boolean {
  const shared = [...new Set(item)].filter((w) => asked.has(w))
  if (shared.length >= 2) return true
  if (shared.length === 1 && asked.size <= 2) return true
  const rareLimit = Math.max(2, Math.floor(total * 0.15))
  return shared.some((w) => w.length >= 4 && (df.get(w) ?? 0) <= rareLimit)
}

// ---- other projects ----------------------------------------------------------------
// What was learned, planned and run in the user's other projects, so a similar job doesn't
// start from scratch. Only searched when an agent asks (each result names its project): another
// project's hosts, paths and commands are a reference, not this project's setup.

export interface FromProject<T> {
  projectId: string
  item: T
}

const placeholders = (n: number): string => Array(n).fill('?').join(', ')

/**
 * Facts from these projects that match (not their preferences, which are about that project's
 * look and feel; the user's general ones are global already).
 */
export function searchFactsIn(db: DatabaseSync, projectIds: string[], text: string, limit = 10): FromProject<MemoryFact>[] {
  const match = ftsQuery(text)
  if (!match || !projectIds.length) return []
  const rows = db
    .prepare(
      `SELECT facts.* FROM facts_fts JOIN facts ON facts.rowid = facts_fts.rowid
       WHERE facts_fts MATCH ? AND facts.forgotten_at IS NULL AND facts.category != 'preference'
         AND facts.scope IN (${placeholders(projectIds.length)})
       ORDER BY bm25(facts_fts) LIMIT ?`
    )
    .all(match, ...projectIds, limit) as unknown as FactRow[]
  return rows.map((row) => ({ projectId: row.scope, item: toFact(row) }))
}

/** What was run in these projects that matches and didn't fail, each command once (its latest run). */
export function searchRunsIn(db: DatabaseSync, projectIds: string[], text: string, limit = 8): FromProject<StoredRun>[] {
  const match = ftsQuery(text)
  if (!match || !projectIds.length) return []
  const rows = db
    .prepare(
      `SELECT run_log.* FROM run_log_fts JOIN run_log ON run_log.id = run_log_fts.rowid
       WHERE run_log_fts MATCH ? AND (run_log.ok IS NULL OR run_log.ok = 1)
         AND run_log.project_id IN (${placeholders(projectIds.length)})
       ORDER BY bm25(run_log_fts, 4.0, 1.0, 1.0) LIMIT ?`
    )
    .all(match, ...projectIds, limit * 4) as unknown as (RunRow & { project_id: string })[]
  const latest = new Map<string, RunRow & { project_id: string }>()
  for (const row of rows) {
    const k = `${row.project_id}\n${row.text}`
    const same = latest.get(k)
    if (!same || row.id > same.id) latest.set(k, row)
  }
  return rows
    .filter((row) => latest.get(`${row.project_id}\n${row.text}`) === row)
    .slice(0, limit)
    .map((row) => ({ projectId: row.project_id, item: toRun(row) }))
}

/** What the user asked for in these projects that matches (their requests, not the answers). */
export function searchRequestsIn(db: DatabaseSync, projectIds: string[], text: string, limit = 6): FromProject<StoredMessage>[] {
  const match = ftsQuery(text)
  if (!match || !projectIds.length) return []
  const rows = db
    .prepare(
      `SELECT messages.* FROM messages_fts JOIN messages ON messages.id = messages_fts.rowid
       WHERE messages_fts MATCH ? AND messages.role = 'user'
         AND messages.project_id IN (${placeholders(projectIds.length)})
       ORDER BY bm25(messages_fts) LIMIT ?`
    )
    .all(match, ...projectIds, limit) as unknown as (MessageRow & { project_id: string })[]
  return rows.map((row) => ({ projectId: row.project_id, item: toMessage(row) }))
}

/**
 * Approved plans in these projects that match, best first. Plans are few, so they're scored here:
 * a word in the title counts three times one in the text.
 */
export function searchPlansIn(db: DatabaseSync, projectIds: string[], text: string, limit = 5): FromProject<SavedPlan>[] {
  const asked = new Set(stems(text))
  if (!asked.size || !projectIds.length) return []
  const rows = db
    .prepare(`SELECT * FROM plans WHERE project_id IN (${placeholders(projectIds.length)})`)
    .all(...projectIds) as unknown as (PlanRow & { project_id: string })[]
  const scored = rows
    .map((row) => {
      const title = new Set(stems(row.title))
      const body = new Set(stems(row.text))
      let score = 0
      let shared = 0
      for (const w of asked) {
        if (title.has(w)) score += 3
        if (body.has(w)) score += 1
        if (title.has(w) || body.has(w)) shared++
      }
      return { row, score, shared }
    })
    // Two of the words asked about (or the only one), so a plan isn't found by one common word.
    .filter((s) => s.shared >= Math.min(2, asked.size))
    .sort((a, b) => b.score - a.score || b.row.id - a.row.id)
  return scored.slice(0, limit).map((s) => ({ projectId: s.row.project_id, item: toPlan(s.row) }))
}

/** A plan of any project, by its number (plan numbers are shared by all projects). */
export function getPlanAnywhere(db: DatabaseSync, id: number): FromProject<SavedPlan> | null {
  const row = db.prepare('SELECT * FROM plans WHERE id = ?').get(id) as (PlanRow & { project_id: string }) | undefined
  return row ? { projectId: row.project_id, item: toPlan(row) } : null
}

/**
 * What a project is, in a line or two: the WHAT IT IS part of its brief, or else its "about"
 * facts. Empty when nothing is known.
 */
export function projectSummary(db: DatabaseSync, projectId: string, maxChars = 300): string {
  let summary = ''
  try {
    const raw = getMeta(db, `brief:${projectId}`)
    const brief = raw ? String((JSON.parse(raw) as { text?: unknown }).text ?? '') : ''
    const lines = brief.split(/\r?\n/)
    const start = lines.findIndex((l) => /^\s*WHAT IT IS\b/i.test(l))
    if (start >= 0) {
      const rest: string[] = []
      // The heading may carry the text on the same line ("WHAT IT IS: a ...").
      const inline = lines[start].replace(/^\s*WHAT IT IS\s*:?\s*/i, '').trim()
      if (inline) rest.push(inline)
      for (const line of lines.slice(start + 1)) {
        if (/^[A-Z][A-Z ,&'/-]+:?\s*$/.test(line.trim())) break
        if (line.trim()) rest.push(line.trim())
      }
      summary = rest.join(' ')
    }
  } catch {
    summary = ''
  }
  if (!summary) {
    const about = db
      .prepare(
        "SELECT text FROM facts WHERE scope = ? AND category = 'about' AND forgotten_at IS NULL ORDER BY key DESC, updated_at DESC LIMIT 2"
      )
      .all(projectId) as { text: string }[]
    summary = about.map((a) => a.text).join(' ')
  }
  const flat = summary.replace(/\s+/g, ' ').trim()
  return flat.length > maxChars ? `${flat.slice(0, maxChars - 1)}…` : flat
}
