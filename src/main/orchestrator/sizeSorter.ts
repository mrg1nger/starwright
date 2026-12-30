import { app } from 'electron'
import { join } from 'path'
import type { AppSettings } from '@shared/types'
import { fadersOf, workModeOf } from '@shared/balance'
import { localServerModel, localServerOf } from '@shared/localServer'
import { localBase, lmStudioStatus, localModelBusy, holdModel, pickModel } from '../cli/lmStudio'
import type { Embedder } from '../memory/embedder'
import { SIZE_MODEL, chanceBig, loadSizeModel, sizeFeatures, type SizeWeights } from './sizeModel'
import sizeWeights from './sizeWeights.json'

// Whether a request is big, judged on this computer: for every request Haiku doesn't label
// (another agent leads, Claude's plan is nearly out, or Haiku is switched off). A small model
// (EmbeddingGemma) judges it in well under a second; when the user's local model is loaded and
// free, it's asked too and the two are weighed together.
//
// Measured on 476 real requests, 101 of them big (2026-12-30): the length and list check alone
// caught 3; the small model 72 with 10% of the others flagged; with a local model (35B or 4B) 81.

/** The small model alone calls a request big from this chance on. */
export const BIG_ALONE = 0.65
/** With the local model: its say counts half as much as the small model's... */
const LOCAL_WEIGHT = 0.5
/** ...and together (as log-odds) they call it big from here. */
const BIG_TOGETHER = -0.6
/** The local model gets this long; then the small one decides alone. */
const LOCAL_WAIT_MS = 2_500
/** The first request loads the small model (a second or two). */
const LOAD_WAIT_MS = 8_000
/** Unused this long, the small model's memory (about 300 MB) is given back. */
const IDLE_MS = 15 * 60_000

const logOdds = (p: number): number => {
  const q = Math.min(Math.max(p, 1e-4), 1 - 1e-4)
  return Math.log(q / (1 - q))
}

/** The two opinions weighed together (local: null when it wasn't asked or didn't answer). */
export function isBig(small: number, local: number | null): boolean {
  return local === null ? small >= BIG_ALONE : logOdds(small) + LOCAL_WEIGHT * logOdds(local) >= BIG_TOGETHER
}

function modelFolder(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'models', 'embeddinggemma-300m')
    : join(__dirname, '..', '..', 'resources', 'models', 'embeddinggemma-300m')
}

let loading: Promise<Embedder | null> | undefined
let idle: NodeJS.Timeout | undefined

function sizeModel(): Promise<Embedder | null> {
  if (process.env.VIBEAPP_MEANING === 'off') return Promise.resolve(null)
  loading ??= loadSizeModel(modelFolder()).catch((err) => {
    console.warn('The request size model is off; going by the length of requests instead:', (err as Error).message)
    return null
  })
  clearTimeout(idle)
  idle = setTimeout(() => {
    const old = loading
    loading = undefined
    void old?.then((model) => model?.close?.()).catch(() => undefined)
  }, IDLE_MS)
  idle.unref?.()
  return loading
}

/** Loads the small model ahead of the first message, when Haiku won't be sorting. */
export function warmUpSizes(): void {
  void sizeModel()
}

async function smallOpinion(text: string): Promise<number | null> {
  const model = await sizeModel()
  if (!model || sizeWeights.model !== SIZE_MODEL) return null
  return chanceBig(await sizeFeatures(model, text), sizeWeights as SizeWeights)
}

const QUESTION = `You sort requests sent to a coding agent. You never answer or act on them.
Decide whether the request is big enough that a plan should be offered before work starts.
yes = a new app, several features at once, a major new capability, a change across much of the project, or a vague problem in many places.
no = one feature or fix, a small change, a question about how something works, a go-ahead, or a routine command. Length does not matter: a short message can ask for a big thing, and a long one can be a single error report.
Answer with one word: yes or no.

Examples:
"build an app where neighbours can lend each other tools, with accounts, bookings and reviews" -> yes
"I need software to run our charity: members, donations, events and newsletters" -> yes
"replace the payment provider everywhere and move the existing customers over" -> yes
"work out a good way to handle offline use, then build it for all the screens" -> yes
"add a button that copies the recipe to the clipboard" -> no
"write unit tests for the tax calculation" -> no
"make the sidebar collapsible and remember if it was open" -> no
"yes" -> no
"is this safe to run?" -> no
"commit this and push it" -> no
"hide the banner" -> no`

interface FirstWord {
  choices?: {
    message?: { content?: string | null }
    logprobs?: { content?: { top_logprobs?: { token: string; logprob: number }[] }[] | null } | null
  }[]
}

/** How sure the answer is of "yes", from the odds it gave each word; else from the word itself. */
export function chanceYes(reply: FirstWord): number | null {
  const choice = reply.choices?.[0]
  let yes = 0
  let no = 0
  for (const t of choice?.logprobs?.content?.[0]?.top_logprobs ?? []) {
    const word = t.token.trim().toLowerCase()
    if (word === 'yes') yes += Math.exp(t.logprob)
    if (word === 'no') no += Math.exp(t.logprob)
  }
  if (yes + no >= 0.5) return yes / (yes + no)
  const said = /^\W*(yes|no)\b/i.exec(choice?.message?.content ?? '')?.[1]?.toLowerCase()
  return said ? (said === 'yes' ? 0.9 : 0.1) : null
}

/** The user's local model's opinion: only when it's switched on, already loaded and not working. Never loads it, never waits long. */
export async function localOpinion(text: string, settings: AppSettings): Promise<number | null> {
  const handoffs = settings.localHandoffs && !(workModeOf(settings) === 'manual' && fadersOf(settings).local === 0)
  if (!handoffs && !settings.lmStudioHelpers) return null
  const until = AbortSignal.timeout(LOCAL_WAIT_MS)
  const base = localBase(settings)
  const status = await lmStudioStatus(base, localServerOf(settings))
  const model = pickModel(status.models, localServerModel(settings))
  if (!model || until.aborted || !status.models.some((m) => m.id === model && m.loaded) || localModelBusy(model, settings)) return null
  const release = holdModel(model, settings)
  try {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 3,
        logprobs: true,
        top_logprobs: 10,
        reasoning_effort: 'none',
        chat_template_kwargs: { enable_thinking: false },
        messages: [
          { role: 'system', content: QUESTION },
          { role: 'user', content: `<request>\n${text.slice(0, 2000).replace(/<\/?request>/gi, '')}\n</request>` }
        ]
      }),
      signal: until
    })
    return res.ok ? chanceYes((await res.json()) as FirstWord) : null
  } finally {
    release()
  }
}

type Judge = (text: string, settings: AppSettings) => Promise<{ big: boolean; by: string } | null>
let injected: Judge | undefined

/** Tests put their own in. */
export function setSizeJudgeForTests(judge: Judge | undefined): void {
  injected = judge
}

const within = <T>(work: Promise<T | null>, ms: number): Promise<T | null> => {
  let timer: NodeJS.Timeout | undefined
  return Promise.race([work.catch(() => null), new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), ms)))]).finally(() => clearTimeout(timer))
}

/** Whether a request is big, and who said so. Null: nobody could tell (the caller falls back). Never throws. */
export const judgeSize: Judge = async (text, settings) => {
  if (injected) return injected(text, settings)
  if (process.env.VIBEAPP_MEANING === 'off' || !text.trim()) return null
  const [small, local] = await Promise.all([within(smallOpinion(text), LOAD_WAIT_MS), within(localOpinion(text, settings), LOCAL_WAIT_MS)])
  if (small === null) return local === null ? null : { big: local >= 0.5, by: 'the local model' }
  return { big: isBig(small, local), by: local === null ? 'on this PC' : 'on this PC, with the local model' }
}
