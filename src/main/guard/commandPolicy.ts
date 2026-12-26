import { staysInProject } from '../orchestrator/commandScope'
import { githubDanger } from '../orchestrator/githubGuard'
import { starwrightDataDanger } from './starwrightData'

// What Starwright's own agent (the local model and the API model) may run. Every command it asks
// for goes through commandDanger first; a refused one comes back to the model as refused.

export interface CommandPolicy {
  /** The project folder (the run's working folder). */
  projectPath: string
  /** Go Nutz: commands that reach outside the project are allowed (GitHub account changes still aren't). */
  goNutz?: boolean
  /** Starwright's own data folder(s): never touched, Go Nutz or not (the usual names are refused anyway). */
  dataPaths?: string[]
}

/** Commands that destroy work or history, refused outside Go Nutz. */
const DESTRUCTIVE: { pattern: RegExp; what: string }[] = [
  { pattern: /\brm\s+(-[a-z]*\s+)*-[a-z]*r/i, what: 'deleting folders with rm -r' },
  { pattern: /\b(Remove-Item|ri|rm|del|erase)\b[^\n;|&]*-Recurse\b/i, what: 'deleting folders with Remove-Item -Recurse' },
  { pattern: /\b(rd|rmdir|del|erase)\b[^\n;|&]*\/s\b/i, what: 'deleting folders with rmdir /s' },
  { pattern: /\bdrop\s+(table|database)\b/i, what: 'deleting a database table' },
  { pattern: /\bgit(?:\.exe)?\s+(reset\s+--hard|clean\s+-\w*f|checkout\s+--\s+\.|restore\s+(--staged\s+)?\.)/i, what: 'throwing away changes with git' },
  { pattern: /\bgit(?:\.exe)?\s+push\b[^\n]*(\s-f\b|--force)/i, what: 'force-pushing with git' },
  { pattern: /\bgit(?:\.exe)?\s+push\b/i, what: 'pushing to GitHub (Starwright does that through its own buttons)' },
  { pattern: /\bformat(-volume)?\b.*\b[a-z]:|\b(diskpart|mkfs(\.\w+)?)\b/i, what: 'formatting a disk' },
  { pattern: /\b(shutdown|Restart-Computer|Stop-Computer)\b/i, what: 'shutting the computer down' },
  { pattern: /\b(curl|wget|Invoke-WebRequest|iwr|Invoke-RestMethod|irm)\b[^\n]*\|\s*(sh|bash|iex|Invoke-Expression|powershell|pwsh)\b/i, what: 'running a script straight from the internet' },
  { pattern: /\b(reg(\.exe)?\s+(add|delete)|Set-ItemProperty\s+-Path\s+['"]?HK)/i, what: 'changing the Windows registry' }
]

/** The reason a command gets when it only fails the folder check: the user may still allow it. */
export const OUTSIDE_PROJECT = 'working outside the project folder'

/** Why a command isn't allowed in this run, or null. OUTSIDE_PROJECT is the one the user can allow. */
export function commandDanger(command: string, policy: CommandPolicy): string | null {
  const github = githubDanger(command)
  if (github) return github
  // Starwright's secrets, deploy recipes and memory: never, Go Nutz or not, and not the user's to allow from a prompt.
  const data = starwrightDataDanger(command, policy.dataPaths)
  if (data) return data
  if (policy.goNutz) return null
  for (const rule of DESTRUCTIVE) if (rule.pattern.test(command)) return rule.what
  if (!staysInProject(command, policy.projectPath)) return OUTSIDE_PROJECT
  return null
}
