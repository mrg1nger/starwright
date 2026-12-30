import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { currentPlan, noPlanReason } from '../../src/main/orchestrator/planText'

test('the plan shown is what the plan file says now, not what was sent with the call', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vibeapp-plantext-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'quiet-fox.md')
  writeFileSync(file, '# New plan\n\n## Steps\n1. (Claude) Do it\n')
  assert.match(currentPlan(file, ''), /^# New plan/, 'written in the same step: sent blank')
  assert.match(currentPlan(file, '# Old plan'), /^# New plan/, 'rewritten in the same step: sent the old text')
})

test('without a plan file the sent text is used, and nothing at all stays blank', () => {
  const gone = join(tmpdir(), 'vibeapp-no-such-plan.md')
  assert.equal(currentPlan(gone, ' # Sent \n'), '# Sent')
  assert.equal(currentPlan(undefined, '# Sent'), '# Sent')
  assert.equal(currentPlan(gone, undefined), '')
  assert.match(noPlanReason(gone), /vibeapp-no-such-plan\.md[\s\S]*Write tool/)
})
