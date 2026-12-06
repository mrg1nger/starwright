import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { PassThrough } from 'stream'
import { inflateRawSync } from 'zlib'
import { writeZip } from '../../src/main/files/zipStream'
import { zipOfFolder } from '../../src/main/files/projectFiles'

// Downloading a folder, or the whole project, over Remote access: one .zip, written as it's sent.

/** Reads a zip back by its central directory (as zip tools do), checking each file's CRC. */
function unzip(zip: Buffer): Record<string, string> {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  assert.ok(end >= 0, 'has an end record')
  const count = zip.readUInt16LE(end + 10)
  let at = zip.readUInt32LE(end + 16)
  const files: Record<string, string> = {}
  for (let i = 0; i < count; i++) {
    assert.equal(zip.readUInt32LE(at), 0x02014b50)
    const crc = zip.readUInt32LE(at + 16)
    const compressed = zip.readUInt32LE(at + 20)
    const size = zip.readUInt32LE(at + 24)
    const nameLength = zip.readUInt16LE(at + 28)
    const local = zip.readUInt32LE(at + 42)
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8')
    assert.equal(zip.readUInt32LE(local), 0x04034b50)
    const dataAt = local + 30 + zip.readUInt16LE(local + 26)
    const data = inflateRawSync(zip.subarray(dataAt, dataAt + compressed))
    assert.equal(data.length, size, `${name}: size`)
    assert.equal(require('zlib').crc32(data) >>> 0, crc, `${name}: CRC`)
    files[name] = data.toString('utf8')
    at += 46 + nameLength
  }
  return files
}

async function zipToBuffer(entries: Parameters<typeof writeZip>[0]): Promise<Buffer> {
  const out = new PassThrough()
  const chunks: Buffer[] = []
  out.on('data', (c: Buffer) => chunks.push(c))
  await writeZip(entries, out)
  out.end()
  return Buffer.concat(chunks)
}

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'zip-download-'))
  const git = (...args: string[]): void => void execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  git('init', '-q')
  writeFileSync(join(dir, '.gitignore'), 'node_modules\n')
  mkdirSync(join(dir, 'src', 'game'), { recursive: true })
  mkdirSync(join(dir, 'node_modules', 'dep'), { recursive: true })
  writeFileSync(join(dir, 'README.md'), '# Orbit\n')
  writeFileSync(join(dir, 'src', 'main.js'), 'start()\n')
  writeFileSync(join(dir, 'src', 'game', 'physics.js'), 'export const g = 9.8\n'.repeat(500))
  writeFileSync(join(dir, 'src', '.env'), 'KEY=secret\n')
  writeFileSync(join(dir, 'node_modules', 'dep', 'index.js'), 'dependency\n')
  return dir
}

test('the zip reads back exactly: names (with spaces and accents), contents and CRCs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zip-write-'))
  try {
    writeFileSync(join(dir, 'a.txt'), 'hello\n')
    writeFileSync(join(dir, 'big.txt'), 'line of text\n'.repeat(100_000))
    writeFileSync(join(dir, 'empty.txt'), '')
    const zip = await zipToBuffer([
      { name: 'a.txt', full: join(dir, 'a.txt'), mtime: new Date(2026, 11, 5, 14, 30, 10) },
      { name: 'sub dir/café notes.txt', full: join(dir, 'big.txt'), mtime: new Date() },
      { name: 'empty.txt', full: join(dir, 'empty.txt'), mtime: new Date() }
    ])
    const files = unzip(zip)
    assert.deepEqual(Object.keys(files), ['a.txt', 'sub dir/café notes.txt', 'empty.txt'])
    assert.equal(files['a.txt'], 'hello\n')
    assert.equal(files['sub dir/café notes.txt'], 'line of text\n'.repeat(100_000))
    assert.equal(files['empty.txt'], '')
    assert.ok(zip.length < 100_000, `compressed (${zip.length} bytes for 1.2 MB)`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a folder's zip has what the Files pane lists there: no secrets, no ignored folders, names from inside it", async () => {
  const dir = project()
  try {
    const limits = { files: 100, bytes: 10 * 1024 ** 2 }
    const all = await zipOfFolder(dir, '', limits)
    assert.deepEqual(all.entries.map((e) => e.name).sort(), ['.gitignore', 'README.md', 'src/game/physics.js', 'src/main.js'])
    assert.equal(all.secrets, 1, '.env left out')
    assert.match(all.zipName, /^zip-download-.+\.zip$/)
    const src = await zipOfFolder(dir, 'src/', limits)
    assert.deepEqual(src.entries.map((e) => e.name).sort(), ['game/physics.js', 'main.js'])
    assert.equal(src.zipName, 'src.zip')
    const files = unzip(await zipToBuffer(src.entries))
    assert.equal(files['main.js'], 'start()\n')

    await assert.rejects(zipOfFolder(dir, 'nope', limits), /isn't there/)
    await assert.rejects(zipOfFolder(dir, '../', limits), /Not a file in this project/)
    await assert.rejects(zipOfFolder(dir, '.git', limits), /Not a file in this project/)
    await assert.rejects(zipOfFolder(dir, 'src', { files: 1, bytes: limits.bytes }), /more than 1 in one download/)
    await assert.rejects(zipOfFolder(dir, '', { files: 100, bytes: 1000 }), /MB in one download/)
    writeFileSync(join(dir, 'id_rsa'), 'key\n')
    mkdirSync(join(dir, 'keys'))
    writeFileSync(join(dir, 'keys', 'server.pem'), 'key\n')
    await assert.rejects(zipOfFolder(dir, 'keys', limits), /passwords or keys/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("Windows' own unzip opens it", { skip: process.platform !== 'win32' }, async () => {
  const dir = project()
  const out = mkdtempSync(join(tmpdir(), 'zip-open-'))
  try {
    const { entries } = await zipOfFolder(dir, '', { files: 100, bytes: 10 * 1024 ** 2 })
    writeFileSync(join(out, 'p.zip'), await zipToBuffer(entries))
    execFileSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${join(out, 'p.zip')}' -DestinationPath '${join(out, 'x')}'`], { stdio: 'pipe' })
    const physics = require('fs').readFileSync(join(out, 'x', 'src', 'game', 'physics.js'), 'utf8')
    assert.equal(physics, 'export const g = 9.8\n'.repeat(500))
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(out, { recursive: true, force: true })
  }
})
