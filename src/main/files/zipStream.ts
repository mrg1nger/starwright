import { createReadStream } from 'fs'
import { createDeflateRaw, crc32 } from 'zlib'
import type { Writable } from 'stream'

// A .zip written as it's sent, for downloading a folder or a whole project over Remote access:
// nothing is held in memory or written to disk first. Each file is compressed (deflate) and followed
// by a data descriptor (its CRC and sizes, known only once it's written), then the central directory
// at the end. Plain zip, no ZIP64: Starwright keeps a download well inside its limits (see
// ZIP_MAX_BYTES), which every zip tool on phones and computers opens.

export interface ZipEntry {
  /** The name inside the zip, forward slashes. */
  name: string
  /** The file on disk. */
  full: string
  mtime: Date
}

/** Total size of the files in one zip (before compression): under plain zip's 4 GB with room to spare. */
export const ZIP_MAX_BYTES = 2 * 1024 ** 3
/** Files in one zip (plain zip allows 65,535). */
export const ZIP_MAX_FILES = 20_000

const UTF8_AND_DESCRIPTOR = 0x0808

/** MS-DOS date and time, as a zip stores them (local time, 2-second steps, from 1980). */
function dosTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, d.getFullYear())
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  }
}

/** Writes one chunk, waiting when the connection is behind; rejects if it closed. */
function put(out: Writable, chunk: Buffer): Promise<void> {
  if (out.destroyed) return Promise.reject(new Error('The download was closed.'))
  if (out.write(chunk)) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const done = (): void => {
      out.off('drain', done)
      out.off('close', closed)
      resolve()
    }
    const closed = (): void => {
      out.off('drain', done)
      reject(new Error('The download was closed.'))
    }
    out.once('drain', done)
    out.once('close', closed)
  })
}

/**
 * Writes the zip of these files to `out` (not ended: the caller ends it). A file that can't be read
 * part-way (deleted meanwhile) ends the download with an error, since half a file can't be undone.
 */
export async function writeZip(entries: ZipEntry[], out: Writable): Promise<void> {
  if (entries.length > ZIP_MAX_FILES) throw new Error(`More than ${ZIP_MAX_FILES.toLocaleString()} files.`)
  const central: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const { time, date } = dosTime(entry.mtime)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // version needed: 2.0 (deflate)
    local.writeUInt16LE(UTF8_AND_DESCRIPTOR, 6)
    local.writeUInt16LE(8, 8) // deflate
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    // CRC and sizes are 0 here: they follow the data, in the descriptor.
    local.writeUInt16LE(name.length, 26)
    await put(out, local)
    await put(out, name)
    const start = offset
    offset += local.length + name.length

    let crc = 0
    let size = 0
    let compressed = 0
    const deflate = createDeflateRaw({ level: 6 })
    const source = createReadStream(entry.full)
    source.on('data', (chunk: Buffer | string) => {
      const data = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      crc = crc32(data, crc)
      size += data.length
    })
    source.on('error', (err) => deflate.destroy(err))
    source.pipe(deflate)
    for await (const chunk of deflate as AsyncIterable<Buffer>) {
      compressed += chunk.length
      await put(out, chunk)
    }
    offset += compressed
    if (size >= 0xffffffff || offset >= 0xffffffff) throw new Error('The download is too big for a zip file.')

    const descriptor = Buffer.alloc(16)
    descriptor.writeUInt32LE(0x08074b50, 0)
    descriptor.writeUInt32LE(crc >>> 0, 4)
    descriptor.writeUInt32LE(compressed, 8)
    descriptor.writeUInt32LE(size, 12)
    await put(out, descriptor)
    offset += descriptor.length

    const header = Buffer.alloc(46)
    header.writeUInt32LE(0x02014b50, 0)
    header.writeUInt16LE(20, 4) // made by: 2.0
    header.writeUInt16LE(20, 6)
    header.writeUInt16LE(UTF8_AND_DESCRIPTOR, 8)
    header.writeUInt16LE(8, 10)
    header.writeUInt16LE(time, 12)
    header.writeUInt16LE(date, 14)
    header.writeUInt32LE(crc >>> 0, 16)
    header.writeUInt32LE(compressed, 20)
    header.writeUInt32LE(size, 24)
    header.writeUInt16LE(name.length, 28)
    header.writeUInt32LE(start, 42)
    central.push(header, name)
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  await put(out, directory)
  await put(out, end)
}
