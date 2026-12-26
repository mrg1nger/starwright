import { test } from 'node:test'
import assert from 'node:assert/strict'
import { aboutOtherAgent } from '../../src/main/delegation/agentNotes'

// Remembered notes about one agent aren't put on another agent's hand-off (on Lazarus, Codex's
// "check git diff when it times out" and mojibake notes came with the local model's hand-offs).

test('a note naming only another agent is left off; general notes and ones about this agent stay', () => {
  const codexTimeout = 'When Codex tool times out mid-task, check git diff and run the test file it created.'
  const mojibake = "Codex's first pass produces mojibake bugs (·→Â·) semi-regularly; always grep changed files."
  assert.equal(aboutOtherAgent(codexTimeout, 'Local model'), true)
  assert.equal(aboutOtherAgent(mojibake, 'Local model'), true)
  assert.equal(aboutOtherAgent(mojibake, 'API model'), true)
  assert.equal(aboutOtherAgent(mojibake, 'Codex'), false, "Codex's own note stays on Codex's hand-offs")
  assert.equal(aboutOtherAgent('The local model leaves .bak files; check for them.', 'API model'), true)
  assert.equal(aboutOtherAgent('LM Studio needs the model loaded first.', 'Codex'), true)
  assert.equal(aboutOtherAgent('The local model leaves .bak files; check for them.', 'Local model'), false)
  assert.equal(aboutOtherAgent('API model and Codex both forget the CRLF line endings here.', 'API model'), false, 'mentions this agent too')
  assert.equal(aboutOtherAgent('Run npm test from the project root; the tests use vitest.', 'Local model'), false, 'not about any agent')
  assert.equal(aboutOtherAgent('Use the codexTool helper in src/main for hand-offs.', 'API model'), false, 'a word containing "codex" is not Codex')
})
