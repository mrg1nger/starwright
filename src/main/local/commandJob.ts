// Tasks whose work is commands, not edits: inspecting a server, running a benchmark, installing
// something over SSH. The "16 commands without changing the project" stop is for debugging loops; on
// Lazarus (2026-12-23 to 12-26) it cut off two API model jobs and a local one that were doing just
// what they were asked, and counted them as failures.

/** The task asks for changes here, whatever else it mentions. */
const ASKS_FOR_CHANGES = /^\W*(fix|implement|build|add|create|write|refactor|rewrite|rename|change|update|docs)\b/i
const LOCAL_ONLY = /\blocal (work|edits?|changes?)( only)?\b|\blocal(ly)? only\b/i
const CHANGES_NOTHING = /\bread-?only (task|on|check|inspection)\b|\bchange nothing\b|\b(do not|don't) (change|modify|edit) (any |the )?(code|files|anything)\b/i
/** Another machine: SSH, "the live server", "the Ubuntu AI server", or an address that isn't this computer. */
const ANOTHER_MACHINE = /\bssh\b|\b(live|remote|real|production|ubuntu|debian|linux)\b[^.\n]{0,30}\b(server|machine|host|box)\b|\b(?!127\.|0\.0\.0\.0)\d{1,3}(\.\d{1,3}){3}\b/i

/** Whether a task can be finished without changing a project file, from what it opens with. */
export function isCommandJob(task: string): boolean {
  const opening = task.trim().slice(0, 500)
  if (ASKS_FOR_CHANGES.test(opening)) return false
  if (CHANGES_NOTHING.test(opening)) return true
  return !LOCAL_ONLY.test(opening) && ANOTHER_MACHINE.test(opening)
}

/** A command that works on another machine: it can't show up as a change to the project. */
export function runsElsewhere(command: string): boolean {
  return /(^|[\s;&|("'/\\])(ssh|scp|sftp|rsync|plink|pscp|ssh_run(\.py)?|Invoke-Command|Enter-PSSession)(\.exe)?(?=\s|$)/i.test(command)
}
