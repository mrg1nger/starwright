import type { VibeEvent } from '@shared/types'
import { loadTranscript } from '../projects/transcript'
import { memoryDb } from './paths'
import { RunCollector, requestLabel } from './runLog'
import { addRun, getMeta, setMeta, transaction } from './store'

// Keeps the run log (store.ts run_log) up to date from the chat as it happens, and moves each
// project's older chat log into it once. Never throws: it's only for looking things up later.

interface Live {
  collector: RunCollector
  request: string
}

const live = new Map<string, Live>()

function liveFor(projectId: string): Live {
  let entry = live.get(projectId)
  if (!entry) {
    const created: Live = { request: '', collector: new RunCollector(() => created.request) }
    live.set(projectId, created)
    entry = created
  }
  return entry
}

/**
 * Moves what was run in the project's older chat log into the run log, once per project.
 * Returns true when it did so just now (the log already holds the latest event, then).
 */
export function ensureRunsImported(projectId: string): boolean {
  try {
    const db = memoryDb()
    const key = `runs_imported:${projectId}`
    if (getMeta(db, key)) return false
    const entries = loadTranscript(projectId)
    let request = ''
    const collector = new RunCollector(() => request)
    transaction(db, () => {
      for (const entry of entries) {
        if (entry.direction === 'user') {
          if (entry.text) request = requestLabel(request, entry.text)
          continue
        }
        if (!entry.event) continue
        for (const run of collector.take(entry.event)) addRun(db, projectId, { ...run, createdAt: '' })
      }
      setMeta(db, key, new Date().toISOString())
    })
    return true
  } catch (err) {
    console.warn('Moving older commands into the searchable history failed:', (err as Error).message)
    return false
  }
}

/** A new request in the project: what's run from now on is filed under it. */
export function noteRunRequest(projectId: string, text: string): void {
  ensureRunsImported(projectId)
  const entry = liveFor(projectId)
  entry.request = requestLabel(entry.request, text)
}

/** One chat event as it's shown: anything it finishes running goes in the run log. */
export function recordRunEvent(projectId: string, event: VibeEvent): void {
  try {
    // Moved over just now: that included this event.
    if (ensureRunsImported(projectId)) return
    const runs = liveFor(projectId).collector.take(event)
    if (!runs.length) return
    const db = memoryDb()
    for (const run of runs) addRun(db, projectId, run)
  } catch (err) {
    console.warn('Recording a command for the history failed:', (err as Error).message)
  }
}
