import { randomUUID } from 'crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { dirname } from 'path'
import { isPicture } from '@shared/attachments'
import type { ImageAttachment, PickedElement, QueuedMessage, QueuePause, QueueState, VibeEvent } from '@shared/types'

// Messages typed while a request is running wait in line here and go, one at a time, once the project is
// free. They live in the main process (not the window), so they keep going when another project or
// Settings is open, every screen (the desktop, a phone over Remote access) sees the same line, and they
// survive a restart (paused then, so nothing starts on its own after a crash or an update).
//
// The line waits instead of carrying on when the request before needs the user:
// - Stop was pressed: paused until Resume (the user may want to change course);
// - the request ended with an error: paused until Resume;
// - a plan is waiting to be approved, or a question about how to go on (plan it first? let Codex do it?):
//   it waits until that's answered, then carries on after the request that follows.

export const MAX_QUEUED = 20
export const MAX_QUEUED_TEXT = 20_000

export interface QueueDeps {
  /** A request (or a deploy) is running for the project. */
  busy: (projectId: string) => boolean
  /** Starts the message as a request, as if typed then. Returns the Undo point and picture thumbnails, when there are. */
  start: (projectId: string, message: QueuedMessage) => Promise<{ snapshot?: string; thumbnails?: string[] } | void>
  /** A line in the chat. */
  chatEvent: (projectId: string, event: VibeEvent) => void
  /** The project's line changed (every screen refreshes it). */
  changed: (projectId: string, state: QueueState) => void
  /** A queued message started: its Undo point, for the message the chat is showing. */
  sent: (projectId: string, text: string, result: { snapshot?: string; thumbnails?: string[] }) => void
  /** Where the line is kept between restarts (undefined: not kept, for tests). */
  file?: string
  /** How long to wait after a request ends before starting the next (other screens and jobs settle). */
  settleMs?: number
}

let deps: QueueDeps | undefined
const queues = new Map<string, QueueState>()
/** What happened during the request under way that decides whether the line carries on after it. */
const turns = new Map<string, { stopped?: boolean; error?: string; waiting?: string }>()
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const starting = new Set<string>()

const PAUSE_TEXT: Record<QueuePause['reason'], string> = {
  stopped: 'Paused because you pressed Stop.',
  error: 'Paused because the last request ran into a problem.',
  restart: 'Paused because Starwright restarted.',
  failed: "Paused: the next message couldn't be sent.",
  waiting: 'Waiting for your answer above; the line carries on after it.'
}

export function initQueue(d: QueueDeps): void {
  deps = d
  queues.clear()
  turns.clear()
  for (const t of timers.values()) clearTimeout(t)
  timers.clear()
  starting.clear()
  if (!d.file || !existsSync(d.file)) return
  try {
    const saved = JSON.parse(readFileSync(d.file, 'utf-8')) as Record<string, QueueState>
    for (const [projectId, state] of Object.entries(saved)) {
      const items = Array.isArray(state?.items) ? state.items.filter((m) => m && typeof m.text === 'string') : []
      if (!items.length) continue
      // Nothing starts by itself after a restart: the user says when.
      queues.set(projectId, { items, paused: pause('restart') })
    }
  } catch (err) {
    console.warn("The message queue couldn't be read:", (err as Error).message)
  }
}

function pause(reason: QueuePause['reason'], detail?: string): QueuePause {
  return { reason, text: detail ? `${PAUSE_TEXT[reason]} ${detail}` : PAUSE_TEXT[reason] }
}

function save(): void {
  if (!deps?.file) return
  try {
    const all: Record<string, QueueState> = {}
    for (const [projectId, state] of queues) if (state.items.length) all[projectId] = state
    mkdirSync(dirname(deps.file), { recursive: true })
    const tmp = `${deps.file}.tmp`
    writeFileSync(tmp, JSON.stringify(all), 'utf-8')
    renameSync(tmp, deps.file)
  } catch (err) {
    console.warn("The message queue couldn't be saved:", (err as Error).message)
  }
}

function changed(projectId: string): void {
  const state = getQueue(projectId)
  if (!state.items.length) {
    queues.delete(projectId)
    // An empty line has nothing to pause.
    state.paused = null
  }
  save()
  deps?.changed(projectId, state)
}

/** The line as the screens show it: the pictures and the pointed-at part are counted, not sent. */
export function getQueue(projectId: string): QueueState {
  const state = queues.get(projectId)
  if (!state) return { items: [], paused: null }
  return { items: state.items.map(view), paused: state.paused }
}

const documentNames = (files: ImageAttachment[] | undefined): string[] => (files ?? []).filter((f) => !isPicture(f)).map((f) => f.name || 'document')

function view({ images, picked, ...message }: QueuedMessage): QueuedMessage {
  return { ...message, pictures: images?.filter(isPicture).length ?? 0, ...(documentNames(images).length ? { documents: documentNames(images) } : {}), pointedAt: !!picked }
}

function stateOf(projectId: string): QueueState {
  let state = queues.get(projectId)
  if (!state) {
    state = { items: [], paused: null }
    queues.set(projectId, state)
  }
  return state
}

export interface QueueInput {
  text: string
  mode?: QueuedMessage['mode']
  forceBuild?: boolean
  images?: ImageAttachment[]
  picked?: PickedElement
}

export function addToQueue(projectId: string, input: QueueInput): QueuedMessage {
  const text = String(input?.text ?? '').trim()
  const images = Array.isArray(input?.images) ? input.images.slice(0, 10) : []
  if (!text && !images.length) throw new Error('There is nothing to queue.')
  if (text.length > MAX_QUEUED_TEXT) throw new Error(`That message is too long to queue (over ${MAX_QUEUED_TEXT.toLocaleString('en-US')} characters).`)
  const state = stateOf(projectId)
  if (state.items.length >= MAX_QUEUED) throw new Error(`${MAX_QUEUED} messages are already waiting. Send or remove some first.`)
  const mode: QueuedMessage['mode'] = input?.mode === 'plan' || input?.mode === 'ask' ? input.mode : 'build'
  const message: QueuedMessage = {
    id: randomUUID(),
    text: text || 'Take a look at this.',
    // A picture or a pointed-at part needs the full request: Ask can't take them (it can take documents).
    mode: mode === 'ask' && (images.some(isPicture) || input?.picked) ? 'build' : mode,
    ...(mode === 'build' && input?.forceBuild === true ? { forceBuild: true } : {}),
    addedAt: new Date().toISOString(),
    ...(images.length ? { images } : {}),
    ...(input?.picked ? { picked: input.picked } : {})
  }
  state.items.push(message)
  changed(projectId)
  // Queued while nothing was running (the request ended a moment ago): it goes now.
  kick(projectId)
  return view(message)
}

export function editQueued(projectId: string, id: string, text: string): void {
  const message = queues.get(projectId)?.items.find((m) => m.id === id)
  if (!message) throw new Error('That message has already been sent or removed.')
  const clean = String(text ?? '').trim()
  if (!clean) throw new Error('A queued message needs some text. Remove it instead.')
  if (clean.length > MAX_QUEUED_TEXT) throw new Error(`That message is too long (over ${MAX_QUEUED_TEXT.toLocaleString('en-US')} characters).`)
  message.text = clean
  changed(projectId)
}

export function removeQueued(projectId: string, id: string): void {
  const state = queues.get(projectId)
  if (!state) return
  state.items = state.items.filter((m) => m.id !== id)
  changed(projectId)
}

/** Moves a message one place earlier (-1) or later (1). */
export function moveQueued(projectId: string, id: string, by: -1 | 1): void {
  const state = queues.get(projectId)
  if (!state) return
  const at = state.items.findIndex((m) => m.id === id)
  const to = at + (by < 0 ? -1 : 1)
  if (at === -1 || to < 0 || to >= state.items.length) return
  const [message] = state.items.splice(at, 1)
  state.items.splice(to, 0, message)
  changed(projectId)
}

/** Carries on after a pause: the next message goes as soon as the project is free. */
export function resumeQueue(projectId: string): void {
  const state = queues.get(projectId)
  if (!state) return
  state.paused = null
  changed(projectId)
  kick(projectId)
}

/** Sends one message now (the project must be free), ahead of the others; the rest carry on after it. */
export async function sendQueuedNow(projectId: string, id: string): Promise<void> {
  const state = queues.get(projectId)
  const at = state?.items.findIndex((m) => m.id === id) ?? -1
  if (!state || at === -1) throw new Error('That message has already been sent or removed.')
  if (deps?.busy(projectId) || starting.has(projectId)) throw new Error('A request is running; it goes after that.')
  const [message] = state.items.splice(at, 1)
  state.items.unshift(message)
  state.paused = null
  await startNext(projectId)
}

/** Follows the chat: how the request under way ends decides whether the next message goes. */
export function watchQueueEvent(projectId: string, event: VibeEvent): void {
  // Followed even with nothing waiting: a message queued partway through still needs to know how it went.
  const turn = turns.get(projectId) ?? {}
  turns.set(projectId, turn)
  switch (event.type) {
    case 'stopped':
      turn.stopped = true
      // Stop may end the request without a turn_complete (an Ask, a takeover): pause now.
      setPause(projectId, pause('stopped'))
      break
    case 'error':
      turn.error = event.message
      break
    case 'plan_proposed':
      turn.waiting = 'plan'
      break
    case 'plan_suggested':
    case 'takeover_offer':
      // Asked how to go on; no turn_complete follows until it's answered.
      setPause(projectId, pause('waiting'))
      break
    case 'plan_decided': {
      const state = queues.get(projectId)
      if (state?.paused?.reason === 'waiting') {
        state.paused = null
        changed(projectId)
      }
      // Approved or changed: the request that follows ends first. Cancelled: nothing follows.
      if (event.decision === 'cancelled') kick(projectId)
      break
    }
    case 'turn_complete': {
      turns.delete(projectId)
      if (turn.stopped) setPause(projectId, pause('stopped'))
      else if (turn.error) setPause(projectId, pause('error'))
      else if (turn.waiting) setPause(projectId, pause('waiting'))
      else {
        // A request ended normally: a wait for an answer is over (it was answered by this one).
        const state = queues.get(projectId)
        if (state?.paused?.reason === 'waiting') {
          state.paused = null
          changed(projectId)
        }
        kick(projectId)
      }
      break
    }
  }
}

function setPause(projectId: string, paused: QueuePause): void {
  const state = queues.get(projectId)
  if (!state) return
  // A stop or a problem isn't replaced by a milder reason.
  if (state.paused && state.paused.reason !== 'waiting' && paused.reason === 'waiting') return
  state.paused = paused
  changed(projectId)
}

/** Starts the next message once the project is free (checked again a few times; the next request end tries again). */
function kick(projectId: string, tries = 60): void {
  if (!deps || timers.has(projectId)) return
  const state = queues.get(projectId)
  if (!state?.items.length || state.paused) return
  const timer = setTimeout(() => {
    timers.delete(projectId)
    const now = queues.get(projectId)
    if (!now?.items.length || now.paused || starting.has(projectId)) return
    if (deps?.busy(projectId)) {
      if (tries > 1) kick(projectId, tries - 1)
      return
    }
    void startNext(projectId)
  }, deps.settleMs ?? 800)
  timer.unref?.()
  timers.set(projectId, timer)
}

async function startNext(projectId: string): Promise<void> {
  const state = queues.get(projectId)
  const message = state?.items.shift()
  if (!deps || !state || !message) return
  starting.add(projectId)
  changed(projectId)
  const left = state.items.length
  deps.chatEvent(projectId, {
    type: 'queued_run',
    id: message.id,
    text: message.text,
    mode: message.mode,
    images: message.images?.filter(isPicture).length ?? 0,
    ...(documentNames(message.images).length ? { documents: documentNames(message.images) } : {}),
    pointedAt: !!message.picked,
    left
  })
  try {
    const result = await deps.start(projectId, message)
    if (result && (result.snapshot || result.thumbnails?.length)) deps.sent(projectId, message.text, result)
  } catch (err) {
    // Back at the front of the line, and nothing more goes until the user looks.
    const again = stateOf(projectId)
    again.items.unshift(message)
    again.paused = pause('failed', (err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    changed(projectId)
    deps.chatEvent(projectId, { type: 'note', text: `⏸ The queued message couldn't be sent, so it's back in the line: ${(err as Error).message}` })
  } finally {
    starting.delete(projectId)
  }
}
