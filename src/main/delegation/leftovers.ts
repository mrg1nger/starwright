// Scratch and backup files a hand-off left behind. In one project on Lazarus (2026-12-02) the local
// model left _debug.mjs, tests/_debug.test.js and src/game/physics.js.bak, after being told not to;
// they showed in the list of changed files, but nothing pointed them out, and Claude caught each by
// eye. Only new files are judged, and only flagged: whether one was wanted is Claude's call.

/** Backup and editor files: physics.js.bak, main.js.orig, notes.txt~, .main.js.swp. */
const BACKUP = /(\.(bak|backup|orig|rej|swp|swo|tmp)|~)$/i
/** Scratch scripts and dumps: _debug.mjs, debug_test.py, scratch.js, tmp-check.ts, _try.js, test-output.txt. */
const SCRATCH = /^_?(debug|scratch|tmp|temp|try|test[-_]?output)([-_.]|$)|^_(test|check)[-_.]/i
/** Copies made to keep the old version: main.copy.js, state (copy).js, physics.old.js, render_old.js. */
const COPY = /([-_. ](old|copy)|\(copy( \d+)?\))\.[a-z0-9]+$/i

/** Whether a new file's name says it's scratch or a backup rather than part of the work. */
export function looksLeftOver(path: string): boolean {
  const name = path.replace(/\\/g, '/').split('/').pop() ?? ''
  return BACKUP.test(name) || SCRATCH.test(name) || COPY.test(name)
}

/** The line added to a hand-off's result, or undefined when nothing new looks left over. */
export function leftoverNote(added: string[]): string | undefined {
  const found = added.filter(looksLeftOver)
  if (!found.length) return undefined
  const shown = found.slice(0, 8).join(', ') + (found.length > 8 ? ` and ${found.length - 8} more` : '')
  return `[Left behind? New file${found.length === 1 ? '' : 's'} that look${found.length === 1 ? 's' : ''} like scratch or a backup: ${shown}. Delete ${found.length === 1 ? 'it' : 'them'} unless the task wanted ${found.length === 1 ? 'it' : 'them'}.]`
}
