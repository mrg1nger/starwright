import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { TalkAgent, TalkAgentsReady, TalkConversation } from '@shared/types'
import { apiChat, apiStatus } from '../api/apiService'
import { apiProviderOf } from '@shared/apiProviders'
import { lmStudioAvailable, runLmStudio } from '../cli/lmStudio'
import { localServerModel, localServerName, modelLabel } from '@shared/localServer'
import { checkClaudeStatus } from '../cli/claude'
import { claudeMissing } from '../cli/signedIn'
import { WEB_RULE } from '../memory/context'
import { getSettings } from '../settings/store'
import { claudeBlockedUntil, noteClaudeLimit, noteClaudeOutage } from '../usage/usage'
import { recordUsage } from '../usage/tokens'
import { askClaude, askCodex, ClaudeLimitError } from './ask'
import { addTalkMessage, historyText, loadTalk, TALK_AGENT_NAMES } from './talkStore'

const SYSTEM = `You are a friendly, knowledgeable assistant inside Starwright, a desktop app for building software with AI. This is the general chat: no project is open, and you can't see or change any files. Answer questions, explain things, help think through ideas and plan, and draft text. The person may not be technical, so use plain language and short answers unless they ask for depth. If they want something built, tell them to open a project and ask there.`

/**
 * Who the answering agent is, and that the chat is shared. Without it each agent only had the
 * general instructions above and the earlier replies to go by, and took on another's name.
 */
export function talkIdentity(agent: TalkAgent, model?: string | null, server = 'LM Studio', service = 'an AI service'): string {
  const self = {
    claude: `You are Claude, made by Anthropic${model ? `, running as the "${model}" model` : ''}.`,
    codex: `You are Codex, OpenAI's coding agent${model ? `, running the model ${model}` : ''}.`,
    api: `You are the API model: ${model ?? 'the model chosen in Starwright'}, reached through ${service} with the user's own API key. You are not Claude or Codex. If asked what model you are, say ${model ?? 'that model'}, and go by the model's name for who made it.`,
    local: `You are the local model: ${model ? modelLabel(model) : `the model loaded in ${server}`}, running in ${server} on the user's own computer. You are not Claude, Codex or the API model.`
  }[agent]
  return [
    self,
    `This chat is shared between four different AI agents: Claude (Anthropic), Codex (OpenAI), the API model (${model && agent === 'api' ? model : 'a model'} on ${service}) and a local model in ${server}. The user can switch who answers at any time, and each sees the whole conversation.`,
    'In the conversation, each earlier reply is marked with the agent that wrote it. A reply marked "another agent, not you" was written by a different AI: never take on its name or what it said about itself, and if it got wrong how this chat works (for example, claiming the agent names are only labels), say so plainly.'
  ].join('\n')
}

/** The model each agent will answer with, as far as Starwright knows it. */
async function talkModel(agent: TalkAgent): Promise<string | null> {
  const settings = getSettings()
  if (agent === 'claude') return settings.claudeModel ?? null
  if (agent === 'codex') return settings.codexModel ?? null
  if (agent === 'api') return settings.apiModel ?? null
  return localServerModel(settings)
}

/** The prompt for one answer: the conversation, marked from the answering agent's side. */
export function talkPrompt(conversation: TalkConversation, agent: TalkAgent): string {
  const name = TALK_AGENT_NAMES[agent]
  return `Conversation so far (the last message is the one to answer now):\n\n${historyText(conversation, agent)}\n\nReply to the last User message, as ${name}.`
}

const running = new Map<string, AbortController>()

/** One scratch folder per app run, so Claude/Codex have somewhere harmless to start. */
let scratch: string | undefined
function scratchDir(): string {
  scratch ??= mkdtempSync(join(tmpdir(), 'vibeapp-chat-'))
  return scratch
}

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

export function stopTalk(id: string): void {
  running.get(id)?.abort()
}

/** Adds the user's message, gets a reply from the chosen agent, and returns the updated conversation. */
export async function runTalk(id: string, text: string, agent: TalkAgent): Promise<TalkConversation> {
  if (running.has(id)) throw new Error('Still answering the last message.')
  if (agent === 'claude') {
    // Looked at again first, so signing in counts at once.
    if (claudeMissing() && (await checkClaudeStatus()).status !== 'logged_in') {
      throw new Error("Claude isn't signed in (Settings → Accounts). Pick another agent to keep chatting.")
    }
    const until = claudeBlockedUntil()
    if (until !== null) {
      throw new Error(`Claude is out until ${clock(until)}. Switch to Codex to keep chatting.`)
    }
  }
  const withQuestion = addTalkMessage(id, { role: 'user', text })
  const abort = new AbortController()
  running.set(id, abort)
  try {
    const prompt = talkPrompt(withQuestion, agent)
    const model = await talkModel(agent)
    // Claude and Codex can look things up on the web. The API model and the local model can't (no tools here).
    const web = getSettings().webSearch && (agent === 'claude' || agent === 'codex')
    const system = `${SYSTEM}\n\n${talkIdentity(agent, model, localServerName(getSettings()), apiProviderOf(getSettings()).name)}${web ? `\n\n${WEB_RULE}` : ''}`
    // The API model and the local model record their own usage (even for a failed answer).
    let answer: { text: string; counts?: Parameters<typeof recordUsage>[3] }
    if (agent === 'claude') {
      try {
        const chosen = getSettings().claudeModel
        answer = await askClaude({
          prompt,
          cwd: scratchDir(),
          system,
          model: chosen ?? undefined,
          abort,
          web
        })
      } catch (err) {
        if (err instanceof ClaudeLimitError) {
          if (err.outage) {
            noteClaudeOutage()
            throw new Error("Claude's service isn't answering. Pick another agent to keep chatting.")
          }
          noteClaudeLimit(null)
          throw new Error("Claude's plan limit was reached. Switch to Codex to keep chatting.")
        }
        throw err
      }
    } else if (agent === 'codex') {
      answer = await askCodex({
        prompt: `${system}\n\n${prompt}`,
        cwd: scratchDir(),
        model: getSettings().codexModel ?? undefined,
        effort: getSettings().codexEffort ?? undefined,
        abort,
        web
      })
    } else if (agent === 'api') {
      answer = await askApi(prompt, system, abort)
    } else {
      answer = await askLocal(prompt, system, abort)
    }
    if (answer.counts && (agent === 'claude' || agent === 'codex')) recordUsage(undefined, 'chat', agent, answer.counts)
    return addTalkMessage(id, { role: 'assistant', text: answer.text, agent })
  } catch (err) {
    if (abort.signal.aborted) throw new Error('Stopped.')
    throw err
  } finally {
    running.delete(id)
  }
}

/** The API model, on the service the user gave a key for: one answer, no tools (counted in this month's spending). */
async function askApi(prompt: string, system: string, abort: AbortController): Promise<{ text: string }> {
  const status = apiStatus()
  if (!status.ready) throw new Error(`The API model can't answer right now (${status.reason}). Pick another agent to keep chatting.`)
  const result = await apiChat({ system, prompt, temperature: 0.6, timeoutMs: 5 * 60_000, signal: abort.signal })
  recordUsage(undefined, 'chat', 'api', result.usage)
  if (abort.signal.aborted) throw new Error('Stopped.')
  if (!result.text) throw new Error('The API model returned no answer.')
  return { text: result.text }
}

/** The local model (LM Studio or llama.cpp): free, on this computer. */
async function askLocal(prompt: string, system: string, abort: AbortController): Promise<{ text: string }> {
  if (!(await lmStudioAvailable())) {
    throw new Error(`The local model isn't reachable: start ${localServerName(getSettings())} (Settings → Models), or pick another agent.`)
  }
  try {
    const result = await runLmStudio({ system, prompt, temperature: 0.6, timeoutMs: 5 * 60_000, signal: abort.signal })
    recordUsage(undefined, 'chat', 'lmstudio', result.usage)
    return { text: result.text }
  } catch (err) {
    const usage = (err as { usage?: Parameters<typeof recordUsage>[3] }).usage
    if (usage) recordUsage(undefined, 'chat', 'lmstudio', usage)
    throw err
  }
}

/** Which of the API model and the local model the Chat tab can offer (Claude and Codex are always offered). */
export async function talkAgentsReady(): Promise<TalkAgentsReady> {
  const local = await lmStudioAvailable().catch(() => false)
  return { api: apiStatus().ready, local }
}

export function getTalk(id: string): TalkConversation | undefined {
  return loadTalk(id)
}
