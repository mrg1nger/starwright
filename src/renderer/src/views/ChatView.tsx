import { useCallback, useEffect, useRef, useState } from 'react'
import { startName } from '@shared/leader'
import { DOCUMENT_ACCEPT, isPicture, PICTURE_TYPES } from '@shared/attachments'
import type { PlanStep } from '@shared/plan'
import { teamOf } from '@shared/team'
import { elapsedText, liveSummary } from '@shared/live'
import { likelyHelper, withProjectWork } from '@shared/balance'
import { SUBTASK_TOOL_NAME, agentOfRoutedNote, memberOfRoutedNote } from '@shared/handoff'
import type {
  QueueState,
  BackgroundChoice,
  BackgroundJob,
  ConfirmationRequest,
  DelegationActivity,
  LiveTokens,
  ImageAttachment,
  PickedElement,
  PreviewProblem,
  ProjectRecord,
  QuestionAnswers,
  ReviewFinding,
  SecretLeak,
  VibeEvent,
  AppSettings,
  TaskDifficulty
} from '@shared/types'
import CheckpointButton from '../components/CheckpointButton'
import GoNutzToggle from '../components/GoNutzToggle'
import PreviewPane from '../components/PreviewPane'
import ProjectTerminal from '../components/ProjectTerminal'
import NotesPane from '../components/NotesPane'
import FilesPane from '../components/FilesPane'
import PluginsPane from '../components/PluginsPane'
import DeployDialog from '../components/DeployDialog'
import ScheduleDialog from '../components/ScheduleDialog'
import GitHubSyncBanner from '../components/GitHubSyncBanner'
import SecretsDialog from '../components/SecretsDialog'
import PublishDialog from '../components/PublishDialog'
import Modal from '../components/Modal'
import QuestionCard from '../components/QuestionCard'
import { shortenProjectPaths } from '../lib/labels'
import CodexFeed from '../components/CodexFeed'
import Markdown from '../components/Markdown'
import { detectSecrets, type DetectedSecret } from '@shared/secretPatterns'
import { usePhone } from '../lib/usePhone'
import { useCompactWhenCrowded } from '../lib/useCompactWhenCrowded'
import PlanCard from '../components/PlanCard'
import QueueList from '../components/QueueList'

interface ChatViewProps {
  project: ProjectRecord
  onBack: () => void
  onOpenHistory: () => void
  onOpenMemory: () => void
  onError: (message: string) => void
  thinkingLabel: string
}

type ChatItem =
  | { kind: 'user_text'; text: string; snapshot?: string; attachment?: string; images?: string[]; documents?: string[] }
  | { kind: 'assistant_text'; text: string }
  | {
      kind: 'tool'
      toolUseId: string
      label: string
      status: 'running' | 'ok' | 'error'
      summary?: string
      isDelegation: boolean
      /** Which agent a hand-off went to. */
      agent?: 'Claude' | 'Codex' | 'API model' | 'Cline' | 'Local model' | 'Helper'
      /** The team agent doing it, by name. */
      member?: string
      progressNote?: string
      /** The hand-off's tokens so far (live; not in the saved history). */
      tokens?: LiveTokens
      /** Codex's steps during a hand-off. */
      activity?: DelegationActivity[]
      /** What a helper agent (started by this call) did, step by step. */
      substeps?: { toolUseId: string; label: string; status: 'running' | 'ok' | 'error' }[]
      startedAt?: number
    }
  | { kind: 'error'; message: string }
  | { kind: 'notice'; text: string; details?: string; detailsLabel?: string; checks?: boolean }
  | {
      kind: 'handoff_left'
      id: string
      agent: string
      before: string
      after: string
      files: string[]
      /** What the user did with it: removed its changes, or put them back after removing. */
      state?: 'removed' | 'restored'
      kept?: string[]
      working?: boolean
    }
  | { kind: 'background_clash'; id: string; text: string; agent: string; clash: string[] }
  | { kind: 'deploy_ready'; name: string; steps: number }
  | { kind: 'schedule_ready'; scheduleId: string; name: string; summary: string }
  | { kind: 'route'; label: string; reason: string; detail?: string }
  | { kind: 'restore'; text: string; restoreTo?: string; actionLabel?: string }
  | { kind: 'usage'; text: string }
  | {
      kind: 'plan'
      toolUseId: string
      plan: string
      steps: PlanStep[]
      status: 'pending' | 'approved' | 'revised' | 'cancelled'
      /** While it's being built: who Starwright gave each step's hand-off to (by step number). */
      agents?: Record<number, string>
      /** While it's being built: each step's progress (by step number). */
      progress: Record<number, 'doing' | 'done'>
      by?: 'claude' | 'codex' | 'api' | 'local'
      /** Its build ended: how many steps were reported along the way. */
      finished?: { total: number; tracked: number; stopped: boolean }
    }
  | { kind: 'plan_suggestion'; text: string; used?: boolean }
  | { kind: 'older'; hidden: number }
  | { kind: 'offer'; text: string; resetsAt: number | null; used?: boolean }
  | {
      kind: 'review'
      status: 'running' | 'done' | 'error'
      summary?: string
      findings?: ReviewFinding[]
      fixing?: boolean
      by?: string
      of?: string
    }

const DELEGATION_TOOL_NAME = 'mcp__vibe_tools__run_codex_subtask'
const CLINE_TOOL_NAME = 'mcp__vibe_tools__run_cline_subtask'
const API_TOOL_NAME = 'mcp__vibe_tools__run_api_subtask'
const LOCAL_TOOL_NAME = 'mcp__vibe_tools__run_local_subtask'
const HANDOFF_TOOLS = new Set([DELEGATION_TOOL_NAME, CLINE_TOOL_NAME, API_TOOL_NAME, LOCAL_TOOL_NAME, SUBTASK_TOOL_NAME])

/** Who a hand-off card is for: the named tools say; a routed one says when the user asked, else "Helper" until Starwright picks. */
function handoffAgent(name: string, input: unknown): 'Claude' | 'Codex' | 'API model' | 'Cline' | 'Local model' | 'Helper' {
  // Cline's tool: chats from before 0.52.
  if (name === CLINE_TOOL_NAME) return 'Cline'
  if (name === API_TOOL_NAME) return 'API model'
  if (name === LOCAL_TOOL_NAME) return 'Local model'
  if (name === SUBTASK_TOOL_NAME) {
    const asked = (input as { agent?: string } | undefined)?.agent
    return asked === 'claude' ? 'Claude' : asked === 'codex' ? 'Codex' : asked === 'api' ? 'API model' : asked === 'local' ? 'Local model' : 'Helper'
  }
  return 'Codex'
}
const PREVIEW_PREF_KEY = 'vibeapp.showPreview'
const SIDE_PREF_KEY = 'vibeapp.sidePane'
const ASK_PREF_KEY = 'vibeapp.askMode'
const MODE_PREF_KEY = 'vibeapp.chatMode'
/** A Build chat this big (tokens) gets a note about what each message costs. */
const CONTEXT_NOTE_TOKENS = 60_000
/** A hidden size note comes back only once the chat has grown this much more (or after compacting). */
const NOTE_RETURNS_AFTER = 30_000
/** Without auto-compact, Claude Code shrinks the conversation itself near its limit (about this size). */
const CLAUDE_CONTEXT_LIMIT = 200_000
const noteKey = (projectId: string): string => `vibeapp.costNoteHidden.${projectId}`

/** When the size note appears (the tests lower it, so they needn't grow a chat to 60k first). */
function noteThreshold(): number {
  try {
    return Number(localStorage.getItem('vibeapp.costNoteAt')) || CONTEXT_NOTE_TOKENS
  } catch {
    return CONTEXT_NOTE_TOKENS
  }
}

function readNoteHidden(projectId: string): number | null {
  try {
    const v = Number(localStorage.getItem(noteKey(projectId)))
    return Number.isFinite(v) && v > 0 ? v : null
  } catch {
    return null
  }
}
/** How many of the most recent requests are shown when a chat is opened. */
const REPLAY_REQUESTS = 40

function describePicked(picked: PickedElement): string {
  if (picked.output) return `${picked.output.selection ? 'Part of the output' : 'The output'} of ${picked.output.command.slice(0, 50)}`
  const text = picked.text.trim().replace(/\s+/g, ' ').slice(0, 40)
  return `<${picked.tag}>${text ? ` "${text}"` : ''}`
}

/** An image waiting to be sent with the next message. */
interface PendingImage {
  name: string
  mediaType: string
  dataUrl: string
}

const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024
/** All of a message's files together: a browser over Remote can send about this much at once. */
const MAX_TOGETHER_BYTES = 17 * 1024 * 1024

function readImageFile(file: File): Promise<PendingImage> {
  return new Promise((resolve, reject) => {
    const limit = isPicture({ mediaType: file.type }) ? MAX_IMAGE_BYTES : MAX_DOCUMENT_BYTES
    if (file.size > limit) {
      reject(new Error(`${file.name || 'That image'} is over ${limit / 1024 / 1024} MB.`))
      return
    }
    const reader = new FileReader()
    reader.onload = () =>
      resolve({ name: file.name || 'pasted-image', mediaType: file.type || 'application/octet-stream', dataUrl: String(reader.result) })
    reader.onerror = () => reject(new Error(`Couldn't read ${file.name || 'that image'}.`))
    reader.readAsDataURL(file)
  })
}

function toAttachment(image: PendingImage): ImageAttachment {
  return { name: image.name, mediaType: image.mediaType, data: image.dataUrl.slice(image.dataUrl.indexOf(',') + 1) }
}

/** 12345 -> "12.3k", 1234567 -> "1.2M" */
/** A hand-off card's tokens: "read 48k · wrote 1.2k". */
function handoffTokensText(t: LiveTokens): string {
  return `read ${compactCount(t.read)} · wrote ${compactCount(t.written)}`
}

/** The "Thinking…" line while a request runs, with its time and Claude's tokens so far. */
function LiveLine({ label, since, turns }: { label: string; since: number; turns: Record<number, LiveTokens> }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const { written, context } = liveSummary(turns)
  return (
    <div className="chat-item chat-item-thinking">
      {label}
      <span className="live-usage">
        {since > 0 && ` · ${elapsedText(now - since)}`}
        {written > 0 && <span title="What Claude has written this request, tool calls included (the step being written is estimated)"> · ↓ {compactCount(written)} written</span>}
        {context > 0 && <span title="The conversation's size now: what Claude reads each step, mostly from the cache"> · {compactCount(context)} context</span>}
      </span>
    </div>
  )
}

function compactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 10_000) return `${Math.round(n / 1000)}k`
  if (n >= 1_000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

/** An epoch-ms time as a short local clock time ("7:30 PM"). */
function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

type ChatMode = 'build' | 'plan' | 'ask'

function readModePref(): ChatMode {
  try {
    const saved = localStorage.getItem(MODE_PREF_KEY)
    if (saved === 'build' || saved === 'plan' || saved === 'ask') return saved
    return localStorage.getItem(ASK_PREF_KEY) === 'true' ? 'ask' : 'build'
  } catch {
    return 'build'
  }
}

type SidePane = 'preview' | 'notes' | 'files' | 'plugins'

function readSidePref(): SidePane {
  try {
    const saved = localStorage.getItem(SIDE_PREF_KEY)
    return saved === 'notes' || saved === 'files' || saved === 'plugins' ? saved : 'preview'
  } catch {
    return 'preview'
  }
}

const SIDE_NAMES: Record<SidePane, string> = { preview: 'preview', notes: 'notes', files: 'files', plugins: 'plugins' }

/** How wide the chat is beside the preview or notes (percent of the space), dragged on the divider. */
const CHAT_WIDTH_KEY = 'vibeapp.chatWidth'
const CHAT_WIDTH_DEFAULT = 42
const CHAT_WIDTH_MIN = 20
const CHAT_WIDTH_MAX = 80
const clampChatWidth = (pct: number): number =>
  Number.isFinite(pct) ? Math.round(Math.min(CHAT_WIDTH_MAX, Math.max(CHAT_WIDTH_MIN, pct)) * 10) / 10 : CHAT_WIDTH_DEFAULT

function readChatWidth(): number {
  try {
    const saved = localStorage.getItem(CHAT_WIDTH_KEY)
    return saved ? clampChatWidth(Number(saved)) : CHAT_WIDTH_DEFAULT
  } catch {
    return CHAT_WIDTH_DEFAULT
  }
}

const TERMINAL_OPEN_KEY = 'vibeapp.terminalOpen'
const TERMINAL_HEIGHT_KEY = 'vibeapp.terminalHeight'
const TERMINAL_HEIGHT_DEFAULT = 240
const TERMINAL_HEIGHT_MIN = 90

function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writePref(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Only a remembered preference; fine to lose.
  }
}

function readPreviewPref(): boolean {
  try {
    return localStorage.getItem(PREVIEW_PREF_KEY) !== 'false'
  } catch {
    return true
  }
}

function ChatView({ project, onBack, onOpenHistory, onOpenMemory, onError, thinkingLabel }: ChatViewProps) {
  const [items, setItems] = useState<ChatItem[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  /** Messages typed while a request runs, waiting to go after it (kept by the main process, shared by every screen). */
  const [queue, setQueue] = useState<QueueState>({ items: [], paused: null })
  /** A to-do being done in the background, in a copy of the project (one per project). */
  const [background, setBackground] = useState<BackgroundJob | null>(null)
  /** When the request now running started (as seen here), and Claude's live token counts per turn. */
  const [busySince, setBusySince] = useState(0)
  const [liveTurns, setLiveTurns] = useState<Record<number, LiveTokens>>({})
  useEffect(() => {
    if (!busy) return
    setBusySince(Date.now())
    setLiveTurns({})
  }, [busy])
  // A queue: two destructive commands can be pending at once, and each one
  // leaves Claude waiting until it's answered.
  const [confirmations, setConfirmations] = useState<ConfirmationRequest[]>([])
  const confirmation = confirmations[0] ?? null
  const [hasChanges, setHasChanges] = useState(false)
  const [goNutz, setGoNutz] = useState(false)
  // The pane beside the chat (when showPreview is on): the live preview or the Notes tab.
  const [showPreview, setShowPreview] = useState(readPreviewPref)
  const [sidePane, setSidePaneState] = useState<SidePane>(readSidePref)
  // On a phone there's room for one pane at a time: the chat or the side pane.
  const phone = usePhone()
  // On a phone the project's buttons fold into a ⋯ list, so the header is one line.
  const [moreOpen, setMoreOpen] = useState(false)
  const moreRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!moreOpen) return
    const close = (e: PointerEvent): void => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [moreOpen])
  // Not a phone, but the buttons don't fit on the line (an iPad, a narrow window): ⋯ as well.
  const crowded = useCompactWhenCrowded(moreRef, !phone)
  const headerCompact = phone || crowded
  useEffect(() => {
    if (!headerCompact) setMoreOpen(false)
  }, [headerCompact])
  const [phonePane, setPhonePane] = useState<'chat' | 'preview'>('chat')
  // On a computer: how wide the chat is beside the side pane, and either side folded away.
  const [chatWidth, setChatWidthState] = useState(readChatWidth)
  const [collapsed, setCollapsed] = useState<'chat' | 'side' | null>(null)
  const [resizing, setResizing] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)
  const setChatWidth = useCallback((pct: number) => {
    const next = clampChatWidth(pct)
    setChatWidthState(next)
    try {
      localStorage.setItem(CHAT_WIDTH_KEY, String(next))
    } catch {
      // Only a remembered preference; fine to lose.
    }
  }, [])
  const startResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return
      const body = bodyRef.current
      if (!body) return
      e.preventDefault()
      const handle = e.currentTarget
      handle.setPointerCapture(e.pointerId)
      setResizing(true)
      setCollapsed(null)
      const move = (ev: PointerEvent): void => {
        const rect = body.getBoundingClientRect()
        if (rect.width > 0) setChatWidth(((ev.clientX - rect.left) / rect.width) * 100)
      }
      const end = (): void => {
        setResizing(false)
        handle.removeEventListener('pointermove', move)
        handle.removeEventListener('pointerup', end)
        handle.removeEventListener('pointercancel', end)
      }
      handle.addEventListener('pointermove', move)
      handle.addEventListener('pointerup', end)
      handle.addEventListener('pointercancel', end)
    },
    [setChatWidth]
  )
  const resizeByKey = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const step = e.shiftKey ? 10 : 2
      if (e.key === 'ArrowLeft') setChatWidth(chatWidth - step)
      else if (e.key === 'ArrowRight') setChatWidth(chatWidth + step)
      else if (e.key === 'Home') setChatWidth(CHAT_WIDTH_DEFAULT)
      else return
      e.preventDefault()
      setCollapsed(null)
    },
    [chatWidth, setChatWidth]
  )
  // The command line under the preview / notes: folded away or open, and how tall.
  const sideRef = useRef<HTMLDivElement>(null)
  const [terminalOpen, setTerminalOpenState] = useState(() => readPref(TERMINAL_OPEN_KEY) === 'true')
  const [terminalHeight, setTerminalHeightState] = useState(() => Number(readPref(TERMINAL_HEIGHT_KEY)) || TERMINAL_HEIGHT_DEFAULT)
  const [termResizing, setTermResizing] = useState(false)
  const setTerminalOpen = useCallback((open: boolean) => {
    setTerminalOpenState(open)
    writePref(TERMINAL_OPEN_KEY, String(open))
  }, [])
  const startTerminalResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!terminalOpen || e.button !== 0 || (e.target as HTMLElement).closest('button')) return
      const column = sideRef.current
      if (!column) return
      e.preventDefault()
      const bar = e.currentTarget
      bar.setPointerCapture(e.pointerId)
      setTermResizing(true)
      const move = (ev: PointerEvent): void => {
        const rect = column.getBoundingClientRect()
        // Room left for the preview above it, and at least a few lines of terminal.
        const height = Math.round(Math.min(rect.height - 120, Math.max(TERMINAL_HEIGHT_MIN, rect.bottom - ev.clientY)))
        setTerminalHeightState(height)
      }
      const end = (): void => {
        setTermResizing(false)
        bar.removeEventListener('pointermove', move)
        bar.removeEventListener('pointerup', end)
        bar.removeEventListener('pointercancel', end)
        setTerminalHeightState((h) => {
          writePref(TERMINAL_HEIGHT_KEY, String(h))
          return h
        })
      }
      bar.addEventListener('pointermove', move)
      bar.addEventListener('pointerup', end)
      bar.addEventListener('pointercancel', end)
    },
    [terminalOpen]
  )
  // A to-do sent to Plan mode: ticked off once its approved plan has been built.
  const planTodo = useRef<string | null>(null)
  // Ask: answer a question without changing anything. Build: the normal coding flow.
  // Build: work on the project. Plan: propose a plan to approve first. Ask: answer, change nothing.
  const [mode, setModeState] = useState<ChatMode>(readModePref)
  const askMode = mode === 'ask'
  const setMode = useCallback((next: ChatMode) => {
    setModeState(next)
    try {
      localStorage.setItem(MODE_PREF_KEY, next)
    } catch {
      // a remembered preference only
    }
  }, [])
  // How big this project's Claude conversation is now (tokens re-read on every Build step).
  const [contextTokens, setContextTokens] = useState(0)
  // Where auto-compact kicks in, for the context meter.
  const [compactAt, setCompactAt] = useState<{ auto: boolean; tokens: number }>({ auto: true, tokens: 120_000 })
  // The size the "this chat has grown" note was hidden at (per project, on this device).
  const [noteHiddenAt, setNoteHiddenAt] = useState<number | null>(() => readNoteHidden(project.id))
  const hideNote = useCallback(
    (tokens: number | null) => {
      setNoteHiddenAt(tokens)
      try {
        if (tokens) localStorage.setItem(noteKey(project.id), String(tokens))
        else localStorage.removeItem(noteKey(project.id))
      } catch {
        // a remembered preference only
      }
    },
    [project.id]
  )
  // Opening a chat shows its recent requests; this loads the whole log.
  const [showAllHistory, setShowAllHistory] = useState(false)
  const [rotating, setRotating] = useState(false)
  const [refreshToken, setRefreshToken] = useState(0)
  const [picking, setPicking] = useState(false)
  const [picked, setPicked] = useState<PickedElement | null>(null)
  const [problem, setProblem] = useState<PreviewProblem | null>(null)
  const [problemExpanded, setProblemExpanded] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [dialog, setDialog] = useState<'secrets' | 'publish' | 'deploy' | 'schedules' | null>(null)
  const [scheduleFocus, setScheduleFocus] = useState<string | undefined>(undefined)
  const [stopping, setStopping] = useState(false)
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([])
  const [dragging, setDragging] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [leaks, setLeaks] = useState<SecretLeak[] | null>(null)
  // A message that looked like it contained an API key, waiting on the user.
  const [pendingSecret, setPendingSecret] = useState<{
    text: string
    element?: PickedElement
    images: PendingImage[]
    found: (DetectedSecret & { saveAs: string })[]
  } | null>(null)
  const busyRef = useRef(false)
  busyRef.current = busy
  const dismissedProblems = useRef(new Set<string>())
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    window.vibe.chat.isGoNutzMode(project.id).then(setGoNutz)
  }, [project.id])

  const setSideOpen = useCallback((open: boolean) => {
    setShowPreview(open)
    try {
      localStorage.setItem(PREVIEW_PREF_KEY, String(open))
    } catch {
      // Only a remembered preference; fine to lose.
    }
  }, [])

  const setSidePane = useCallback((pane: SidePane) => {
    setSidePaneState(pane)
    try {
      localStorage.setItem(SIDE_PREF_KEY, pane)
    } catch {
      // Only a remembered preference; fine to lose.
    }
  }, [])

  /** The Preview and Notes buttons: open that pane, or close it if it's already showing. */
  const toggleSide = useCallback(
    (pane: SidePane) => {
      if (showPreview && sidePane === pane && collapsed !== 'side') {
        setSideOpen(false)
        setCollapsed(null)
      } else {
        // A folded-away side pane opens again rather than closing.
        if (collapsed === 'side') setCollapsed(null)
        setSidePane(pane)
        setSideOpen(true)
      }
    },
    [showPreview, sidePane, collapsed, setSideOpen, setSidePane]
  )

  const handleGoNutzChange = useCallback(
    async (enabled: boolean) => {
      await window.vibe.chat.setGoNutzMode(project.id, enabled)
      setGoNutz(enabled)
    },
    [project.id]
  )

  const refreshHasChanges = useCallback(() => {
    window.vibe.git.hasChanges(project.path).then(setHasChanges)
  }, [project.path])

  useEffect(() => {
    refreshHasChanges()
  }, [refreshHasChanges])

  const applyEvent = useCallback(
    (event: VibeEvent, isReplay = false) => {
      setItems((prev) => {
        switch (event.type) {
          case 'assistant_text':
            return [...prev, { kind: 'assistant_text', text: event.text }]
          case 'tool_call':
            // Plan bookkeeping isn't work on the project: the plan card shows it.
            if (
              event.name === 'mcp__vibe_tools__plan_progress' ||
              ((event.name === 'Write' || event.name === 'Read' || event.name === 'Edit') &&
                /[\\/]\.claude[\\/]plans[\\/]/.test(String((event.input as { file_path?: string })?.file_path ?? '')))
            ) {
              return prev
            }
            if (event.parentToolUseId) {
              // A helper agent's step: shown inside the card that started it.
              return prev.map((item) =>
                item.kind === 'tool' && item.toolUseId === event.parentToolUseId
                  ? {
                      ...item,
                      substeps: [
                        ...(item.substeps ?? []),
                        { toolUseId: event.toolUseId, label: event.friendlyLabel, status: 'running' as const }
                      ].slice(-60)
                    }
                  : item
              )
            }
            return [
              ...prev,
              {
                kind: 'tool',
                toolUseId: event.toolUseId,
                label: event.friendlyLabel,
                status: 'running',
                isDelegation: HANDOFF_TOOLS.has(event.name),
                agent: handoffAgent(event.name, event.input),
                startedAt: Date.now()
              }
            ]
          case 'tool_result':
            if (event.parentToolUseId) {
              return prev.map((item) =>
                item.kind === 'tool' && item.toolUseId === event.parentToolUseId
                  ? {
                      ...item,
                      substeps: item.substeps?.map((s) =>
                        s.toolUseId === event.toolUseId ? { ...s, status: event.ok ? ('ok' as const) : ('error' as const) } : s
                      )
                    }
                  : item
              )
            }
            return prev.map((item) =>
              item.kind === 'tool' && item.toolUseId === event.toolUseId
                ? { ...item, status: event.ok ? 'ok' : 'error', summary: event.summary }
                : item
            )
          case 'delegation_activity': {
            const target = [...prev]
              .map((item, idx) => ({ item, idx }))
              .reverse()
              .find(({ item }) => item.kind === 'tool' && item.isDelegation && item.status === 'running')?.idx
            if (target === undefined) return prev
            return prev.map((item, idx) => {
              if (idx !== target || item.kind !== 'tool') return item
              const steps = item.activity ?? []
              const at = steps.findIndex((s) => s.id === event.activity.id)
              const next = at === -1 ? [...steps, event.activity] : steps.map((s, i) => (i === at ? event.activity : s))
              return { ...item, activity: next.slice(-150) }
            })
          }
          case 'delegation_progress': {
            // Progress events aren't correlated to a toolUseId, so attach to
            // the most recent still-running delegation card.
            const lastRunningIndex = [...prev]
              .map((item, idx) => ({ item, idx }))
              .reverse()
              .find(({ item }) => item.kind === 'tool' && item.isDelegation && item.status === 'running')?.idx
            if (lastRunningIndex === undefined) return prev
            // A routed hand-off names its agent when Starwright picks it (or passes it on).
            const routedTo = agentOfRoutedNote(event.note)
            // Building a plan: the step under way gets the agent too, for the plan card.
            const planAt = routedTo ? prev.findLastIndex((item) => item.kind === 'plan' && item.status === 'approved') : -1
            const planItem = planAt === -1 ? undefined : prev[planAt]
            const doing =
              planItem?.kind === 'plan' && !planItem.finished
                ? Math.max(0, ...Object.entries(planItem.progress).filter(([, s]) => s === 'doing').map(([n]) => Number(n)))
                : 0
            return prev.map((item, idx) =>
              idx === lastRunningIndex && item.kind === 'tool'
                ? { ...item, progressNote: event.note, ...(routedTo ? { agent: routedTo, member: memberOfRoutedNote(event.note) } : {}) }
                : idx === planAt && item.kind === 'plan' && doing && routedTo
                  ? { ...item, agents: { ...item.agents, [doing]: routedTo } }
                  : item
            )
          }
          case 'error':
            if (!isReplay) onError(event.message)
            return [...prev, { kind: 'error', message: event.message }]
          case 'task_progress':
            if (event.note === 'mcp_config_reloaded') {
              return [...prev, { kind: 'notice', text: 'Reloaded MCP tools from .mcp.json' }]
            }
            return prev
          case 'route':
            return [...prev, { kind: 'route', label: event.label, reason: event.reason, detail: event.detail }]
          case 'secret_leak':
            if (!isReplay) setLeaks(event.leaks)
            return prev
          case 'review_started':
            return [...prev, { kind: 'review', status: 'running', by: event.by, of: event.of }]
          case 'request_check':
            return [...prev, { kind: 'notice', text: '☑️ Checking the work against your request, point by point…' }]
          case 'checks': {
            const running = prev.findLastIndex((item) => item.kind === 'notice' && item.checks && item.text.startsWith('🧪 Checking'))
            const rest = running === -1 ? prev : prev.filter((_, i) => i !== running)
            if (event.phase === 'running') return [...rest, { kind: 'notice', checks: true, text: "🧪 Checking Claude's changes (script syntax, JSON, the project's tests)…" }]
            if (event.ok === null || event.ok === undefined) return rest
            const what = (event.summary ?? '').replace(/^checks (passed|FAILED): /, '')
            const text = event.ok
              ? `🧪 ${event.afterFix ? "After Claude's fix the checks pass" : "Checks on Claude's changes passed"}: ${what}.`
              : event.fixing
                ? "🧪 The checks failed after Claude's changes, so Claude is fixing it."
                : `🧪 The checks still fail after Claude's fix. Have a look, or ask Claude to.`
            return [...rest, { kind: 'notice', checks: true, text, ...(event.ok ? {} : { details: what, detailsLabel: 'What failed' }) }]
          }
          case 'handoff_left':
            return [...prev, { kind: 'handoff_left', id: event.id, agent: event.agent, before: event.before, after: event.after, files: event.files }]
          case 'handoff_cleanup':
            return prev.map((item) =>
              item.kind === 'handoff_left' && item.id === event.id ? { ...item, state: event.action, kept: event.kept, working: false } : item
            )
          case 'review_result': {
            const result: ChatItem = {
              kind: 'review',
              status: event.ok ? 'done' : 'error',
              summary: event.summary,
              findings: event.findings,
              fixing: event.fixing,
              by: event.by,
              of: event.of
            }
            const runningIndex = prev.findLastIndex((item) => item.kind === 'review' && item.status === 'running')
            return runningIndex === -1
              ? [...prev, result]
              : prev.map((item, i) => (i === runningIndex ? result : item))
          }
          case 'usage':
            return [
              ...prev,
              {
                kind: 'usage',
                text: [
                  `${event.steps} step${event.steps === 1 ? '' : 's'}`,
                  `${compactCount(event.fresh)} new`,
                  `${compactCount(event.cached)} cached`,
                  `${compactCount(event.output)} written`
                ].join(' · ')
              }
            ]
          case 'plan_proposed':
            return [
              ...prev,
              { kind: 'plan', toolUseId: event.toolUseId, plan: event.plan, steps: event.steps, status: 'pending', progress: {}, by: event.by }
            ]
          case 'plan_finished': {
            const at = prev.findLastIndex((item) => item.kind === 'plan' && item.status === 'approved')
            if (at === -1) return prev
            const finished = { total: event.total, tracked: event.tracked, stopped: event.stopped }
            return prev.map((item, i) => (i === at && item.kind === 'plan' ? { ...item, finished } : item))
          }
          case 'deploy_result':
            return [
              ...prev,
              {
                kind: 'notice',
                text: event.ok
                  ? `🚀 Deployed with the Deploy button ("${event.name}", ${event.seconds}s).${event.detail ? ` ${event.detail}.` : ''}`
                  : `🚀 Deploy ${event.stopped ? 'stopped' : `failed at "${event.failedStep}"`}${event.rolledBack ? '; the previous version was put back' : ''}.${event.detail ? ` ${event.detail}` : ''}`
              }
            ]
          case 'deploy_recipe_ready':
            return [...prev, { kind: 'deploy_ready', name: event.name, steps: event.steps }]
          case 'scheduled_run': {
            const notice: ChatItem = { kind: 'notice', text: `⏰ Scheduled: "${event.name}" (${event.what})` }
            // Reopened, the request's own message follows from the history; live, it's added here.
            if (isReplay || !event.text) return [...prev, notice]
            setBusy(true)
            return [...prev, notice, { kind: 'user_text', text: event.text }]
          }
          case 'background': {
            const who = event.agent === 'api' ? 'The API model' : 'Codex'
            // The review's verdict leads (its first line in the message, its findings with the report).
            const reviewLine = event.review ? ` ${event.review.split('\n')[0]}` : ''
            const fullReport = [event.review, event.report?.trim() ? `${who}'s report:\n${event.report.trim()}` : ''].filter(Boolean).join('\n\n')
            const report = fullReport ? { details: fullReport, detailsLabel: event.review ? `The review and ${who}'s report` : `${who}'s report` } : {}
            switch (event.phase) {
              case 'started':
                return [
                  ...prev,
                  { kind: 'notice', text: `🌙 ${who} is doing "${event.text}" in the background, in a copy of the project. Carry on; it comes in here when it's done.` }
                ]
              case 'applied': {
                const files = event.files ?? []
                const list = files.slice(0, 6).map((f) => f.path).join(', ') + (files.length > 6 ? ` and ${files.length - 6} more` : '')
                const notice: ChatItem = {
                  kind: 'notice',
                  text: `🌙 ${who} finished "${event.text}" in the background and it's in: ${files.length} file${files.length === 1 ? '' : 's'} changed${list ? ` (${list})` : ''}. Undo on the message above takes out only this.${reviewLine}`,
                  ...report
                }
                // Reopened, the message (with its Undo) comes from the history; live, it's added here.
                if (isReplay) return [...prev, notice]
                refreshHasChanges()
                setRefreshToken((t) => t + 1)
                return [...prev, { kind: 'user_text', text: event.message ?? `🌙 ${event.text}`, snapshot: event.snapshot }, notice]
              }
              case 'clash':
                return [...prev, { kind: 'background_clash', id: event.id, text: event.text, agent: who, clash: event.clash ?? [] }]
              case 'nothing':
                return [...prev, { kind: 'notice', text: `🌙 ${who} finished "${event.text}" with nothing to change.${event.message ? ` ${event.message}` : ''}`, ...report }]
              case 'failed':
                return [
                  ...prev,
                  {
                    kind: 'notice',
                    text: `🌙 ${who} couldn't finish "${event.text}" in the background, so nothing was brought in and the to-do is still on the list.${event.message ? ` ${event.message}` : ''}`,
                    ...report
                  }
                ]
              case 'stopped':
                return [...prev, { kind: 'notice', text: `🌙 Stopped "${event.text}" in the background; its work was dropped.` }]
              case 'discarded':
                return [...prev, { kind: 'notice', text: `🌙 Dropped what ${who} did for "${event.text}"; nothing was brought in.`, ...report }]
              default:
                return prev
            }
          }
          case 'queued_run':
            // Reopened, the message itself follows from the history; live, it's added here.
            if (isReplay) return prev
            setBusy(true)
            return [
              ...prev,
              {
                kind: 'user_text',
                text: event.text,
                attachment: event.pointedAt ? 'the part you pointed at' : undefined,
                documents: event.documents
              }
            ]
          case 'ask_rerouted':
            // The build request that follows is running now (live); reopened, it follows from the history.
            if (!isReplay) setBusy(true)
            return [...prev, { kind: 'notice', text: '⚡ Answering that needs a command run, so it went on as a build request.' }]
          case 'schedule_note':
          case 'github_note':
          case 'note':
            return [...prev, { kind: 'notice', text: event.text }]
          case 'schedule_ready':
            return [...prev, { kind: 'schedule_ready', scheduleId: event.scheduleId, name: event.name, summary: event.summary }]
          case 'plan_suggested': {
            // Only meaningful at the moment it's asked; the question isn't repeated when the chat is reopened.
            if (isReplay) return prev
            setBusy(false)
            // The message will be added again by whichever answer is picked.
            const last = prev.findLastIndex((item) => item.kind === 'user_text' && item.text === event.text)
            const without = last === -1 ? prev : prev.filter((_, i) => i !== last)
            return [...without, { kind: 'plan_suggestion', text: event.text }]
          }
          case 'plan_left':
            // The switch shows what's really in effect, for the rest of this request and the next message.
            if (!isReplay) setMode('build')
            return [...prev, { kind: 'notice', text: `Left Plan mode with your OK, and switched to Build: ${event.what}` }]
          case 'plan_decided':
            return prev.map((item) =>
              item.kind === 'plan' && item.toolUseId === event.toolUseId ? { ...item, status: event.decision } : item
            )
          case 'plan_progress': {
            const at = prev.findLastIndex((item) => item.kind === 'plan' && item.status === 'approved')
            if (at === -1) return prev
            return prev.map((item, i) =>
              i === at && item.kind === 'plan' ? { ...item, progress: { ...item.progress, [event.step]: event.status } } : item
            )
          }
          case 'compacting':
            return [
              ...prev,
              { kind: 'notice', text: 'Compacting the conversation to keep it fast…' }
            ]
          case 'session_compacted':
            // The real size (summary plus Claude's instructions) is known after the next message.
            if (!isReplay) {
              setContextTokens(0)
              // A fresh start: the size note may come back when it's big again.
              hideNote(null)
            }
            return [
              ...prev,
              {
                kind: 'notice',
                text: `Compacted the conversation: about ${compactCount(event.before)} tokens of history (with Claude's instructions) became a summary of about ${compactCount(event.after)}${
                  event.trigger === 'auto' ? ' (Claude Code did this on its own, near its limit; memory was saved first)' : ''
                }. The full history is still searchable.`
              }
            ]
          case 'session_rotated':
            return [
              ...prev,
              {
                kind: 'notice',
                text: `Started a fresh Claude session to keep things fast (the last one had grown to about ${compactCount(event.contextTokens)} tokens). Memory and a summary of the conversation carried over.`,
                details: event.summary
              }
            ]
          case 'claude_limit':
            return [
              ...prev,
              {
                kind: 'notice',
                text: event.why === 'outage' ? "Claude's service isn't answering right now." : `Claude's plan limit was reached${event.resetsAt ? ` (it resets at ${formatClock(event.resetsAt)})` : ''}.`
              }
            ]
          case 'takeover_started':
            if (!isReplay) setBusy(true)
            return [
              ...prev,
              {
                kind: 'notice',
                text: (() => {
                  const who = event.name ?? { codex: 'Codex', api: 'the API model', cline: 'Cline', local: 'the local model' }[event.by ?? 'codex']
                  const Who = who[0].toUpperCase() + who.slice(1)
                  if (event.insteadOf) return `${event.insteadOf[0].toUpperCase()}${event.insteadOf.slice(1)} is set to lead but can't right now, so ${who} is leading this request.`
                  if (event.why === 'chosen') return `${Who} is leading this request (change who leads in the equalizer at the top).`
                  if (event.why === 'signed-out') return `Claude isn't signed in, so ${who} is handling this directly (sign in under Settings → Accounts to have Claude lead).`
                  if (event.why === 'outage') return `Claude's service isn't answering, so ${who} is handling this directly. Claude is tried again in a few minutes.`
                  return event.why === 'faders'
                    ? `Claude's fader is at Off, so ${who} is handling this directly (change it in the equalizer at the top).`
                    : `Claude is out${event.resetsAt ? ` until ${formatClock(event.resetsAt)}` : ''}. ${who[0].toUpperCase()}${who.slice(1)} is handling this directly.`
                })()
              }
            ]
          case 'takeover_offer':
            if (isReplay) {
              return [...prev, { kind: 'notice', text: 'Claude is out. This request was waiting for you to let another agent handle it.' }]
            }
            setBusy(false)
            return [...prev, { kind: 'offer', text: event.text, resetsAt: event.resetsAt }]
          case 'stopped':
            // Stop also cancelled any open prompts or questions.
            if (!isReplay) setConfirmations([])
            return [...prev, { kind: 'notice', text: '⏹ Stopped.' }]
          case 'turn_complete':
            if (!isReplay) {
              setBusy(false)
              refreshHasChanges()
              setRefreshToken((t) => t + 1)
              window.vibe.chat.contextSize(project.id).then(setContextTokens).catch(() => undefined)
            }
            return prev
          default:
            return prev
        }
      })
    },
    [refreshHasChanges, onError, project.id, hideNote]
  )

  useEffect(() => {
    window.vibe.chat.contextSize(project.id).then(setContextTokens).catch(() => undefined)
    setNoteHiddenAt(readNoteHidden(project.id))
  }, [project.id])

  // The equalizer settings, so a plan's hand-off steps can say who they'd likely go to.
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const likely = useCallback(
    (difficulty: TaskDifficulty): string | null => {
      if (!settings) return null
      // The project's own equalizer settings, when it has them.
      const route = likelyHelper(difficulty, withProjectWork(settings, project.work), { codex: true, api: settings.apiHandoffs && (!!settings.apiModel || teamOf(settings).some((a) => a.on && a.via === 'api')), local: settings.localHandoffs })
      return route ? ({ codex: 'Codex', api: 'API model', local: 'Local model' } as const)[route] : null
    },
    [settings, project.work]
  )

  useEffect(() => {
    const apply = (s: AppSettings): void => {
      setCompactAt({ auto: s.autoCompact, tokens: s.rotateAtTokens || 120_000 })
      setSettings(s)
    }
    window.vibe.settings.get().then(apply).catch(() => undefined)
    return window.vibe.settings.onChanged(apply)
  }, [])

  useEffect(() => {
    let cancelled = false
    // A long project's log runs to tens of thousands of entries (every Codex step is saved).
    // Only the recent requests are fetched and replayed, with a button for the rest: loading the
    // whole log made a big project slow to open, and a phone downloaded all of it every time.
    window.vibe.chat.loadRecent(project.id, showAllHistory ? 0 : REPLAY_REQUESTS).then(({ entries, earlier }) => {
      if (cancelled) return
      setItems(earlier > 0 ? [{ kind: 'older', hidden: earlier }] : [])
      // A question that went on as a build request is saved again by the build (with its Undo
      // snapshot): shown once, with the snapshot.
      let rerouted: string | null = null
      for (const entry of entries) {
        if (entry.direction === 'user' && entry.text && entry.text === rerouted) {
          rerouted = null
          const again = entry
          setItems((prev) => {
            const at = prev.findLastIndex((item) => item.kind === 'user_text' && item.text === again.text)
            if (at === -1) return prev
            return prev.map((item, i) => (i === at && item.kind === 'user_text' ? { ...item, snapshot: again.snapshot ?? item.snapshot } : item))
          })
          continue
        }
        if (entry.direction === 'user') rerouted = null
        if (entry.direction === 'event' && entry.event?.type === 'ask_rerouted') rerouted = entry.event.text
        if (entry.direction === 'user' && entry.text) {
          const item: ChatItem = {
            kind: 'user_text',
            text: entry.text,
            snapshot: entry.snapshot,
            attachment: entry.attachment,
            images: entry.images,
            documents: entry.documents
          }
          setItems((prev) => [...prev, item])
        } else if (entry.direction === 'event' && entry.event) {
          applyEvent(entry.event, true)
        }
      }
      // A review with no result was cut off (the app closed mid-review).
      setItems((prev) =>
        prev.map((item) =>
          item.kind === 'review' && item.status === 'running'
            ? { kind: 'review', status: 'error', summary: 'The review was interrupted.' }
            : item
        )
      )
      // Opened again while a request is still running (after Settings, or another project): show it
      // running, with Stop, rather than as finished. Its next events carry on from here.
      window.vibe.chat
        .busy(project.id)
        .then((running) => {
          if (!cancelled) setBusy(running)
        })
        .catch(() => undefined)
      // Opened again while the request was still being got ready for Claude (its Undo copy, how it's
      // routed, a compact): its message isn't in the saved chat yet, so it's shown from here.
      window.vibe.chat
        .starting(project.id)
        .then((text) => {
          if (cancelled || !text) return
          setItems((prev) => {
            const last = prev.findLast((item) => item.kind === 'user_text')
            return last?.kind === 'user_text' && last.text === text ? prev : [...prev, { kind: 'user_text', text }]
          })
        })
        .catch(() => undefined)
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, showAllHistory])

  // Tokens while the request runs: Claude's per turn (summed), a hand-off's on its card.
  useEffect(() => {
    return window.vibe.chat.onLive((projectId, update) => {
      if (projectId !== project.id) return
      if (update.kind === 'claude') {
        const { turn, read, written, steps } = update
        setLiveTurns((prev) => ({ ...prev, [turn]: { read, written, steps } }))
        return
      }
      const { read, written, steps } = update
      setItems((prev) => {
        const at = prev.findLastIndex((item) => item.kind === 'tool' && item.isDelegation && item.status === 'running')
        if (at === -1) return prev
        return prev.map((item, i) => (i === at && item.kind === 'tool' ? { ...item, tokens: { read, written, steps } } : item))
      })
    })
  }, [project.id])

  useEffect(() => {
    const unsubEvent = window.vibe.chat.onEvent((projectId, event) => {
      if (projectId === project.id) applyEvent(event)
    })
    const addConfirmations = (requests: ConfirmationRequest[]): void =>
      setConfirmations((prev) => [...prev, ...requests.filter((r) => !prev.some((p) => p.id === r.id))])
    // Pick up any that arrived while this chat wasn't open.
    window.vibe.chat.pendingConfirmations(project.id).then(addConfirmations)
    const unsubConfirm = window.vibe.chat.onConfirmationRequest((projectId, request) => {
      if (projectId === project.id) addConfirmations([request])
    })
    const unsubClosed = window.vibe.chat.onConfirmationClosed((projectId, id) => {
      if (projectId === project.id) setConfirmations((prev) => prev.filter((c) => c.id !== id))
    })
    return () => {
      unsubEvent()
      unsubConfirm()
      unsubClosed()
    }
  }, [project.id, applyEvent])

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight })
  }, [items])

  /** The last message sent, to send again whole when "Plan it first?" is answered (the question only has its text). */
  const lastSent = useRef<{ text: string; element?: PickedElement; images: PendingImage[] } | null>(null)
  const resend = (text: string): [string, PickedElement | undefined, PendingImage[]] =>
    lastSent.current?.text === text ? [text, lastSent.current.element, lastSent.current.images] : [text, undefined, []]

  const sendMessage = useCallback(
    async (
      text: string,
      element?: PickedElement,
      images: PendingImage[] = [],
      forceBuild = false,
      extra?: { mode?: 'build' | 'plan'; approvedPlan?: string; todoId?: string }
    ) => {
      // Plan mode (unless this is an answer to a plan, which says what it is itself).
      const sendExtra = extra ?? (mode === 'plan' && !forceBuild ? { mode: 'plan' as const } : undefined)
      const index = { value: -1 }
      setItems((prev) => {
        index.value = prev.length
        return [
          ...prev,
          {
            kind: 'user_text',
            text,
            attachment: element ? describePicked(element) : undefined,
            images: images.some(isPicture) ? images.filter(isPicture).map((img) => img.dataUrl) : undefined,
            documents: images.filter((f) => !isPicture(f)).map((f) => f.name)
          }
        ]
      })
      lastSent.current = { text, element, images }
      setBusy(true)
      setProblem(null)
      // Turned away (a document that can't be read, say): the message and its files go back in the box.
      const putBack = (): void => {
        if (!images.length) return
        setItems((prev) => prev.filter((item, i) => !(i === index.value && item.kind === 'user_text')))
        setInput((now) => now || text)
        setPendingImages((now) => (now.length ? now : images))
      }
      if (askMode && !forceBuild && !extra && !element && !images.some(isPicture)) {
        try {
          await window.vibe.chat.ask(project.id, project.path, text, images.map(toAttachment))
        } catch (err) {
          setBusy(false)
          onError(`Couldn't ask that: ${(err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`)
          putBack()
        }
        return
      }
      try {
        const { snapshot, thumbnails } = await window.vibe.chat.send(
          project.id,
          project.path,
          text,
          element,
          images.map(toAttachment),
          forceBuild || !!sendExtra,
          sendExtra
        )
        // Swap the full-size local previews for the small saved thumbnails.
        setItems((prev) =>
          prev.map((item, i) =>
            i === index.value && item.kind === 'user_text'
              ? { ...item, snapshot, images: thumbnails.length ? thumbnails : item.images }
              : item
          )
        )
      } catch (err) {
        setBusy(false)
        onError(`Failed to send message: ${(err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`)
        putBack()
      }
    },
    [project, onError, askMode, mode]
  )

  // The line of waiting messages: loaded when the chat opens, then kept up to date from every screen.
  useEffect(() => {
    let cancelled = false
    setQueue({ items: [], paused: null })
    window.vibe.queue
      .list(project.id)
      .then((state) => {
        if (!cancelled) setQueue(state)
      })
      .catch(() => undefined)
    const unsubChanged = window.vibe.queue.onChanged((projectId, state) => {
      if (projectId === project.id) setQueue(state)
    })
    // A queued message started: give the message the chat shows its Undo point and picture thumbnails.
    const unsubSent = window.vibe.queue.onSent((projectId, text, result) => {
      if (projectId !== project.id) return
      setItems((prev) => {
        const at = prev.findLastIndex((item) => item.kind === 'user_text' && item.text === text && !item.snapshot)
        if (at === -1) return prev
        return prev.map((item, i) =>
          i === at && item.kind === 'user_text'
            ? { ...item, snapshot: result.snapshot, images: result.thumbnails?.length ? result.thumbnails : item.images }
            : item
        )
      })
    })
    return () => {
      cancelled = true
      unsubChanged()
      unsubSent()
    }
  }, [project.id])

  useEffect(() => {
    setBackground(null)
    window.vibe.background.get(project.id).then(setBackground).catch(() => undefined)
    return window.vibe.background.onChanged((projectId, job) => {
      if (projectId === project.id) setBackground(job)
    })
  }, [project.id])

  const resolveBackground = useCallback(
    (id: string, choice: BackgroundChoice) => {
      window.vibe.background
        .resolve(project.id, id, choice)
        .catch((err: Error) => onError(`Couldn't bring it in: ${err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`))
    },
    [project.id, onError]
  )

  /** Removes a failed hand-off's half-done changes, or puts them back. */
  const cleanUpHandoff = useCallback(
    (item: { id: string; agent: string; before: string; after: string }, action: 'removed' | 'restored') => {
      setItems((prev) => prev.map((it) => (it.kind === 'handoff_left' && it.id === item.id ? { ...it, working: true } : it)))
      window.vibe.handoff
        .cleanup(project.id, { id: item.id, agent: item.agent, before: item.before, after: item.after, action })
        .then(() => {
          refreshHasChanges()
          setRefreshToken((t) => t + 1)
        })
        .catch((err: Error) => {
          setItems((prev) => prev.map((it) => (it.kind === 'handoff_left' && it.id === item.id ? { ...it, working: false } : it)))
          onError(`Couldn't do that: ${err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`)
        })
    },
    [project.id, onError, refreshHasChanges]
  )

  /** Puts a message in line behind the request that's running (as Build, Plan or Ask, as chosen now). */
  const queueMessage = useCallback(
    async (text: string, element?: PickedElement, images: PendingImage[] = []) => {
      const queuedMode = askMode && !element && !images.some(isPicture) ? 'ask' : mode === 'plan' ? 'plan' : 'build'
      try {
        await window.vibe.queue.add(project.id, { text, mode: queuedMode, images: images.map(toAttachment), picked: element })
      } catch (err) {
        onError(`Couldn't queue that: ${(err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`)
        // Nothing lost: it goes back in the box.
        setInput((now) => now || text)
        setPendingImages((now) => (now.length ? now : images))
      }
    },
    [project.id, askMode, mode, onError]
  )

  const queueAction = useCallback(
    (what: string, run: () => Promise<void>) =>
      run().catch((err: Error) => onError(`Couldn't ${what}: ${err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`)),
    [onError]
  )

  // Moves this chat into a new Claude session seeded with a summary, so it stops re-reading everything.
  // Shrinks the conversation in place (after saving what only it knows).
  const handleCompact = useCallback(async () => {
    setRotating(true)
    setBusy(true)
    try {
      const result = await window.vibe.chat.compactNow(project.id, project.path)
      if (!result.ok) onError(result.message ?? "Couldn't compact the conversation.")
    } catch (err) {
      onError(`Couldn't compact the conversation: ${(err as Error).message}`)
    } finally {
      setRotating(false)
      setBusy(false)
    }
  }, [project.id, project.path, onError])

  const handleFreshSession = useCallback(async () => {
    if (
      hasChanges &&
      !window.confirm(
        "You have changes that aren't committed yet. A fresh session doesn't touch your files, but this is a good moment to press Checkpoint first. Continue anyway?"
      )
    ) {
      return
    }
    setRotating(true)
    try {
      const result = await window.vibe.chat.rotateNow(project.id, project.path)
      if (result.ok) setContextTokens(0)
      else onError(result.message ?? "Couldn't start a fresh session.")
    } catch (err) {
      onError(`Couldn't start a fresh session: ${(err as Error).message}`)
    } finally {
      setRotating(false)
    }
  }, [hasChanges, project.id, project.path, onError])

  const handleSend = useCallback(() => {
    const images = pendingImages
    const text = input.trim() || (images.length ? 'Take a look at this.' : '')
    if (!text) return
    setInput('')
    setPendingImages([])
    const element = picked ?? undefined
    setPicked(null)
    // Keys pasted into the chat would be sent to the AI and saved in the
    // transcript; offer to keep them in Secrets instead.
    const found = detectSecrets(text)
    if (found.length) {
      setPendingSecret({ text, element, images, found: found.map((f) => ({ ...f, saveAs: f.name })) })
      return
    }
    // While a request runs, it waits in line and goes after it.
    if (busy) void queueMessage(text, element, images)
    else sendMessage(text, element, images)
  }, [input, busy, picked, pendingImages, sendMessage, queueMessage])

  const addFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return
      try {
        const read = await Promise.all(files.map(readImageFile))
        // Base64 is a third bigger than the file.
        const size = (list: PendingImage[]): number => list.reduce((n, f) => n + f.dataUrl.length * 0.75, 0)
        if (read.some((f) => !isPicture(f)) && size([...pendingImages, ...read]) > MAX_TOGETHER_BYTES) throw new Error('Together those files are over 17 MB. Send them in separate messages.')
        if (pendingImages.length + read.length > 10) onError('A message can take 10 files, so the rest were left out.')
        setPendingImages((prev) => [...prev, ...read].slice(0, 10))
      } catch (err) {
        onError((err as Error).message)
      }
    },
    [onError, pendingImages]
  )

  const handleStop = useCallback(async () => {
    setStopping(true)
    try {
      await window.vibe.chat.stop(project.id)
    } catch (err) {
      onError(`Couldn't stop: ${(err as Error).message}`)
      setStopping(false)
    }
  }, [project.id, onError])

  // Stopping ends when the turn does.
  useEffect(() => {
    if (!busy) setStopping(false)
  }, [busy])

  const handleSaveDetectedSecrets = useCallback(async () => {
    if (!pendingSecret) return
    let text = pendingSecret.text
    try {
      for (const secret of pendingSecret.found) {
        const saved = await window.vibe.secrets.set(project.id, secret.saveAs, secret.value)
        text = text.split(secret.value).join(`[${saved.name}, saved in Starwright Secrets]`)
      }
    } catch (err) {
      onError((err as Error).message)
      return
    }
    setPendingSecret(null)
    if (busyRef.current) void queueMessage(text, pendingSecret.element, pendingSecret.images)
    else sendMessage(text, pendingSecret.element, pendingSecret.images)
  }, [pendingSecret, project.id, sendMessage, queueMessage, onError])

  const handleFixLeaks = useCallback(
    (message: string) => {
      setDialog(null)
      setLeaks(null)
      sendMessage(message)
    },
    [sendMessage]
  )

  const handleRestore = useCallback(
    async (snapshot: string, kind: 'undo' | 'redo', fromText?: string) => {
      if (busy || restoring) return
      setRestoring(true)
      try {
        const { redoSnapshot, changedFiles } = await window.vibe.chat.undo(project.path, snapshot, project.id, kind, fromText)
        const n = changedFiles.length
        const files = `${n} file${n === 1 ? '' : 's'}`
        const item: ChatItem =
          n === 0
            ? { kind: 'restore', text: 'Nothing to undo: no files have changed since then.' }
            : kind === 'undo'
              ? {
                  kind: 'restore',
                  text: `Undid changes to ${files}${fromText ? ` (back to before “${fromText.slice(0, 60)}${fromText.length > 60 ? '…' : ''}”)` : ''}.`,
                  restoreTo: redoSnapshot,
                  actionLabel: 'Redo'
                }
              : { kind: 'restore', text: `Redid changes to ${files}.`, restoreTo: redoSnapshot, actionLabel: 'Undo' }
        setItems((prev) => [...prev, item])
        refreshHasChanges()
        setRefreshToken((t) => t + 1)
      } catch (err) {
        onError(`Couldn't undo: ${(err as Error).message}`)
      } finally {
        setRestoring(false)
      }
    },
    [busy, restoring, project.path, refreshHasChanges, onError]
  )

  // Problems that show up while Claude is mid-edit are usually half-written
  // files; only surface ones that appear once it's done.
  const handleProblem = useCallback((next: PreviewProblem) => {
    if (busyRef.current || dismissedProblems.current.has(next.message)) return
    setProblem(next)
    setProblemExpanded(false)
  }, [])

  const handleFixProblem = useCallback(() => {
    if (!problem || busy) return
    const where = problem.source === 'page' ? 'Error in the page' : 'Output from the app’s server'
    sendMessage(
      `Something broke in the app preview. Please find the cause and fix it.\n\n${where}:\n${problem.message.slice(0, 4000)}`
    )
  }, [problem, busy, sendMessage])

  const dismissProblem = useCallback(() => {
    if (problem) dismissedProblems.current.add(problem.message)
    setProblem(null)
  }, [problem])

  /** The Files pane's "Mention in chat": the file's path goes in the message box, ready to ask about it. */
  const mentionFile = useCallback((path: string) => {
    const ref = /\s/.test(path) ? `\`${path}\`` : path
    setInput((prev) => `${prev}${!prev || /\s$/.test(prev) ? '' : ' '}${ref} `)
    // On a phone the chat is a separate pane: go back to it.
    setPhonePane('chat')
    setTimeout(() => inputRef.current?.focus(), 0)
  }, [])

  /** A plugin's panel put text in the message box (chat:draft): it waits there, not sent. */
  const draftFromPlugin = useCallback((text: string) => {
    setInput((prev) => (prev.trim() ? `${prev.replace(/\s+$/, '')}\n${text}` : text))
    setPhonePane('chat')
    setTimeout(() => inputRef.current?.focus(), 0)
  }, [])

  const handlePicked = useCallback((element: PickedElement) => {
    setPicked(element)
    // On a phone the chat is a separate pane: go back to it to type what should change.
    setPhonePane('chat')
    inputRef.current?.focus()
  }, [])

  const handleConfirmation = useCallback(
    (approved: boolean, answers?: QuestionAnswers) => {
      if (!confirmation) return
      window.vibe.chat.respondToConfirmation(project.id, confirmation.id, approved, answers)
      setConfirmations((prev) => prev.filter((c) => c.id !== confirmation.id))
      if (answers) {
        const text = Object.entries(answers)
          .map(([question, answer]) => `${question} → ${answer}`)
          .join('\n')
        setItems((prev) => [...prev, { kind: 'user_text', text }])
      }
    },
    [confirmation, project.id]
  )

  const handleCheckpoint = useCallback(
    async (message: string) => {
      await window.vibe.git.checkpoint(project.path, message)
      refreshHasChanges()
    },
    [project.path, refreshHasChanges]
  )

  const suggestMessage = useCallback(
    () => window.vibe.git.suggestMessage(project.path),
    [project.path]
  )

  return (
    <div className="chat-view">
      <div className={`chat-header${headerCompact ? ' compact' : ''}`} ref={moreRef}>
        <button onClick={onBack} title="Back to Projects" aria-label="Back to Projects">
          {phone ? '←' : <>&larr; Projects</>}
        </button>
        <span className="chat-project-name">{project.name}</span>
        {crowded && !phone && (
          // The side-pane switches stay out; the rest is in ⋯.
          <span className="chat-header-side">
            <button className={showPreview && sidePane === 'preview' ? 'active' : ''} onClick={() => toggleSide('preview')}>
              Preview
            </button>
            <button
              className={showPreview && sidePane === 'notes' ? 'active' : ''}
              onClick={() => toggleSide('notes')}
              title="This project's to-do list and notes"
            >
              📝 Notes
            </button>
            <button
              className={showPreview && sidePane === 'files' ? 'active' : ''}
              onClick={() => toggleSide('files')}
              title="This project's files, to look through"
            >
              📁 Files
            </button>
            <button
              className={showPreview && sidePane === 'plugins' ? 'active' : ''}
              onClick={() => toggleSide('plugins')}
              title="Plugins: dashboards and add-ons for this project, made by you, Claude or Codex"
            >
              🧩 Plugins
            </button>
          </span>
        )}
        {headerCompact && (
          <button
            className={`chat-more${moreOpen ? ' active' : ''}`}
            aria-expanded={moreOpen}
            aria-label="More: secrets, publish, deploy, schedules, memory, history"
            onClick={() => setMoreOpen((o) => !o)}
          >
            ⋯
          </button>
        )}
        <div
          className={`chat-header-actions${moreOpen ? ' open' : ''}`}
          data-scroll-x
          onClick={(e) => {
            // A plain button closes the list; Checkpoint and Go Nutz keep it while their dialog is open.
            const button = (e.target as HTMLElement).closest('button')
            if (headerCompact && button?.parentElement === e.currentTarget) setMoreOpen(false)
          }}
        >
          {!headerCompact && (
            <>
              <button className={showPreview && sidePane === 'preview' ? 'active' : ''} onClick={() => toggleSide('preview')}>
                Preview
              </button>
              <button
                className={showPreview && sidePane === 'notes' ? 'active' : ''}
                onClick={() => toggleSide('notes')}
                title="This project's to-do list and notes"
              >
                📝 Notes
              </button>
              <button
                className={showPreview && sidePane === 'files' ? 'active' : ''}
                onClick={() => toggleSide('files')}
                title="This project's files, to look through"
              >
                📁 Files
              </button>
              <button
                className={showPreview && sidePane === 'plugins' ? 'active' : ''}
                onClick={() => toggleSide('plugins')}
                title="Plugins: dashboards and add-ons for this project, made by you, Claude or Codex"
              >
                🧩 Plugins
              </button>
            </>
          )}
          <button onClick={() => setDialog('secrets')} title="API keys and passwords for this project">
            🔑 Secrets
          </button>
          <button onClick={() => setDialog('publish')} disabled={busy} title="Back this project up to GitHub">
            GitHub
          </button>
          <button onClick={() => setDialog('deploy')} title="Put this project live with its own deploy steps, with no AI">
            🚀 Deploy
          </button>
          <button
            onClick={() => {
              setScheduleFocus(undefined)
              setDialog('schedules')
            }}
            title="Run requests, the next to-do, Deploy or a site check on a schedule"
          >
            ⏰ Schedules
          </button>
          <button onClick={onOpenMemory} title="What Claude, Codex and the other agents remember about this project (what applies to every project is on the Global memory tab)">
            🧠 Memory
          </button>
          <button onClick={onOpenHistory}>History</button>
          <CheckpointButton
            hasChanges={hasChanges}
            onCheckpoint={handleCheckpoint}
            suggestMessage={suggestMessage}
          />
          <GoNutzToggle enabled={goNutz} onChange={handleGoNutzChange} />
        </div>
      </div>

      {goNutz && (
        <div className="go-nutz-banner">
          ⚡ Autopilot is on for this project: no confirmation prompts, no sandbox.
        </div>
      )}

      <GitHubSyncBanner project={project} busy={busy} onAskClaude={(text) => void sendMessage(text)} onError={onError} />


      {phone && (
        <div className="mobile-pane-switch chat-mode-switch" role="tablist" aria-label="Show">
          <button
            role="tab"
            aria-selected={phonePane === 'chat' || !showPreview}
            className={phonePane === 'chat' || !showPreview ? 'active' : ''}
            onClick={() => setPhonePane('chat')}
          >
            💬 Chat
          </button>
          {(['preview', 'notes', 'files', 'plugins'] as const).map((pane) => {
            const on = showPreview && phonePane === 'preview' && sidePane === pane
            return (
              <button
                key={pane}
                role="tab"
                aria-selected={on}
                className={on ? 'active' : ''}
                onClick={() => {
                  setSidePane(pane)
                  setSideOpen(true)
                  setPhonePane('preview')
                }}
              >
                {pane === 'preview' ? '👁 Preview' : pane === 'notes' ? '📝 Notes' : pane === 'files' ? '📁 Files' : '🧩 Plugins'}
              </button>
            )
          })}
        </div>
      )}

      <div
        ref={bodyRef}
        className={`chat-body${showPreview ? ' with-preview' : ''}${phone ? ` phone-pane-${showPreview ? phonePane : 'chat'}` : ''}${
          showPreview && !phone && collapsed ? ` collapsed-${collapsed}` : ''
        }${resizing ? ' resizing' : ''}`}
      >
        <div
          className={`chat-main${dragging ? ' dragging' : ''}`}
          style={showPreview && !phone && !collapsed ? { flexBasis: `${chatWidth}%` } : undefined}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes('Files')) return
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
          }}
          onDrop={(e) => {
            if (!e.dataTransfer.files.length) return
            e.preventDefault()
            setDragging(false)
            addFiles([...e.dataTransfer.files])
          }}
        >
          <div className="chat-log" ref={scrollRef}>
            {items.map((item, i) => (
              <div key={i} className={`chat-item chat-item-${item.kind}`}>
                {item.kind === 'user_text' && (
                  <>
                    {item.attachment && <span className="chat-attachment">📍 {item.attachment}</span>}
                    {item.images && item.images.length > 0 && (
                      <div className="chat-images">
                        {item.images.map((src, j) =>
                          src ? <img key={j} src={src} alt="" /> : <span key={j} className="chat-image-missing">🖼</span>
                        )}
                      </div>
                    )}
                    {item.documents && item.documents.length > 0 && (
                      <div className="chat-documents">
                        {item.documents.map((name, j) => (
                          <span key={j} className="chat-document" title={name}>📄 {name}</span>
                        ))}
                      </div>
                    )}
                    <p>{item.text}</p>
                    {item.snapshot && (
                      <button
                        className="chat-undo"
                        onClick={() => handleRestore(item.snapshot!, 'undo', item.text)}
                        disabled={busy || restoring}
                        title="Put your files back the way they were before this message"
                      >
                        ↩ Undo
                      </button>
                    )}
                  </>
                )}
                {item.kind === 'assistant_text' && <Markdown text={item.text} />}
                {item.kind === 'tool' && (
                  <div
                    className={`tool-card tool-card-${item.status} ${item.isDelegation ? 'tool-card-delegation' : ''}`}
                  >
                    <span className="tool-card-label" title={item.label}>
                      {shortenProjectPaths(item.label, project.path)}
                    </span>
                    {item.status === 'running' && (
                      <span className="tool-status">{item.progressNote ?? 'working…'}</span>
                    )}
                    {item.status === 'error' && <span className="tool-status">failed</span>}
                  </div>
                )}
                {item.kind === 'tool' && !!item.substeps?.length && (
                  <details className="substeps" open={item.status === 'running'}>
                    <summary>
                      {item.substeps.length} step{item.substeps.length === 1 ? '' : 's'} by this helper
                    </summary>
                    <ul>
                      {item.substeps.map((s) => (
                        <li key={s.toolUseId} className={`substep-${s.status}`}>
                          {s.status === 'ok' ? '✓' : s.status === 'error' ? '✗' : '…'}{' '}
                          {shortenProjectPaths(s.label, project.path)}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {item.kind === 'tool' && item.isDelegation && (
                  <CodexFeed
                    steps={item.activity ?? []}
                    running={item.status === 'running'}
                    startedAt={item.startedAt}
                    projectPath={project.path}
                    agent={item.member ? `${item.member} (${item.agent})` : item.agent}
                    tokens={item.tokens ? handoffTokensText(item.tokens) : undefined}
                  />
                )}
                {item.kind === 'error' && <p className="chat-error">{item.message}</p>}
                {item.kind === 'plan' && (
                  <PlanCard
                    plan={item.plan}
                    steps={item.steps}
                    status={item.status}
                    progress={item.progress}
                    agents={item.agents}
                    likely={likely}
                    by={item.by}
                    finished={item.finished}
                    busy={busy}
                    onApprove={() => {
                      void window.vibe.chat.planDecided(project.id, item.toolUseId, 'approved')
                      const todoId = planTodo.current ?? undefined
                      planTodo.current = null
                      sendMessage('✅ Approved the plan. Go ahead and build it.', undefined, [], true, { approvedPlan: item.plan, todoId })
                    }}
                    onRevise={(feedback) => {
                      void window.vibe.chat.planDecided(project.id, item.toolUseId, 'revised')
                      sendMessage(`Change the plan: ${feedback}`, undefined, [], true, { mode: 'plan' })
                    }}
                    onCancel={() => {
                      planTodo.current = null
                      void window.vibe.chat.planDecided(project.id, item.toolUseId, 'cancelled')
                    }}
                  />
                )}
                {item.kind === 'plan_suggestion' && (
                  <div className="plan-suggestion">
                    <p>
                      📋 <strong>This looks like a big request. Plan it first?</strong> Whoever leads will look around and
                      show you a plan to approve before anything changes.
                    </p>
                    <p className="plan-suggestion-text">“{item.text.length > 220 ? `${item.text.slice(0, 220)}…` : item.text}”</p>
                    <div className="plan-actions">
                      <button
                        className="plan-approve"
                        disabled={busy || item.used}
                        onClick={() => {
                          setItems((prev) => prev.map((it, idx) => (idx === i && it.kind === 'plan_suggestion' ? { ...it, used: true } : it)))
                          sendMessage(...resend(item.text), true, { mode: 'plan' })
                        }}
                      >
                        📋 Plan it
                      </button>
                      <button
                        disabled={busy || item.used}
                        onClick={() => {
                          setItems((prev) => prev.map((it, idx) => (idx === i && it.kind === 'plan_suggestion' ? { ...it, used: true } : it)))
                          sendMessage(...resend(item.text), true)
                        }}
                      >
                        🔨 Just build
                      </button>
                    </div>
                    <small className="settings-hint">You can change this in Settings (big requests).</small>
                  </div>
                )}
                {item.kind === 'older' && (
                  <button className="chat-inline-action" disabled={busy} onClick={() => setShowAllHistory(true)}>
                    Show {item.hidden} earlier request{item.hidden === 1 ? '' : 's'}
                  </button>
                )}
                {item.kind === 'deploy_ready' && (
                  <div className="plan-suggestion">
                    <p>
                      🚀 <strong>Deploy steps ready: {item.name}</strong> ({item.steps} step{item.steps === 1 ? '' : 's'}). Check them
                      once; after that the Deploy button runs them with no AI.
                    </p>
                    <div className="plan-actions">
                      <button className="plan-approve" onClick={() => setDialog('deploy')}>
                        Check the Deploy steps
                      </button>
                    </div>
                  </div>
                )}
                {item.kind === 'background_clash' && (
                  <div className="plan-suggestion">
                    <p>
                      🌙 <strong>{item.agent} finished "{item.text}", but you changed the same lines meanwhile</strong> in{' '}
                      {item.clash.join(', ') || 'some files'}. Which should win there? Everything that doesn't clash comes in either way, as
                      one change you can undo.
                    </p>
                    {background?.id === item.id && background.status === 'clash' ? (
                      <div className="plan-actions">
                        <button className="plan-approve" onClick={() => resolveBackground(item.id, 'background')}>
                          Use {item.agent}'s version
                        </button>
                        <button onClick={() => resolveBackground(item.id, 'mine')}>Keep mine</button>
                        <button onClick={() => resolveBackground(item.id, 'discard')}>Drop it all</button>
                      </div>
                    ) : (
                      <small className="settings-hint">Already dealt with.</small>
                    )}
                  </div>
                )}
                {item.kind === 'handoff_left' && (
                  <div className="plan-suggestion handoff-left">
                    <p>
                      ⚠ <strong>{item.agent} couldn't finish and left half-done changes</strong> in {item.files.slice(0, 8).join(', ')}
                      {item.files.length > 8 ? ` and ${item.files.length - 8} more` : ''}.{' '}
                      {item.state === 'removed'
                        ? `Removed: those files are as they were before it started.${item.kept?.length ? ` Left alone, because they changed again since: ${item.kept.join(', ')}.` : ''}`
                        : item.state === 'restored'
                          ? `Put back.${item.kept?.length ? ` Left alone, because they changed again since: ${item.kept.join(', ')}.` : ''}`
                          : 'Remove them? Only files still as it left them are put back; anything changed since is left alone.'}
                    </p>
                    <div className="plan-actions">
                      {item.state === 'removed' ? (
                        <button disabled={item.working || busy} onClick={() => cleanUpHandoff(item, 'restored')}>
                          Put them back
                        </button>
                      ) : (
                        <button className="plan-approve" disabled={item.working || busy} onClick={() => cleanUpHandoff(item, 'removed')}>
                          {item.state === 'restored' ? 'Remove them again' : 'Remove its changes'}
                        </button>
                      )}
                      {busy && !item.working && <small className="settings-hint">Once the request has finished.</small>}
                    </div>
                  </div>
                )}
                {item.kind === 'schedule_ready' && (
                  <div className="plan-suggestion">
                    <p>
                      ⏰ <strong>Schedule ready: {item.name}</strong> ({item.summary}). Check it and turn it on; until then it does
                      nothing.
                    </p>
                    <div className="plan-actions">
                      <button
                        className="plan-approve"
                        onClick={() => {
                          setScheduleFocus(item.scheduleId)
                          setDialog('schedules')
                        }}
                      >
                        Check the schedule
                      </button>
                    </div>
                  </div>
                )}
                {item.kind === 'notice' && (
                  <>
                    <p className="chat-notice">{item.text}</p>
                    {item.details && (
                      <details className="chat-notice-details">
                        <summary>{item.detailsLabel ?? 'What carried over (check it, and tell Claude if something is missing)'}</summary>
                        <p style={{ whiteSpace: 'pre-wrap' }}>{item.details}</p>
                      </details>
                    )}
                  </>
                )}
                {item.kind === 'offer' && (
                  <div className="review-card review-card-running">
                    <div className="review-card-header">
                      <span>
                        Claude is out{item.resetsAt ? ` until ${formatClock(item.resetsAt)}` : ''}. Let another agent handle this request? (Codex first)
                      </span>
                      <button
                        className="chat-inline-action"
                        disabled={item.used || busy}
                        onClick={() => {
                          setItems((prev) => prev.map((it, idx) => (idx === i && it.kind === 'offer' ? { ...it, used: true } : it)))
                          setBusy(true)
                          window.vibe.chat.takeover(project.id, project.path).catch(() => setBusy(false))
                        }}
                      >
                        {item.used ? 'Sent' : 'Let another agent do it'}
                      </button>
                    </div>
                  </div>
                )}
                {item.kind === 'usage' && (
                  <span
                    className="chat-usage"
                    title="What this step of the request used. New = text Claude had to process fresh; cached = reused from earlier steps (cheap); written = what Claude wrote."
                  >
                    {item.text}
                  </span>
                )}
                {item.kind === 'route' && (
                  <span
                    className="chat-route"
                    title={[item.detail, 'Smart model switching (change it in Settings)'].filter(Boolean).join('\n')}
                  >
                    ⚡ {item.label} · {item.reason}
                  </span>
                )}
                {item.kind === 'route' && item.label === 'Answered as a question' && !busy && (
                  <button
                    className="chat-inline-action"
                    title="Send this message to Claude as a normal build request instead"
                    onClick={() => {
                      const asked = [...items.slice(0, i)].reverse().find((it) => it.kind === 'user_text')
                      if (asked && asked.kind === 'user_text') sendMessage(asked.text, undefined, [], true)
                    }}
                  >
                    Do it in Build instead
                  </button>
                )}
                {item.kind === 'review' && (
                  <div className={`review-card review-card-${item.status}`}>
                    {item.status === 'running' && (
                      <div className="review-card-header">
                        <span>🔍 {startName(item.by ?? 'Codex')} is double-checking {item.of ?? 'Claude'}’s changes…</span>
                        <button className="chat-inline-action" onClick={() => window.vibe.chat.skipReview(project.id)}>
                          Skip review
                        </button>
                      </div>
                    )}
                    {item.status === 'error' && <span className="review-muted">{item.summary}</span>}
                    {item.status === 'done' && (
                      <>
                        <div className="review-card-header">
                          <span>
                            {item.findings?.length
                              ? `🔍 ${startName(item.by ?? 'Codex')} found ${item.findings.length} issue${item.findings.length === 1 ? '' : 's'}${item.fixing ? `, and ${item.of ?? 'Claude'} is fixing ${item.findings.length === 1 ? 'it' : 'them'}` : ''}`
                              : `✅ ${startName(item.by ?? 'Codex')} double-checked the changes`}
                          </span>
                        </div>
                        {item.summary && <p className="review-summary">{item.summary}</p>}
                        {!!item.findings?.length && (
                          <details>
                            <summary>Details</summary>
                            <ul className="review-findings">
                              {item.findings.map((f, j) => (
                                <li key={j}>
                                  <span className={`review-severity review-severity-${f.severity}`}>{f.severity}</span>
                                  <strong>{f.title}</strong>
                                  <span className="review-muted">
                                    {' '}
                                    {f.file}
                                    {f.line ? `:${f.line}` : ''}
                                  </span>
                                  <div className="review-muted">{f.detail}</div>
                                </li>
                              ))}
                            </ul>
                          </details>
                        )}
                      </>
                    )}
                  </div>
                )}
                {item.kind === 'restore' && (
                  <p className="chat-notice">
                    {item.text}
                    {item.restoreTo && (
                      <button
                        className="chat-inline-action"
                        onClick={() => handleRestore(item.restoreTo!, item.actionLabel === 'Redo' ? 'redo' : 'undo')}
                        disabled={busy || restoring}
                      >
                        {item.actionLabel}
                      </button>
                    )}
                  </p>
                )}
              </div>
            ))}
            {busy && <LiveLine label={thinkingLabel} since={busySince} turns={liveTurns} />}
          </div>

          {leaks && !busy && (
            <div className="problem-banner">
              <div className="problem-banner-header">
                <span>🔑 A secret key was written into your project files.</span>
                <div className="confirmation-actions">
                  <button
                    onClick={() =>
                      handleFixLeaks(
                        `A secret key ended up in project files:\n${leaks
                          .slice(0, 20)
                          .map((l) => `- ${l.file}:${l.line} (${l.what})`)
                          .join('\n')}\nMove it out: read it from an environment variable instead and delete the value from the file. If it isn't in Starwright's Secrets panel yet, tell me the name to add.`
                      )
                    }
                  >
                    Fix it
                  </button>
                  <button onClick={() => setLeaks(null)}>Dismiss</button>
                </div>
              </div>
              <pre>{leaks.slice(0, 5).map((l) => `${l.file}:${l.line} (${l.what})`).join('\n')}</pre>
            </div>
          )}

          {problem && !busy && (
            <div className="problem-banner">
              <div className="problem-banner-header">
                <span>⚠️ Something broke in your app.</span>
                <div className="confirmation-actions">
                  <button onClick={handleFixProblem}>Fix it</button>
                  <button onClick={() => setProblemExpanded(!problemExpanded)}>
                    {problemExpanded ? 'Hide' : 'Details'}
                  </button>
                  <button onClick={dismissProblem}>Dismiss</button>
                </div>
              </div>
              <pre className={problemExpanded ? 'expanded' : ''}>{problem.message}</pre>
            </div>
          )}

          {confirmation?.questions?.length ? (
            <QuestionCard
              key={confirmation.id}
              questions={confirmation.questions}
              onAnswer={(answers) => handleConfirmation(true, answers)}
              onSkip={() => handleConfirmation(false)}
            />
          ) : confirmation?.leavePlan ? (
            <div className="confirmation-banner leave-plan-banner" role="alertdialog" aria-label="Leave Plan mode?">
              <div>
                <strong>Claude wants to leave Plan mode and build.</strong>
                <div>
                  <em>What:</em> {confirmation.leavePlan.what}
                </div>
                <div>
                  <em>Why:</em> {confirmation.leavePlan.why}
                </div>
              </div>
              <div className="confirmation-actions">
                <button onClick={() => handleConfirmation(true)}>Switch to Build and allow</button>
                <button onClick={() => handleConfirmation(false)}>Keep planning</button>
              </div>
            </div>
          ) : confirmation && (
            <div className="confirmation-banner">
              <span>{confirmation.reason} Allow it?</span>
              <div className="confirmation-actions">
                <button onClick={() => handleConfirmation(true)}>Allow</button>
                <button onClick={() => handleConfirmation(false)}>Deny</button>
              </div>
            </div>
          )}

          {picked && (
            <div className="picked-chip">
              <span>📍 {describePicked(picked)}</span>
              <button onClick={() => setPicked(null)} title="Remove">
                ✕
              </button>
            </div>
          )}

          {pendingImages.length > 0 && (
            <div className="pending-images">
              {pendingImages.map((img, i) => (
                <div key={i} className={`pending-image${isPicture(img) ? '' : ' pending-document'}`} title={img.name}>
                  {isPicture(img) ? <img src={img.dataUrl} alt={img.name} /> : <span>📄 {img.name}</span>}
                  <button onClick={() => setPendingImages((prev) => prev.filter((_, j) => j !== i))} title="Remove">
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}

          {background && (
            <div className={`background-strip${background.status === 'clash' ? ' clash' : ''}`}>
              <span>
                🌙 {background.agent === 'api' ? 'The API model' : 'Codex'}{' '}
                {background.status === 'working'
                  ? `is doing "${background.text}" in the background.`
                  : background.status === 'reviewing'
                    ? `finished "${background.text}"; another agent is reviewing it.`
                    : background.status === 'fixing'
                      ? `is fixing what the review found in "${background.text}".`
                  : background.status === 'clash'
                    ? `finished "${background.text}": it clashes with your changes, so choose above.`
                    : background.status === 'bringing'
                      ? `finished "${background.text}"; bringing it in…`
                      : `finished "${background.text}"; it comes in when the current request is done.`}
              </span>
              {background.status !== 'bringing' && (
                <button
                  className="chat-inline-action"
                  title={['working', 'reviewing', 'fixing'].includes(background.status) ? 'Stop it and drop its work' : 'Drop its work'}
                  onClick={() => window.vibe.background.stop(project.id).catch((err: Error) => onError(err.message))}
                >
                  {['working', 'reviewing', 'fixing'].includes(background.status) ? '⏹ Stop' : 'Drop it'}
                </button>
              )}
            </div>
          )}

          <QueueList
            queue={queue}
            busy={busy}
            onEdit={(id, text) => queueAction('change it', () => window.vibe.queue.edit(project.id, id, text))}
            onRemove={(id) => void queueAction('remove it', () => window.vibe.queue.remove(project.id, id))}
            onMove={(id, by) => void queueAction('move it', () => window.vibe.queue.move(project.id, id, by))}
            onResume={() => void queueAction('resume', () => window.vibe.queue.resume(project.id))}
            onSendNow={(id) => void queueAction('send it', () => window.vibe.queue.sendNow(project.id, id))}
          />

          {!askMode &&
            !busy &&
            contextTokens >= noteThreshold() &&
            !(noteHiddenAt && contextTokens < noteHiddenAt + NOTE_RETURNS_AFTER) && (
            <div className="chat-cost-note">
              <span>
                💡 This chat has grown to about {compactCount(contextTokens)} tokens, and every Build message re-reads
                it. Compacting shrinks it in place (rules, procedures and the project brief are saved first); questions
                are cheaper still in Ask mode.
              </span>
              <button className="chat-inline-action" disabled={rotating} onClick={handleCompact}>
                {rotating ? 'Working…' : 'Compact now'}
              </button>
              <button className="chat-inline-action" onClick={() => setMode('ask')}>
                Switch to Ask
              </button>
              <button className="chat-inline-action" disabled={rotating} onClick={handleFreshSession}>
                {rotating ? 'Starting…' : 'Start a fresh session'}
              </button>
              <button
                className="chat-inline-action chat-cost-note-hide"
                title="Hide this until the chat grows a lot more (the meter by Build / Plan / Ask keeps showing the size)"
                aria-label="Hide this note"
                onClick={() => hideNote(contextTokens)}
              >
                ✕
              </button>
            </div>
          )}

          <div className="chat-compose-bar">
          <div className="chat-mode-switch" role="group" aria-label="Message type">
            <button
              className={mode === 'build' ? 'active' : ''}
              title="Build: Claude and Codex work on your project"
              onClick={() => setMode('build')}
            >
              🔨 Build
            </button>
            <button
              className={mode === 'plan' ? 'active' : ''}
              title="Plan: Claude looks around and proposes a plan; nothing changes until you approve it"
              onClick={() => setMode('plan')}
            >
              📋 Plan
            </button>
            <button
              className={mode === 'ask' ? 'active' : ''}
              title="Ask: get an answer about your project without changing any files"
              onClick={() => setMode('ask')}
            >
              💬 Ask
            </button>
          </div>
          <ContextMeter
            tokens={contextTokens}
            limit={compactAt.auto ? compactAt.tokens : CLAUDE_CONTEXT_LIMIT}
            auto={compactAt.auto}
          />
          <button
            className="chat-compact"
            disabled={busy || rotating || contextTokens === 0}
            title="Compact now: shrink this chat to a summary (rules, procedures and the project brief are saved first), so each Build message re-reads less"
            onClick={handleCompact}
          >
            {rotating ? '…' : '🗜'} <span className="chat-compact-label">Compact</span>
          </button>
          </div>

          <div className="chat-input-row">
            <button
              className="chat-attach"
              onClick={() => fileInputRef.current?.click()}
              title="Attach images or documents: PDF, Word, Excel, PowerPoint, text (you can also paste or drag them in)"
            >
              📎
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept={[...PICTURE_TYPES, DOCUMENT_ACCEPT].join(',')}
              multiple
              hidden
              onChange={(e) => {
                addFiles([...(e.target.files ?? [])])
                e.target.value = ''
              }}
            />
            <textarea
              ref={inputRef}
              className="chat-input"
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onPaste={(e) => {
                const files = [...e.clipboardData.files]
                if (files.length) {
                  e.preventDefault()
                  addFiles(files)
                }
              }}
              onKeyDown={(e) => {
                // Enter sends, Shift+Enter is a new line. Enter that confirms
                // an IME composition (e.g. Japanese input) does neither.
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  handleSend()
                }
              }}
              placeholder={
                busy
                  ? 'Type your next message: it waits in line and goes when this one is done…'
                  : askMode
                  ? 'Ask a question about your project…'
                  : mode === 'plan'
                  ? 'What do you want to build? Claude will plan it first…'
                  : picked
                  ? 'What should change about this?'
                  : pendingImages.length
                    ? 'What should Claude do with this?'
                    : 'Tell Starwright what to build…'
              }
              title={
                busy
                  ? 'Enter to put it in line (it goes when this request is done) · Shift+Enter for a new line'
                  : 'Enter to send · Shift+Enter for a new line · paste or drop images and documents · drag the edge to resize'
              }
            />
            {busy ? (
              <>
                {(input.trim() || pendingImages.length > 0) && (
                  <button className="chat-queue" onClick={handleSend} title="Put it in line: it goes when this request is done">
                    ⏳ Queue
                  </button>
                )}
                <button
                  className="chat-stop"
                  onClick={handleStop}
                  disabled={stopping}
                  title={
                    queue.items.length
                      ? 'Stop Claude (and any Codex work) right now. The waiting messages stay, paused until you Resume.'
                      : 'Stop Claude (and any Codex work) right now'
                  }
                >
                  {stopping ? 'Stopping…' : '■ Stop'}
                </button>
              </>
            ) : (
              <button onClick={handleSend} disabled={!input.trim() && pendingImages.length === 0}>
                Send
              </button>
            )}
          </div>
        </div>

        {showPreview && !phone && (
          <div
            className="split-handle"
            role="separator"
            aria-orientation="vertical"
            aria-label="Chat width"
            aria-valuemin={CHAT_WIDTH_MIN}
            aria-valuemax={CHAT_WIDTH_MAX}
            aria-valuenow={collapsed === 'chat' ? 0 : collapsed === 'side' ? 100 : chatWidth}
            tabIndex={0}
            title="Drag to resize · double-click for the usual width"
            onPointerDown={startResize}
            onKeyDown={resizeByKey}
            onDoubleClick={(e) => {
              if ((e.target as HTMLElement).closest('button')) return
              setCollapsed(null)
              setChatWidth(CHAT_WIDTH_DEFAULT)
            }}
          >
            {collapsed !== 'chat' && (
              <button
                className="split-fold"
                aria-label={collapsed === 'side' ? 'Show the side pane again' : 'Fold away the chat'}
                title={collapsed === 'side' ? `Show the ${SIDE_NAMES[sidePane]} again` : 'Fold away the chat'}
                onClick={() => setCollapsed(collapsed === 'side' ? null : 'chat')}
              >
                ‹
              </button>
            )}
            {collapsed !== 'side' && (
              <button
                className="split-fold"
                aria-label={collapsed === 'chat' ? 'Show the chat again' : 'Fold away the side pane'}
                title={collapsed === 'chat' ? 'Show the chat again' : `Fold away the ${SIDE_NAMES[sidePane]}`}
                onClick={() => setCollapsed(collapsed === 'chat' ? null : 'side')}
              >
                ›
              </button>
            )}
          </div>
        )}
        {showPreview && (
        <div className="side-column" ref={sideRef}>
          {/* Kept running behind the Notes tab (and while folded away), so switching back doesn't reload the app. */}
          <div style={{ display: sidePane === 'preview' && !(collapsed === 'side' && !phone) ? 'contents' : 'none' }}>
            <PreviewPane
              projectId={project.id}
              projectPath={project.path}
              refreshToken={refreshToken}
              picking={picking}
              onPickingChange={setPicking}
              onPicked={handlePicked}
              onProblem={handleProblem}
              onError={onError}
            />
          </div>
          {sidePane === 'notes' && (
          <NotesPane
            projectId={project.id}
            busy={busy}
            onBuild={(todo, plan) => {
              if (phone) setPhonePane('chat')
              if (plan) {
                planTodo.current = todo.id
                sendMessage(todo.text, undefined, [], true, { mode: 'plan' })
              } else {
                planTodo.current = null
                sendMessage(todo.text, undefined, [], true, { todoId: todo.id })
              }
            }}
            onOpenSecrets={() => setDialog('secrets')}
            onError={onError}
          />
          )}
          {sidePane === 'files' && (
            <FilesPane projectId={project.id} refreshToken={refreshToken} onMention={mentionFile} />
          )}
          {sidePane === 'plugins' && <PluginsPane projectId={project.id} onDraft={draftFromPlugin} />}
          <div
            className={`terminal-drawer${terminalOpen ? ' open' : ''}${termResizing ? ' resizing' : ''}`}
            style={terminalOpen ? { height: terminalHeight } : undefined}
          >
            <div
              className="terminal-drawer-bar"
              onPointerDown={startTerminalResize}
              title={terminalOpen ? 'Drag to make the command line taller or shorter' : undefined}
            >
              <button
                className="terminal-toggle"
                aria-expanded={terminalOpen}
                onClick={() => setTerminalOpen(!terminalOpen)}
                title={terminalOpen ? 'Fold the command line away (it keeps running)' : `A command line in ${project.path}`}
              >
                <span aria-hidden="true">{terminalOpen ? '▾' : '▸'}</span> Terminal
              </button>
              <span className="terminal-drawer-path" title={project.path}>
                {project.path}
              </span>
            </div>
            <ProjectTerminal projectId={project.id} open={terminalOpen} onError={onError} />
          </div>
        </div>
        )}
      </div>

      {dialog === 'secrets' && (
        <SecretsDialog projectId={project.id} onClose={() => setDialog(null)} onError={onError} />
      )}
      {dialog === 'deploy' && (
        <DeployDialog
          project={project}
          busy={busy}
          onClose={() => setDialog(null)}
          onError={onError}
          onAskClaude={(text) => {
            setMode('build')
            if (phone) setPhonePane('chat')
            sendMessage(text, undefined, [], true)
          }}
        />
      )}
      {dialog === 'schedules' && (
        <ScheduleDialog project={project} focusId={scheduleFocus} onClose={() => setDialog(null)} onError={onError} />
      )}
      {dialog === 'publish' && (
        <PublishDialog project={project} onClose={() => setDialog(null)} onError={onError} onFixLeaks={handleFixLeaks} />
      )}
      {pendingSecret && (
        <Modal
          title="That looks like a secret key"
          onClose={() => {
            // Cancelled: put the message back so nothing is lost.
            setInput(pendingSecret.text)
            if (pendingSecret.element) setPicked(pendingSecret.element)
            setPendingImages(pendingSecret.images)
            setPendingSecret(null)
          }}
        >
          <p className="modal-text">
            Anything sent in the chat goes to the AI and is saved in this project’s chat history. Save{' '}
            {pendingSecret.found.length === 1 ? 'it' : 'them'} in Secrets instead? Your app will still get{' '}
            {pendingSecret.found.length === 1 ? 'it' : 'them'} as {pendingSecret.found.length === 1 ? 'an environment variable' : 'environment variables'}.
          </p>
          {pendingSecret.found.map((secret, i) => (
            <label key={secret.value} className="secret-detected">
              <span>
                {secret.label} <span className="modal-muted">…{secret.value.slice(-4)}</span>
              </span>
              <input
                value={secret.saveAs}
                spellCheck={false}
                onChange={(e) => {
                  const saveAs = e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_')
                  setPendingSecret((prev) =>
                    prev ? { ...prev, found: prev.found.map((f, j) => (j === i ? { ...f, saveAs } : f)) } : prev
                  )
                }}
              />
            </label>
          ))}
          <div className="modal-actions">
            <button
              onClick={() => {
                const { text, element, images } = pendingSecret
                setPendingSecret(null)
                sendMessage(text, element, images)
              }}
            >
              Send it anyway
            </button>
            <button className="modal-primary" onClick={handleSaveDetectedSecrets}>
              Save as secret &amp; send without it
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}

/** How full this chat's conversation is, against where it will be compacted. */
function ContextMeter({ tokens, limit, auto }: { tokens: number; limit: number; auto: boolean }) {
  const share = limit > 0 ? Math.min(1, tokens / limit) : 0
  const level = share >= 0.9 ? 'high' : share >= 0.7 ? 'mid' : 'low'
  const title = tokens
    ? `This chat is about ${compactCount(tokens)} tokens; every Build step re-reads it. ${
        auto
          ? `It's compacted automatically at ${compactCount(limit)} (Settings).`
          : `Auto-compact is off, so Claude Code shrinks it itself near about ${compactCount(limit)}.`
      }`
    : 'The size is measured after the next message.'
  return (
    <div className={`context-meter context-meter-${level}`} title={title} aria-label={title}>
      <div className="context-meter-bar">
        <span style={{ width: `${Math.round(share * 100)}%` }} />
      </div>
      <span className="context-meter-label">{tokens ? `${compactCount(tokens)} / ${compactCount(limit)}` : '–'}</span>
      <span className="context-meter-percent">{tokens ? `${Math.round(share * 100)}%` : '–'}</span>
    </div>
  )
}

export default ChatView
