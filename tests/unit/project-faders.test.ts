import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AppSettings } from '@shared/types'
import { claudeAtZero, fadersOf, projectWorkOf, withProjectWork, workModeOf } from '../../shared/balance'
import { getProject, listProjects, projectWork, recordProjectOpened, removeProject, setProjectWork } from '../../src/main/projects/store'
import { ownWorkMark, workSettingsFor } from '../../src/main/projects/work'
import { updateSettings } from '../../src/main/settings/store'
import { claudeStandsDown } from '../../src/main/usage/usage'
import { helpersAllowed, runHelperJob } from '../../src/main/helpers/helperJob'
import { routeMessage } from '../../src/main/orchestrator/routing'

const folder = (name: string): string => join(mkdtempSync(join(tmpdir(), 'vibeapp-faders-')), name)

test("a project's own settings are the whole set, tidied, and never everyone off", () => {
  assert.equal(projectWorkOf(null), null)
  assert.equal(projectWorkOf({ mode: 'sideways', faders: {} }), null)
  assert.equal(projectWorkOf({ mode: 'manual', faders: { claude: 0, codex: 0, api: 0, local: 0 } }), null, 'nobody to lead')
  assert.deepEqual(projectWorkOf({ mode: 'manual', faders: { claude: 9, codex: -2, api: 2.4 } }), {
    mode: 'manual',
    faders: { claude: 4, codex: 0, api: 2, local: 3 }
  })

  const global = { workMode: 'manual', workFaders: { claude: 3, codex: 3, api: 3, local: 3 }, agentBalance: 'codex' } as const
  assert.equal(withProjectWork(global, null), global, 'no settings of its own: the global ones, untouched')
  const own = withProjectWork(global, { mode: 'manual', faders: { claude: 1, codex: 4, api: 0, local: 0 } })
  assert.deepEqual(fadersOf(own), { claude: 1, codex: 4, api: 0, local: 0 })
  const auto = withProjectWork(global, { mode: 'auto', faders: { claude: 3, codex: 3, api: 3, local: 3 } })
  assert.equal(workModeOf(auto), 'auto')
  assert.equal(auto.agentBalance, 'auto', "an old global slider position doesn't lean a project set to Auto")
})

test("setting a project's own faders, going back to the global ones, and keeping them through a remove", () => {
  const dir = folder('own-faders')
  const p = recordProjectOpened(dir)
  assert.equal(projectWork(p.id), null)
  assert.throws(() => setProjectWork(p.id, { mode: 'manual', faders: { claude: 0, codex: 0, api: 0, local: 0 } }), /can't all be off too/)
  assert.equal(getProject(p.id)?.work, undefined, 'nothing saved when refused')

  const saved = setProjectWork(p.id, { mode: 'manual', faders: { claude: 1, codex: 3, api: 4, local: 0 } })
  assert.deepEqual(saved, { mode: 'manual', faders: { claude: 1, codex: 3, api: 4, local: 0 }, shares: true })
  assert.deepEqual(listProjects().find((x) => x.id === p.id)?.work, saved, 'the list carries it, for the badge')

  removeProject(p.id, true)
  const back = recordProjectOpened(dir)
  assert.equal(back.id, p.id)
  assert.deepEqual(back.work, saved, 'removed with its data kept, then added again: its settings come back')

  assert.equal(setProjectWork(p.id, null), null)
  assert.equal(getProject(p.id)?.work, undefined)
  assert.equal(projectWork(p.id), null, 'back on the global equalizer')
  assert.throws(() => setProjectWork('no-such-project', null), /isn't in the list/)
})

test("Claude at Off in a project's own equalizer keeps its background jobs off Haiku too", async () => {
  updateSettings({ workMode: 'manual', workFaders: { claude: 3, codex: 3, api: 3, local: 3 }, lmStudioHelpers: false, apiHelpers: false })
  const own = recordProjectOpened(folder('claude-off-jobs'))
  const other = recordProjectOpened(folder('claude-on-jobs'))
  setProjectWork(own.id, { mode: 'manual', faders: { claude: 0, codex: 4, api: 2, local: 0 } })
  assert.equal(await helpersAllowed(own.id), false)
  assert.equal(await helpersAllowed(other.id), true, 'other projects still can')
  await assert.rejects(runHelperJob({ kind: 'scribe', projectId: own.id, prompt: 'p' }), /Claude's fader is at Off.*skipped/)

  // The other way round: Off for everyone, on in one project.
  updateSettings({ workFaders: { claude: 0, codex: 3, api: 3, local: 3 } })
  setProjectWork(other.id, { mode: 'manual', faders: { claude: 3, codex: 3, api: 0, local: 0 } })
  assert.equal(await helpersAllowed(), false)
  assert.equal(await helpersAllowed(other.id), true)
  await assert.rejects(runHelperJob({ kind: 'tidy', prompt: 'p' }), /Claude's fader is at Off/)
})

test("each project follows its own equalizer: Claude at Off in one project leaves the others alone", () => {
  updateSettings({ workMode: 'manual', workFaders: { claude: 3, codex: 3, api: 3, local: 3 } })
  const own = recordProjectOpened(folder('claude-off'))
  const other = recordProjectOpened(folder('follows-global'))
  setProjectWork(own.id, { mode: 'manual', faders: { claude: 0, codex: 4, api: 2, local: 0 } })

  assert.deepEqual(fadersOf(workSettingsFor(own.id)), { claude: 0, codex: 4, api: 2, local: 0 })
  assert.deepEqual(fadersOf(workSettingsFor(other.id)), { claude: 3, codex: 3, api: 3, local: 3 })
  assert.deepEqual(fadersOf(workSettingsFor()), { claude: 3, codex: 3, api: 3, local: 3 }, 'no project: the global ones')
  assert.ok(claudeAtZero(workSettingsFor(own.id)))
  assert.equal(claudeStandsDown(own.id), true, 'Codex (the highest helper) leads every request in that project')
  assert.equal(claudeStandsDown(other.id), false)
  assert.equal(claudeStandsDown(), false)
  assert.equal(ownWorkMark(own.id), ' (this project)')
  assert.equal(ownWorkMark(other.id), '')

  // The global settings move on; the project's own stay as they were.
  updateSettings({ workFaders: { claude: 4, codex: 1, api: 1, local: 1 } })
  assert.deepEqual(fadersOf(workSettingsFor(own.id)), { claude: 0, codex: 4, api: 2, local: 0 })
  assert.deepEqual(fadersOf(workSettingsFor(other.id)), { claude: 4, codex: 1, api: 1, local: 1 })
  updateSettings({ workMode: 'auto' })
})

test("routing uses the project's own faders and says so; other projects get the global ones", async () => {
  const base = { smartRouting: false, aiRouting: false, agentBalance: 'auto', claudeModel: null, workMode: 'manual', workFaders: { claude: 4, codex: 0, api: 0, local: 0 } } as unknown as AppSettings
  const ready = { apiReady: true, localReady: true, used: {} }
  const own = recordProjectOpened(folder('route-own'))
  const other = recordProjectOpened(folder('route-global'))
  setProjectWork(own.id, { mode: 'manual', faders: { claude: 1, codex: 0, api: 4, local: 0 } })

  const mine = await routeMessage('Build a settings page with a dark mode toggle', base, { ...ready, projectId: own.id })
  assert.match(mine.detail ?? '', /faders: Claude 1 · Codex 0 · API 4 · local 0 \(this project\)/)
  assert.match(mine.note ?? '', /the API model/, 'API model is this project\'s first choice')

  const theirs = await routeMessage('Build a settings page with a dark mode toggle', base, { ...ready, projectId: other.id })
  assert.match(theirs.detail ?? '', /faders: Claude 4 · Codex 0 · API 0 · local 0/)
  assert.doesNotMatch(theirs.detail ?? '', /this project/)
  assert.doesNotMatch(theirs.note ?? '', /run_subtask/, 'the global faders leave nobody to hand to')

  setProjectWork(own.id, { mode: 'auto', faders: { claude: 3, codex: 3, api: 3, local: 3 } })
  const auto = await routeMessage('Build a settings page with a dark mode toggle', base, { ...ready, projectId: own.id })
  assert.match(auto.detail ?? '', /equalizer: Auto \(this project\)/)
  assert.doesNotMatch(auto.detail ?? '', /faders:/)
})
