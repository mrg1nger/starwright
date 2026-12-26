// Settings Starwright gives every Claude it starts.

/**
 * Claude Code's own file memory ("auto memory": notes under ~/.claude/projects/<folder>/memory, ~3,900
 * tokens of instructions on every request) is off: Starwright keeps the project's memory itself, and two
 * sets of memory rules competed (measured 2026-11-30). The user's own Claude Code keeps its memory.
 */
export const STARWRIGHT_CLAUDE_SETTINGS = { autoMemoryEnabled: false } as const

/**
 * Claude Code tools that don't work or don't fit inside Starwright, so Claude isn't offered them
 * (each costs tokens on every request, ~2,500 together):
 * - its own scheduling: Starwright runs schedules itself (save_schedule);
 * - worktrees: work in another folder is missing from the preview, Undo, the review and hand-offs;
 * - background tasks (Monitor, TaskStop): switched off, work finishes inside the request;
 * - code-review findings, other sessions, phone notifications, claude.ai design sync;
 * - (Claude Code 2.1.332) checking background MCP tasks, and tools of the claude.ai apps (artifacts,
 *   designs, files or messages sent to the user's phone, notifications, feedback, onboarding, Chrome setup).
 * SendMessage stays: it continues a helper agent that already finished.
 */
export const NOT_IN_STARWRIGHT = [
  'CronCreate',
  'CronDelete',
  'CronList',
  'RemoteTrigger',
  'ScheduleWakeup',
  'EnterWorktree',
  'ExitWorktree',
  'Monitor',
  'TaskStop',
  'ReportFindings',
  'ListAgents',
  'PushNotification',
  'DesignSync',
  'McpTaskCheck',
  'Artifact',
  'ClaudeDesign',
  'OfferChromeSetup',
  'ReadNotifications',
  'SendFeedback',
  'SendUserFile',
  'SendUserMessage',
  'ShareOnboardingGuide',
  'ShowOnboardingRolePicker',
  'propose_skills',
  // Claude Code 2.1.358: saving "mods" for Claude's own app (~2,000 tokens).
  'SavePlugin'
]
