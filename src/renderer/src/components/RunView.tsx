import { useCallback, useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import type { PickedElement, RunRecipe, RunResult, RunState } from '@shared/types'

interface RunViewProps {
  projectId: string
  /** Bumped when Claude finishes a turn: the chosen run goes again if it's set to. */
  refreshToken: number
  onPicked: (element: PickedElement) => void
  onError: (message: string) => void
  /** Back to the page preview (shown when the project has one to show). */
  onShowPage?: () => void
}

function themeColors(): { background: string; foreground: string; cursor: string; selectionBackground: string } {
  const css = getComputedStyle(document.documentElement)
  const v = (name: string, fallback: string): string => css.getPropertyValue(name).trim() || fallback
  return {
    background: v('--surface-sunken', '#0d0f14'),
    foreground: v('--text', '#e8e8ec'),
    cursor: v('--accent', '#5b7cfa'),
    selectionBackground: 'rgba(128, 160, 255, 0.35)'
  }
}

const plainError = (err: unknown): string => String((err as Error)?.message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

function seconds(ms: number): string {
  return ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`
}

/** One line on how the last run went. */
export function resultLine(result: RunResult): string {
  const how = result.timedOut
    ? 'Stopped after a minute: it may be waiting for you to type something. Press ▶ Run to use it yourself'
    : result.stopped
      ? 'Stopped'
      : result.exitCode === 0
        ? `Finished OK in ${seconds(result.durationMs)}`
        : `Ended with exit code ${result.exitCode} after ${seconds(result.durationMs)}`
  const change = result.changed
    ? result.changed.added || result.changed.removed
      ? ` · output changed since last time (${[result.changed.added ? `${result.changed.added} new line${result.changed.added === 1 ? '' : 's'}` : '', result.changed.removed ? `${result.changed.removed} gone` : ''].filter(Boolean).join(', ')})`
      : ' · same output as last time'
    : ''
  return `${result.auto ? 'After the last change: ' : ''}${how}${change}`
}

const EMPTY: RunRecipe = { id: '', name: '', command: '', auto: true }

/**
 * For projects that aren't web pages: runs the program in a terminal in the preview. The user can
 * type into it, save a few ways to run it, and point Claude at what it printed.
 */
function RunView({ projectId, refreshToken, onPicked, onError, onShowPage }: RunViewProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const idRef = useRef<string | null>(null)
  const [state, setState] = useState<RunState | null>(null)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<RunResult | null>(null)
  const [editing, setEditing] = useState<RunRecipe | null>(null)
  const [showBefore, setShowBefore] = useState(false)
  const stateRef = useRef(state)
  stateRef.current = state
  const runningRef = useRef(running)
  runningRef.current = running

  const selected = state?.runs.find((r) => r.id === state.selected) ?? state?.runs[0]

  const fit = useCallback((): void => {
    const term = termRef.current
    const container = containerRef.current
    if (!term || !fitRef.current || !container || container.offsetParent === null) return
    try {
      fitRef.current.fit()
    } catch {
      return
    }
    if (idRef.current) window.vibe.run.resize(idRef.current, term.cols, term.rows)
  }, [])

  // The terminal, and the run already going (opened again after another screen, or from a phone).
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const term = new Terminal({
      fontSize: 13,
      fontFamily: "'Cascadia Code', Consolas, monospace",
      cursorBlink: true,
      scrollback: 5000,
      convertEol: false,
      theme: themeColors()
    })
    const fitAddon = new FitAddon()
    term.loadAddon(fitAddon)
    term.loadAddon(new WebLinksAddon((_event, uri) => window.open(uri)))
    term.open(container)
    termRef.current = term
    fitRef.current = fitAddon
    try {
      fitAddon.fit()
    } catch {
      // not laid out yet
    }
    const input = term.onData((data) => {
      if (idRef.current && runningRef.current) window.vibe.run.write(idRef.current, data)
    })
    const unsubData = window.vibe.run.onData((id, data) => {
      if (id === idRef.current) term.write(data)
    })
    const unsubExit = window.vibe.run.onExit((pid, id, ended) => {
      if (pid !== projectId || id !== idRef.current) return
      setRunning(false)
      setResult(ended)
      setShowBefore(false)
      window.vibe.run.state(projectId).then(setState).catch(() => undefined)
    })
    const observer = new ResizeObserver(() => fit())
    observer.observe(container)

    let cancelled = false
    window.vibe.run
      .state(projectId)
      .then((current) => {
        if (cancelled) return
        setState(current)
        if (current.active) {
          idRef.current = current.active.id
          setRunning(true)
          if (current.backlog) term.write(current.backlog)
        } else {
          const chosen = current.runs.find((r) => r.id === current.selected) ?? current.runs[0]
          setResult(chosen ? (current.last[chosen.id] ?? null) : null)
          if (chosen && current.last[chosen.id]) term.write(current.last[chosen.id].output.replace(/\n/g, '\r\n'))
          if (!current.runs.length) setEditing({ ...EMPTY })
        }
      })
      .catch((err) => onError(plainError(err)))

    return () => {
      cancelled = true
      observer.disconnect()
      input.dispose()
      unsubData()
      unsubExit()
      term.dispose()
      termRef.current = null
      fitRef.current = null
      idRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])

  const run = useCallback(
    async (recipe: RunRecipe | undefined, auto = false): Promise<void> => {
      const term = termRef.current
      if (!recipe || !term) return
      try {
        const { id } = await window.vibe.run.start(projectId, recipe.id, { cols: term.cols, rows: term.rows, auto })
        if (!id) return // started by itself, with nothing changed since the last run
        term.reset()
        idRef.current = id
        setRunning(true)
        setResult(null)
        if (!auto) term.focus()
      } catch (err) {
        onError(`Couldn't run it: ${plainError(err)}`)
      }
    },
    [projectId, onError]
  )

  // After Claude changes something: the chosen run goes again by itself, unless something is running.
  const firstRefresh = useRef(true)
  useEffect(() => {
    if (firstRefresh.current) {
      firstRefresh.current = false
      return
    }
    const current = stateRef.current
    const chosen = current?.runs.find((r) => r.id === current.selected) ?? current?.runs[0]
    if (chosen?.auto && !runningRef.current) void run(chosen, true)
  }, [refreshToken, run])

  const choose = (runId: string): void => {
    if (!state) return
    setState({ ...state, selected: runId })
    const last = state.last[runId] ?? null
    if (!running) {
      setResult(last)
      termRef.current?.reset()
      if (last) termRef.current?.write(last.output.replace(/\n/g, '\r\n'))
    }
  }

  const saveEditing = async (): Promise<void> => {
    if (!editing) return
    try {
      const next = await window.vibe.run.save(projectId, editing.id ? editing : { ...editing, id: undefined })
      setState({ ...next, active: state?.active ?? null })
      setEditing(null)
    } catch (err) {
      onError(plainError(err))
    }
  }

  const removeEditing = async (): Promise<void> => {
    if (!editing?.id) return setEditing(null)
    try {
      const next = await window.vibe.run.remove(projectId, editing.id)
      setState(next)
      setEditing(next.runs.length ? null : { ...EMPTY })
    } catch (err) {
      onError(plainError(err))
    }
  }

  /** What the terminal shows (or the selected part), for Claude. */
  const pointAtOutput = (): void => {
    const term = termRef.current
    if (!term || !selected) return
    const selection = term.getSelection().trim()
    let text = selection
    if (!text) {
      const lines: string[] = []
      const buffer = term.buffer.active
      for (let i = 0; i < buffer.length; i++) lines.push(buffer.getLine(i)?.translateToString(true) ?? '')
      text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
    }
    if (!text) return onError('There is no output to point at yet. Run it first.')
    onPicked({
      pageUrl: '',
      selector: '',
      tag: 'output',
      text: text.slice(-300),
      html: '',
      output: { command: selected.command, exitCode: running ? null : (result?.exitCode ?? null), text: text.slice(-4000), selection: !!selection }
    })
  }

  return (
    <div className="run-view">
      <div className="preview-toolbar">
        <span className={`preview-dot preview-dot-${running ? 'running' : result && result.exitCode !== 0 && !result.stopped ? 'crashed' : 'idle'}`} />
        {state && state.runs.length > 1 ? (
          <select className="run-select" value={selected?.id} onChange={(e) => choose(e.target.value)} disabled={running} title="Which saved run">
            {state.runs.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        ) : null}
        <span className="preview-status" title={selected?.command}>
          {selected ? selected.command : 'Nothing to run yet'}
        </span>
        {running ? (
          <button onClick={() => window.vibe.run.stop(projectId)} title="Stop the program">
            ⏹ Stop
          </button>
        ) : (
          <button className="run-go" onClick={() => void run(selected)} disabled={!selected} title="Run the program here; you can type into it">
            ▶ Run
          </button>
        )}
        <button onClick={pointAtOutput} disabled={!selected} title="Send what it printed (or the part you selected) to Claude with your next message">
          📍 Point
        </button>
        <button onClick={() => setEditing(selected ? { ...selected } : { ...EMPTY })} disabled={running || !selected} title="Change this run">
          ✎
        </button>
        <button onClick={() => setEditing({ ...EMPTY })} disabled={running} title="Save another way to run it">
          ＋
        </button>
        {onShowPage && (
          <button onClick={onShowPage} title="Show the page preview instead">
            🌐 Page
          </button>
        )}
      </div>

      {editing && (
        <form
          className="run-form"
          onSubmit={(e) => {
            e.preventDefault()
            void saveEditing()
          }}
        >
          {!state?.runs.length && (
            <p className="settings-hint">
              This project isn't a web page, and Starwright couldn't tell how to run it. Type the command that runs it (as you
              would in a terminal in the project folder), and it shows here.
            </p>
          )}
          <label>
            Command
            <input
              autoFocus
              value={editing.command}
              placeholder="python main.py --help"
              onChange={(e) => setEditing({ ...editing, command: e.target.value })}
            />
          </label>
          <label>
            Name
            <input value={editing.name} placeholder="Run" onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
          </label>
          <label>
            Type into it (optional, one line at a time)
            <textarea rows={2} value={editing.input ?? ''} onChange={(e) => setEditing({ ...editing, input: e.target.value })} />
          </label>
          <label className="run-form-check">
            <input type="checkbox" checked={editing.auto} onChange={(e) => setEditing({ ...editing, auto: e.target.checked })} />
            Run again by itself after each change (stopped after a minute if it waits for input)
          </label>
          <div className="plan-actions">
            <button className="plan-approve" type="submit">
              Save
            </button>
            {state?.runs.length ? (
              <button type="button" onClick={() => setEditing(null)}>
                Cancel
              </button>
            ) : null}
            {editing.id && (
              <button type="button" onClick={() => void removeEditing()}>
                Remove
              </button>
            )}
          </div>
        </form>
      )}

      {(running || result) && (
        <div className="run-status">
          {running ? 'Running… type into it here if it asks for something.' : result ? resultLine(result) : ''}
          {!running && result?.previousOutput !== undefined && result.changed && (result.changed.added || result.changed.removed) ? (
            <button className="chat-inline-action" onClick={() => setShowBefore(!showBefore)}>
              {showBefore ? 'Hide last time' : 'Show last time'}
            </button>
          ) : null}
        </div>
      )}
      {showBefore && result?.previousOutput !== undefined && <pre className="run-before">{result.previousOutput || '(no output)'}</pre>}

      <div className="project-terminal run-terminal">
        <div ref={containerRef} className="project-terminal-screen" />
      </div>
    </div>
  )
}

export default RunView
