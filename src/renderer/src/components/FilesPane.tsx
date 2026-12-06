import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ProjectFileContent, ProjectFileList } from '@shared/types'
import { buildTree, CHANGE_WORDS, filterFiles, formatSize, isMarkdownFile, languageFor, type FileNode } from '@shared/fileTree'
import { highlightCode } from '../lib/highlight'
import Markdown from './Markdown'

const inBrowser = window.vibe.host === 'browser'

/**
 * Over Remote access: saves the project file onto this device. Checked first (HEAD), so a refusal
 * shows here with its reason instead of the page leaving for an error; then an ordinary download
 * link, which the browser streams to disk (no copy held in the page).
 */
async function startDownload(url: string, name: string): Promise<Response> {
  const check = await fetch(url, { method: 'HEAD', credentials: 'same-origin' })
  if (!check.ok) {
    const reason = check.headers.get('X-Starwright-Error')
    throw new Error(reason ? decodeURIComponent(reason) : `Couldn't download it (${check.status}).`)
  }
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
  return check
}

function downloadFile(projectId: string, path: string): Promise<Response> {
  return startDownload(`/api/download?project=${encodeURIComponent(projectId)}&path=${encodeURIComponent(path)}`, path.split('/').pop() || 'download')
}

/** A folder ('' for the whole project) as one .zip; says how many files were left out for holding secrets. */
async function downloadZip(projectId: string, folder: string): Promise<string | null> {
  const check = await startDownload(
    `/api/download-zip?project=${encodeURIComponent(projectId)}&folder=${encodeURIComponent(folder)}`,
    `${folder.split('/').pop() || 'project'}.zip`
  )
  const files = Number(check.headers.get('X-Starwright-Files') ?? 0)
  const left = Number(check.headers.get('X-Starwright-Left-Out') ?? 0)
  return `Downloading ${files.toLocaleString()} file${files === 1 ? '' : 's'} as a .zip${left ? ` (${left} left out: ${left === 1 ? 'it usually holds' : 'they usually hold'} passwords or keys)` : ''}.`
}

/** A path kept left-to-right inside a box that cuts it at the start (direction: rtl), so its slashes stay put. */
const ltr = (text: string): string => `\u200E${text}\u200E`

interface Props {
  projectId: string
  /** Changes when a request ends or changes are undone: the list and the open file load again. */
  refreshToken: number
  /** Puts the file's path in the message box. */
  onMention: (path: string) => void
}

/** The project's files, read-only: a tree (or a filtered list), and the chosen file's contents. */
export default function FilesPane({ projectId, refreshToken, onMention }: Props) {
  const [list, setList] = useState<ProjectFileList | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [content, setContent] = useState<ProjectFileContent | null>(null)
  const [contentError, setContentError] = useState<string | null>(null)
  const [showRaw, setShowRaw] = useState(false)
  const [reload, setReload] = useState(0)
  /** Over Remote access: what the last download from the list said (started, or why it couldn't). */
  const [downloadNote, setDownloadNote] = useState<{ text: string; failed: boolean } | null>(null)

  // Another project: start again.
  useEffect(() => {
    setList(null)
    setExpanded(new Set())
    setQuery('')
    setSelected(null)
  }, [projectId])

  useEffect(() => {
    let current = true
    window.vibe.files
      .list(projectId)
      .then((l) => {
        if (!current) return
        setList(l)
        setListError(null)
      })
      .catch((err: Error) => current && setListError(err.message))
    return () => {
      current = false
    }
  }, [projectId, refreshToken, reload])

  useEffect(() => {
    if (!selected) {
      setContent(null)
      setContentError(null)
      return
    }
    let current = true
    window.vibe.files
      .read(projectId, selected)
      .then((c) => {
        if (!current) return
        setContent(c)
        setContentError(null)
      })
      .catch((err: Error) => {
        if (!current) return
        setContent(null)
        setContentError(err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      })
    return () => {
      current = false
    }
  }, [projectId, selected, refreshToken, reload])

  const tree = useMemo(() => (list ? buildTree(list.files, list.changed) : []), [list])
  const matches = useMemo(() => (list && query.trim() ? filterFiles(list.files, query) : null), [list, query])
  const changedCount = useMemo(() => (list ? list.files.filter((f) => list.changed[f]).length : 0), [list])

  const toggle = useCallback((path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }, [])

  /** Over Remote access: a file, or a folder ('' for the whole project) as a .zip, saved onto this device. */
  const download = useCallback(
    (path: string, folder: boolean) => {
      setDownloadNote(null)
      const started = folder ? downloadZip(projectId, path) : downloadFile(projectId, path).then(() => null)
      started
        .then((text) => text && setDownloadNote({ text, failed: false }))
        .catch((err: Error) => setDownloadNote({ text: err.message, failed: true }))
    },
    [projectId]
  )

  const openFile = useCallback((path: string) => {
    setContent(null)
    setContentError(null)
    setSelected(path)
    setShowRaw(false)
  }, [])

  if (selected) {
    return (
      <div className="files-pane">
        <FileView
          path={selected}
          content={content}
          error={contentError}
          change={list?.changed[selected]}
          showRaw={showRaw}
          onShowRaw={setShowRaw}
          onBack={() => setSelected(null)}
          onMention={() => onMention(selected)}
          onOpen={() => window.vibe.files.open(projectId, selected).catch((err: Error) => setContentError(err.message))}
          onDownload={() => downloadFile(projectId, selected).catch((err: Error) => setContentError(err.message))}
        />
      </div>
    )
  }

  return (
    <div className="files-pane">
      <div className="files-bar">
        <input
          className="files-filter"
          type="search"
          placeholder="Find a file…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Find a file by name"
        />
        <button onClick={() => setReload((n) => n + 1)} title="Load the list again" aria-label="Refresh the file list">
          ↻
        </button>
        {inBrowser && list && list.files.length > 0 && (
          <button onClick={() => download('', true)} title="Download the whole project as a .zip onto this device" aria-label="Download the whole project as a .zip">
            ⬇ .zip
          </button>
        )}
      </div>
      {list && (
        <div className="files-summary">
          {list.files.length.toLocaleString()} files
          {changedCount > 0 && ` · ${changedCount} changed since the last checkpoint`}
          {list.truncated && ' · only the first ones are listed'}
        </div>
      )}
      {downloadNote && (
        <div className={`files-download-note${downloadNote.failed ? ' failed' : ''}`} role="status">
          {downloadNote.text}
          <button onClick={() => setDownloadNote(null)} aria-label="Dismiss">
            ×
          </button>
        </div>
      )}
      <div className="files-tree" role="tree" aria-label="Project files">
        {listError && <div className="files-empty">Couldn't list the files: {listError}</div>}
        {!list && !listError && <div className="files-empty">Loading…</div>}
        {list && !list.files.length && <div className="files-empty">This project has no files yet.</div>}
        {matches
          ? matches.length
            ? matches.map((path) => (
                <div key={path} className="file-line">
                  <button className="file-row file-match" role="treeitem" onClick={() => openFile(path)} title={path}>
                    <span className="file-name">{path.slice(path.lastIndexOf('/') + 1)}</span>
                    <span className="file-dir">{path.includes('/') ? ltr(path.slice(0, path.lastIndexOf('/'))) : ''}</span>
                    <ChangeDot change={list?.changed[path]} />
                  </button>
                  {inBrowser && <DownloadButton path={path} folder={false} onDownload={download} />}
                </div>
              ))
            : <div className="files-empty">No file matches “{query.trim()}”.</div>
          : tree.map((node) => (
              <TreeRow key={node.path} node={node} depth={0} expanded={expanded} onToggle={toggle} onOpen={openFile} onDownload={inBrowser ? download : undefined} />
            ))}
      </div>
    </div>
  )
}

function ChangeDot({ change, count }: { change?: string; count?: number }) {
  if (!change && !count) return null
  const title = count ? `${count} changed inside since the last checkpoint` : CHANGE_WORDS[change as keyof typeof CHANGE_WORDS]
  return <span className={`file-change-dot${change === 'untracked' || change === 'added' ? ' new' : ''}`} title={title} aria-label={title} />
}

/** Over Remote access: the ⬇ at the end of a row (a folder downloads as a .zip). */
function DownloadButton({ path, folder, onDownload }: { path: string; folder: boolean; onDownload: (path: string, folder: boolean) => void }) {
  const what = folder ? `the folder ${path} as a .zip` : path
  return (
    <button className="file-download" onClick={() => onDownload(path, folder)} title={`Download ${what} onto this device`} aria-label={`Download ${what}`}>
      ⬇
    </button>
  )
}

function TreeRow({
  node,
  depth,
  expanded,
  onToggle,
  onOpen,
  onDownload
}: {
  node: FileNode
  depth: number
  expanded: Set<string>
  onToggle: (path: string) => void
  onOpen: (path: string) => void
  /** Over Remote access only. */
  onDownload?: (path: string, folder: boolean) => void
}) {
  const indent = { paddingLeft: `${0.5 + depth * 0.9}rem` }
  if (!node.children) {
    return (
      <div className="file-line">
        <button className="file-row" role="treeitem" style={indent} onClick={() => onOpen(node.path)} title={node.path}>
          <span className="file-icon" aria-hidden="true" />
          <span className="file-name">{node.name}</span>
          <ChangeDot change={node.change} />
        </button>
        {onDownload && <DownloadButton path={node.path} folder={false} onDownload={onDownload} />}
      </div>
    )
  }
  const open = expanded.has(node.path)
  return (
    <>
      <div className="file-line">
        <button className="file-row file-folder" role="treeitem" aria-expanded={open} style={indent} onClick={() => onToggle(node.path)} title={node.path}>
          <span className="file-icon" aria-hidden="true">{open ? '▾' : '▸'}</span>
          <span className="file-name">{node.name}</span>
          <ChangeDot count={node.changedInside} />
        </button>
        {onDownload && <DownloadButton path={node.path} folder onDownload={onDownload} />}
      </div>
      {open &&
        node.children.map((child) => (
          <TreeRow key={child.path} node={child} depth={depth + 1} expanded={expanded} onToggle={onToggle} onOpen={onOpen} onDownload={onDownload} />
        ))}
    </>
  )
}

function FileView({
  path,
  content,
  error,
  change,
  showRaw,
  onShowRaw,
  onBack,
  onMention,
  onOpen,
  onDownload
}: {
  path: string
  content: ProjectFileContent | null
  error: string | null
  change?: string
  showRaw: boolean
  onShowRaw: (raw: boolean) => void
  onBack: () => void
  onMention: () => void
  onOpen: () => void
  onDownload: () => void
}) {
  const markdown = isMarkdownFile(path) && content?.kind === 'text'
  return (
    <>
      <div className="files-bar file-view-bar">
        <button onClick={onBack} title="Back to the list of files">
          ← Files
        </button>
        <span className="file-path" title={path}>
          {ltr(path)}
        </span>
        <ChangeDot change={change} />
      </div>
      <div className="file-actions">
        {content && <span className="file-size">{formatSize(content.size)}</span>}
        {markdown && (
          <button onClick={() => onShowRaw(!showRaw)} title={showRaw ? 'Show it formatted' : 'Show the Markdown text'}>
            {showRaw ? 'Formatted' : 'Text'}
          </button>
        )}
        <button onClick={onMention} title="Put this file's path in the message box, to ask about it">
          💬 Mention in chat
        </button>
        {!inBrowser && (
          <button onClick={onOpen} title="Open it in its own program on this computer">
            Open in editor
          </button>
        )}
        {inBrowser && content && content.kind !== 'secret' && (
          <button onClick={onDownload} title="Save a copy of this file on this device">
            ⬇ Download
          </button>
        )}
      </div>
      <div className="file-body">
        {error && <div className="files-empty">{error}</div>}
        {!error && !content && <div className="files-empty">Loading…</div>}
        {content?.kind === 'secret' && (
          <div className="files-empty">This kind of file usually holds passwords or keys, so it isn't shown here.</div>
        )}
        {content?.kind === 'binary' && <div className="files-empty">Not a text file ({formatSize(content.size)}), so there's nothing to show.</div>}
        {content?.kind === 'image' && (
          <div className="file-image">
            <img src={content.dataUrl} alt={path} />
          </div>
        )}
        {content?.kind === 'text' &&
          (markdown && !showRaw ? (
            <div className="file-markdown">
              <Markdown text={content.text} />
            </div>
          ) : (
            <Code text={content.text} path={path} />
          ))}
        {content?.kind === 'text' && content.truncated && (
          <div className="files-empty">The file is {formatSize(content.size)}: only its start is shown.</div>
        )}
      </div>
    </>
  )
}

function Code({ text, path }: { text: string; path: string }) {
  const html = useMemo(() => highlightCode(text, languageFor(path)), [text, path])
  const lines = useMemo(() => {
    const n = text.split('\n').length
    return Array.from({ length: n }, (_, i) => i + 1).join('\n')
  }, [text])
  return (
    <div className="file-code">
      <pre className="file-lines" aria-hidden="true">
        {lines}
      </pre>
      <pre className="file-text hljs">
        <code dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
    </div>
  )
}
