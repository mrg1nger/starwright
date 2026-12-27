// Which hand-offs are commands rather than edits, on the wording of real ones from Lazarus.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isCommandJob, runsElsewhere } from '../../src/main/local/commandJob'

test('inspecting, testing or setting up another machine, and read-only checks, need no project change', () => {
  for (const task of [
    'Inspect the Windows side of the dual-boot AI server over SSH and report. READ-ONLY on the remote machine: change nothing there.',
    'Run the real boot-switch round trip on the dual-boot AI server: Windows -> Ubuntu. The page is at http://192.168.0.236:8090.',
    'Install the Windows boot switch on the real Windows machine over SSH, test it in dry-run.',
    'On the live Ubuntu AI server (192.168.0.237), test that install_service.sh refuses a broken binary.',
    'mgsim (D:\\BetterBattery): run the remaining paper preset scenarios and report results. Do NOT change any code in mgsim/.'
  ])
    assert.equal(isCommandJob(task), true, task)
})

test('a fix, a feature or local debugging is held to the limit', () => {
  for (const task of [
    'Fix two review findings in the Windows boot switch. Local work only: do not contact or restart the remote machine.',
    "Two changes to the boot switch in D:\\aiboss-setup. Local work only: don't touch either remote machine.",
    'Build and install a small web service on the Ubuntu AI server (192.168.0.237).',
    'Find out why the dev server on 127.0.0.1:3000 fails its tests and fix it.',
    "Make the potion cost 30. Don't change the other prices."
  ])
    assert.equal(isCommandJob(task), false, task)
})

test('commands that work on another machine', () => {
  for (const c of ['ssh chris@box uptime', 'python ssh_run.py "ls /etc"', 'cd x && scp a.txt box:/tmp', 'AIBOSS_HOST=1 python D:/x/ssh_run.py --sudo "id"']) assert.equal(runsElsewhere(c), true, c)
  for (const c of ['npm test', 'node _probe.mjs', 'cat docs/ssh-notes.md', 'python -m pytest']) assert.equal(runsElsewhere(c), false, c)
})
