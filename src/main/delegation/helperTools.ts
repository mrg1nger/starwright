import { activeExtensions, helperExtensions, isBrowserServer, type ActiveExtension } from '../extensions/store'

/** Which extensions each helper has, as the hand-off tool's description is built (fresh each session). */
export interface HelperTools {
  codex: ActiveExtension[]
  api: ActiveExtension[]
  local: ActiveExtension[]
}

export function currentHelperTools(): HelperTools {
  return { codex: activeExtensions(), api: helperExtensions('api'), local: helperExtensions('local') }
}

const names = (list: ActiveExtension[]): string => (list.length ? list.map((e) => e.name).join(', ') : 'none')

/**
 * Said in Claude's hand-off tool: which helper has which of the user's extensions, and who has a
 * browser. Built from the Extensions screen's switches, so it's true whatever is installed (0.29.3
 * said "only Codex has the browser" outright, wrong once Playwright is switched off).
 */
export function helperToolsNote(tools: HelperTools): string {
  const browser = tools.codex.some((e) => isBrowserServer(e.args))
  const list = `Besides files and commands, Codex has the user's extensions (${names(tools.codex)}), the API model has ${names(tools.api)} and the local model has ${names(tools.local)}.`
  return browser
    ? `${list} Only Codex has the browser: the local model and the API model are told to leave browser checks to you, so when the result says one of them did the task, do the browser check yourself.`
    : `${list} None of them has a browser, so do browser checks yourself after the hand-off.`
}

/** The part of a helper's task that describes the extensions it was given. */
export function helperExtensionNote(list: ActiveExtension[]): string | undefined {
  if (!list.length) return undefined
  const lines = list.map((e) => `- ${e.name} (tools named ${e.server}…)${e.instructions ? `: ${e.instructions}` : ''}`)
  return `Extra tools the user gave you (use them when they fit the task):\n${lines.join('\n')}`
}
