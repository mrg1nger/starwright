import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
// @ts-expect-error a plain script, no types
import { pruneCodexTrust } from '../../scripts/test-cleanup.mjs'

test("pruning Codex's trusted projects drops only gone folders in the temp folder", () => {
  const temp = mkdtempSync(join(tmpdir(), 'vibeapp-unit-prune-'))
  const kept = join(temp, 'vibeapp-test-project-still-here')
  mkdirSync(kept)
  const gone = join(temp, 'vibeapp-test-project-gone')
  const config = join(temp, 'config.toml')
  const lines = [
    'model = "gpt-5"',
    '',
    `[projects.'${gone}']`,
    'trust_level = "trusted"',
    '',
    `[projects.'${kept}']`,
    'trust_level = "trusted"',
    '',
    `[projects.'C:\\Users\\someone\\Documents\\real-project']`,
    'trust_level = "trusted"',
    '',
    `[projects."${gone.replace(/\\/g, '\\\\')}-2"]`,
    'trust_level = "trusted"',
    '',
    '[features]',
    'x = true',
    ''
  ]
  writeFileSync(config, lines.join('\r\n'))
  try {
    assert.equal(pruneCodexTrust(config, temp), 2)
    const after = readFileSync(config, 'utf8')
    assert.ok(!after.includes('project-gone'), after)
    assert.ok(after.includes('still-here'))
    assert.ok(after.includes('real-project'))
    assert.ok(after.includes('[features]\r\nx = true'))
    assert.ok(after.startsWith('model = "gpt-5"\r\n\r\n[projects.'), after)
    assert.equal(pruneCodexTrust(config, temp), 0)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})
