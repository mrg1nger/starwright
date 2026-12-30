import { extname } from 'path'
import { inflateRawSync } from 'zlib'

// The text of a document the user attached, so any agent can use it (the local model reads only
// text). Word, Excel and PowerPoint files are zips of XML, read here; PDFs go through pdf.js.

export interface DocumentText {
  text: string
  /** "PDF, 12 pages", "Excel, 3 sheets"... */
  kind: string
  /** A PDF whose pages are pictures: there's no text in it to read. */
  scanned?: boolean
}

/** Most text kept from one document. */
export const MAX_TEXT_CHARS = 2_000_000
/** Most one part of a zipped document may unpack to (a small file can be made to unpack to gigabytes). */
const MAX_PART_BYTES = 80 * 1024 * 1024
const MAX_PDF_PAGES = 1000
const PDF_TIME_MS = 90_000

/** Reads a document, or throws with a reason the user can act on. */
export async function extractDocument(name: string, data: Buffer): Promise<DocumentText> {
  const ext = extname(name).toLowerCase()
  if (!data.length) throw new Error(`${name} is empty.`)
  let out: DocumentText
  if (data.subarray(0, 1024).includes('%PDF-')) out = await pdfText(name, data)
  else if (data.length > 8 && data.readUInt32BE(0) === 0xd0cf11e0) {
    throw new Error(`${name} is in an old Office format or has a password. Save it as .docx, .xlsx or .pptx without a password, or as a PDF, and attach that.`)
  } else if (data[0] === 0x50 && data[1] === 0x4b) out = officeText(name, ext, data)
  else out = plainText(name, data)
  out.text = out.text.replace(/\r\n?/g, '\n').replace(/\0/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim()
  if (out.text.length > MAX_TEXT_CHARS) out.text = `${out.text.slice(0, MAX_TEXT_CHARS)}\n(The rest was left out: the document is very long.)`
  if (!out.text && !out.scanned) throw new Error(`There is no text in ${name}.`)
  return out
}

function plainText(name: string, data: Buffer): DocumentText {
  let text: string
  if (data[0] === 0xff && data[1] === 0xfe) text = new TextDecoder('utf-16le').decode(data)
  else if (data[0] === 0xfe && data[1] === 0xff) text = new TextDecoder('utf-16be').decode(data)
  else {
    if (data.subarray(0, 8000).includes(0) || /^\{\\rtf/.test(data.subarray(0, 8).toString('latin1'))) {
      throw new Error(`Starwright can't read ${name}. It takes PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx) and text files such as .txt, .md and .csv.`)
    }
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(data)
    } catch {
      text = new TextDecoder('windows-1252').decode(data)
    }
  }
  return { text, kind: 'text' }
}

// ---- PDF ------------------------------------------------------------------

async function pdfText(name: string, data: Buffer): Promise<DocumentText> {
  // Only loaded when a PDF is attached.
  const { getDocumentProxy } = await import('unpdf')
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>
  try {
    // A copy: pdf.js takes over the memory it's given.
    pdf = await getDocumentProxy(new Uint8Array(data), { isEvalSupported: false, verbosity: 0 } as Parameters<typeof getDocumentProxy>[1])
  } catch (err) {
    if (/password/i.test(`${(err as Error).name} ${(err as Error).message}`)) throw new Error(`${name} has a password. Save a copy without one and attach that.`)
    throw new Error(`${name} couldn't be read: the PDF looks damaged.`)
  }
  const pages: string[] = []
  const started = Date.now()
  let letters = 0
  try {
    for (let n = 1; n <= Math.min(pdf.numPages, MAX_PDF_PAGES); n++) {
      if (Date.now() - started > PDF_TIME_MS) break
      const page = await pdf.getPage(n)
      const content = await page.getTextContent()
      let text = ''
      for (const item of content.items) if ('str' in item) text += item.str + (item.hasEOL ? '\n' : '')
      page.cleanup()
      letters += text.replace(/\s/g, '').length
      pages.push(`--- Page ${n} ---\n${text.trim()}`)
      // It runs in the app's own process: let the app breathe between pages.
      await new Promise((r) => setImmediate(r))
    }
    const read = pages.length
    const kind = `PDF, ${pdf.numPages} page${pdf.numPages === 1 ? '' : 's'}`
    // A stamp or a page number on each picture isn't the document's text.
    if (letters < read * 15) return { text: '', kind, scanned: true }
    return { text: pages.join('\n\n') + (read < pdf.numPages ? `\n\n(Only the first ${read} of ${pdf.numPages} pages were read.)` : ''), kind }
  } finally {
    await pdf.loadingTask.destroy().catch(() => undefined)
  }
}

// ---- Word, Excel, PowerPoint ----------------------------------------------

/** The parts of a zip file, unpacked one at a time when asked for. */
export function openZip(data: Buffer): { names: string[]; read: (name: string) => string | undefined } {
  // The end record is in the last 64 KB, after the list of what's inside.
  let end = data.length - 22
  while (end >= 0 && end > data.length - 65_558 && data.readUInt32LE(end) !== 0x06054b50) end--
  if (end < 0 || data.readUInt32LE(end) !== 0x06054b50) throw new Error('not a zip file')
  const parts = new Map<string, { method: number; size: number; at: number }>()
  let at = data.readUInt32LE(end + 16)
  for (let left = data.readUInt16LE(end + 10); left > 0; left--) {
    if (data.readUInt32LE(at) !== 0x02014b50) throw new Error('damaged zip file')
    const nameLength = data.readUInt16LE(at + 28)
    parts.set(data.toString('utf8', at + 46, at + 46 + nameLength), { method: data.readUInt16LE(at + 10), size: data.readUInt32LE(at + 20), at: data.readUInt32LE(at + 42) })
    at += 46 + nameLength + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32)
  }
  return {
    names: [...parts.keys()],
    read: (name) => {
      const part = parts.get(name)
      if (!part) return undefined
      const from = part.at + 30 + data.readUInt16LE(part.at + 26) + data.readUInt16LE(part.at + 28)
      const packed = data.subarray(from, from + part.size)
      if (part.method === 0) return packed.toString('utf8')
      if (part.method !== 8) throw new Error('packed in a way this app does not know')
      return inflateRawSync(packed, { maxOutputLength: MAX_PART_BYTES }).toString('utf8')
    }
  }
}

function officeText(name: string, ext: string, data: Buffer): DocumentText {
  try {
    const zip = openZip(data)
    if (zip.names.includes('word/document.xml')) return { text: wordText(zip.read('word/document.xml')!), kind: 'Word' }
    if (zip.names.includes('xl/workbook.xml')) return excelText(zip)
    if (zip.names.includes('ppt/presentation.xml')) return slidesText(zip)
  } catch (err) {
    throw new Error(`${name} couldn't be read: the file looks damaged (${(err as Error).message}).`)
  }
  throw new Error(
    ext === '.zip'
      ? `${name} is a zip file. Unpack it and attach the documents inside.`
      : `Starwright can't read ${name}. It takes PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx) and text files such as .txt, .md and .csv.`
  )
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const unescapeXml = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) => {
    if (e[0] !== '#') return ENTITIES[e] ?? all
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
  })
const attr = (tag: string, name: string): string | undefined => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1]

/** Paragraphs a line each, headings with #, list items with -, table rows as "a | b". */
function wordText(xml: string): string {
  let out = ''
  let line = ''
  let prefix = ''
  let cells: string[] | null = null
  let depth = 0
  for (const m of xml.matchAll(/<(\/?)w:(p|t|tab|br|cr|pStyle|numPr|tbl|tr|tc)(?=[\s/>])([^>]*)>([^<]*)/g)) {
    const [, close, tag, attrs, text] = m
    const selfClosed = attrs.endsWith('/')
    if (tag === 't' && !close && !selfClosed) line += unescapeXml(text)
    else if (tag === 'tab' && !close) line += '\t'
    else if ((tag === 'br' || tag === 'cr') && !close) line += '\n'
    else if (tag === 'pStyle') {
      const level = /^heading\s?(\d)/i.exec(attr(attrs, 'w:val') ?? '')?.[1] ?? (/^title$/i.test(attr(attrs, 'w:val') ?? '') ? '1' : undefined)
      if (level) prefix = `${'#'.repeat(Math.min(6, Number(level)))} `
      else if (/^list(bullet|number|paragraph)/i.test(attr(attrs, 'w:val') ?? '')) prefix = '- '
    } else if (tag === 'numPr' && !close) prefix ||= '- '
    else if (tag === 'p' && (close || selfClosed)) {
      const done = line.trim() ? prefix + line : ''
      if (cells) cells[cells.length - 1] = [cells[cells.length - 1], line.trim()].filter(Boolean).join(' ')
      else out += `${done}\n${prefix.startsWith('#') ? '\n' : ''}`
      line = ''
      prefix = ''
    } else if (tag === 'tbl') depth += close ? -1 : 1
    else if (tag === 'tr' && depth === 1) {
      if (!close) cells = ['']
      else {
        out += `${(cells ?? []).slice(1).join(' | ')}\n`
        cells = null
      }
    } else if (tag === 'tc' && depth === 1 && !close) cells?.push('')
  }
  return out
}

/** Which file each relationship id of a part points at. */
function relations(zip: ReturnType<typeof openZip>, part: string): Map<string, { target: string; type: string }> {
  const slash = part.lastIndexOf('/')
  const xml = zip.read(`${part.slice(0, slash)}/_rels/${part.slice(slash + 1)}.rels`) ?? ''
  const out = new Map<string, { target: string; type: string }>()
  for (const [tag] of xml.matchAll(/<Relationship\s[^>]*>/g)) {
    const target = attr(tag, 'Target') ?? ''
    const path = target.startsWith('/') ? target.slice(1).split('/') : [...part.slice(0, slash).split('/'), ...target.split('/')]
    const full: string[] = []
    for (const p of path) if (p === '..') full.pop(); else if (p !== '.') full.push(p)
    out.set(attr(tag, 'Id') ?? '', { target: full.join('/'), type: attr(tag, 'Type') ?? '' })
  }
  return out
}

/** Rich text: every <t> in it, without the reading aids of Japanese text. */
const runs = (xml: string): string => [...xml.replace(/<rPh[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => unescapeXml(m[1])).join('')

/** Built-in number formats that are dates or times. */
const DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47])

/** Each sheet's rows, with tabs between the cells and the row numbers kept. */
function excelText(zip: ReturnType<typeof openZip>): DocumentText {
  const book = zip.read('xl/workbook.xml')!
  const rels = relations(zip, 'xl/workbook.xml')
  const strings = [...(zip.read('xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map((m) => runs(m[1] ?? ''))
  const styles = zip.read('xl/styles.xml') ?? ''
  const custom = new Set(
    [...styles.matchAll(/<numFmt\s[^>]*>/g)]
      .filter(([t]) => /[ymdhs]/i.test((attr(t, 'formatCode') ?? '').replace(/&quot;.*?&quot;|\[[^\]]*\]|\\./g, '')))
      .map(([t]) => Number(attr(t, 'numFmtId')))
  )
  const isDate = [...(/<cellXfs[\s\S]*?<\/cellXfs>/.exec(styles)?.[0] ?? '').matchAll(/<xf\s[^>]*>/g)].map(([t]) => {
    const id = Number(attr(t, 'numFmtId'))
    return DATE_FORMATS.has(id) || custom.has(id)
  })
  // Old Mac workbooks count days from 1904.
  const epoch = /date1904="(1|true)"/.test(book) ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)
  const date = (n: number): string => {
    const iso = new Date(epoch + Math.round(n * 86_400) * 1000).toISOString()
    return n < 1 ? iso.slice(11, 19) : n % 1 ? iso.slice(0, 19).replace('T', ' ') : iso.slice(0, 10)
  }
  const column = (ref: string): number => [...(/^[A-Z]+/.exec(ref)?.[0] ?? 'A')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1
  const sheets = [...book.matchAll(/<sheet\s[^>]*>/g)].map(([tag]) => {
    const xml = zip.read(rels.get(attr(tag, 'r:id') ?? '')?.target ?? '') ?? ''
    const lines: string[] = []
    for (const [, rowAttrs, row] of xml.matchAll(/<row(\s[^>]*[^/]|)>([\s\S]*?)<\/row>/g)) {
      const cells: string[] = []
      for (const [, cellAttrs, inner] of row.matchAll(/<c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const type = attr(cellAttrs ?? '', 't')
        const raw = unescapeXml(/<v[^>]*>([^<]*)<\/v>/.exec(inner ?? '')?.[1] ?? '')
        const value =
          type === 's' ? (strings[Number(raw)] ?? '')
          : type === 'inlineStr' ? runs(inner ?? '')
          : type === 'b' ? (raw === '1' ? 'TRUE' : 'FALSE')
          : raw && (!type || type === 'n') && isDate[Number(attr(cellAttrs ?? '', 's') ?? -1)] && Number(raw) >= 0 && Number(raw) < 2_958_466 ? date(Number(raw))
          : raw
        const at = Math.min(column(attr(cellAttrs ?? '', 'r') ?? ''), 16_383)
        if (value) cells[at || (attr(cellAttrs ?? '', 'r') ? 0 : cells.length)] = value.replace(/\s*[\t\n]\s*/g, ' ')
      }
      if (cells.length) lines.push(`${attr(rowAttrs, 'r') ?? lines.length + 1}: ${Array.from(cells, (c) => c ?? '').join('\t')}`)
    }
    return `## Sheet: ${unescapeXml(attr(tag, 'name') ?? '')}${/state="(very)?hidden"/i.test(tag) ? ' (hidden)' : ''}\n(row number, then its cells from column A, with tabs between)\n${lines.join('\n') || '(empty)'}`
  })
  return { text: sheets.join('\n\n'), kind: `Excel, ${sheets.length} sheet${sheets.length === 1 ? '' : 's'}` }
}

/** Each slide's text in the order they're shown, with the speaker notes. */
function slidesText(zip: ReturnType<typeof openZip>): DocumentText {
  const paragraphs = (xml: string): string =>
    [...xml.matchAll(/<a:p[\s>][\s\S]*?<\/a:p>/g)]
      .map(([p]) => [...p.matchAll(/<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>|<a:br\b/g)].map((m) => (m[1] === undefined ? '\n' : unescapeXml(m[1]))).join(''))
      .filter((t) => t.trim())
      .join('\n')
  const rels = relations(zip, 'ppt/presentation.xml')
  const slides = [...zip.read('ppt/presentation.xml')!.matchAll(/<p:sldId\s[^>]*>/g)].map(([tag], i) => {
    const part = rels.get(attr(tag, 'r:id') ?? '')?.target ?? ''
    const notes = [...relations(zip, part || 'ppt/x').values()].find((r) => r.type.endsWith('/notesSlide'))
    // Its page-number box is a field, not part of the notes.
    const said = notes ? paragraphs((zip.read(notes.target) ?? '').replace(/<a:fld\b[\s\S]*?<\/a:fld>/g, '')) : ''
    return `--- Slide ${i + 1} ---\n${paragraphs(zip.read(part) ?? '')}${said ? `\nSpeaker notes: ${said}` : ''}`
  })
  return { text: slides.join('\n\n'), kind: `PowerPoint, ${slides.length} slide${slides.length === 1 ? '' : 's'}` }
}
