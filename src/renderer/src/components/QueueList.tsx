import { useState } from 'react'
import type { QueuedMessage, QueueState } from '@shared/types'

// The messages waiting to go after the request that's running: each can be changed, moved or
// removed, and when the line is paused (Stop, a problem, a restart) it says why, with Resume.

const MODE_LABEL: Record<QueuedMessage['mode'], string | null> = { build: null, plan: '📋 Plan', ask: '💬 Ask' }

interface Props {
  queue: QueueState
  busy: boolean
  onEdit: (id: string, text: string) => Promise<void>
  onRemove: (id: string) => void
  onMove: (id: string, by: -1 | 1) => void
  onResume: () => void
  onSendNow: (id: string) => void
}

export default function QueueList({ queue, busy, onEdit, onRemove, onMove, onResume, onSendNow }: Props) {
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const { items, paused } = queue
  if (!items.length) return null
  const waitingForAnswer = paused?.reason === 'waiting'

  const status = paused
    ? paused.text
    : busy
      ? `${items.length === 1 ? 'Goes' : 'They go one at a time,'} when this request is done.`
      : 'Starting the next one…'

  return (
    <section className={`queue-list${paused && !waitingForAnswer ? ' paused' : ''}`} aria-label="Messages waiting to be sent">
      <div className="queue-head">
        <strong>
          ⏳ {items.length} waiting
        </strong>
        <span className="queue-status" role="status">
          {status}
        </span>
        {paused && !waitingForAnswer && (
          <button className="chat-inline-action" onClick={onResume} title="Carry on: the next message goes as soon as nothing is running">
            ▶ Resume
          </button>
        )}
      </div>
      <ol className="queue-items">
        {items.map((m, i) => {
          const isEditing = editing?.id === m.id
          return (
            <li key={m.id} className="queue-item">
              {isEditing ? (
                <div className="queue-edit">
                  <textarea
                    aria-label="Change the queued message"
                    value={editing.text}
                    autoFocus
                    rows={Math.min(6, Math.max(2, editing.text.split('\n').length))}
                    onChange={(e) => setEditing({ id: m.id, text: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') setEditing(null)
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        void onEdit(m.id, editing.text).then(() => setEditing(null))
                      }
                    }}
                  />
                  <div className="queue-actions">
                    <button
                      className="chat-inline-action"
                      disabled={!editing.text.trim()}
                      onClick={() => void onEdit(m.id, editing.text).then(() => setEditing(null))}
                    >
                      Save
                    </button>
                    <button className="chat-inline-action" onClick={() => setEditing(null)}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <span className="queue-text" title={m.text}>
                    {MODE_LABEL[m.mode] && <span className="queue-mode">{MODE_LABEL[m.mode]}</span>}
                    {m.text}
                    {m.documents?.map((name, i) => <span key={i} className="queue-extra"> · 📄 {name}</span>)}
                    {(m.pictures ?? 0) > 0 && <span className="queue-extra"> · 📎 {m.pictures}</span>}
                    {m.pointedAt && <span className="queue-extra"> · 📍</span>}
                  </span>
                  <span className="queue-actions">
                    {!busy && (
                      <button className="chat-inline-action" onClick={() => onSendNow(m.id)} title="Send this one now">
                        Send now
                      </button>
                    )}
                    <button className="queue-icon" disabled={i === 0} onClick={() => onMove(m.id, -1)} title="Move up" aria-label="Move up">
                      ↑
                    </button>
                    <button
                      className="queue-icon"
                      disabled={i === items.length - 1}
                      onClick={() => onMove(m.id, 1)}
                      title="Move down"
                      aria-label="Move down"
                    >
                      ↓
                    </button>
                    <button className="queue-icon" onClick={() => setEditing({ id: m.id, text: m.text })} title="Change it" aria-label="Change it">
                      ✎
                    </button>
                    <button className="queue-icon" onClick={() => onRemove(m.id)} title="Remove it" aria-label="Remove it">
                      ✕
                    </button>
                  </span>
                </>
              )}
            </li>
          )
        })}
      </ol>
    </section>
  )
}
