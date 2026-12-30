import { app, dialog, shell, type WebContents } from 'electron'
import { addEventSink, invoke, ipc } from '../remote/bus'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { dirname, join } from 'path'
import { applyRemoteSettings } from '../remote/server'
import { hostInfo } from '../hostInfo'
import { backgroundBringingIn, getBackground, initBackground, resolveBackground, startBackground, stopBackground } from '../background/backgroundJobs'
import { chooseBackgroundAgent, reviewBackground, runBackgroundHelper } from '../background/runHelper'
import type { BackgroundChoice, RunRecipe, RunResult } from '@shared/types'
import { addToQueue, editQueued, getQueue, initQueue, moveQueued, removeQueued, resumeQueue, sendQueuedNow, watchQueueEvent, type QueueInput } from '../chat/queue'
import type {
  AppSettings,
  TeamStatus,
  CliName,
  UsageSource,
  ConfirmationRequest,
  DeployEvent,
  DeployRecipe,
  ExtensionCheck,
  ExtensionDraft,
  ImageAttachment,
  MemoryCategory,
  MemoryHealthAction,
  MemoryScope,
  MemorySearchStatus,
  ApprovedPlan,
  PickedElement,
  PreviewProblem,
  ProjectRecord,
  PreviewState,
  QuestionAnswers,
  Schedule,
  TalkAgent,
  VibeEvent,
  LiveUsageUpdate
} from '@shared/types'
import { checkClaudeStatus } from '../cli/claude'
import { claudeMissing } from '../cli/signedIn'
import { checkCodexStatus } from '../cli/codex'
import { findCli, isCliOnPath } from '../cli/execCli'
import { startLoginSession, getLoginSession, disposeLoginSession } from '../pty/loginSession'
import {
  startInstallSession,
  startNodeInstallSession,
  startGitInstallSession,
  startGhInstallSession,
  startTerminalSession,
  getInstallSession,
  disposeInstallSession
} from '../pty/installSession'
import type { PtySession } from '../pty/ptySession'
import { closeProjectTerminal, openTerminal, resizeTerminal, writeTerminal } from '../pty/projectTerminal'
import { deleteRun, getRuns, resizeRun, runBacklog, saveRun, startRun, stopRun, writeRun } from '../preview/runs'
import {
  listProjects,
  recordProjectOpened,
  setSdkSessionId,
  getProject,
  setGoNutzMode,
  setGitHubAutoBackup,
  removeProject,
  relocateProject,
  setGitHubUrls,
  setProjectTags,
  setProjectWork
} from '../projects/store'
import {
  BehindError,
  backupFailed,
  cloneRepo,
  getLatest,
  githubAccount,
  githubUrl,
  githubUrlFromConfig,
  listRepos,
  syncStatus,
  uploadToGitHub,
  useGitHubVersion
} from '../github/github'
import { eraseProjectData } from '../projects/erase'
import { listProjectFiles, readProjectFile, safeProjectPath } from '../files/projectFiles'
import { appendUserMessage as appendUserMessageToLog, appendEvent, loadRecentTranscript, loadTranscript } from '../projects/transcript'
import { ensureRunsImported, noteRunRequest, recordRunEvent } from '../memory/runHistory'

/** Saves the user's message in the chat log; what's run from now on is filed under it for the history tool. */
function appendUserMessage(projectId: string, text: string, extras?: Parameters<typeof appendUserMessageToLog>[2]): void {
  appendUserMessageToLog(projectId, text, extras)
  noteRunRequest(projectId, text)
}
import {
  ensureRepo,
  hasUncommittedChanges,
  suggestCheckpointMessage,
  checkpoint,
  history,
  restoreCheckpoint
} from '../git/repo'
import {
  getOrCreateSession,
  getSession,
  disposeSession,
  setModelForAllSessions,
  refreshExtensionsForAllSessions,
  type CompactResult
} from '../orchestrator/session'
import {
  GLOBAL_SCOPE,
  listFacts,
  withGoesWith,
  rememberFact,
  updateFact,
  forgetFact,
  restoreFact,
  deleteFact,
  getPlan,
  recentPlans
} from '../memory/store'
import { searchStatus } from '../memory/meaning'
import { memoryDb, memoryDbPath, memoryServerScriptPath } from '../memory/paths'
import { tidyMemory, maybeTidy } from '../memory/tidy'
import { applyHealthFix, checkMemoryHealth, dismissHealthIssue, healthSummary, maybeCheckHealth, memoryHealth } from '../memory/health'
import { noteFactsUsedTogether, noteRequestChanges } from '../memory/links'
import { pluginEvent, startPluginRuntime } from '../plugins/runtime'
import { handoffCounts, handoffLog, memoryReport, onHandoffFinished, recordPlanAnswer } from '../memory/store'
import { maybeRefreshCodeMap } from '../memory/codeMap'
import {
  ensureHistoryImported,
  prefetchBlock,
  recordAssistantMessage,
  recordUserMessage,
  WEB_RULE
} from '../memory/context'
import { runSavePass, runScribe, summarizeConversation, type TurnRecord } from '../memory/scribe'
import { getBrief, maybeRefreshBrief, refreshBrief } from '../memory/brief'
import { cleanCommand, isNotableCommand } from '../memory/commands'
import { syncAgentsFile } from '../memory/agentsFile'
import {
  agentUsageSince,
  codexUsageSince,
  handoffAgentsSince,
  handoffMovesSince,
  keyFactsBlock,
  listRequests,
  logRequest,
  markRequest,
  rememberPlan,
  reviewOutcomes,
  usageByProject,
  usageSummary,
  teamWorkSince,
  workByKind,
  workSummary
} from '../memory/store'
import { RequestRecorder, type RequestStart } from '../usage/requestLog'
import { buildReport } from '../usage/report'
import {
  addTodo,
  clearDoneTodos,
  deleteTodo,
  getNotes,
  listTodos,
  reorderTodos,
  setNotes,
  todosSignature,
  updateTodo
} from '../memory/store'
import { getSettings, updateSettings } from '../settings/store'
import { checkForUpdate, installUpdate, updateState } from '../updates/updates'
import { checkToolVersions, toolVersions } from '../updates/toolVersions'
import { dismissToolUpdate, keepTool, recheckTool, rollBackTool, startToolUpdate, type UpdatableTool } from '../updates/toolUpdate'
import { workingProjects } from '../tray'
import { dashboardStats } from '../usage/dashboard'
import { listClaudeModels } from '../cli/claudeModels'
import { listCodexModels } from '../cli/codexModels'
import { listThemes, deleteTheme, themesDir, themeImage } from '../themes/store'
import { generateTheme } from '../themes/generate'
import { deployRefusal, recordDeployResult, resetDeployTries } from '../deploy/deployTries'
import { claudeAwayReason, claudeBlockedUntil, claudeOutage, claudeStandsDown, clearClaudeLimit, forgetUsage, getUsage, noteClaudeLimit, noteClaudeOutage } from '../usage/usage'
import { apiKeyStatus, setApiKey, apiKey } from '../api/apiKey'
import { apiChat, apiModels, apiStatus } from '../api/apiService'
import { settingsForAgent, teamOf, type TeamAgent } from '@shared/team'
import { API_PROVIDERS, apiProviderOf, type ApiProviderId } from '@shared/apiProviders'
import { helpersAllowed } from '../helpers/helperJob'
import { calibrateState, startCalibration, stopCalibration } from '../calibrate/calibrate'
import type { CalibrateOptions } from '@shared/calibrate'
import { checkLmStudio, forgetLmStudioStatus, lmStudioAvailable, lmStudioStatus, runLmStudio } from '../cli/lmStudio'
import { localServerName, localServerOf, localServerUrl } from '@shared/localServer'
import { takeSnapshot, restoreSnapshot, snapshotTree, undoChange } from '../git/snapshots'
import { routeMessage } from '../orchestrator/routing'
import { judgeSize } from '../orchestrator/sizeSorter'
import { approvedPlanNote,codexPlanBuildNote, looksBig, matchTodosToSteps, parsePlanSteps, PLAN_INSTRUCTIONS, progressMarkers } from '@shared/plan'
import { briefBlock } from '../memory/brief'
import { codexFailure, runCodexExec } from '../cli/codexExec'
import { countsFromCodexEvents } from '../usage/tokens'
import { askNoteText, isPlainQuestion, isTodoListRequest, liveQuestionRule, needsBuild } from '../orchestrator/questions'
import { askClaude, askCodex, ClaudeLimitError } from '../chat/ask'
import { runTalk, stopTalk, getTalk, talkAgentsReady } from '../chat/talk'
import { deleteTalk, listTalks } from '../chat/talkStore'
import { recordUsage } from '../usage/tokens'
import { CATALOG } from '../extensions/catalog'
import {
  addExtension,
  extensionLaunch,
  listExtensions,
  removeExtension,
  setExtensionEnabled,
  setExtensionHelpers,
  setExtensionEnv
} from '../extensions/store'
import { selfTestServer, type SelfTestProbe } from '../extensions/selftest'
import { deployEvents, getRecipe, isDeploying, removeRecipe, runDeploy, saveRecipe, stopDeploy, type DeployResult } from '../deploy/deploy'
import { backupDir, backupNow, defaultBackupDir, inspectBackup, listBackups, stageRestore } from '../backup/backup'
import { hasBackupPassword, setBackupPassword } from '../backup/lockedSecrets'
import { DEFAULT_NTFY_SERVER, newTopic, sendPhoneAlert, topicUrl } from '../notify/phone'
import { notifyUser } from '../tray'
import {
  listSchedules,
  removeSchedule,
  runScheduleNow,
  saveSchedule,
  scheduleEvents,
  setScheduleEnabled,
  startScheduler,
  summarize as summarizeSchedule,
  watchChatEvent,
  watchDeployEvent
} from '../schedule/scheduler'
import type { ScheduleInput } from '@shared/schedule'
import { fadersOf, fadersText, workModeOf, type HelperRoute, type ProjectWork } from '@shared/balance'
import { chosenLeader } from '@shared/leader'
import { chooseLeader, claudeStandsIn, LEADER_NAMES } from '../orchestrator/leader'
import { runLocalAgent } from '../local/localAgent'
import { localDocuments, localRecall } from '../delegation/codexTool'
import { ownWorkMark, workSettingsFor } from '../projects/work'
import { runTakeover, takeCatchUpNote, type TakeoverRequest } from '../orchestrator/takeover'
import { getPreview, findPreview, previewEvents } from '../preview/preview'
import { beginTurn, handleSessionEvent, skipReview, takeReviewNote } from '../review/reviewFlow'
import { isPlanFile } from '../orchestrator/planGuard'
import { prepareImages, imagesNote } from '../attachments/images'
import { documentsNote, prepareDocuments, withDocuments, type PreparedDocument } from '../attachments/documents'
import { isPicture } from '@shared/attachments'
import { listSecrets, setSecret, deleteSecret, maskProjectSecrets } from '../secrets/vault'
import { trackSummary } from '../delegation/trackReport'
import { refreshPath } from '../env/freshPath'
import {
  publishStatus,
  publishToGitHub,
  ghLoginSessionOptions
} from '../publish/publish'

/** A provider id from the screen, checked against the list. */
function providerId(raw: unknown): ApiProviderId {
  const found = API_PROVIDERS.find((p) => p.id === raw)
  return found ? found.id : apiProviderOf(getSettings()).id
}

export function registerIpcHandlers(getSender: () => WebContents | undefined): void {
  ipc.handle('vibe:ping', () => 'pong')
  ipc.handle('vibe:hostInfo', () => hostInfo())

  ipc.handle('vibe:auth:check', async (_event, cli: CliName) => {
    return cli === 'claude' ? checkClaudeStatus() : checkCodexStatus()
  })

  ipc.handle('vibe:auth:login', async (_event, cli: CliName) => {
    const session = startLoginSession(cli)

    session.on('data', (data: string) => {
      getSender()?.send('vibe:login:data', session.id, data)
    })
    session.on('exit', (exitCode: number) => {
      getSender()?.send('vibe:login:exit', session.id, exitCode)
    })

    return session.id
  })

  ipc.on('vibe:login:write', (_event, sessionId: string, data: string) => {
    getLoginSession(sessionId)?.write(data)
  })

  ipc.on('vibe:login:resize', (_event, sessionId: string, cols: number, rows: number) => {
    getLoginSession(sessionId)?.resize(cols, rows)
  })

  ipc.on('vibe:login:dispose', (_event, sessionId: string) => {
    disposeLoginSession(sessionId)
  })

  function wireInstallSession(session: PtySession): string {
    session.on('data', (data: string) => {
      getSender()?.send('vibe:install:data', session.id, data)
    })
    session.on('exit', async (exitCode: number) => {
      refreshPath(true)
      getSender()?.send('vibe:install:exit', session.id, exitCode)
    })
    return session.id
  }

  ipc.handle('vibe:auth:checkNode', () => isCliOnPath('node'))
  ipc.handle('vibe:auth:checkGit', () => isCliOnPath('git'))

  ipc.handle('vibe:auth:installNode', () => wireInstallSession(startNodeInstallSession()))
  ipc.handle('vibe:auth:installGit', () => wireInstallSession(startGitInstallSession()))

  ipc.handle('vibe:auth:install', (_event, cli: CliName) =>
    wireInstallSession(startInstallSession(cli))
  )

  ipc.on('vibe:install:write', (_event, sessionId: string, data: string) => {
    getInstallSession(sessionId)?.write(data)
  })

  ipc.on('vibe:install:resize', (_event, sessionId: string, cols: number, rows: number) => {
    getInstallSession(sessionId)?.resize(cols, rows)
  })

  ipc.on('vibe:install:dispose', (_event, sessionId: string) => {
    disposeInstallSession(sessionId)
  })

  // Each listed project says whether its folder is here (after a restore from another computer
  // it may not be), and notes its GitHub address while it is, for downloading it again elsewhere.
  ipc.handle('vibe:project:list', () => {
    const projects = listProjects()
    const urls = new Map<string, string>()
    const shown = projects.map((p) => {
      const missing = !existsSync(p.path)
      const url = missing ? null : githubUrlFromConfig(p.path)
      if (url) urls.set(p.id, url)
      return { ...p, ...(url ? { githubUrl: url } : {}), missing }
    })
    setGitHubUrls(urls)
    return shown
  })

  /** Points a project at where its folder is now, keeping its memory, chats, notes and to-dos. */
  const relocate = async (projectId: string, folder: string): Promise<ProjectRecord> => {
    if (!/^[A-Za-z0-9_-]+$/.test(String(projectId))) throw new Error('Invalid project id.')
    const project = getProject(projectId)
    if (!project) throw new Error("That project isn't in the list any more.")
    if (projectBusy(projectId)) throw new Error('Wait until the current request has finished.')
    if (!folder || !existsSync(folder) || !statSync(folder).isDirectory()) throw new Error("That folder doesn't exist.")
    // A folder that is plainly a different GitHub project is a wrong pick, not a move.
    const there = githubUrlFromConfig(folder)
    if (project.githubUrl && there && there.toLowerCase() !== project.githubUrl.toLowerCase()) {
      throw new Error(`That folder is a copy of ${there.replace('https://github.com/', '')}, but “${project.name}” is ${project.githubUrl.replace('https://github.com/', '')}. Pick its own folder.`)
    }
    disposeSession(projectId)
    findPreview(projectId)?.stop(true)
    await ensureRepo(folder)
    return relocateProject(projectId, folder)
  }
  ipc.handle('vibe:project:relocate', async (_event, projectId: string, folder?: string) => {
    let target = folder ? String(folder) : ''
    if (!target) {
      // The desktop window picks with a dialog; a browser sends the folder it browsed to.
      const result = await dialog.showOpenDialog({ title: 'Where is this project now?', properties: ['openDirectory'] })
      if (result.canceled || result.filePaths.length === 0) return null
      target = result.filePaths[0]
    }
    return relocate(projectId, target)
  })
  // Downloads a project whose folder is missing from its GitHub copy, into `parent`, and links it.
  ipc.handle('vibe:project:redownload', async (_event, projectId: string, parent: string, repo?: string) => {
    const project = getProject(String(projectId))
    if (!project) throw new Error("That project isn't in the list any more.")
    // Its own GitHub address when known; otherwise (data from before 0.11.1) the repository the user picked.
    const source = project.githubUrl || String(repo ?? '').trim()
    if (!source) throw new Error('Pick the repository this project is on GitHub.')
    const folder = await cloneRepo(source, String(parent ?? ''))
    return relocate(project.id, folder)
  })

  ipc.handle('vibe:project:setTags', (_event, projectId: string, tags: string[]) => {
    if (!/^[A-Za-z0-9_-]+$/.test(String(projectId))) throw new Error('Invalid project id.')
    return setProjectTags(projectId, tags)
  })

  // A project's own equalizer settings (mode and faders), or null to follow the global equalizer again.
  ipc.handle('vibe:project:setWork', (_event, projectId: string, work: ProjectWork | null) => {
    if (!/^[A-Za-z0-9_-]+$/.test(String(projectId))) throw new Error('Invalid project id.')
    return setProjectWork(projectId, work ?? null)
  })

  // Takes a project off the list; its folder is never touched. With erase,
  // VibeApp's own data for it (history, memory, secrets) is deleted too.
  ipc.handle('vibe:project:remove', (_event, projectId: string, erase: boolean) => {
    if (!/^[A-Za-z0-9_-]+$/.test(projectId)) throw new Error('Invalid project id.')
    const removed = removeProject(projectId, !erase)
    if (!removed) return listProjects()
    if (erase) eraseProjectData(projectId)
    else {
      // Keep the data, but stop anything running for it.
      disposeSession(projectId)
      findPreview(projectId)?.stop(true)
    }
    return listProjects()
  })

  ipc.handle('vibe:project:pickExisting', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'] })
    if (result.canceled || result.filePaths.length === 0) return null
    const projectPath = result.filePaths[0]
    await ensureRepo(projectPath)
    return recordProjectOpened(projectPath)
  })

  // In a browser there are no folder dialogs: the screens browse folders on this computer instead.
  ipc.handle('vibe:fs:listDirs', (_event, dir?: string) => listDirs(dir))
  ipc.handle('vibe:project:openFolder', async (_event, folder: string) => {
    if (!folder || !existsSync(folder) || !statSync(folder).isDirectory()) throw new Error("That folder doesn't exist.")
    await ensureRepo(folder)
    return recordProjectOpened(folder)
  })
  ipc.handle('vibe:project:createFolder', async (_event, parent: string, name: string) => {
    const clean = String(name ?? '').trim()
    if (!clean || /[<>:"/\\|?*]/.test(clean)) throw new Error('Use a folder name without < > : " / \\ | ? *')
    if (!parent || !existsSync(parent)) throw new Error("The place to create it in doesn't exist.")
    const folder = join(parent, clean)
    mkdirSync(folder, { recursive: true })
    await ensureRepo(folder)
    return recordProjectOpened(folder)
  })

  ipc.handle('vibe:project:pickNewFolder', async () => {
    const result = await dialog.showSaveDialog({ properties: ['createDirectory'] })
    if (result.canceled || !result.filePath) return null
    mkdirSync(result.filePath, { recursive: true })
    await ensureRepo(result.filePath)
    return recordProjectOpened(result.filePath)
  })

  ipc.handle(
    'vibe:chat:send',
    trackStarting(async (
      _event,
      projectId: string,
      projectPath: string,
      text: string,
      picked?: PickedElement,
      images?: ImageAttachment[],
      forceBuild?: boolean,
      /** Plan mode (propose a plan, change nothing), or building a plan the user approved. */
      extra?: { mode?: 'build' | 'plan'; approvedPlan?: string; todoId?: string }
    ) => {
      if (!projectPath || !existsSync(projectPath)) {
        throw new Error(`This project's folder isn't on this computer (${projectPath}). Go back to Projects and use “Find it…” or “Get it from GitHub”.`)
      }
      let planning = extra?.mode === 'plan'
      // The answer to "Plan it first?" (the same message again): kept as an example of what the user calls big.
      if (planOffers.get(projectId) === text && (planning || forceBuild)) {
        try {
          recordPlanAnswer(memoryDb(), projectId, maskProjectSecrets(projectId, text), planning ? 'plan' : 'build')
        } catch (err) {
          console.warn('Recording the answer failed:', (err as Error).message)
        }
      }
      planOffers.delete(projectId)
      // "Build this" on a to-do: tick it off when this request finishes (a plan's, once it's built).
      if (extra?.todoId && !planning) turnTodos.set(projectId, { id: String(extra.todoId) })
      else turnTodos.delete(projectId)
      // A plain question doesn't need the full coding session (and its whole
      // conversation re-read on every step): answer it the cheap way.
      if (
        !forceBuild &&
        !planning &&
        !extra?.approvedPlan &&
        !picked &&
        !images?.length &&
        getSettings().autoAsk &&
        !asks.has(projectId) &&
        (isPlainQuestion(text) || isTodoListRequest(text))
      ) {
        runAsk(projectId, projectPath, text, getSender, true)
        return { snapshot: undefined, thumbnails: [] as string[] }
      }

      const project = getProject(projectId)
      const session = getOrCreateSession(
        projectId,
        projectPath,
        project?.sdkSessionId,
        project?.goNutzMode ?? false
      )
      wireSessionEvents(session, projectId, getSender)

      // Before anything else, so a bad file fails the send cleanly.
      const pictures = (images ?? []).filter(isPicture)
      const prepared = pictures.length ? prepareImages(projectId, pictures) : []
      const documents = await prepareDocuments(projectId, (images ?? []).filter((f) => !isPicture(f)))
      const documentNames = documents.length ? documents.map((d) => d.name) : undefined
      /** For every agent but Claude, which can look at a scan's pages as well. */
      const documentText = documents.length ? documentsNote(documents) : undefined

      // Claude's plan is already used up: don't send it to Claude just to be
      // rejected; Codex takes the request (or the user is asked).
      const blockedUntil = claudeBlockedUntil()
      const takeoverMode = getSettings().limitTakeover
      // Claude's fader at Off: Codex plans and builds every request, without asking.
      // Claude not signed in counts as Off. Looked at again first, so signing in counts at once.
      if (claudeMissing()) await checkClaudeStatus().catch(() => undefined)
      let standDown = claudeStandsDown(projectId)
      // Neither the user's pick nor any other agent can lead now: Claude does, if it isn't at Off.
      let standIn: string | undefined
      if (standDown) {
        const choice = await chooseLeader(projectId)
        if ('problem' in choice && choice.claudeCan) {
          standDown = false
          standIn = choice.problem
        }
      }
      // Another agent takes this one, without Haiku's label: a big request still gets the offer to plan it
      // first. (Not when the user is about to be asked who should take it: one question at a time.)
      const goesToOther = standDown || (blockedUntil !== null && takeoverMode === 'auto' && !process.env.VIBEAPP_SKIP_PREEMPTIVE)
      const offerPlan = getSettings().planBigRequests
      if (goesToOther && !planning && !extra && !forceBuild && offerPlan !== 'off') {
        const asked = [peekAskQuestions(projectId), text, documents.length ? `(Attached: ${documents.map((d) => `${d.name}, starting "${d.text.slice(0, 600)}"`).join('; ')})` : ''].filter(Boolean).join('\n')
        if (looksBig(text) || (await judgeSize(asked, workSettingsFor(projectId)))?.big) {
          if (offerPlan === 'always') {
            planning = true
          } else {
            planOffers.set(projectId, text)
            session.emit('event', { type: 'plan_suggested', text } satisfies VibeEvent)
            return { snapshot: undefined, thumbnails: [] as string[] }
          }
        }
      }
      if (planning && (blockedUntil !== null || standDown)) {
        // Claude is out: whoever leads (Codex, the API model or the local model) makes the plan instead, read-only.
        // Nothing is built until it's approved.
        const choice = await chooseLeader(projectId)
        appendUserMessage(projectId, text, { documents: documentNames })
        recordUserMessage(projectId, text, `plan (by ${'leader' in choice ? (choice.member?.name ?? LEADER_NAMES[choice.leader]) : 'nobody'})`)
        if ('problem' in choice) {
          session.emit('event', { type: 'error', message: choice.problem } satisfies VibeEvent)
          session.emit('event', { type: 'turn_complete' } satisfies VibeEvent)
          return { snapshot: undefined, thumbnails: [] as string[] }
        }
        // A question answered just before goes along, as it does for Claude.
        const planText = [takeAskNote(projectId), documentText, text].filter(Boolean).join('\n\n')
        if (choice.leader === 'codex') void runCodexPlan(session, projectId, projectPath, planText)
        else void runHelperPlan(choice.leader, choice.member, session, projectId, projectPath, planText)
        return { snapshot: undefined, thumbnails: [] as string[] }
      }
      if (standDown || (blockedUntil !== null && takeoverMode !== 'off' && !process.env.VIBEAPP_SKIP_PREEMPTIVE)) {
        const snapshot = await takeSnapshot(projectPath, text).catch(() => undefined)
        const thumbnails = prepared.map((p) => p.thumbnail)
        const element = [picked ? pickedNote(picked) : '', documentText].filter(Boolean).join('\n\n') || undefined
        appendUserMessage(projectId, text, {
          snapshot,
          attachment: picked ? describePicked(picked) : undefined,
          images: thumbnails.length ? thumbnails : undefined,
          documents: documentNames
        })
        recordUserMessage(
          projectId,
          text,
          [picked ? describePicked(picked) : '', ...prepared.map((p) => `image: ${p.savedPath}`), ...documents.map((d) => `document #${d.id}: ${d.name}`)]
            .filter(Boolean)
            .join('; ')
        )
        const request: LastRequest = {
          text: [takeAskNote(projectId), extra?.approvedPlan ? codexPlanBuildNote(extra.approvedPlan) : withDocuments(text, documents)].filter(Boolean).join('\n\n'),
          element,
          images: prepared.map((p) => p.savedPath),
          snapshot
        }
        lastRequests.set(projectId, request)
        if (extra?.approvedPlan) {
          rememberApprovedPlan(projectId, extra.approvedPlan)
          startPlanBuild(projectId, extra.approvedPlan)
        }
        if (standDown) {
          startTakeover(session, projectId, projectPath, request, null, chosenLeader(workSettingsFor(projectId)) ? 'chosen' : claudeMissing() ? 'signed-out' : 'faders')
        } else if (takeoverMode === 'ask') {
          session.emit('event', { type: 'takeover_offer', text, resetsAt: blockedUntil } satisfies VibeEvent)
        } else {
          startTakeover(session, projectId, projectPath, request, blockedUntil, claudeOutage() ? 'outage' : 'limit')
        }
        return { snapshot, thumbnails }
      }

      // Snapshot first so "Undo" can put the files back exactly as they
      // were before this message (a failure only costs the undo button).
      // Haiku labels the request meanwhile, so the two waits overlap.
      let snapshotError: string | undefined
      const [snapshot, route] = await Promise.all([
        takeSnapshot(projectPath, text).catch((err: Error) => {
          console.warn('Snapshot failed:', err.message)
          snapshotError = snapshotFailure(err)
          return undefined
        }),
        // "OK, fix it" after a question is judged together with that question.
        routeMessage(
          // Building an approved plan is judged by the plan, not by the "go ahead" line.
          [peekAskQuestions(projectId), extra?.approvedPlan ? `Build this approved plan:\n${extra.approvedPlan.slice(0, 4000)}` : text, documents.length ? `(Attached documents, part of what is asked: ${documents.map((d) => `${d.name}, ${d.text.length} characters, starting "${d.text.slice(0, 600)}"`).join('; ')})` : '']
            .filter(Boolean)
            .join('\n'),
          getSettings(),
          { images: prepared.length, pointedAt: !!picked, projectId, notQuick: planning || !!extra?.approvedPlan || documents.length > 0, planning }
        )
      ])

      // A big request sent in Build: offer to plan it first (or just plan it, if that's the setting).
      const bigAsk = getSettings().planBigRequests
      if (!planning && !extra && !forceBuild && bigAsk !== 'off' && (route.size === 'complex' || looksBig(text))) {
        if (bigAsk === 'always') {
          planning = true
        } else {
          planOffers.set(projectId, text)
          session.emit('event', { type: 'plan_suggested', text } satisfies VibeEvent)
          return { snapshot: undefined, thumbnails: [] as string[] }
        }
      }

      // A very long conversation is re-read on every step. When enabled,
      // continue it in a fresh session seeded with a summary instead (the
      // key facts, history and code map are all in the database anyway).
      // A fresh session the user started by hand brings its summary along now.
      let carried: string | undefined = pendingCarry.get(projectId)
      pendingCarry.delete(projectId)
      if (!carried && session.contextTokens() > rotateThreshold()) {
        try {
          if (getSettings().autoCompact) await compactWithSafeguards(session, projectId)
          else if (getSettings().freshSessions) carried = await rotateWithSummary(session, projectId)
        } catch (err) {
          console.warn('Shrinking the conversation failed; continuing as it is:', (err as Error).message)
        }
      }

      // A quick request after a long gap: the prompt cache has expired, so resuming would re-read the
      // whole conversation at full price for one small job. It runs in a short fresh session instead,
      // and the next bigger request picks the long conversation up again, told what happened between.
      let asideNote: string | undefined
      if (session.isAside() && (route.size !== 'quick' || planning || !!extra?.approvedPlan)) {
        if (session.returnFromAside()) {
          asideNote = takeAsideNote(projectId)
          session.emit('event', { type: 'note', text: '↩ Back in the full conversation, with the quick requests from the break passed along.' } satisfies VibeEvent)
        }
      } else if (
        !carried &&
        !session.isAside() &&
        route.size === 'quick' &&
        !planning &&
        !extra?.approvedPlan &&
        (asideForTests() ||
          (session.idleMs() >= ASIDE_AFTER_IDLE_MS && (session.contextSizeUnknown() || session.contextTokens() >= ASIDE_MIN_TOKENS)))
      ) {
        if (session.stepAside()) {
          asideRequests.set(projectId, [])
          asideNote = ASIDE_START_NOTE
          session.emit('event', {
            type: 'note',
            text: "⚡ A quick request after a long break: it runs in a short fresh session, so the whole conversation isn't read again for it. The next bigger request carries on the conversation."
          } satisfies VibeEvent)
        }
      }
      // The session was started again meanwhile (it resumes the long conversation): still pass them on.
      if (!asideNote && !session.isAside() && asideRequests.has(projectId)) asideNote = takeAsideNote(projectId)

      // The prompt cache is per model, so dropping to Haiku in a big
      // conversation re-processes all of it, costing more than a quick edit
      // saves. Stay on the current model then.
      if (
        route.model === 'haiku' &&
        (session.contextTokens() > CACHE_KEEP_TOKENS || session.contextSizeUnknown())
      ) {
        route.model = null
        route.label = undefined
        route.reason = undefined
        route.detail = undefined
      } else {
        try {
          await session.useModel(route.model)
        } catch (err) {
          console.warn('Model switch failed:', (err as Error).message)
        }
      }

      // Quick edits skip the Codex review: it would take longer than the edit.
      // Planning changes nothing, so there's nothing to review.
      // "That broke it" / "still not working": a mark against whoever built the last request.
      if (route.fixesLast) {
        try {
          markRequest(memoryDb(), projectId, 'complaint')
        } catch {
          // bookkeeping only
        }
      }
      resetDeployTries(projectId)
      beginTurn(projectId, { projectPath, request: text, asked: extra?.approvedPlan ? `Build this approved plan:\n${extra.approvedPlan}` : documents.length ? withDocuments(text, documents) : undefined, snapshot, snapshotError, skipReview: route.skipReview || planning })
      startRequestLog({
        snapshot,
        projectId,
        mode: planning ? 'plan' : extra?.approvedPlan ? 'plan_build' : 'build',
        text,
        balance: `${workModeOf(workSettingsFor(projectId)) === 'manual' ? `manual: ${fadersText(fadersOf(workSettingsFor(projectId)))}` : 'auto'}${ownWorkMark(projectId)}`,
        route: route.label ? `${route.label}${route.reason ? ` · ${route.reason}` : ''}${route.detail ? ` [${route.detail}]` : ''}` : null,
        size: route.size
      })
      const thumbnails = prepared.map((p) => p.thumbnail)
      appendUserMessage(projectId, text, {
        snapshot,
        attachment: picked ? describePicked(picked) : undefined,
        images: thumbnails.length ? thumbnails : undefined,
        documents: documentNames
      })
      if (standIn) session.emit('event', { type: 'note', text: standIn } satisfies VibeEvent)
      // No snapshot means no Undo for this message (and no Codex review): say so, and why.
      if (snapshotError) {
        session.emit('event', { type: 'note', text: `⚠ Undo isn't available for this message: saving a copy of the files failed (${snapshotError}).` } satisfies VibeEvent)
      }
      if (route.label) {
        session.emit('event', {
          type: 'route',
          label: route.label,
          reason: route.reason ?? '',
          detail: route.detail
        } satisfies VibeEvent)
      }
      // The user's own words, for Codex hand-offs and for searching later.
      const element = [picked ? pickedNote(picked) : '', documentText].filter(Boolean).join('\n\n') || undefined
      session.setRequestContext({ text, element, images: prepared.map((p) => p.savedPath), startedAt: new Date().toISOString() })
      recordUserMessage(
        projectId,
        text,
        [picked ? describePicked(picked) : '', ...prepared.map((p) => `image: ${p.savedPath}`), ...documents.map((d) => `document #${d.id}: ${d.name}`)]
          .filter(Boolean)
          .join('; ')
      )
      // Remembered facts and files that look related, found by a local
      // search (free), so Claude doesn't need a tool call to look them up.
      // Quick requests get it too: "which size are the slimes?" is quick,
      // and exactly where memory helps.
      const relevant = await prefetchBlock(projectId, text, 'claude')
      // First request in a project: start mapping the code now, in the background.
      maybeRefreshCodeMap(projectId, projectPath)
      turnRecords.set(projectId, { request: text, replies: [], actions: [], commands: [], stopped: false, hadError: false, startedAt: new Date().toISOString() })
      lastRequests.set(projectId, { text: withDocuments(text, documents), element, images: prepared.map((p) => p.savedPath), snapshot })
      const message = [
        carried,
        asideNote,
        // What Codex did on its own while Claude was out.
        takeCatchUpNote(projectId),
        takeUndoNote(projectId),
        takeAskNote(projectId),
        route.note,
        planning
          ? "[VibeApp note: Plan mode. Explore and propose a plan for the user to approve; change nothing yet. If this message needs something done now rather than planned, call mcp__vibe_tools__leave_plan_mode first (it asks the user).]"
          : undefined,
        extra?.approvedPlan ? approvedPlanNote(extra.approvedPlan) : undefined,
        relevant,
        picked ? pickedNote(picked) : undefined,
        prepared.length ? imagesNote(prepared) : undefined,
        documents.length ? documentsNote(documents, true) : undefined,
        text
      ]
        .filter(Boolean)
        .join('\n\n')
      try {
        await session.setPlanning(planning)
      } catch (err) {
        console.warn('Switching plan mode failed:', (err as Error).message)
      }
      if (extra?.approvedPlan) {
        rememberApprovedPlan(projectId, extra.approvedPlan)
        startPlanBuild(projectId, extra.approvedPlan)
      }
      session.send(
        message,
        [...prepared.map((p) => p.block), ...documents.flatMap((d) => (d.block ? [d.block] : []))]
      )
      return { snapshot, thumbnails }
    })
  )

  ipc.handle(
    'vibe:chat:undo',
    async (_event, projectPath: string, snapshot: string, projectId?: string, kind?: 'undo' | 'redo', request?: string) => {
      const result = await restoreSnapshot(projectPath, snapshot)
      // Undo is the clearest verdict on a request: a mark against whoever built it.
      if (projectId && kind !== 'redo' && result.changedFiles.length) {
        try {
          markRequest(memoryDb(), projectId, 'undone', snapshot)
        } catch {
          // bookkeeping only
        }
      }
      // Memory and Claude would otherwise still believe the undone work exists.
      if (projectId && result.changedFiles.length) {
        const files = result.changedFiles.slice(0, 15).join(', ')
        const what =
          kind === 'redo'
            ? `The user pressed Redo: the changes to ${files} are back.`
            : `The user pressed Undo: ${files} ${result.changedFiles.length === 1 ? 'is' : 'are'} back to how ${result.changedFiles.length === 1 ? 'it was' : 'they were'} before the request${request ? ` "${request.slice(0, 120)}"` : ''}, so the work done in it (and anything after) is gone.`
        recordUserMessage(projectId, `[${what}]`, kind ?? 'undo')
        undoNotes.set(projectId, [...(undoNotes.get(projectId) ?? []), what])
      }
      return result
    }
  )

  ipc.on('vibe:chat:skipReview', (_event, projectId: string) => skipReview(projectId))

  // Stop: while Codex is reviewing, Claude is already done, so just skip the
  // review; otherwise interrupt Claude (and any Codex hand-off it's waiting on).
  // The user approved, asked to change, or cancelled a proposed plan: keep that in the chat (for
  // every screen, and for when it's reopened), and leave plan mode when it's cancelled.
  ipc.handle('vibe:chat:planDecided', async (_event, projectId: string, toolUseId: string, decision: 'approved' | 'revised' | 'cancelled') => {
    const event: VibeEvent = { type: 'plan_decided', toolUseId, decision }
    postChatEvent(projectId, event, getSender)
    if (decision === 'cancelled') {
      await getSession(projectId)?.setPlanning(false)
      clearPlanFile(projectId)
    }
  })

  // The user chose "Compact now".
  ipc.handle('vibe:chat:compactNow', async (_event, projectId: string, projectPath: string) => {
    if (asks.has(projectId) || takeovers.has(projectId)) {
      return { ok: false, message: 'Wait for the current request to finish first.' }
    }
    const project = getProject(projectId)
    const session = getOrCreateSession(projectId, projectPath, project?.sdkSessionId, project?.goNutzMode ?? false)
    wireSessionEvents(session, projectId, getSender)
    try {
      const result = await compactWithSafeguards(session, projectId)
      if (!result) {
        return { ok: false, message: "The conversation couldn't be compacted right now (a request may still be running)." }
      }
      return { ok: true, before: result.before, after: result.after }
    } catch (err) {
      return { ok: false, message: `Couldn't compact the conversation: ${(err as Error).message}` }
    }
  })

  // The user chose "Start a fresh session now".
  ipc.handle('vibe:chat:rotateNow', async (_event, projectId: string, projectPath: string) => {
    if (asks.has(projectId) || takeovers.has(projectId)) {
      return { ok: false, message: 'Wait for the current request to finish first.' }
    }
    const project = getProject(projectId)
    const session = getOrCreateSession(projectId, projectPath, project?.sdkSessionId, project?.goNutzMode ?? false)
    wireSessionEvents(session, projectId, getSender)
    try {
      const carried = await rotateWithSummary(session, projectId)
      if (!carried) {
        return {
          ok: false,
          message:
            "A fresh session couldn't be started right now (a request may still be running, or there's no conversation to summarise yet)."
        }
      }
      pendingCarry.set(projectId, carried)
      return { ok: true }
    } catch (err) {
      return { ok: false, message: `Couldn't start a fresh session: ${(err as Error).message}` }
    }
  })

  ipc.handle('vibe:chat:contextSize', (_event, projectId: string) => getSession(projectId)?.contextTokens() ?? 0)

  ipc.handle('vibe:chat:stop', async (_event, projectId: string) => {
    const ask = asks.get(projectId)
    if (ask) {
      ask.abort()
      return
    }
    const takeover = takeovers.get(projectId)
    if (takeover) {
      takeover.abort()
      return
    }
    if (skipReview(projectId)) return
    await getSession(projectId)?.stop()
  })

  // Ask mode: answer a question about the project without changing anything.
  ipc.handle('vibe:chat:ask', async (_event, projectId: string, projectPath: string, text: string, files?: ImageAttachment[]) => {
    const attached = (files ?? []).filter((f) => !isPicture(f))
    runAsk(projectId, projectPath, text, getSender, false, await prepareDocuments(projectId, attached))
  })

  ipc.handle('vibe:memory:brief', (_event, projectId: string) => getBrief(projectId) ?? null)
  ipc.handle('vibe:memory:refreshBrief', async (_event, projectId: string, projectPath: string) => {
    const brief = await refreshBrief(projectId, projectPath, { force: true })
    return brief ?? getBrief(projectId) ?? null
  })

  ipc.handle('vibe:talk:list', () => listTalks())
  ipc.handle('vibe:talk:load', (_event, id: string) => getTalk(id) ?? null)
  ipc.handle('vibe:talk:send', (_event, id: string, text: string, agent: TalkAgent) => runTalk(id, text, agent))
  ipc.handle('vibe:talk:agents', () => talkAgentsReady())

  // ---- the command line under a project's preview ----
  const terminalEvents = {
    data: (id: string, data: string) => getSender()?.send('vibe:term:data', id, data),
    exit: (id: string, exitCode: number) => getSender()?.send('vibe:term:exit', id, exitCode)
  }
  ipc.handle('vibe:term:open', (_event, projectId: string, cols?: number, rows?: number) => {
    refreshPath()
    const project = getProject(String(projectId))
    if (!project) throw new Error("That project isn't in Starwright.")
    if (!existsSync(project.path)) throw new Error(`The project folder isn't there: ${project.path}`)
    return openTerminal(project.id, project.path, terminalEvents, { cols, rows })
  })
  ipc.handle('vibe:term:restart', (_event, projectId: string, cols?: number, rows?: number) => {
    refreshPath(true)
    const project = getProject(String(projectId))
    if (!project) throw new Error("That project isn't in Starwright.")
    closeProjectTerminal(project.id)
    return openTerminal(project.id, project.path, terminalEvents, { cols, rows })
  })
  ipc.on('vibe:term:write', (_event, id: string, data: string) => writeTerminal(String(id), String(data)))
  ipc.on('vibe:term:resize', (_event, id: string, cols: number, rows: number) => resizeTerminal(String(id), Number(cols), Number(rows)))

  // ---- the Run view: a project that isn't a web page, run in a terminal in the preview ----
  const runProject = (projectId: string): { id: string; path: string } => {
    const project = getProject(String(projectId))
    if (!project) throw new Error("That project isn't in Starwright.")
    if (!existsSync(project.path)) throw new Error(`The project folder isn't there: ${project.path}`)
    return project
  }
  const runEvents = {
    data: (id: string, data: string) => getSender()?.send('vibe:run:data', id, data),
    exit: (projectId: string, id: string, result: RunResult) => getSender()?.send('vibe:run:exit', projectId, id, result)
  }
  ipc.handle('vibe:run:state', (_event, projectId: string) => {
    const project = runProject(projectId)
    const state = getRuns(project.id, project.path)
    return { ...state, backlog: state.active ? runBacklog(state.active.id) : '' }
  })
  ipc.handle('vibe:run:save', (_event, projectId: string, run: Partial<RunRecipe>) => {
    const project = runProject(projectId)
    return saveRun(project.id, project.path, run ?? {})
  })
  ipc.handle('vibe:run:delete', (_event, projectId: string, runId: string) => {
    const project = runProject(projectId)
    return deleteRun(project.id, project.path, String(runId))
  })
  ipc.handle('vibe:run:start', async (_event, projectId: string, runId: string, options?: { cols?: number; rows?: number; auto?: boolean }) => {
    refreshPath()
    const project = runProject(projectId)
    // Where the project's files are now, so a run going by itself skips when nothing changed since the last.
    const tree = await snapshotTree(project.path).catch(() => undefined)
    return startRun(project.id, project.path, String(runId), runEvents, {
      cols: Number(options?.cols) || undefined,
      rows: Number(options?.rows) || undefined,
      auto: options?.auto === true,
      tree
    })
  })
  ipc.handle('vibe:run:stop', (_event, projectId: string) => stopRun(String(projectId)))
  ipc.on('vibe:run:write', (_event, id: string, data: string) => writeRun(String(id), String(data)))
  ipc.on('vibe:run:resize', (_event, id: string, cols: number, rows: number) => resizeRun(String(id), Number(cols), Number(rows)))
  ipc.handle('vibe:talk:stop',(_event, id: string) => stopTalk(id))
  ipc.handle('vibe:talk:delete', (_event, id: string) => deleteTalk(id))

  // The user chose "Let another agent do it" after being offered a takeover.
  ipc.handle('vibe:chat:takeover', (_event, projectId: string, projectPath: string) => {
    const request = lastRequests.get(projectId)
    if (!request) return
    const project = getProject(projectId)
    const session = getOrCreateSession(projectId, projectPath, project?.sdkSessionId, project?.goNutzMode ?? false)
    wireSessionEvents(session, projectId, getSender)
    startTakeover(session, projectId, projectPath, request, claudeBlockedUntil(), claudeOutage() ? 'outage' : 'limit')
  })

  ipc.handle('vibe:chat:setGoNutzMode', async (_event, projectId: string, enabled: boolean) => {
    setGoNutzMode(projectId, enabled)
    await getSession(projectId)?.setGoNutzMode(enabled)
  })

  ipc.handle('vibe:chat:isGoNutzMode', (_event, projectId: string) => {
    return getSession(projectId)?.isGoNutzMode() ?? getProject(projectId)?.goNutzMode ?? false
  })

  ipc.handle('vibe:chat:loadTranscript', (_event, projectId: string) => loadTranscript(projectId))
  // The recent part only: what the chat shows when it opens (0 = everything).
  ipc.handle('vibe:chat:loadRecent', (_event, projectId: string, requests: number) => {
    // The first open since commands became searchable: move the project's older ones over, once the chat shows.
    setTimeout(() => ensureRunsImported(String(projectId)), 2000)
    return loadRecentTranscript(projectId, Number(requests) || 0)
  })

  ipc.on(
    'vibe:chat:confirmationResponse',
    (_event, projectId: string, confirmationId: string, approved: boolean, answers?: QuestionAnswers) => {
      getSession(projectId)?.resolveConfirmation(confirmationId, approved, answers)
      if (answers) {
        // Keep the answers in the chat history, like anything else the user said.
        const text = Object.entries(answers)
          .map(([question, answer]) => `${question} → ${answer}`)
          .join('\n')
        appendUserMessage(projectId, text)
      }
    }
  )

  ipc.handle('vibe:chat:pendingConfirmations', (_event, projectId: string) =>
    getSession(projectId)?.pendingConfirmations() ?? []
  )

  ipc.on('vibe:chat:dispose', (_event, projectId: string) => {
    disposeSession(projectId)
  })

  ipc.handle('vibe:git:hasChanges', (_event, projectPath: string) =>
    hasUncommittedChanges(projectPath)
  )

  ipc.handle('vibe:git:suggestMessage', (_event, projectPath: string) =>
    suggestCheckpointMessage(projectPath)
  )

  ipc.handle('vibe:git:checkpoint', (_event, projectPath: string, message: string) =>
    checkpoint(projectPath, message)
  )

  ipc.handle('vibe:git:history', (_event, projectPath: string) => history(projectPath))

  ipc.handle('vibe:git:restore', (_event, projectPath: string, commitHash: string) =>
    restoreCheckpoint(projectPath, commitHash)
  )

  function scopeKey(scope: MemoryScope, projectId: string): string {
    return scope === 'global' ? GLOBAL_SCOPE : projectId
  }

  ipc.handle(
    'vibe:memory:list',
    (_event, projectId: string, scope: MemoryScope, includeForgotten?: boolean) =>
      withGoesWith(memoryDb(), listFacts(memoryDb(), scopeKey(scope, projectId), !!includeForgotten))
  )

  ipc.handle(
    'vibe:memory:add',
    (_event, projectId: string, scope: MemoryScope, text: string, category?: MemoryCategory, key?: boolean) =>
      rememberFact(memoryDb(), scopeKey(scope, projectId), text, 'user', { category, key }).fact
  )

  ipc.handle(
    'vibe:memory:update',
    (_event, id: string, patch: { text?: string; category?: MemoryCategory; key?: boolean }) =>
      updateFact(memoryDb(), id, patch)
  )

  ipc.handle('vibe:memory:forget', (_event, id: string) => forgetFact(memoryDb(), id, 'forgotten by you'))
  ipc.handle('vibe:memory:restore', (_event, id: string) => restoreFact(memoryDb(), id))
  ipc.handle('vibe:memory:delete', (_event, id: string) => deleteFact(memoryDb(), id))
  ipc.handle('vibe:memory:tidy', (_event, projectId: string, scope: MemoryScope) =>
    tidyMemory(scopeKey(scope, projectId))
  )
  // The health check: what it found, check now, apply a fix, dismiss one.
  const healthScope = (scope: string, projectId: string): string => (scope === GLOBAL_SCOPE ? GLOBAL_SCOPE : String(projectId))
  ipc.handle('vibe:memory:health', (_event, projectId: string) => memoryHealth(String(projectId)))
  ipc.handle('vibe:memory:healthCheck', (_event, projectId: string) => checkMemoryHealth(String(projectId)))
  ipc.handle('vibe:memory:healthApply', (_event, projectId: string, scope: string, issueId: string, action: MemoryHealthAction) => {
    if (!['rewrite-brief', 'merge', 'unmark-key', 'forget', 'make-global'].includes(action)) throw new Error('Unknown fix.')
    const message = applyHealthFix(healthScope(scope, projectId), String(issueId), action)
    return { message, health: memoryHealth(String(projectId)) }
  })
  ipc.handle('vibe:memory:healthDismiss', (_event, projectId: string, scope: string, issueId: string) => {
    dismissHealthIssue(healthScope(scope, projectId), String(issueId))
    return memoryHealth(String(projectId))
  })
  ipc.handle('vibe:memory:searchStatus', async (): Promise<MemorySearchStatus> => {
    const s = await searchStatus(memoryDb())
    return { byMeaning: s.byMeaning, model: s.model, facts: s.facts, factsDone: s.factsDone, files: s.files, filesDone: s.filesDone }
  })
  ipc.handle('vibe:memory:plans', (_event, projectId: string): ApprovedPlan[] => recentPlans(memoryDb(), projectId, 50).reverse())
  ipc.handle('vibe:memory:plan', (_event, projectId: string, id: number): ApprovedPlan | null => getPlan(memoryDb(), projectId, Number(id)))

  ipc.handle('vibe:extensions:list', async () => ({
    installed: listExtensions(),
    catalog: CATALOG,
    nodeAvailable: (await findCli('npx')) !== 'missing'
  }))
  ipc.handle('vibe:extensions:add', (_event, draft: ExtensionDraft) => {
    const added = addExtension(draft)
    refreshExtensionsForAllSessions()
    return added
  })
  ipc.handle('vibe:extensions:setEnabled', (_event, id: string, enabled: boolean) => {
    setExtensionEnabled(id, enabled)
    refreshExtensionsForAllSessions()
  })
  // The API model and the local model read the list at each hand-off, so nothing else needs refreshing; the
  // sessions are, so Claude's hand-off tool says who has which tools.
  ipc.handle('vibe:extensions:setHelpers', (_event, id: string, helpers: { forApi?: boolean; forLocal?: boolean }) => {
    setExtensionHelpers(id, helpers)
    refreshExtensionsForAllSessions()
  })
  ipc.handle('vibe:extensions:setEnv', (_event, id: string, env: Record<string, string>) => {
    setExtensionEnv(id, env)
    refreshExtensionsForAllSessions()
  })
  // The project's to-do list and notes (its Notes tab).
  sendTodosChanged = (projectId) => getSender()?.send('vibe:todos:changed', projectId)
  watchTodos()
  ipc.handle('vibe:todos:list', (_event, projectId: string) => listTodos(memoryDb(), projectId))
  ipc.handle('vibe:todos:add', (_event, projectId: string, text: string, top?: boolean) => {
    addTodo(memoryDb(), projectId, text, 'user', { top: !!top })
    todosChanged(projectId)
    return listTodos(memoryDb(), projectId)
  })
  ipc.handle('vibe:todos:update', (_event, projectId: string, id: string, patch: { text?: string; done?: boolean }) => {
    updateTodo(memoryDb(), projectId, id, { text: patch?.text, done: patch?.done })
    todosChanged(projectId)
    return listTodos(memoryDb(), projectId)
  })
  ipc.handle('vibe:todos:remove', (_event, projectId: string, id: string) => {
    deleteTodo(memoryDb(), projectId, id)
    todosChanged(projectId)
    return listTodos(memoryDb(), projectId)
  })
  ipc.handle('vibe:todos:clearDone', (_event, projectId: string) => {
    clearDoneTodos(memoryDb(), projectId)
    todosChanged(projectId)
    return listTodos(memoryDb(), projectId)
  })
  ipc.handle('vibe:todos:reorder', (_event, projectId: string, ids: string[]) => {
    reorderTodos(memoryDb(), projectId, Array.isArray(ids) ? ids.map(String) : [])
    todosChanged(projectId)
    return listTodos(memoryDb(), projectId)
  })
  // The Files pane: read-only, always by project id (the folder comes from the project list, never the screen).
  const projectFolder = (projectId: string): string => {
    const project = getProject(String(projectId))
    if (!project) throw new Error("That project isn't in the list any more.")
    return project.path
  }
  ipc.handle('vibe:files:list', (_event, projectId: string) => listProjectFiles(projectFolder(projectId)))
  ipc.handle('vibe:files:read', (_event, projectId: string, path: string) => readProjectFile(projectFolder(projectId), path))
  ipc.handle('vibe:files:open', async (_event, projectId: string, path: string) => {
    const problem = await shell.openPath(safeProjectPath(projectFolder(projectId), path))
    if (problem) throw new Error(problem)
  })

  ipc.handle('vibe:notes:get', (_event, projectId: string) => getNotes(memoryDb(), projectId))
  ipc.handle('vibe:notes:set', (_event, projectId: string, text: string) => {
    const updatedAt = setNotes(memoryDb(), projectId, String(text ?? ''))
    getSender()?.send('vibe:notes:changed', projectId, updatedAt)
    return { updatedAt }
  })

  // One-click Deploy: the project's recipe, run by VibeApp with no AI.
  // Deploy steps run with the project's secrets, so their output is masked like the chat's.
  deployEvents.on('event', (projectId: string, event: DeployEvent) => getSender()?.send('vibe:deploy:event', projectId, maskProjectSecrets(projectId, event)))
  deployEvents.on('changed', (projectId: string) => getSender()?.send('vibe:deploy:changed', projectId))
  deployEvents.on('recipe-ready', (projectId: string, recipe: DeployRecipe) => {
    const event: VibeEvent = { type: 'deploy_recipe_ready', name: recipe.name, steps: recipe.steps.length }
    postChatEvent(projectId, event, getSender)
  })
  ipc.handle('vibe:deploy:get', (_event, projectId: string) => ({ recipe: getRecipe(projectId), running: isDeploying(projectId) }))
  ipc.handle('vibe:deploy:save', (_event, projectId: string, recipe: Partial<DeployRecipe>) => saveRecipe(projectId, recipe, 'user', true))
  ipc.handle('vibe:deploy:remove', (_event, projectId: string) => removeRecipe(projectId))
  ipc.handle('vibe:deploy:stop', (_event, projectId: string) => stopDeploy(projectId))
  ipc.handle('vibe:deploy:run', (_event, projectId: string, projectPath: string) => {
    // Refused straight away (the window and schedules show why), rather than only in the chat.
    if (!getRecipe(projectId)?.confirmed) throw new Error('Check the deploy recipe and save it before running it.')
    if (isDeploying(projectId)) throw new Error('A deploy is already running for this project.')
    void deployNow(projectId, projectPath, 'user', getSender).catch(() => undefined)
    return { started: true }
  })

  // Schedules: requests, the next to-do, Deploy or a site check at set times (or after each Deploy).
  const scheduleChat = (projectId: string, event: VibeEvent): void => {
    postChatEvent(projectId, event, getSender)
  }
  deployEvents.on('event', (projectId: string, event: DeployEvent) => {
    watchDeployEvent(projectId, event)
    if (event.type === 'finished') pluginEvent(projectId, 'deploy-end', { ok: event.ok, stopped: !!event.stopped, failedStep: event.failedStep ?? null })
  })
  // Plugins: their commands run from their buttons, panels, hooks and schedules.
  startPluginRuntime({
    chatEvent: (projectId, event) => postChatEvent(projectId, event, getSender),
    notify: notifyUser,
    send: (channel, ...args) => getSender()?.send(channel, ...args)
  })
  onHandoffFinished((id) => {
    const row = memoryDb().prepare('SELECT project_id, agent, status, task_kind, model, files FROM handoffs WHERE id = ?').get(id) as Record<string, unknown> | undefined
    if (!row) return
    let files: string[] = []
    try {
      files = JSON.parse(String(row.files ?? '[]')) as string[]
    } catch {
      files = []
    }
    pluginEvent(String(row.project_id), 'handoff-end', { agent: row.agent, status: row.status, kind: row.task_kind ?? null, model: row.model ?? null, files })
  })
  addEventSink((channel, args) => {
    if (channel !== 'vibe:chat:event') return
    watchChatEvent(args[0] as string, args[1] as VibeEvent)
    observeRequestLog(args[0] as string, args[1] as VibeEvent)
    recordRunEvent(args[0] as string, args[1] as VibeEvent)
    if ((args[1] as VibeEvent).type === 'turn_complete') autoBackup(args[0] as string)
    watchQueueEvent(args[0] as string, args[1] as VibeEvent)
    const event = args[1] as VibeEvent
    if (event.type === 'background' && event.phase === 'applied') {
      // Claude's conversation didn't see it happen: told with the next request, like an Undo.
      const projectId = args[0] as string
      const files = (event.files ?? []).map((f) => f.path).slice(0, 15).join(', ') || 'some files'
      const what = `While you were working, ${event.agent === 'api' ? 'the API model' : 'Codex'} did the user's to-do "${event.text.slice(0, 160)}" in the background, and its changes to ${files} were merged into the project.`
      recordUserMessage(projectId, `[${what}]`, 'background')
      undoNotes.set(projectId, [...(undoNotes.get(projectId) ?? []), what])
    }
  })
  // A request, a question, a takeover or a deploy is running (what a background to-do waits for before it comes in).
  const requestRunning = (projectId: string): boolean =>
    !!getSession(projectId)?.isBusy() || asks.has(projectId) || takeovers.has(projectId) || startingRequests.has(projectId) || isDeploying(projectId)
  // ...or a finished background to-do is being merged into the files.
  const projectBusy = (projectId: string): boolean => requestRunning(projectId) || backgroundBringingIn(projectId)
  // A chat opened again (after Settings, Memory, another project, a phone) shows a request still running as running,
  // including one still being got ready for Claude.
  ipc.handle(
    'vibe:chat:busy',
    (_event, projectId: string) => !!getSession(projectId)?.isBusy() || asks.has(projectId) || takeovers.has(projectId) || startingRequests.has(projectId)
  )
  // The message of a request still being got ready: not in the saved chat yet, so the chat adds it.
  ipc.handle('vibe:chat:starting', (_event, projectId: string) => startingRequests.get(projectId) ?? null)
  // Messages typed while a request runs wait in line and go one at a time once the project is free.
  initQueue({
    busy: projectBusy,
    start: async (projectId, message) => {
      const path = getProject(projectId)?.path
      if (!path) throw new Error("This project isn't in Starwright any more.")
      if (message.mode === 'ask') {
        await invoke('vibe:chat:ask', [projectId, path, message.text, message.images])
        return
      }
      // As if typed now: Plan goes as a plan; Build may still be answered as a quick question or offered a plan first.
      const planning = message.mode === 'plan'
      return (await invoke('vibe:chat:send', [
        projectId,
        path,
        message.text,
        message.picked,
        message.images,
        planning || message.forceBuild === true,
        planning ? { mode: 'plan' } : undefined
      ])) as { snapshot?: string; thumbnails?: string[] } | undefined
    },
    chatEvent: scheduleChat,
    changed: (projectId, state) => getSender()?.send('vibe:queue:changed', projectId, state),
    sent: (projectId, text, result) => getSender()?.send('vibe:queue:sent', projectId, text, result),
    file: join(app.getPath('userData'), 'queued-messages.json')
  })
  ipc.handle('vibe:queue:list', (_event, projectId: string) => getQueue(String(projectId)))
  ipc.handle('vibe:queue:add', (_event, projectId: string, input: QueueInput) => {
    if (!getProject(String(projectId))) throw new Error("That project isn't in Starwright.")
    return addToQueue(String(projectId), input)
  })
  ipc.handle('vibe:queue:edit', (_event, projectId: string, id: string, text: string) => editQueued(String(projectId), String(id), String(text ?? '')))
  ipc.handle('vibe:queue:remove', (_event, projectId: string, id: string) => removeQueued(String(projectId), String(id)))
  ipc.handle('vibe:queue:move', (_event, projectId: string, id: string, by: number) => moveQueued(String(projectId), String(id), by < 0 ? -1 : 1))
  ipc.handle('vibe:queue:resume', (_event, projectId: string) => resumeQueue(String(projectId)))
  ipc.handle('vibe:queue:sendNow', (_event, projectId: string, id: string) => sendQueuedNow(String(projectId), String(id)))

  // A to-do done by Codex or the API model in a copy of the project while the user carries on; merged in when it's done.
  initBackground({
    busy: requestRunning,
    chooseAgent: chooseBackgroundAgent,
    run: runBackgroundHelper,
    review: reviewBackground,
    chatEvent: scheduleChat,
    userMessage: (projectId, text, snapshot) => {
      appendUserMessage(projectId, text, { snapshot })
    },
    changed: (projectId, job) => getSender()?.send('vibe:background:changed', projectId, job),
    todoDone: (projectId, todoId) => {
      try {
        updateTodo(memoryDb(), projectId, todoId, { done: true })
        todosChanged(projectId)
      } catch {
        // the to-do was removed meanwhile
      }
    },
    root: join(tmpdir(), 'starwright-background')
  })
  ipc.handle('vibe:background:get', (_event, projectId: string) => getBackground(String(projectId)))
  ipc.handle('vibe:background:start', (_event, projectId: string, input: { text: string; todoId?: string }) => {
    const project = getProject(String(projectId))
    if (!project) throw new Error("That project isn't in Starwright.")
    return startBackground(project.id, project.path, input)
  })
  ipc.handle('vibe:background:stop', (_event, projectId: string) => stopBackground(String(projectId)))
  ipc.handle('vibe:background:resolve', (_event, projectId: string, id: string, choice: BackgroundChoice) =>
    resolveBackground(String(projectId), String(id), choice === 'background' || choice === 'mine' ? choice : 'discard')
  )
  // A failed hand-off's half-done changes: removed with the user's OK (file by file, leaving any that changed
  // again since), or put back the same way.
  ipc.handle(
    'vibe:handoff:cleanup',
    async (_event, projectId: string, input: { id: string; agent: string; before: string; after: string; action: 'removed' | 'restored' }) => {
      const project = getProject(String(projectId))
      if (!project) throw new Error("That project isn't in Starwright.")
      if (projectBusy(project.id)) throw new Error('Wait until the current request has finished.')
      const removing = input.action !== 'restored'
      const { undone, kept } = removing
        ? await undoChange(project.path, String(input.before), String(input.after))
        : await undoChange(project.path, String(input.after), String(input.before))
      const event: VibeEvent = { type: 'handoff_cleanup', id: String(input.id), action: removing ? 'removed' : 'restored', undone, kept }
      postChatEvent(project.id, event, getSender)
      if (undone.length) {
        const agent = String(input.agent).slice(0, 40)
        const list = undone.slice(0, 15).join(', ')
        const notes = undoNotes.get(project.id) ?? []
        notes.push(
          removing
            ? `The user removed the half-done changes ${agent} left when its hand-off failed (${list}); those files are as they were before that hand-off.`
            : `The user put back the half-done changes ${agent} left when its hand-off failed (${list}).`
        )
        undoNotes.set(project.id, notes)
      }
      return { undone, kept }
    }
  )
  scheduleEvents.on('changed', (projectId: string) => getSender()?.send('vibe:schedules:changed', projectId))
  scheduleEvents.on('ready', (projectId: string, s: Schedule) =>
    scheduleChat(projectId, { type: 'schedule_ready', scheduleId: s.id, name: s.name, summary: summarizeSchedule(s) })
  )
  startScheduler({
    projectPath: (projectId) => getProject(projectId)?.path,
    busy: projectBusy,
    startRequest: async (projectId, projectPath, text, mode, todoId) => {
      if (mode === 'ask') await invoke('vibe:chat:ask', [projectId, projectPath, text])
      // As Build (or Plan) for sure: no "plan it first?" or quick-question detour with nobody there to answer.
      else await invoke('vibe:chat:send', [projectId, projectPath, text, undefined, undefined, true, { mode, ...(todoId ? { todoId } : {}) }])
    },
    startDeploy: async (projectId, projectPath) => {
      await invoke('vibe:deploy:run', [projectId, projectPath])
    },
    backup: (projectId, projectPath) => backupToGitHub(projectId, projectPath),
    chatEvent: scheduleChat,
    notify: notifyUser,
    projectName,
    topTodo: (projectId) => listTodos(memoryDb(), projectId).find((t) => !t.done),
    claudeUsage: async () => {
      const usage = await getUsage('claude')
      return usage.windows.length ? Math.max(...usage.windows.map((w) => w.usedPercent)) : undefined
    }
  })
  const withNames = (list: Schedule[]): (Schedule & { projectName: string })[] => list.map((s) => ({ ...s, projectName: projectName(s.projectId) }))
  ipc.handle('vibe:schedules:list', (_event, projectId: string) => listSchedules(String(projectId)))
  ipc.handle('vibe:schedules:all', () => withNames(listSchedules()))
  ipc.handle('vibe:schedules:save', (_event, projectId: string, input: ScheduleInput & { id?: string }) => {
    if (!getProject(projectId)) throw new Error("That project isn't in Starwright.")
    return saveSchedule(projectId, input ?? {}, 'user', true)
  })
  ipc.handle('vibe:schedules:setEnabled', (_event, id: string, enabled: boolean) => setScheduleEnabled(String(id), !!enabled))
  ipc.handle('vibe:schedules:remove', (_event, id: string) => removeSchedule(String(id)))
  ipc.handle('vibe:schedules:runNow', (_event, id: string) => runScheduleNow(String(id)))

  // GitHub: the project's copy there (backups, newer work from another computer, downloading one).
  const githubChanged = (projectId: string): void => getSender()?.send('vibe:github:changed', projectId)
  const githubNote = (projectId: string, text: string): void => {
    const event: VibeEvent = { type: 'github_note', text }
    postChatEvent(projectId, event, getSender)
  }
  async function backupToGitHub(projectId: string, projectPath: string): Promise<string> {
    if (!(await githubUrl(projectPath))) throw new Error('This project has no GitHub copy yet: make one with the GitHub button.')
    const message = `Backup: ${await suggestCheckpointMessage(projectPath).catch(() => 'latest work')}`
    try {
      const pushed = await uploadToGitHub(projectId, projectPath, message)
      return pushed ? 'Uploaded to GitHub.' : 'Nothing new to upload.'
    } catch (err) {
      backupFailed(projectId, (err as Error).message)
      throw err
    } finally {
      githubChanged(projectId)
    }
  }
  // After each finished request (when switched on): a line in the chat and a
  // phone alert only when a backup can't go, once per problem, and when it works again.
  const autoProblems = new Map<string, string>()
  const autoTimers = new Map<string, NodeJS.Timeout>()
  function autoBackup(projectId: string): void {
    if (!getProject(projectId)?.githubAutoBackup) return
    clearTimeout(autoTimers.get(projectId))
    autoTimers.set(
      projectId,
      setTimeout(async () => {
        autoTimers.delete(projectId)
        const project = getProject(projectId)
        // Busy again (a queued message): the next finished request backs it all up.
        if (!project?.githubAutoBackup || projectBusy(projectId) || !(await githubUrl(project.path).catch(() => null))) return
        try {
          await backupToGitHub(projectId, project.path)
          if (autoProblems.delete(projectId)) githubNote(projectId, '💾 Backing up to GitHub works again: everything is uploaded.')
        } catch (err) {
          const problem = (err as Error).message
          if (autoProblems.get(projectId) === problem) return
          autoProblems.set(projectId, problem)
          const behind = err instanceof BehindError
          githubNote(
            projectId,
            behind
              ? "💾 Not backed up: GitHub has newer work for this project from your other computer. Press 'Get it' at the top of the chat, and backups carry on."
              : `💾 Couldn't back up to GitHub: ${problem}`
          )
          notifyUser(`${projectName(projectId)}: GitHub backup didn't go`, behind ? 'GitHub has newer work from your other computer: get it first.' : problem)
        }
      }, Number(process.env.VIBEAPP_GITHUB_BACKUP_DELAY_MS) || 4000)
    )
  }
  ipc.handle('vibe:github:status', (_event, projectId: string, projectPath: string, fetch?: boolean) =>
    syncStatus(String(projectId), String(projectPath), fetch !== false)
  )
  ipc.handle('vibe:github:backup', async (_event, projectId: string, projectPath: string) => {
    const result = await backupToGitHub(String(projectId), String(projectPath))
    autoProblems.delete(projectId)
    return result
  })
  ipc.handle('vibe:github:setAutoBackup', async (_event, projectId: string, enabled: boolean) => {
    setGitHubAutoBackup(String(projectId), !!enabled)
    githubChanged(projectId)
    const project = getProject(projectId)
    return project ? syncStatus(project.id, project.path, false) : null
  })
  ipc.handle('vibe:github:getLatest', async (_event, projectId: string, projectPath: string) => {
    if (projectBusy(projectId)) throw new Error('Wait until the current request has finished, then get it.')
    const before = await syncStatus(projectId, projectPath, false)
    const result = await getLatest(projectId, projectPath)
    if (result.status === 'updated') {
      const list = (before.incoming ?? []).slice(0, 5).map((m) => `"${m}"`).join(', ')
      githubNote(projectId, `⬇ Brought in ${result.count} newer checkpoint${result.count === 1 ? '' : 's'} from GitHub${result.merged ? ", combined with this computer's work" : ''}.`)
      // Claude hears about it with the next message, like an Undo.
      const notes = undoNotes.get(projectId) ?? []
      notes.push(`The project was updated with newer work from GitHub (made on the user's other computer${list ? `: ${list}` : ''}), so files may have changed since you last saw them.`)
      undoNotes.set(projectId, notes)
      autoProblems.delete(projectId)
      autoBackup(projectId)
    }
    githubChanged(projectId)
    return result
  })
  ipc.handle('vibe:github:useGitHubVersion', async (_event, projectId: string, projectPath: string) => {
    if (projectBusy(projectId)) throw new Error('Wait until the current request has finished.')
    const { keptAs } = await useGitHubVersion(projectId, projectPath)
    githubNote(projectId, `⬇ Switched to GitHub's version. This computer's version is kept on the branch "${keptAs}" (here and on GitHub).`)
    const notes = undoNotes.get(projectId) ?? []
    notes.push(`The project was switched to the version on GitHub (from the user's other computer); this computer's previous version is kept on the git branch "${keptAs}". Files may have changed since you last saw them.`)
    undoNotes.set(projectId, notes)
    autoProblems.delete(projectId)
    githubChanged(projectId)
    return { keptAs }
  })
  ipc.handle('vibe:github:account', () => githubAccount())
  ipc.handle('vibe:github:repos', () => listRepos())
  // Where a downloaded project goes unless the user picks somewhere: next to the most recent project.
  ipc.handle('vibe:github:defaultFolder', () => {
    const recent = listProjects()[0]
    const docs = app.getPath('documents')
    return recent && existsSync(dirname(recent.path)) ? dirname(recent.path) : docs
  })
  ipc.handle('vibe:github:pickFolder', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })
  ipc.handle('vibe:github:clone', async (_event, repo: string, parent: string) => {
    const folder = await cloneRepo(String(repo ?? ''), String(parent ?? ''))
    await ensureRepo(folder)
    const record = recordProjectOpened(folder)
    // A downloaded project keeps itself in step with GitHub from the start.
    if (record.githubAutoBackup === undefined) setGitHubAutoBackup(record.id, true)
    return getProject(record.id) ?? record
  })

  // Backups of VibeApp's own data.
  ipc.handle('vibe:backup:status', () => ({
    dir: backupDir(),
    defaultDir: defaultBackupDir(),
    backups: listBackups(),
    passwordSet: hasBackupPassword()
  }))
  ipc.handle('vibe:backup:inspect', (_event, path: string) => inspectBackup(String(path ?? '')))
  ipc.handle('vibe:backup:setPassword', (_event, password: string | null) => {
    setBackupPassword(typeof password === 'string' ? password : null)
    return hasBackupPassword()
  })
  ipc.handle('vibe:backup:now', () => backupNow('manual'))
  ipc.handle('vibe:backup:export', (_event, folder: string) => backupNow('export', String(folder ?? '')))
  ipc.handle('vibe:backup:restore', async (_event, path: string, password?: string) => {
    const info = await stageRestore(String(path ?? ''), typeof password === 'string' && password ? password : undefined)
    // Applied as VibeApp starts again, before anything opens the data.
    setTimeout(() => {
      app.relaunch()
      app.quit()
    }, 500)
    return info
  })

  // Phone alerts (ntfy).
  ipc.handle('vibe:phone:setup', () => {
    const s = getSettings()
    const topic = s.phoneAlertTopic || newTopic()
    const next = updateSettings({ phoneAlertTopic: topic, phoneAlertServer: s.phoneAlertServer || DEFAULT_NTFY_SERVER })
    getSender()?.send('vibe:settings:changed', next)
    return { topic, url: topicUrl(next.phoneAlertServer, topic) }
  })
  ipc.handle('vibe:phone:newTopic', () => {
    const next = updateSettings({ phoneAlertTopic: newTopic() })
    getSender()?.send('vibe:settings:changed', next)
    return { topic: next.phoneAlertTopic, url: topicUrl(next.phoneAlertServer, next.phoneAlertTopic ?? '') }
  })
  ipc.handle('vibe:phone:test', () => sendPhoneAlert('Starwright test alert', 'Phone alerts are working. You will hear from Starwright when something needs you.', { force: true }))

  // Starts an installed extension the way the agents do and makes sure it really works.
  // (Also run right after installing, so the first agent to use it doesn't wait for the download.)
  ipc.handle('vibe:extensions:check', async (_event, id: string): Promise<ExtensionCheck> => {
    const ext = extensionLaunch(id)
    if (!ext) return { ok: false, error: "That extension isn't installed any more." }
    // Playwright starts fine without a usable browser, so open a page to be sure.
    const probe: SelfTestProbe | undefined = ext.args.some((a) => /@playwright\/mcp\b/.test(a))
      ? {
          tool: 'browser_navigate',
          arguments: { url: 'data:text/html,<title>Starwright check</title><p>ok</p>' },
          doing: 'opening a test page in the browser'
        }
      : undefined
    const result = await selfTestServer(ext.command, ext.args, ext.env, tmpdir(), probe)
    return result.ok ? { ok: true, tools: result.tools.length } : { ok: false, error: result.error }
  })
  ipc.handle('vibe:extensions:remove', (_event, id: string) => {
    removeExtension(id)
    refreshExtensionsForAllSessions()
  })

  ipc.handle('vibe:settings:get', () => getSettings())

  ipc.handle('vibe:settings:update', async (_event, patch: Partial<AppSettings>) => {
    const before = getSettings()
    if ('team' in patch) patch = { ...patch, team: teamOf(patch) }
    const next = updateSettings(patch)
    if ('team' in patch) forgetUsage('api')
    if ('claudeModel' in patch && next.claudeModel !== before.claudeModel) {
      await setModelForAllSessions(next.claudeModel)
    }
    if ('remoteAccess' in patch || 'remotePort' in patch) await applyRemoteSettings()
    if (['lmStudioHelpers', 'lmStudioUrl', 'lmStudioModel', 'localHandoffs', 'localServer', 'llamaCppUrl', 'llamaCppModel'].some((k) => k in patch)) forgetLmStudioStatus()
    // Every other window (the app, remote browsers) shows the change too, or
    // each kept showing what it loaded (the slider said "Auto" on one screen
    // and "Codex-led" on another).
    getSender()?.send('vibe:settings:changed', next)
    return next
  })

  ipc.handle('vibe:models:claude', () => listClaudeModels())
  ipc.handle('vibe:models:codex', () => listCodexModels())

  ipc.handle('vibe:themes:list', () => listThemes())
  ipc.handle('vibe:themes:delete', (_event, id: string) => deleteTheme(id))
  ipc.handle('vibe:themes:generate', (_event, description: string, withPicture?: boolean) => generateTheme(description, withPicture === true))
  ipc.handle('vibe:themes:image', (_event, id: string) => themeImage(id))
  ipc.handle('vibe:themes:openFolder', () => shell.openPath(themesDir()))

  ipc.handle('vibe:usage:summary', (_event, days: number, projectId?: string) =>
    usageSummary(memoryDb(), new Date(Date.now() - Math.max(1, days) * 86_400_000).toISOString(), projectId || undefined)
  )
  // Per request: mode, route, Claude's steps by kind, hand-offs, Claude and Codex tokens.
  ipc.handle('vibe:usage:requests', (_event, days: number, projectId?: string) =>
    listRequests(memoryDb(), new Date(Date.now() - Math.max(1, days) * 86_400_000).toISOString(), projectId || undefined)
  )
  // The hand-off log, newest first: what each agent was asked and how it went (read-only).
  ipc.handle('vibe:handoffs:list', (_event, days: number, options?: { projectId?: string; agent?: string; failedOnly?: boolean; limit?: number }) =>
    handoffLog(memoryDb(), new Date(Date.now() - Math.max(1, Math.min(90, Number(days) || 7)) * 86_400_000).toISOString(), {
      projectId: options?.projectId || undefined,
      agent: options?.agent || undefined,
      failedOnly: !!options?.failedOnly,
      limit: options?.limit
    })
  )
  // New versions on GitHub Releases.
  ipc.handle('vibe:update:state', () => updateState())
  ipc.handle('vibe:update:check', () => checkForUpdate())
  ipc.handle('vibe:update:install', (_event, anyway?: boolean) => installUpdate(workingProjects(), !!anyway))
  // Newer Codex or Claude Agent SDK than the one in use; Codex updated (and
  // checked afterwards) when the user asks. Progress comes on vibe:tools:changed.
  ipc.handle('vibe:tools:versions', () => toolVersions())
  ipc.handle('vibe:tools:check', () => checkToolVersions())
  const updatable = (tool: unknown): UpdatableTool => {
    if (tool !== 'codex') throw new Error('Only Codex can be updated from Starwright.')
    return tool
  }
  ipc.handle('vibe:tools:update', (_event, tool: unknown, version: unknown) => startToolUpdate(String(tool), String(version)))
  ipc.handle('vibe:tools:rollBack', (_event, tool: unknown) => {
    void rollBackTool(updatable(tool))
  })
  ipc.handle('vibe:tools:keep', (_event, tool: unknown) => keepTool(updatable(tool)))
  ipc.handle('vibe:tools:recheck', (_event, tool: unknown) => {
    void recheckTool(updatable(tool))
  })
  ipc.handle('vibe:tools:dismiss', (_event, tool: unknown) => dismissToolUpdate(updatable(tool)))

  // The API model: Starwright's own agent on an AI service the user gave a key for.
  ipc.handle('vibe:api:status', () => apiStatus())
  ipc.handle('vibe:api:keyStatus', (_event, provider?: string) => apiKeyStatus(providerId(provider)))
  // Saved only once the service accepts it (its model list answers); null removes it. Desktop only.
  ipc.handle('vibe:api:setKey', async (_event, provider: string, key: string | null) => {
    const id = providerId(provider)
    const value = typeof key === 'string' ? key.trim() : ''
    const before = apiKey(id)
    setApiKey(id, value || null)
    if (value) {
      try {
        const settings = { ...getSettings(), apiProvider: id }
        const models = await apiModels(settings, true)
        forgetUsage('api')
        return { ...apiKeyStatus(id), models: models.length }
      } catch (err) {
        setApiKey(id, before)
        throw err
      }
    }
    forgetUsage('api')
    return apiKeyStatus(id)
  })
  // Another service's (for a team agent) with its own saved key; the chosen one's when none is named.
  ipc.handle('vibe:api:models', (_event, refresh?: boolean, provider?: string) => apiModels(provider ? { ...getSettings(), apiProvider: providerId(provider) } : getSettings(), !!refresh))
  // One tiny request (a fraction of a cent): the key, the model and the address all work.
  ipc.handle('vibe:api:check', async () => {
    const started = Date.now()
    try {
      const result = await apiChat({ system: 'You are a connection check. Reply with exactly the word asked for.', prompt: 'Reply with the single word READY.', timeoutMs: 60_000 })
      forgetUsage('api')
      const ok = /\bREADY\b/i.test(result.text)
      return { ok, message: ok ? 'answered' : `answered "${result.text.slice(0, 80)}"`, model: getSettings().apiModel ?? undefined, seconds: (Date.now() - started) / 1000, costUsd: result.costUsd }
    } catch (err) {
      return { ok: false, message: (err as Error).message, seconds: (Date.now() - started) / 1000 }
    }
  })
  // The team: whether each agent can work now, one's models (a local one's own server, as saved), and a tiny live run.
  const teamAgent = (id: unknown): { own: AppSettings; via: 'api' | 'local' } => {
    const agent = teamOf(getSettings()).find((a) => a.id === id)
    if (!agent) throw new Error('That agent is not on the team any more.')
    return { own: settingsForAgent(getSettings(), agent), via: agent.via }
  }
  ipc.handle('vibe:team:status', (): Promise<TeamStatus[]> =>
    Promise.all(
      teamOf(getSettings()).map(async (a): Promise<TeamStatus> => {
        const own = settingsForAgent(getSettings(), a)
        if (a.via === 'api') {
          const s = apiStatus(own)
          return { id: a.id, ready: s.ready, reason: s.reason, where: s.providerName, model: s.model }
        }
        const ready = await lmStudioAvailable(own).catch(() => false)
        return { id: a.id, ready, reason: ready ? undefined : `${localServerName(own)} isn't answering at ${localServerUrl(own)}, or has no model`, where: localServerName(own), model: a.model ?? undefined }
      })
    )
  )
  ipc.handle('vibe:team:localModels', (_event, id: unknown) => {
    const { own } = teamAgent(id)
    return lmStudioStatus(localServerUrl(own), localServerOf(own))
  })
  ipc.handle('vibe:team:check', async (_event, id: unknown) => {
    const started = Date.now()
    try {
      const { own, via } = teamAgent(id)
      const ask = { system: 'You are a connection check. Reply with exactly the word asked for.', prompt: 'Reply with the single word READY.' }
      const result = via === 'api' ? await apiChat({ ...ask, timeoutMs: 60_000 }, own) : { ...(await runLmStudio({ ...ask, timeoutMs: 3 * 60_000 }, own)), costUsd: 0 }
      forgetUsage('api')
      const ok = /\bREADY\b/i.test(result.text)
      return { ok, message: ok ? 'answered' : `answered "${result.text.slice(0, 80)}"`, seconds: (Date.now() - started) / 1000, costUsd: result.costUsd }
    } catch (err) {
      return { ok: false, message: (err as Error).message, seconds: (Date.now() - started) / 1000 }
    }
  })
  // LM Studio (a model on this computer, for background jobs): only ever the saved address,
  // so a remote screen can't make VibeApp reach other places.
  ipc.handle('vibe:lmstudio:status', () => lmStudioStatus())
  ipc.handle('vibe:lmstudio:check', () => checkLmStudio())

  // The same, written up: by project, by kind of work, teamwork, the most expensive requests.
  ipc.handle('vibe:usage:report', async (_event, days: number, projectId?: string) => {
    const span = Math.max(1, Math.min(90, Number(days) || 7))
    const since = new Date(Date.now() - span * 86_400_000).toISOString()
    const projects = listProjects()
    const only = projectId ? projects.find((p) => p.id === projectId || p.name.toLowerCase() === String(projectId).toLowerCase()) : undefined
    if (projectId && !only) throw new Error(`No project called "${projectId}".`)
    const usage = usageByProject(memoryDb(), since).filter((u) => !only || u.projectId === only.id)
    const plans: string[] = []
    for (const cli of ['claude', 'codex', 'api'] as const) {
      const u = await getUsage(cli).catch(() => null)
      const name = cli === 'claude' ? 'Claude' : cli === 'codex' ? 'Codex' : 'API model spending'
      for (const w of u?.windows ?? []) plans.push(`${name} ${w.label} ${w.usedPercent}% used`)
    }
    return buildReport({
      days: span,
      usage,
      requests: listRequests(memoryDb(), since, only?.id),
      projectNames: new Map(projects.map((p) => [p.id, p.name])),
      plans,
      only: only?.name,
      work: workSummary(memoryDb(), since, only?.id),
      byKind: workByKind(memoryDb(), since, only?.id),
      team: teamWorkSince(memoryDb(), since, only?.id),
      reviews: reviewOutcomes(memoryDb(), since, only?.id),
      track: trackSummary(memoryDb(), only?.id),
      tools: toolVersions(),
      memory: memoryReport(memoryDb(), since, only?.id),
      health: { ...healthSummary(only?.id), handoffs: handoffCounts(memoryDb(), since, only?.id) }
    })
  })

  // The equalizer's Calibrate button: standard coding tasks on each agent, then suggested faders.
  ipc.handle('vibe:calibrate:state', () => calibrateState())
  ipc.handle('vibe:calibrate:start', (_event, options: CalibrateOptions) => startCalibration(options))
  ipc.handle('vibe:calibrate:stop', () => stopCalibration())

  // Who did the work, per route (the work equalizer's meters).
  ipc.handle('vibe:usage:work', (_event, days: number) => {
    const span = Math.max(1, Math.min(90, Number(days) || 7))
    return workSummary(memoryDb(), new Date(Date.now() - span * 86_400_000).toISOString())
  })

  ipc.handle('vibe:dashboard:stats', (_event, days: number) => {
    const projects = listProjects()
    return {
      ...dashboardStats(memoryDb(), days, new Map(projects.map((p) => [p.id, p.name]))),
      working: projects.filter((p) => projectBusy(p.id)).map((p) => p.id)
    }
  })

  ipc.handle('vibe:usage:get', (_event, cli: UsageSource, force?: boolean) => getUsage(cli, force))

  previewEvents.on('state', (projectId: string, state: PreviewState) => {
    getSender()?.send('vibe:preview:state', projectId, state)
  })
  previewEvents.on('problem', (projectId: string, problem: PreviewProblem) => {
    getSender()?.send('vibe:preview:problem', projectId, problem)
  })
  ipc.handle('vibe:preview:start', (_event, projectId: string, projectPath: string) =>
    getPreview(projectId, projectPath).start()
  )
  ipc.handle('vibe:preview:stop', (_event, projectId: string) => findPreview(projectId)?.stop())
  ipc.handle(
    'vibe:preview:state',
    (_event, projectId: string): PreviewState => findPreview(projectId)?.getState() ?? { status: 'idle' }
  )
  ipc.handle('vibe:preview:log', (_event, projectId: string) => findPreview(projectId)?.getLog() ?? '')

  // Changing secrets restarts whatever uses them: Claude's session (after
  // its current turn) and a running preview.
  function secretsChanged(projectId: string): void {
    getSession(projectId)?.refreshSecrets()
    const preview = findPreview(projectId)
    const status = preview?.getState().status
    if (status === 'running' || status === 'starting') preview!.start().catch(() => undefined)
  }
  ipc.handle('vibe:secrets:list', (_event, projectId: string) => listSecrets(projectId))
  ipc.handle('vibe:secrets:set', (_event, projectId: string, name: string, value: string) => {
    const saved = setSecret(projectId, name, value)
    secretsChanged(projectId)
    return saved
  })
  ipc.handle('vibe:secrets:delete', (_event, projectId: string, name: string) => {
    deleteSecret(projectId, name)
    secretsChanged(projectId)
  })

  ipc.handle('vibe:publish:status', (_event, projectId: string, projectPath: string) =>
    publishStatus(projectId, projectPath)
  )
  ipc.handle(
    'vibe:publish:github',
    (_event, projectId: string, projectPath: string, options: { name: string; visibility: 'private' | 'public' }) =>
      publishToGitHub(projectId, projectPath, options)
  )
  ipc.handle('vibe:publish:ghInstall', () => wireInstallSession(startGhInstallSession()))
  ipc.handle('vibe:publish:ghLogin', () => wireInstallSession(startTerminalSession(ghLoginSessionOptions())))
}

function describePicked(picked: PickedElement): string {
  if (picked.output) return `${picked.output.selection ? 'part of the output' : 'the output'} of ${String(picked.output.command).slice(0, 60)}`
  const text = picked.text.trim().replace(/\s+/g, ' ').slice(0, 40)
  return `<${picked.tag}>${text ? ` "${text}"` : ''}`
}

function pickedNote(picked: PickedElement): string {
  if (picked.output) {
    const { exitCode, selection } = picked.output
    const command = String(picked.output.command)
    const text = String(picked.output.text)
    return [
      `[Starwright note: the user is pointing at ${selection ? 'part of the output' : 'the output'} of their program, run in the preview's Run view. "This" / "it" in their message most likely means this output. Find where it comes from in the source and change it there.`,
      `Command: ${command.slice(0, 300)}`,
      `Exit code: ${exitCode === null ? 'none (stopped, or still running)' : exitCode}`,
      `${selection ? 'The part they selected' : 'Output (the end of it)'}:`,
      '```',
      text.slice(-4000),
      '```]'
    ].join('\n')
  }
  return [
    '[VibeApp note: the user pointed at this element in the live preview. "This" / "it" in their message most likely means this element. Find where it comes from in the source and change it there.',
    `Page: ${picked.pageUrl}`,
    `CSS selector: ${picked.selector}`,
    `Visible text: ${picked.text.slice(0, 300) || '(none)'}`,
    `HTML: ${picked.html}]`
  ].join('\n')
}

/** Above this conversation size, small requests keep the current model rather than breaking the prompt cache. */
const CACHE_KEEP_TOKENS = 30_000

/** Idle this long, the prompt cache has expired: a quick request runs in a short fresh session (stepAside). */
const ASIDE_AFTER_IDLE_MS = 60 * 60_000
/** Only worth it when there's this much conversation to skip (Claude Code's own instructions are about 30k). */
const ASIDE_MIN_TOKENS = 40_000
/** Told to Claude at the start of the short session. */
const ASIDE_START_NOTE =
  "[VibeApp note: this quick request runs in a short fresh session; the project's longer conversation is set aside after a long break and picked up again for the next bigger request. If the request refers to something said earlier, look it up with the history tool (mcp__vibe_memory__history).]"

/** Tests: a file in the data folder makes the next quick request step aside, whatever the gap. */
function asideForTests(): boolean {
  return process.env.VIBEAPP_TEST_HOOKS === '1' && existsSync(join(app.getPath('userData'), 'test-aside-now'))
}

/** Per project: the quick requests done in the short session, for the long one when it's picked up again. */
const asideRequests = new Map<string, { request: string; reply: string; actions: string[] }[]>()

/** What happened in the short session, for the long conversation's next message. */
function takeAsideNote(projectId: string): string | undefined {
  const done = asideRequests.get(projectId) ?? []
  asideRequests.delete(projectId)
  if (!done.length) return undefined
  const lines = done.slice(-5).map((d) =>
    [
      `- Request: ${d.request.replace(/\s+/g, ' ').slice(0, 300)}`,
      d.actions.length ? `  Did: ${d.actions.slice(-6).join('; ').slice(0, 400)}` : undefined,
      d.reply ? `  Reply: ${d.reply.replace(/\s+/g, ' ').slice(0, 500)}` : undefined
    ]
      .filter(Boolean)
      .join('\n')
  )
  return `[VibeApp note: after a long break, these quick requests were done in a short separate session while this conversation was set aside:\n${lines.join('\n')}]`
}

/** Folders inside `dir` (or the drives and home folder when no dir is given), for the browser's folder picker. */
function listDirs(dir?: string): { path: string; parent: string | null; dirs: { name: string; path: string }[] } {
  if (!dir) {
    const roots: { name: string; path: string }[] = [{ name: 'Home', path: homedir() }]
    if (process.platform === 'win32') {
      for (const letter of 'CDEFGHIJ') if (existsSync(`${letter}:\\`)) roots.push({ name: `${letter}:`, path: `${letter}:\\` })
    } else roots.push({ name: '/', path: '/' })
    return { path: '', parent: null, dirs: roots }
  }
  const dirs: { name: string; path: string }[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || /^(node_modules|\$Recycle\.Bin|System Volume Information)$/i.test(entry.name)) continue
    dirs.push({ name: entry.name, path: join(dir, entry.name) })
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name))
  const parent = dirname(dir)
  return { path: dir, parent: parent === dir ? '' : parent, dirs: dirs.slice(0, 500) }
}

/** Context size (tokens) past which a long conversation moves to a fresh session, if that's enabled. */
function rotateThreshold(): number {
  // The override is for testing; Claude Code's own prompt is ~40k of this.
  return Number(process.env.VIBEAPP_ROTATE_TOKENS) || getSettings().rotateAtTokens || 120_000
}

/** A project's name, for alerts. */
function projectName(projectId: string): string {
  return getProject(projectId)?.name ?? 'A project'
}

// ---- the to-do list and notes ------------------------------------------------------

/** Per project: the to-do being worked on by the current request ("Build this"). */
const turnTodos = new Map<string, { id: string; failed?: boolean; carried?: boolean }>()
let sendTodosChanged: (projectId: string) => void = () => undefined

/** Tells every window (and remote browser) that a project's to-do list changed. */
function todosChanged(projectId: string): void {
  sendTodosChanged(projectId)
}

/**
 * The agents add and tick off to-dos from their own memory-tool processes,
 * which share the database but not this process: notice their changes too.
 */
function watchTodos(): void {
  let last = todosSignature(memoryDb())
  setInterval(() => {
    try {
      const next = todosSignature(memoryDb())
      for (const id of new Set([...last.keys(), ...next.keys()])) if (last.get(id) !== next.get(id)) todosChanged(id)
      last = next
    } catch (err) {
      console.warn('Checking the to-do lists failed:', (err as Error).message)
    }
  }, 2_000).unref()
}

// ---- plan progress ------------------------------------------------------------------

/** Per project: the plan being built, and how far each step has got. */
const buildingPlans = new Map<string, { steps: ReturnType<typeof parsePlanSteps>; state: ('doing' | 'done' | undefined)[]; stopped?: boolean }>()
/** Per project: the last plan proposed, so "Change it" can revise it even when Codex made it. */
const lastPlans = new Map<string, string>()

/** Per project: the plan file Claude Code wrote this conversation's plan to. */
const planFiles = new Map<string, string>()

/**
 * Claude Code keeps one plan file per conversation and has Claude read it
 * before every new plan. Once a plan is built or cancelled the old text is
 * only in the way ("this is a stale plan..."), so remove it: the next plan
 * starts from a clean slate.
 */
function clearPlanFile(projectId: string): void {
  const file = planFiles.get(projectId)
  planFiles.delete(projectId)
  if (!file || !isPlanFile(file)) return
  try {
    rmSync(file, { force: true })
  } catch (err) {
    console.warn('Clearing the old plan failed:', (err as Error).message)
  }
}

function startPlanBuild(projectId: string, plan: string): void {
  const steps = parsePlanSteps(plan)
  buildingPlans.set(projectId, { steps, state: steps.map(() => undefined) })
}

/** Records a step's progress; returns true if it moved forward (so it's worth showing). */
function noteStep(projectId: string, step: number, status: 'doing' | 'done'): boolean {
  const plan = buildingPlans.get(projectId)
  if (!plan || step < 1 || step > plan.steps.length) return false
  const was = plan.state[step - 1]
  if (was === 'done' || was === status) return false
  plan.state[step - 1] = status
  return true
}

/** Codex makes the plan (read-only) when Claude is out; it's shown like Claude's, marked as Codex's. */
async function runCodexPlan(
  session: ReturnType<typeof getOrCreateSession>,
  projectId: string,
  projectPath: string,
  text: string
): Promise<void> {
  const emit = (event: VibeEvent): void => void session.emit('event', event)
  const abort = new AbortController()
  takeovers.set(projectId, abort)
  const toolUseId = `codex-plan-${Date.now()}`
  try {
    emit({
      type: 'route',
      label: 'Planned by Codex',
      reason: `${claudeAwayReason(projectId)}; nothing changes until you approve`
    })
    emit({
      type: 'tool_call',
      toolUseId,
      name: 'mcp__vibe_tools__run_codex_subtask',
      input: { prompt: text },
      friendlyLabel: 'Codex is planning (looking only, changing nothing)'
    })
    const previous = lastPlans.get(projectId)
    let facts = ''
    try {
      facts = keyFactsBlock(memoryDb(), projectId)
    } catch {
      // memory unavailable: plan without it
    }
    const brief = briefBlock(projectId)
    const prompt = [
      PLAN_INSTRUCTIONS,
      'You can read the project but must not change anything. Reply with the plan only, in Markdown.',
      facts ? `Key facts about the project:\n${facts}` : '',
      brief ? `Project brief:\n${brief}` : '',
      previous ? `The previous plan (the user has asked for changes to it):\n${previous}` : '',
      `The user's request:\n${text}`
    ]
      .filter(Boolean)
      .join('\n\n')
    const result = await runCodexExec(
      {
        prompt,
        cwd: projectPath,
        readOnly: true,
        // To read the whole of a long document the user attached.
        ...(localDocuments(projectId) ? { readOnlyMemory: { scriptPath: memoryServerScriptPath(), dbPath: memoryDbPath(), projectId, projectPath, tools: ['documents'] } } : {}),
        ephemeral: true,
        model: getSettings().codexModel ?? undefined,
        effort: getSettings().codexEffort ?? undefined,
        timeoutMs: 10 * 60_000,
        signal: abort.signal
      },
      undefined,
      (activity) => emit({ type: 'delegation_activity', activity })
    )
    recordUsage(projectId, 'takeover', 'codex', countsFromCodexEvents(result.events))
    const plan = result.finalMessage.trim()
    emit({ type: 'tool_result', toolUseId, ok: !!plan, summary: plan ? 'Plan ready.' : 'Codex returned no plan.', raw: null })
    if (!plan) throw new Error(codexFailure(result) ?? 'Codex returned no plan.')
    lastPlans.set(projectId, plan)
    emit({ type: 'plan_proposed', toolUseId: `${toolUseId}-plan`, plan, steps: parsePlanSteps(plan), by: 'codex' })
  } catch (err) {
    if (abort.signal.aborted) emit({ type: 'stopped' })
    else emit({ type: 'error', message: `Codex couldn't make a plan: ${(err as Error).message}` })
  } finally {
    takeovers.delete(projectId)
    emit({ type: 'turn_complete' })
  }
}

/** What a leading helper's plan or answer is built from: key facts, the brief and the earlier plan. */
function planPrompt(projectId: string, text: string): string {
  const previous = lastPlans.get(projectId)
  let facts = ''
  try {
    facts = keyFactsBlock(memoryDb(), projectId)
  } catch {
    // memory unavailable: plan without it
  }
  const brief = briefBlock(projectId)
  return [
    PLAN_INSTRUCTIONS,
    'You can read the project but must not change anything. Reply with the plan only, in Markdown.',
    facts ? `Key facts about the project:\n${facts}` : '',
    brief ? `Project brief:\n${brief}` : '',
    previous ? `The previous plan (the user has asked for changes to it):\n${previous}` : '',
    `The user's request:\n${text}`
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * The API model or the local model answers looking only (it can read the project, not change it): a
 * plan or a question when Claude's fader is at Off and the faders put it first. Throws when it can't answer.
 */
async function lookOnly(agent: 'api' | 'local', member: TeamAgent | undefined, projectId: string, projectPath: string, prompt: string, signal: AbortSignal, emit: (event: VibeEvent) => void): Promise<string> {
  const result = await runLocalAgent({
    task: prompt,
    via: agent,
    ...(member ? { name: member.name, settings: settingsForAgent(getSettings(), member) } : {}),
    readOnly: true,
    cwd: projectPath,
    signal,
    timeoutMs: 10 * 60_000,
    scaleToSpeed: agent === 'local',
    recall: (query) => localRecall(projectId, query),
    documents: localDocuments(projectId),
    onActivity: (activity) => emit({ type: 'delegation_activity', activity })
  })
  recordUsage(projectId, 'takeover', agent === 'api' ? 'api' : 'lmstudio', result.usage)
  if (!result.ok || !result.text.trim()) throw new Error(result.error || `${member?.name ?? LEADER_NAMES[agent]} returned nothing.`)
  return result.text.trim()
}

/** The API model or the local model makes the plan (read-only) when Claude's fader is at Off and the faders put it first. */
async function runHelperPlan(agent: 'api' | 'local', member: TeamAgent | undefined, session: ReturnType<typeof getOrCreateSession>, projectId: string, projectPath: string, text: string): Promise<void> {
  const emit = (event: VibeEvent): void => void session.emit('event', event)
  const abort = new AbortController()
  takeovers.set(projectId, abort)
  const name = member?.name ?? LEADER_NAMES[agent]
  const toolUseId = `${agent}-plan-${Date.now()}`
  try {
    emit({ type: 'route', label: `Planned by ${name.replace(/^The /, 'the ')}`, reason: `${claudeAwayReason(projectId)}; nothing changes until you approve` })
    emit({
      type: 'tool_call',
      toolUseId,
      name: agent === 'api' ? 'mcp__vibe_tools__run_api_subtask' : 'mcp__vibe_tools__run_local_subtask',
      input: { prompt: text },
      friendlyLabel: `${name} is planning (looking only, changing nothing)`
    })
    const plan = await lookOnly(agent, member, projectId, projectPath, planPrompt(projectId, text), abort.signal, emit)
    emit({ type: 'tool_result', toolUseId, ok: true, summary: 'Plan ready.', raw: null })
    lastPlans.set(projectId, plan)
    emit({ type: 'plan_proposed', toolUseId: `${toolUseId}-plan`, plan, steps: parsePlanSteps(plan), by: agent })
  } catch (err) {
    emit({ type: 'tool_result', toolUseId, ok: false, summary: (err as Error).message.slice(0, 300), raw: null })
    if (abort.signal.aborted) emit({ type: 'stopped' })
    else emit({ type: 'error', message: `${name} couldn't make a plan: ${(err as Error).message}` })
  } finally {
    takeovers.delete(projectId)
    emit({ type: 'turn_complete' })
  }
}

/** Keeps an approved plan in memory, so a compaction or a fresh session can read what was agreed. */
function rememberApprovedPlan(projectId: string, plan: string): void {
  try {
    rememberPlan(memoryDb(), projectId, plan)
  } catch (err) {
    console.warn('Saving the approved plan failed:', (err as Error).message)
  }
}

/** Undo/Redo presses since Claude last heard from the user, told to it with the next message. */
const undoNotes = new Map<string, string[]>()

function takeUndoNote(projectId: string): string | undefined {
  const notes = undoNotes.get(projectId)
  undoNotes.delete(projectId)
  return notes?.length ? `[VibeApp note: ${notes.join(' ')} Check the files rather than relying on what was done before.]` : undefined
}

/**
 * Questions answered the cheap way (Ask mode, or a plain question typed in
 * Build) run outside the project's Claude conversation, so a follow-up like
 * "OK, fix it" would reach a Claude that never saw them. The last couple are
 * kept here and passed along, short, with the next Build or Plan message.
 */
const recentAsks = new Map<string, { question: string; answer: string; at: number }[]>()
const ASK_NOTE_MAX_AGE_MS = 3 * 60 * 60 * 1000

function noteAsk(projectId: string, question: string, answer: string): void {
  const list = [...(recentAsks.get(projectId) ?? []), { question, answer, at: Date.now() }]
  recentAsks.set(projectId, list.slice(-2))
}

function freshAsks(projectId: string): { question: string; answer: string }[] {
  return (recentAsks.get(projectId) ?? []).filter((a) => Date.now() - a.at < ASK_NOTE_MAX_AGE_MS)
}

/** The questions alone, so the request can be judged (routed) in context. */
function peekAskQuestions(projectId: string): string | undefined {
  const asks = freshAsks(projectId)
  return asks.length ? asks.map((a) => a.question).join('\n') : undefined
}

function takeAskNote(projectId: string): string | undefined {
  const note = askNoteText(freshAsks(projectId))
  recentAsks.delete(projectId)
  return note
}

/** A manually started fresh session's summary, delivered with the next message. */
const pendingCarry = new Map<string, string>()

/**
 * Moves the project's chat into a brand-new Claude session seeded with a
 * summary (only between requests). Returns the note the new session starts
 * with, or undefined if nothing changed (no summary, or a request is running).
 */
/**
 * The last chance to save what only the conversation knows (procedures,
 * rules, decisions) and to bring the project brief up to date, before the
 * conversation is compacted or left behind. Never throws: neither step may
 * stop the shrinking.
 */
async function saveBeforeShrinking(projectId: string): Promise<void> {
  ensureHistoryImported(projectId)
  try {
    // Only when the user lets VibeApp save memory by itself.
    if (getSettings().autoMemory) await runSavePass(projectId)
  } catch (err) {
    console.warn('Save pass before shrinking the conversation failed:', (err as Error).message)
  }
  const projectPath = getProject(projectId)?.path
  if (projectPath) {
    try {
      // Only if something changed since it was written (it used to be rewritten before every compaction).
      await refreshBrief(projectId, projectPath, { minChanges: 1 })
    } catch (err) {
      console.warn('Project brief refresh failed:', (err as Error).message)
    }
  }
}

/** What Claude Code's summary must keep when VibeApp compacts a conversation. */
const COMPACT_INSTRUCTIONS =
  "Write the summary so the work can continue without the history. Keep, as exactly as possible: the user's standing rules (anything they said never or always to do, files or areas not to touch); how the project is run, tested and deployed, with the commands that worked; servers, services, hosts and environments; decisions made and why; what is in progress and what is next; open questions; the file paths that matter. Drop exploration details, file contents that can be re-read, and attempts that were superseded. The project brief and remembered facts are kept separately, so don't pad the summary with general background."

/** Compacts the conversation in place, after saving what it alone knows. */
async function compactWithSafeguards(
  session: ReturnType<typeof getOrCreateSession>,
  projectId: string
): Promise<CompactResult | null> {
  await saveBeforeShrinking(projectId)
  return session.compact(COMPACT_INSTRUCTIONS)
}

async function rotateWithSummary(
  session: ReturnType<typeof getOrCreateSession>,
  projectId: string
): Promise<string | undefined> {
  await saveBeforeShrinking(projectId)
  const summary = await summarizeConversation(projectId)
  if (!summary || !session.rotate(summary)) return undefined
  return `[VibeApp note: this is a fresh session continuing earlier work, started to keep things fast. Summary of the conversation so far:\n${summary}\nTreat the STANDING RULES in it as binding. The history tool (mcp__vibe_memory__history) has the details; check it before assuming something wasn't discussed.]`
}

/** Per project: what's happened so far this request, kept for the memory scribe. */
const turnRecords = new Map<string, TurnRecord>()

/** The latest user request per project, so it can be handed to Codex if Claude turns out to be out. */
interface LastRequest {
  text: string
  element?: string
  images: string[]
  snapshot?: string
}
const lastRequests = new Map<string, LastRequest>()
/** Projects whose Claude turn just failed on the plan limit, waiting for that turn to end. */
const pendingTakeover = new Map<string, number | null>()
/** Running questions (Ask mode), and each project's Claude session for follow-ups. */
const asks = new Map<string, AbortController>()
const askSessions = new Map<string, string>()
const askTurns = new Map<string, number>()
/** Questions answered in one Ask session before the next one starts afresh. */
const MAX_ASK_TURNS = 6
/** Running takeovers; aborting one stops Codex. */
const takeovers = new Map<string, AbortController>()
/**
 * Requests being got ready (Undo copy, Haiku's label, maybe a compact) before Claude has them, by
 * project: the request's text. Seconds, or a minute with a compact, when the chat isn't otherwise
 * busy and the message isn't in the saved chat yet; a chat opened again then shows it running.
 */
const startingRequests = new Map<string, string>()

/** Marks a project's request as starting until the send handler is done getting it ready. */
function trackStarting<R, A extends unknown[]>(
  send: (event: unknown, projectId: string, projectPath: string, text: string, ...rest: A) => Promise<R>
): (event: unknown, projectId: string, projectPath: string, text: string, ...rest: A) => Promise<R> {
  return async (event, projectId, projectPath, text, ...rest) => {
    // Tools installed since the last request (or since Starwright started) are found by name.
    refreshPath()
    startingRequests.set(projectId, String(text ?? ''))
    try {
      return await send(event, projectId, projectPath, text, ...rest)
    } finally {
      if (startingRequests.get(projectId) === String(text ?? '')) startingRequests.delete(projectId)
    }
  }
}

/** Answers a question about the project without changing anything (Ask mode, or a plain question sent from Build). */
function runAsk(
  projectId: string,
  projectPath: string,
  text: string,
  getSender: () => WebContents | undefined,
  auto: boolean,
  documents: PreparedDocument[] = []
): void {
  const emit = (event: VibeEvent): void => {
    postChatEvent(projectId, event, getSender)
  }
  if (asks.has(projectId) || takeovers.has(projectId)) {
    // Say so and end the turn, or the chat would wait for an answer that never comes.
    emit({ type: 'error', message: 'Still working on the previous request; ask again when it has finished.' })
    emit({ type: 'turn_complete' })
    return
  }
  const abort = new AbortController()
  asks.set(projectId, abort)
  appendUserMessage(projectId, text, documents.length ? { documents: documents.map((d) => d.name) } : undefined)
  recordUserMessage(projectId, text, ['asked as a question', ...documents.map((d) => `document #${d.id}: ${d.name}`)].join('; '))
  emit(
    auto
      ? { type: 'route', label: 'Answered as a question', reason: 'cheaper than a build request; no files changed' }
      : { type: 'route', label: 'Question', reason: 'answered without changing any files' }
  )
  void (async () => {
    let rerouted = false
    try {
      const keyFacts = keyFactsBlock(memoryDb(), projectId)
      // Codex answers when Claude is out (below).
      const relevant = await prefetchBlock(projectId, text, claudeBlockedUntil() !== null || claudeStandsDown(projectId) ? 'codex' : 'claude')
      const chosen = getSettings().claudeModel
      const web = getSettings().webSearch
      const system = `You are answering a question about the user's software project inside Starwright. You can't change the project's files: you can only read and search them and look things up in the project's memory.${web ? ` ${WEB_RULE}` : ''} You can look at and update the user's to-do list for this project (add items, tick them off) and read their notes, when they ask. Answer directly in plain, friendly language and keep it short unless asked for depth. If the question turns out to need changes to the project, say so and suggest they switch to Build mode.\n\n${liveQuestionRule(auto)}\n\n## Key facts\n${keyFacts}`
      const prompt = [relevant, documents.length ? documentsNote(documents) : '', text].filter(Boolean).join('\n\n')
      let answer
      const blocked = claudeBlockedUntil() !== null || (claudeStandsDown(projectId) && !(await claudeStandsIn(projectId)))
      if (!blocked) {
        try {
          answer = await askClaude({
            prompt,
            cwd: projectPath,
            system,
            // Cheap by default; never Opus for a question.
            model: !chosen ? 'haiku' : /opus/i.test(chosen) ? 'sonnet' : chosen,
            abort,
            readFiles: true,
            web,
            memory: {
              scriptPath: memoryServerScriptPath(),
              dbPath: memoryDbPath(),
              projectId,
              projectPath
            },
            resume: askSessions.get(projectId)
          })
          // Follow-up questions continue the same session, but only for a few: each one re-reads it all.
          const asked = (askTurns.get(projectId) ?? 0) + 1
          if (answer.sessionId && asked < MAX_ASK_TURNS) {
            askSessions.set(projectId, answer.sessionId)
            askTurns.set(projectId, asked)
          } else {
            askSessions.delete(projectId)
            askTurns.delete(projectId)
          }
          recordUsage(projectId, 'chat', 'claude', answer.counts)
        } catch (err) {
          if (!(err instanceof ClaudeLimitError)) throw err
          if (err.outage) noteClaudeOutage()
          else noteClaudeLimit(null)
        }
      }
      // Claude is out: whoever leads answers instead, read-only (Codex unless the faders put the API model or the local model first).
      const choice = answer ? null : await chooseLeader(projectId)
      if (choice && 'problem' in choice) throw new Error(choice.problem)
      const helper: HelperRoute | undefined = choice && 'leader' in choice ? choice.leader : undefined
      const member = choice && 'leader' in choice ? choice.member : undefined
      if (!answer && (helper === 'api' || helper === 'local')) {
        const text2 = await lookOnly(helper, member, projectId, projectPath, `${system}\n\n${prompt}`, abort.signal, emit)
        answer = { text: text2 } as typeof answer
        emit({ type: 'route', label: `Answered by ${member?.name ?? (helper === 'api' ? 'the API model' : 'the local model')}`, reason: claudeAwayReason(projectId) })
      }
      if (!answer) {
        // Claude is out: Codex answers instead, read-only.
        answer = await askCodex({
          prompt: `${system}

${prompt}`,
          cwd: projectPath,
          model: getSettings().codexModel ?? undefined,
          effort: getSettings().codexEffort ?? undefined,
          memory: { scriptPath: memoryServerScriptPath(), dbPath: memoryDbPath(), projectId, projectPath },
          abort,
          web
        })
        recordUsage(projectId, 'chat', 'codex', answer.counts)
        emit({ type: 'route', label: 'Answered by Codex', reason: claudeAwayReason(projectId) })
      }
      if (auto && needsBuild(answer.text)) {
        // It needs a command run (a server's state, say): it goes on as a build request below.
        rerouted = true
      } else {
        recordAssistantMessage(projectId, answer.text)
        noteAsk(projectId, text, answer.text)
        emit({ type: 'assistant_text', text: answer.text, partial: false })
      }
    } catch (err) {
      if (abort.signal.aborted) emit({ type: 'stopped' })
      else emit({ type: 'error', message: `Couldn't answer that: ${(err as Error).message}` })
    } finally {
      asks.delete(projectId)
      emit({ type: 'turn_complete' })
    }
    if (rerouted && !abort.signal.aborted) {
      // After the question's turn has ended, so the chat shows the build request as running.
      emit({ type: 'ask_rerouted', text })
      // As Build for sure: no "plan it first?" or question detour again.
      await invoke('vibe:chat:send', [projectId, projectPath, text, undefined, undefined, true]).catch((err: Error) => {
        emit({ type: 'error', message: `Couldn't send it as a build request: ${err.message}` })
        emit({ type: 'turn_complete' })
      })
    }
  })()
}

function startTakeover(
  session: ReturnType<typeof getOrCreateSession>,
  projectId: string,
  projectPath: string,
  request: LastRequest,
  resetsAt: number | null,
  why: TakeoverRequest['why'] = 'limit'
): void {
  if (takeovers.has(projectId)) return
  const abort = new AbortController()
  takeovers.set(projectId, abort)
  // Another agent leads: the second opinion on its work comes from inside runTakeover (secondOpinion.ts).
  beginTurn(projectId, { projectPath, request: request.text, snapshot: request.snapshot, skipReview: true })
  runTakeover({
    projectId,
    projectPath,
    text: request.text,
    element: request.element,
    images: request.images,
    resetsAt,
    why,
    snapshot: request.snapshot,
    unsandboxed: session.isGoNutzMode(),
    ask: (agent, command) => session.askAboutCommand(agent, command),
    emit: (event) => session.emit('event', event),
    signal: abort.signal
  })
    .catch((err: Error) => {
      session.emit('event', { type: 'error', message: err.message } satisfies VibeEvent)
      session.emit('event', { type: 'turn_complete' } satisfies VibeEvent)
    })
    .finally(() => takeovers.delete(projectId))
}

/** Git's own words for a failed snapshot, shortened to its first useful line. */
function snapshotFailure(err: Error): string {
  const lines = err.message.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^Command failed:|^hint:|^warning:/i.test(l))
  return (lines[0] ?? 'git failed').slice(0, 200)
}

/** Per project: the request "Plan it first?" was asked about, until the next message. */
const planOffers = new Map<string, string>()

/** The request each project is running, being recorded for the usage report. */
const requestLogs = new Map<string, RequestRecorder>()

function startRequestLog(start: RequestStart): void {
  requestLogs.set(start.projectId, new RequestRecorder(start))
}

function observeRequestLog(projectId: string, event: VibeEvent): void {
  const recorder = requestLogs.get(projectId)
  if (!recorder || !recorder.observe(event)) return
  requestLogs.delete(projectId)
  try {
    const db = memoryDb()
    const since = recorder.startedAt.toISOString()
    const row = recorder.finish(codexUsageSince(db, projectId, since), agentUsageSince(db, projectId, since, 'api'))
    // Who carried out its hand-offs comes from their records: a routed hand-off's agent is only known there.
    const agents = handoffAgentsSince(db, projectId, since)
    if (row.mode !== 'takeover') {
      const tools = { ...row.tools }
      delete tools.handoff
      delete tools.api
      delete tools.local
      if (agents.codex) tools.handoff = agents.codex
      if (agents.api) tools.api = agents.api
      if (agents.local) tools.local = agents.local
      row.tools = tools
      // Every agent's hand-offs (it counted only Codex's, so other agents' work showed 0).
      row.handoffs = (agents.codex ?? 0) + (agents.api ?? 0) + (agents.local ?? 0)
    }
    row.builtBy = [...(row.tools.edit ? ['claude'] : []), ...Object.keys(agents)]
    row.review = takeReviewNote(projectId)
    // Agents its hand-offs moved down for their track record, next to the faders and Haiku's label.
    const moves = handoffMovesSince(db, projectId, since)
    if (moves.length) row.route = `${row.route ?? 'hand-offs'} · track record: ${moves.map((m) => m.replace(/^(\w+)(\S*) /, '$1$2 ↓ ')).join(', ')}`
    logRequest(db, row)
  } catch (err) {
    console.warn('Recording the request failed:', (err as Error).message)
  }
}

/**
 * Runs the project's saved Deploy (no AI), for the Deploy button, schedules
 * and Claude's run_deploy tool. The result goes in the chat; when the user
 * started it, Claude hears about it with the next message, like an Undo.
 * Throws before starting if it can't run.
 */
async function deployNow(
  projectId: string,
  projectPath: string,
  by: 'user' | 'claude',
  getSender: () => WebContents | undefined
): Promise<DeployResult & { name: string }> {
  const recipe = getRecipe(projectId)
  if (!recipe) throw new Error('This project has no saved Deploy yet.')
  if (!recipe.confirmed) throw new Error('Check the deploy recipe and save it before running it.')
  if (isDeploying(projectId)) throw new Error('A deploy is already running for this project.')
  const post = (event: VibeEvent): void => {
    postChatEvent(projectId, event, getSender)
  }
  let result: DeployResult
  try {
    result = await runDeploy(projectId, projectPath)
  } catch (err) {
    post({ type: 'deploy_result', name: recipe.name, ok: false, seconds: 0, failedStep: 'Starting', detail: (err as Error).message })
    throw err
  }
  post({
    type: 'deploy_result',
    name: recipe.name,
    ok: result.ok,
    seconds: result.seconds,
    failedStep: result.failedStep,
    detail: result.checkDetail,
    rolledBack: result.rolledBack,
    stopped: result.stopped
  })
  if (by === 'user') {
    const notes = undoNotes.get(projectId) ?? []
    notes.push(
      result.ok
        ? `The user deployed with the Deploy button ("${recipe.name}") and it succeeded${result.checkDetail ? ` (${result.checkDetail})` : ''}.`
        : `The user ran the Deploy button ("${recipe.name}") and it ${result.stopped ? 'was stopped' : `failed at "${result.failedStep}"`}${result.rolledBack ? '; the rollback steps ran' : ''}.${result.output ? ` Last output:\n${result.output.slice(-1200)}` : ''}`
    )
    undoNotes.set(projectId, notes)
  }
  notifyUser(
    result.ok ? `${projectName(projectId)}: deployed` : `${projectName(projectId)}: deploy failed`,
    result.ok ? `${recipe.name} is live (${result.seconds}s).` : `${result.stopped ? 'Stopped' : `Failed at "${result.failedStep}"`}${result.rolledBack ? '; rolled back' : ''}.`
  )
  return { ...result, name: recipe.name }
}

/** What Claude's run_deploy tool tells it. */
async function deployForClaude(
  projectId: string,
  projectPath: string,
  getSender: () => WebContents | undefined
): Promise<{ ok: boolean; text: string }> {
  // Two failures in a row in this request: not run a third time (deployTries.ts).
  const refusal = deployRefusal(projectId)
  if (refusal) return { ok: false, text: refusal }
  try {
    const r = await deployNow(projectId, projectPath, 'claude', getSender)
    const next = recordDeployResult(projectId, r)
    if (r.ok) return { ok: true, text: `Deployed with "${r.name}" in ${r.seconds}s${r.checkDetail ? ` (${r.checkDetail})` : ''}. The result is in the user's chat.` }
    return {
      ok: false,
      text: `"${r.name}" ${r.stopped ? 'was stopped by the user' : `failed at "${r.failedStep}"`}${r.rolledBack ? '; the rollback steps ran, so the previous version is live' : ''}.${r.checkDetail ? ` ${r.checkDetail}.` : ''}${next}${r.output ? `\nLast output:\n${r.output.slice(-1500)}` : ''}`
    }
  } catch (err) {
    const message = (err as Error).message
    const recipe = getRecipe(projectId)
    const hint = !recipe
      ? ' Offer to write one with save_deploy_recipe from how this project was deployed before.'
      : !recipe.confirmed
        ? ' The user needs to check it in the Deploy window (🚀 Deploy) and save it first; tell them.'
        : ''
    return { ok: false, text: `Didn't deploy: ${message}${hint}` }
  }
}

/**
 * Keeps a chat event (in the transcript) and shows it, with the project's secret values masked:
 * agents have the secrets as environment variables, and a command's output can print one.
 */
function postChatEvent(projectId: string, event: VibeEvent, getSender: () => WebContents | undefined): VibeEvent {
  const shown = maskProjectSecrets(projectId, event)
  appendEvent(projectId, shown)
  getSender()?.send('vibe:chat:event', projectId, shown)
  return shown
}

/** A request changed a project's own plugin (an agent wrote or edited it): it needs approving before it runs. */
function noteChangedPlugins(projectId: string, files: string[], getSender: () => WebContents | undefined): void {
  const names = [...new Set(files.map((f) => /^\.starwright[\\/]plugins[\\/]([^\\/]+)[\\/]/.exec(f)?.[1]).filter((n): n is string => !!n))]
  if (!names.length) return
  const which = names.length === 1 ? `The plugin "${names[0]}" changed` : `The plugins ${names.map((n) => `"${n}"`).join(', ')} changed`
  postChatEvent(projectId, { type: 'note', text: `🧩 ${which}: check and approve ${names.length === 1 ? 'it' : 'them'} in 🧩 Plugins before ${names.length === 1 ? 'it runs' : 'they run'}.` }, getSender)
  getSender()?.send('vibe:plugins:changed', projectId)
}

const wiredSessions = new WeakSet<object>()

function wireSessionEvents(
  session: ReturnType<typeof getOrCreateSession>,
  projectId: string,
  getSender: () => WebContents | undefined
): void {
  if (wiredSessions.has(session)) return
  wiredSessions.add(session)
  // If Claude Code compacts on its own (near its limit), save first.
  session.beforeAutoCompact = () => saveBeforeShrinking(projectId)
  session.deployRunner = () => {
    const path = getProject(projectId)?.path
    return path ? deployForClaude(projectId, path, getSender) : Promise.resolve({ ok: false, text: 'Deploy is not available here.' })
  }
  // Tokens while Claude is still writing: straight to the screens, not into the history.
  session.on('live', (update: LiveUsageUpdate) => getSender()?.send('vibe:chat:live', projectId, update))

  session.on('event', (event: VibeEvent) => {
    if (event.type === 'claude_limit') {
      const todo = turnTodos.get(projectId)
      if (todo) todo.carried = true
      // Remember it so later requests go straight to Codex, and keep the
      // failed turn from being reviewed. What follows happens at its turn_complete.
      if (event.why === 'outage') noteClaudeOutage()
      else noteClaudeLimit(event.resetsAt)
      const last = lastRequests.get(projectId)
      const path = getProject(projectId)?.path
      if (last && path && !takeovers.has(projectId) && getSettings().limitTakeover !== 'off') {
        pendingTakeover.set(projectId, event.resetsAt)
        beginTurn(projectId, { projectPath: path, request: last.text, snapshot: last.snapshot, skipReview: true })
      }
    } else if (event.type === 'usage' && !takeovers.has(projectId)) {
      clearClaudeLimit() // a Claude request just ran fine
    }
    handleSessionEvent(projectId, session, event, (forwarded) => {
      const shown = postChatEvent(projectId, forwarded, getSender)
      if (shown.type === 'assistant_text') recordAssistantMessage(projectId, shown.text)

      // Plans: remember the latest one, and while one is being built, keep its checklist
      // moving from whichever signal arrives: the progress tool, Claude's own to-do list,
      // or "STEP 2: done" lines (how Codex reports).
      if (forwarded.type === 'plan_proposed') lastPlans.set(projectId, forwarded.plan)
      // Where Claude Code keeps this conversation's plan, to clear it once the plan is done with.
      if (forwarded.type === 'tool_call' && (forwarded.name === 'Write' || forwarded.name === 'Edit')) {
        const file = (forwarded.input as { file_path?: string } | undefined)?.file_path
        if (file && isPlanFile(file)) planFiles.set(projectId, file)
      }
      const building = buildingPlans.get(projectId)
      if (building) {
        const updates: { step: number; status: 'doing' | 'done' }[] = []
        if (forwarded.type === 'plan_progress') {
          noteStep(projectId, forwarded.step, forwarded.status)
        } else if (forwarded.type === 'tool_call' && forwarded.name === 'TodoWrite') {
          const todos = (forwarded.input as { todos?: { content: string; status: string }[] } | undefined)?.todos ?? []
          matchTodosToSteps(todos, building.steps).forEach((status, i) => status && updates.push({ step: i + 1, status }))
        } else if (forwarded.type === 'delegation_activity' && forwarded.activity.step === 'say') {
          updates.push(...progressMarkers(forwarded.activity.text))
        } else if (forwarded.type === 'assistant_text') {
          updates.push(...progressMarkers(forwarded.text))
        } else if (forwarded.type === 'stopped' || forwarded.type === 'error') {
          building.stopped = true
        }
        for (const u of updates) {
          if (noteStep(projectId, u.step, u.status)) session.emit('event', { type: 'plan_progress', ...u } satisfies VibeEvent)
        }
      }

      // What happened this request, for the scribe.
      const record = turnRecords.get(projectId)
      if (record) {
        if (forwarded.type === 'assistant_text') record.replies.push(forwarded.text)
        else if (forwarded.type === 'tool_call') {
          record.actions.push(forwarded.friendlyLabel.slice(0, 160))
          // The commands themselves, for saving how things are done.
          const command =
            forwarded.name === 'Bash' || forwarded.name === 'PowerShell'
              ? (forwarded.input as { command?: string } | undefined)?.command
              : undefined
          if (command && isNotableCommand(command)) record.commands?.push(cleanCommand(command))
        } else if (forwarded.type === 'delegation_activity') {
          const a = forwarded.activity
          if (a.step === 'run' && a.done && a.ok !== false) {
            const command = a.full ?? a.text
            if (isNotableCommand(command)) record.commands?.push(cleanCommand(command))
          }
        }
        else if (forwarded.type === 'error') record.hadError = true
        else if (forwarded.type === 'stopped') record.stopped = true
      }

      // A to-do sent with "Build this": ticked off when its request finishes properly.
      const todo = turnTodos.get(projectId)
      if (todo) {
        if (forwarded.type === 'stopped' || forwarded.type === 'error') todo.failed = true
        else if (forwarded.type === 'turn_complete') {
          if (todo.carried) {
            // Codex takes the request over; it's ticked off when Codex finishes.
            todo.carried = false
          } else {
            turnTodos.delete(projectId)
            if (!todo.failed && updateTodo(memoryDb(), projectId, todo.id, { done: true })) todosChanged(projectId)
          }
        }
      }

      // Between requests is a good moment to save what was learned, tidy
      // memory and refresh the code map, if they need it.
      if (forwarded.type === 'turn_complete') {
        const path = getProject(projectId)?.path
        const finished = turnRecords.get(projectId)
        // The note-taker runs later: what was given to agents in this request is up to now.
        const endedAt = new Date().toISOString()
        turnRecords.delete(projectId)
        if (finished && session.isAside()) {
          asideRequests.get(projectId)?.push({ request: finished.request, reply: finished.replies.at(-1) ?? '', actions: finished.actions })
        }
        // A plan's build is over: say honestly how many of its steps were reported.
        const built = buildingPlans.get(projectId)
        if (built) {
          buildingPlans.delete(projectId)
          clearPlanFile(projectId)
          session.emit('event', {
            type: 'plan_finished',
            total: built.steps.length,
            tracked: built.state.filter((s) => s === 'done').length,
            stopped: !!(built.stopped || finished?.stopped || finished?.hadError)
          } satisfies VibeEvent)
        }
        // What the request changed counts against the facts about those files (they may be out of date now).
        const changed = path ? noteRequestChanges(projectId, path, lastRequests.get(projectId)?.snapshot) : Promise.resolve([])
        // Facts that mattered in this request together are linked, once the note-taker has saved its own.
        const linkFacts = (files: string[]): void => {
          if (finished && !finished.stopped && !finished.hadError) noteFactsUsedTogether(projectId, finished.startedAt, files)
        }
        // Plugins hear that the request finished (and what it changed), and a plugin an agent wrote or
        // changed is pointed out: it needs approving before it runs.
        void changed.then((files) => {
          const outcome = finished?.stopped ? 'stopped' : finished?.hadError ? 'error' : 'done'
          pluginEvent(projectId, 'request-end', { outcome, request: (finished?.request ?? '').slice(0, 200), files })
          if (files.length) pluginEvent(projectId, 'files-changed', { files })
          noteChangedPlugins(projectId, files, getSender)
        })
        if (finished && getSettings().autoMemory) {
          // On the local or API model when one is set up, otherwise Haiku if Claude has room.
          Promise.all([helpersAllowed(projectId), changed])
            .then(async ([allowed, files]) => {
              try {
                if (allowed) await runScribe(projectId, { ...finished, files, projectPath: path, endedAt })
              } finally {
                linkFacts(files)
              }
            })
            .catch((err: Error) => console.warn('Saving memory failed:', err.message))
            .finally(() => {
              if (path) syncAgentsFile(projectId, path)
              maybeTidy(projectId)
              maybeTidy(GLOBAL_SCOPE)
              if (path) maybeRefreshBrief(projectId, path)
              maybeCheckHealth(projectId)
            })
        } else {
          void changed.then(linkFacts)
          if (path) syncAgentsFile(projectId, path)
          maybeTidy(projectId)
          maybeTidy(GLOBAL_SCOPE)
        }
        if (path) maybeRefreshCodeMap(projectId, path)

        // The turn failed on Claude's plan limit: hand the request to Codex.
        if (pendingTakeover.has(projectId)) {
          const resetsAt = pendingTakeover.get(projectId) ?? null
          pendingTakeover.delete(projectId)
          const last = lastRequests.get(projectId)
          if (last && path) {
            if (getSettings().limitTakeover === 'ask') {
              session.emit('event', { type: 'takeover_offer', text: last.text, resetsAt } satisfies VibeEvent)
            } else {
              startTakeover(session, projectId, path, last, resetsAt, claudeOutage() ? 'outage' : 'limit')
            }
          }
        }
      }
    })
  })
  session.on('confirmation_request', (request: ConfirmationRequest) => {
    getSender()?.send('vibe:chat:confirmationRequest', projectId, request)
  })
  // A helper's Allow/Deny that timed out: take it off the screen.
  session.on('confirmation_closed', (id: string) => {
    getSender()?.send('vibe:chat:confirmationClosed', projectId, id)
  })
  session.on('session_id', (sdkSessionId: string) => {
    // Not the short session's: if Starwright restarts meanwhile, the long conversation is the one to resume.
    if (!session.isAside()) setSdkSessionId(projectId, sdkSessionId)
  })
}
