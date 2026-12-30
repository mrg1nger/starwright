import type { ApiProviderId } from '@shared/apiProviders'
import type { RunRecipe, RunResult, RunState } from '@shared/types'
import type { CalibrateOptions, CalibrateState } from '@shared/calibrate'
import type { ProjectWork } from '@shared/balance'
import type {
  ApiModel,
  ApiStatus,
  TeamStatus,
  AppSettings,
  LmStudioStatus,
  CheckpointRecord,
  CliName,
  UsageSource,
  CliStatus,
  ConfirmationRequest,
  ImageAttachment,
  MemoryCategory,
  MemoryFact,
  MemoryScope,
  MemoryTidyResult,
  MemorySearchStatus,
  MemoryHealth,
  MemoryHealthAction,
  ApprovedPlan,
  ModelOption,
  CodexModelList,
  ExtensionCheck,
  TodoItem,
  DeployRecipe,
  DeployEvent,
  BackupInfo,
  BackupSecrets,
  RouteWork,
  WorkRoute,
  PickedElement,
  QueuedMessage,
  BackgroundJob,
  BackgroundChoice,
  QueueState,
  PreviewProblem,
  PreviewState,
  ProjectRecord,
  RemoteStatus,
  HostInfo,
  PublishStatus,
  QuestionAnswers,
  SecretSummary,
  ExtensionInfo,
  TalkAgent,
  TalkAgentsReady,
  TalkConversation,
  TalkSummary,
  ExtensionDraft,
  ExtensionCatalogItem,
  ThemeDefinition,
  ProjectFileList,
  ProjectFileContent,
  TranscriptEntry,
  UsageSnapshot,
  UsageSummaryRow,
  DashboardStats,
  VibeEvent,
  Schedule,
  GitHubSync,
  GitHubGetResult,
  GitHubRepoInfo,
  UpdateState,
  ToolVersions,
  LiveUsageUpdate
} from '@shared/types'
import type { OpenedPanel, PluginEvent, PluginInfo, PluginList, PluginRun } from '@shared/plugins'
import type { ScheduleInput } from '@shared/schedule'

// Everything the screens can ask of the app, as one definition shared by the
// desktop app (Electron's IPC, see index.ts) and a web browser (Remote access,
// where the same calls travel over a WebSocket, see src/remote-bridge).

/** The part of Electron's ipcRenderer this uses; the browser bridge provides the same. */
export interface IpcLike {
  invoke(channel: string, ...args: unknown[]): Promise<any> // eslint-disable-line @typescript-eslint/no-explicit-any
  send(channel: string, ...args: unknown[]): void
  on(channel: string, listener: (event: any, ...args: any[]) => void): void // eslint-disable-line @typescript-eslint/no-explicit-any
  removeListener(channel: string, listener: (event: any, ...args: any[]) => void): void // eslint-disable-line @typescript-eslint/no-explicit-any
}

export function createVibeApi(ipcRenderer: IpcLike, host: 'electron' | 'browser') {
  return {
      /** Where the screens are running: the desktop app, or a web browser through Remote access. */
      host,

    ping: (): Promise<string> => ipcRenderer.invoke('vibe:ping'),
    /** The computer Starwright runs on (not the device showing the screen). */
    hostInfo: (): Promise<HostInfo> => ipcRenderer.invoke('vibe:hostInfo'),

    auth: {
      check: (cli: CliName): Promise<CliStatus> => ipcRenderer.invoke('vibe:auth:check', cli),
      login: (cli: CliName): Promise<string> => ipcRenderer.invoke('vibe:auth:login', cli),
      checkNode: (): Promise<boolean> => ipcRenderer.invoke('vibe:auth:checkNode'),
      installNode: (): Promise<string> => ipcRenderer.invoke('vibe:auth:installNode'),
      checkGit: (): Promise<boolean> => ipcRenderer.invoke('vibe:auth:checkGit'),
      installGit: (): Promise<string> => ipcRenderer.invoke('vibe:auth:installGit'),
      install: (cli: CliName): Promise<string> => ipcRenderer.invoke('vibe:auth:install', cli)
    },

    login: {
      onData: (cb: (sessionId: string, data: string) => void): (() => void) => {
        const listener = (_event: Electron.IpcRendererEvent, sessionId: string, data: string): void =>
          cb(sessionId, data)
        ipcRenderer.on('vibe:login:data', listener)
        return () => ipcRenderer.removeListener('vibe:login:data', listener)
      },
      onExit: (cb: (sessionId: string, exitCode: number) => void): (() => void) => {
        const listener = (
          _event: Electron.IpcRendererEvent,
          sessionId: string,
          exitCode: number
        ): void => cb(sessionId, exitCode)
        ipcRenderer.on('vibe:login:exit', listener)
        return () => ipcRenderer.removeListener('vibe:login:exit', listener)
      },
      write: (sessionId: string, data: string): void =>
        ipcRenderer.send('vibe:login:write', sessionId, data),
      resize: (sessionId: string, cols: number, rows: number): void =>
        ipcRenderer.send('vibe:login:resize', sessionId, cols, rows),
      dispose: (sessionId: string): void => ipcRenderer.send('vibe:login:dispose', sessionId)
    },

    /** The Run view: a project that isn't a web page, run in a terminal in the preview. */
    run: {
      state: (projectId: string): Promise<RunState & { backlog: string }> => ipcRenderer.invoke('vibe:run:state', projectId),
      save: (projectId: string, run: Partial<RunRecipe>): Promise<RunState> => ipcRenderer.invoke('vibe:run:save', projectId, run),
      remove: (projectId: string, runId: string): Promise<RunState> => ipcRenderer.invoke('vibe:run:delete', projectId, runId),
      start: (projectId: string, runId: string, options: { cols?: number; rows?: number; auto?: boolean }): Promise<{ id: string | null }> =>
        ipcRenderer.invoke('vibe:run:start', projectId, runId, options),
      stop: (projectId: string): Promise<void> => ipcRenderer.invoke('vibe:run:stop', projectId),
      onData: (cb: (id: string, data: string) => void): (() => void) => {
        const listener = (_event: Electron.IpcRendererEvent, id: string, data: string): void => cb(id, data)
        ipcRenderer.on('vibe:run:data', listener)
        return () => ipcRenderer.removeListener('vibe:run:data', listener)
      },
      onExit: (cb: (projectId: string, id: string, result: RunResult) => void): (() => void) => {
        const listener = (_event: Electron.IpcRendererEvent, projectId: string, id: string, result: RunResult): void => cb(projectId, id, result)
        ipcRenderer.on('vibe:run:exit', listener)
        return () => ipcRenderer.removeListener('vibe:run:exit', listener)
      },
      write: (id: string, data: string): void => ipcRenderer.send('vibe:run:write', id, data),
      resize: (id: string, cols: number, rows: number): void => ipcRenderer.send('vibe:run:resize', id, cols, rows)
    },

    /** The command line under a project's preview: one shell per project, kept running. */
    terminal: {
      open: (projectId: string, cols?: number, rows?: number): Promise<{ id: string; backlog: string }> =>
        ipcRenderer.invoke('vibe:term:open', projectId, cols, rows),
      restart: (projectId: string, cols?: number, rows?: number): Promise<{ id: string; backlog: string }> =>
        ipcRenderer.invoke('vibe:term:restart', projectId, cols, rows),
      onData: (cb: (id: string, data: string) => void): (() => void) => {
        const listener = (_event: Electron.IpcRendererEvent, id: string, data: string): void => cb(id, data)
        ipcRenderer.on('vibe:term:data', listener)
        return () => ipcRenderer.removeListener('vibe:term:data', listener)
      },
      onExit: (cb: (id: string, exitCode: number) => void): (() => void) => {
        const listener = (_event: Electron.IpcRendererEvent, id: string, exitCode: number): void => cb(id, exitCode)
        ipcRenderer.on('vibe:term:exit', listener)
        return () => ipcRenderer.removeListener('vibe:term:exit', listener)
      },
      write: (id: string, data: string): void => ipcRenderer.send('vibe:term:write', id, data),
      resize: (id: string, cols: number, rows: number): void => ipcRenderer.send('vibe:term:resize', id, cols, rows)
    },

    install: {
      onData: (cb: (sessionId: string, data: string) => void): (() => void) => {
        const listener = (_event: Electron.IpcRendererEvent, sessionId: string, data: string): void =>
          cb(sessionId, data)
        ipcRenderer.on('vibe:install:data', listener)
        return () => ipcRenderer.removeListener('vibe:install:data', listener)
      },
      onExit: (cb: (sessionId: string, exitCode: number) => void): (() => void) => {
        const listener = (
          _event: Electron.IpcRendererEvent,
          sessionId: string,
          exitCode: number
        ): void => cb(sessionId, exitCode)
        ipcRenderer.on('vibe:install:exit', listener)
        return () => ipcRenderer.removeListener('vibe:install:exit', listener)
      },
      write: (sessionId: string, data: string): void =>
        ipcRenderer.send('vibe:install:write', sessionId, data),
      resize: (sessionId: string, cols: number, rows: number): void =>
        ipcRenderer.send('vibe:install:resize', sessionId, cols, rows),
      dispose: (sessionId: string): void => ipcRenderer.send('vibe:install:dispose', sessionId)
    },

    project: {
      list: (): Promise<ProjectRecord[]> => ipcRenderer.invoke('vibe:project:list'),
      pickExisting: (): Promise<ProjectRecord | null> =>
        ipcRenderer.invoke('vibe:project:pickExisting'),
      pickNewFolder: (): Promise<ProjectRecord | null> =>
        ipcRenderer.invoke('vibe:project:pickNewFolder'),
      /** Sets a project's tags; returns them as saved (tidied, spelled as other projects spell them). */
      setTags: (projectId: string, tags: string[]): Promise<string[]> => ipcRenderer.invoke('vibe:project:setTags', projectId, tags),
      /** Gives a project its own equalizer settings, or (null) puts it back on the global ones; returns what was saved. */
      setWork: (projectId: string, work: ProjectWork | null): Promise<ProjectWork | null> => ipcRenderer.invoke('vibe:project:setWork', projectId, work),
      /** Takes a project off the list (its folder is never touched); erase also deletes VibeApp's data for it. */
      remove: (projectId: string, erase: boolean): Promise<ProjectRecord[]> =>
        ipcRenderer.invoke('vibe:project:remove', projectId, erase),
      /** For the browser, which has no folder dialogs: open or create a project by folder path. */
      openFolder: (folder: string): Promise<ProjectRecord> => ipcRenderer.invoke('vibe:project:openFolder', folder),
      createFolder: (parent: string, name: string): Promise<ProjectRecord> =>
        ipcRenderer.invoke('vibe:project:createFolder', parent, name),
      /** Points a project at where its folder is now (keeping its memory and history). No folder: a dialog asks (desktop only). */
      relocate: (projectId: string, folder?: string): Promise<ProjectRecord | null> =>
        ipcRenderer.invoke('vibe:project:relocate', projectId, folder),
      /** Downloads a project whose folder is missing from its GitHub copy (or `repo`, when its address isn't known) into `parent`, and links it. */
      redownload: (projectId: string, parent: string, repo?: string): Promise<ProjectRecord> =>
        ipcRenderer.invoke('vibe:project:redownload', projectId, parent, repo)
    },

    fs: {
      /** Folders inside `dir` on the computer running VibeApp (drives and home when empty). */
      listDirs: (dir?: string): Promise<{ path: string; parent: string | null; dirs: { name: string; path: string }[] }> =>
        ipcRenderer.invoke('vibe:fs:listDirs', dir)
    },

    remote: {
      status: (): Promise<RemoteStatus> => ipcRenderer.invoke('vibe:remote:status'),
      /** Starts, stops or restarts Remote access to match the settings. */
      apply: (): Promise<RemoteStatus> => ipcRenderer.invoke('vibe:remote:apply'),
      rotateCode: (): Promise<RemoteStatus> => ipcRenderer.invoke('vibe:remote:rotateCode'),
      revoke: (deviceId: string): Promise<RemoteStatus> => ipcRenderer.invoke('vibe:remote:revoke', deviceId),
      revokeAll: (): Promise<RemoteStatus> => ipcRenderer.invoke('vibe:remote:revokeAll'),
      /** In a browser: where a project's live preview is relayed. */
      previewUrl: (projectId: string): Promise<{ port: number; secure: boolean } | null> =>
        ipcRenderer.invoke('vibe:remote:previewUrl', projectId)
    },

    chat: {
      send: (
        projectId: string,
        projectPath: string,
        text: string,
        picked?: PickedElement,
        images?: ImageAttachment[],
        forceBuild?: boolean,
        extra?: { mode?: 'build' | 'plan'; approvedPlan?: string; todoId?: string }
      ): Promise<{ snapshot?: string; thumbnails: string[] }> =>
        ipcRenderer.invoke('vibe:chat:send', projectId, projectPath, text, picked, images, forceBuild, extra),
      planDecided: (projectId: string, toolUseId: string, decision: 'approved' | 'revised' | 'cancelled'): Promise<void> =>
        ipcRenderer.invoke('vibe:chat:planDecided', projectId, toolUseId, decision),
      undo: (
        projectPath: string,
        snapshot: string,
        projectId?: string,
        kind?: 'undo' | 'redo',
        request?: string
      ): Promise<{ redoSnapshot: string; changedFiles: string[] }> =>
        ipcRenderer.invoke('vibe:chat:undo', projectPath, snapshot, projectId, kind, request),
      onEvent: (cb: (projectId: string, event: VibeEvent) => void): (() => void) => {
        const listener = (
          _event: Electron.IpcRendererEvent,
          projectId: string,
          payload: VibeEvent
        ): void => cb(projectId, payload)
        ipcRenderer.on('vibe:chat:event', listener)
        return () => ipcRenderer.removeListener('vibe:chat:event', listener)
      },
      /** Tokens while a request runs: Claude's turn, or the hand-off running now (live only, not in the history). */
      onLive: (cb: (projectId: string, update: LiveUsageUpdate) => void): (() => void) => {
        const listener = (_event: unknown, projectId: string, update: LiveUsageUpdate): void => cb(projectId, update)
        ipcRenderer.on('vibe:chat:live', listener)
        return () => ipcRenderer.removeListener('vibe:chat:live', listener)
      },
      onConfirmationRequest: (
        cb: (projectId: string, request: ConfirmationRequest) => void
      ): (() => void) => {
        const listener = (
          _event: Electron.IpcRendererEvent,
          projectId: string,
          request: ConfirmationRequest
        ): void => cb(projectId, request)
        ipcRenderer.on('vibe:chat:confirmationRequest', listener)
        return () => ipcRenderer.removeListener('vibe:chat:confirmationRequest', listener)
      },
      /** An Allow/Deny that went unanswered and was refused (a helper's command). */
      onConfirmationClosed: (cb: (projectId: string, id: string) => void): (() => void) => {
        const listener = (_event: Electron.IpcRendererEvent, projectId: string, id: string): void => cb(projectId, id)
        ipcRenderer.on('vibe:chat:confirmationClosed', listener)
        return () => ipcRenderer.removeListener('vibe:chat:confirmationClosed', listener)
      },
      respondToConfirmation: (
        projectId: string,
        confirmationId: string,
        approved: boolean,
        answers?: QuestionAnswers
      ): void => ipcRenderer.send('vibe:chat:confirmationResponse', projectId, confirmationId, approved, answers),
      skipReview: (projectId: string): void => ipcRenderer.send('vibe:chat:skipReview', projectId),
      stop: (projectId: string): Promise<void> => ipcRenderer.invoke('vibe:chat:stop', projectId),
      compactNow: (
        projectId: string,
        projectPath: string
      ): Promise<{ ok: boolean; message?: string; before?: number; after?: number }> =>
        ipcRenderer.invoke('vibe:chat:compactNow', projectId, projectPath),
      rotateNow: (projectId: string, projectPath: string): Promise<{ ok: boolean; message?: string }> =>
        ipcRenderer.invoke('vibe:chat:rotateNow', projectId, projectPath),
      contextSize: (projectId: string): Promise<number> => ipcRenderer.invoke('vibe:chat:contextSize', projectId),
      /** Whether a request is still running for the project (Claude's, an Ask, or a takeover). */
      busy: (projectId: string): Promise<boolean> => ipcRenderer.invoke('vibe:chat:busy', projectId),
      /** The message of a request still being got ready for Claude (not in the saved chat yet), or null. */
      starting: (projectId: string): Promise<string | null> => ipcRenderer.invoke('vibe:chat:starting', projectId),
      ask: (projectId: string, projectPath: string, text: string, documents?: ImageAttachment[]): Promise<void> =>
        ipcRenderer.invoke('vibe:chat:ask', projectId, projectPath, text, documents),
      takeover: (projectId: string, projectPath: string): Promise<void> =>
        ipcRenderer.invoke('vibe:chat:takeover', projectId, projectPath),
      pendingConfirmations: (projectId: string): Promise<ConfirmationRequest[]> =>
        ipcRenderer.invoke('vibe:chat:pendingConfirmations', projectId),
      dispose: (projectId: string): void => ipcRenderer.send('vibe:chat:dispose', projectId),
      loadTranscript: (projectId: string): Promise<TranscriptEntry[]> =>
        ipcRenderer.invoke('vibe:chat:loadTranscript', projectId),
      /** The last `requests` requests and everything after them (0 = all), and how many came before. */
      loadRecent: (projectId: string, requests: number): Promise<{ entries: TranscriptEntry[]; earlier: number }> =>
        ipcRenderer.invoke('vibe:chat:loadRecent', projectId, requests),
      setGoNutzMode: (projectId: string, enabled: boolean): Promise<void> =>
        ipcRenderer.invoke('vibe:chat:setGoNutzMode', projectId, enabled),
      isGoNutzMode: (projectId: string): Promise<boolean> =>
        ipcRenderer.invoke('vibe:chat:isGoNutzMode', projectId)
    },

    git: {
      hasChanges: (projectPath: string): Promise<boolean> =>
        ipcRenderer.invoke('vibe:git:hasChanges', projectPath),
      suggestMessage: (projectPath: string): Promise<string> =>
        ipcRenderer.invoke('vibe:git:suggestMessage', projectPath),
      checkpoint: (projectPath: string, message: string): Promise<CheckpointRecord> =>
        ipcRenderer.invoke('vibe:git:checkpoint', projectPath, message),
      history: (projectPath: string): Promise<CheckpointRecord[]> =>
        ipcRenderer.invoke('vibe:git:history', projectPath),
      restore: (projectPath: string, commitHash: string): Promise<string> =>
        ipcRenderer.invoke('vibe:git:restore', projectPath, commitHash)
    },

    memory: {
      list: (projectId: string, scope: MemoryScope, includeForgotten = false): Promise<MemoryFact[]> =>
        ipcRenderer.invoke('vibe:memory:list', projectId, scope, includeForgotten),
      add: (
        projectId: string,
        scope: MemoryScope,
        text: string,
        category?: MemoryCategory,
        key?: boolean
      ): Promise<MemoryFact> => ipcRenderer.invoke('vibe:memory:add', projectId, scope, text, category, key),
      update: (
        id: string,
        patch: { text?: string; category?: MemoryCategory; key?: boolean }
      ): Promise<MemoryFact | null> => ipcRenderer.invoke('vibe:memory:update', id, patch),
      forget: (id: string): Promise<boolean> => ipcRenderer.invoke('vibe:memory:forget', id),
      restore: (id: string): Promise<boolean> => ipcRenderer.invoke('vibe:memory:restore', id),
      delete: (id: string): Promise<boolean> => ipcRenderer.invoke('vibe:memory:delete', id),
      tidy: (projectId: string, scope: MemoryScope): Promise<MemoryTidyResult> =>
        ipcRenderer.invoke('vibe:memory:tidy', projectId, scope),
      searchStatus: (): Promise<MemorySearchStatus> => ipcRenderer.invoke('vibe:memory:searchStatus'),
      /** The health check: problems found in what's saved, each with a suggested fix (global: those spanning projects). */
      health: (projectId: string): Promise<{ project: MemoryHealth; global: MemoryHealth }> => ipcRenderer.invoke('vibe:memory:health', projectId),
      healthCheck: (projectId: string): Promise<{ project: MemoryHealth; global: MemoryHealth }> =>
        ipcRenderer.invoke('vibe:memory:healthCheck', projectId),
      healthApply: (
        projectId: string,
        scope: string,
        issueId: string,
        action: MemoryHealthAction
      ): Promise<{ message: string; health: { project: MemoryHealth; global: MemoryHealth } }> =>
        ipcRenderer.invoke('vibe:memory:healthApply', projectId, scope, issueId, action),
      healthDismiss: (projectId: string, scope: string, issueId: string): Promise<{ project: MemoryHealth; global: MemoryHealth }> =>
        ipcRenderer.invoke('vibe:memory:healthDismiss', projectId, scope, issueId),
      plans: (projectId: string): Promise<ApprovedPlan[]> => ipcRenderer.invoke('vibe:memory:plans', projectId),
      plan: (projectId: string, id: number): Promise<ApprovedPlan | null> => ipcRenderer.invoke('vibe:memory:plan', projectId, id)
    },

    settings: {
      get: (): Promise<AppSettings> => ipcRenderer.invoke('vibe:settings:get'),
      update: (patch: Partial<AppSettings>): Promise<AppSettings> =>
        ipcRenderer.invoke('vibe:settings:update', patch),
      /** Settings changed from any window (this one, the app, or a remote browser). */
      onChanged: (cb: (settings: AppSettings) => void): (() => void) => {
        const listener = (_event: unknown, settings: AppSettings): void => cb(settings)
        ipcRenderer.on('vibe:settings:changed', listener)
        return () => ipcRenderer.removeListener('vibe:settings:changed', listener)
      }
    },

    models: {
      claude: (): Promise<ModelOption[]> => ipcRenderer.invoke('vibe:models:claude'),
      codex: (): Promise<CodexModelList> => ipcRenderer.invoke('vibe:models:codex')
    },

    themes: {
      list: (): Promise<ThemeDefinition[]> => ipcRenderer.invoke('vibe:themes:list'),
      delete: (id: string): Promise<void> => ipcRenderer.invoke('vibe:themes:delete', id),
      /** withPicture: Codex draws a background picture first and the colors are picked from it. */
      generate: (description: string, withPicture = false): Promise<ThemeDefinition & { pictureError?: string }> =>
        ipcRenderer.invoke('vibe:themes:generate', description, withPicture),
      openFolder: (): Promise<string> => ipcRenderer.invoke('vibe:themes:openFolder'),
      /** The theme's background picture as a data: URL, or null when it has none. */
      image: (id: string): Promise<string | null> => ipcRenderer.invoke('vibe:themes:image', id)
    },

    preview: {
      start: (projectId: string, projectPath: string): Promise<void> =>
        ipcRenderer.invoke('vibe:preview:start', projectId, projectPath),
      stop: (projectId: string): Promise<void> => ipcRenderer.invoke('vibe:preview:stop', projectId),
      state: (projectId: string): Promise<PreviewState> => ipcRenderer.invoke('vibe:preview:state', projectId),
      log: (projectId: string): Promise<string> => ipcRenderer.invoke('vibe:preview:log', projectId),
      onState: (cb: (projectId: string, state: PreviewState) => void): (() => void) => {
        const listener = (_event: Electron.IpcRendererEvent, projectId: string, state: PreviewState): void =>
          cb(projectId, state)
        ipcRenderer.on('vibe:preview:state', listener)
        return () => ipcRenderer.removeListener('vibe:preview:state', listener)
      },
      onProblem: (cb: (projectId: string, problem: PreviewProblem) => void): (() => void) => {
        const listener = (_event: Electron.IpcRendererEvent, projectId: string, problem: PreviewProblem): void =>
          cb(projectId, problem)
        ipcRenderer.on('vibe:preview:problem', listener)
        return () => ipcRenderer.removeListener('vibe:preview:problem', listener)
      }
    },

    secrets: {
      list: (projectId: string): Promise<SecretSummary[]> => ipcRenderer.invoke('vibe:secrets:list', projectId),
      set: (projectId: string, name: string, value: string): Promise<SecretSummary> =>
        ipcRenderer.invoke('vibe:secrets:set', projectId, name, value),
      delete: (projectId: string, name: string): Promise<void> =>
        ipcRenderer.invoke('vibe:secrets:delete', projectId, name)
    },

    talk: {
      list: (): Promise<TalkSummary[]> => ipcRenderer.invoke('vibe:talk:list'),
      load: (id: string): Promise<TalkConversation | null> => ipcRenderer.invoke('vibe:talk:load', id),
      send: (id: string, text: string, agent: TalkAgent): Promise<TalkConversation> =>
        ipcRenderer.invoke('vibe:talk:send', id, text, agent),
      agents: (): Promise<TalkAgentsReady> => ipcRenderer.invoke('vibe:talk:agents'),
      stop: (id: string): Promise<void> => ipcRenderer.invoke('vibe:talk:stop', id),
      delete: (id: string): Promise<void> => ipcRenderer.invoke('vibe:talk:delete', id)
    },

    brief: {
      get: (projectId: string): Promise<{ text: string; updatedAt: string } | null> =>
        ipcRenderer.invoke('vibe:memory:brief', projectId),
      refresh: (projectId: string, projectPath: string): Promise<{ text: string; updatedAt: string } | null> =>
        ipcRenderer.invoke('vibe:memory:refreshBrief', projectId, projectPath)
    },

    deploy: {
      get: (projectId: string): Promise<{ recipe: DeployRecipe | null; running: boolean }> => ipcRenderer.invoke('vibe:deploy:get', projectId),
      save: (projectId: string, recipe: Partial<DeployRecipe>): Promise<DeployRecipe> => ipcRenderer.invoke('vibe:deploy:save', projectId, recipe),
      remove: (projectId: string): Promise<void> => ipcRenderer.invoke('vibe:deploy:remove', projectId),
      run: (projectId: string, projectPath: string): Promise<{ started: boolean }> => ipcRenderer.invoke('vibe:deploy:run', projectId, projectPath),
      stop: (projectId: string): Promise<void> => ipcRenderer.invoke('vibe:deploy:stop', projectId),
      onEvent: (cb: (projectId: string, event: DeployEvent) => void): (() => void) => {
        const listener = (_event: unknown, projectId: string, event: DeployEvent): void => cb(projectId, event)
        ipcRenderer.on('vibe:deploy:event', listener)
        return () => ipcRenderer.removeListener('vibe:deploy:event', listener)
      },
      onChanged: (cb: (projectId: string) => void): (() => void) => {
        const listener = (_event: unknown, projectId: string): void => cb(projectId)
        ipcRenderer.on('vibe:deploy:changed', listener)
        return () => ipcRenderer.removeListener('vibe:deploy:changed', listener)
      }
    },

    /** Messages typed while a request runs, waiting to go after it (one line per project, shared by every screen). */
    queue: {
      list: (projectId: string): Promise<QueueState> => ipcRenderer.invoke('vibe:queue:list', projectId),
      add: (
        projectId: string,
        input: { text: string; mode: QueuedMessage['mode']; images?: ImageAttachment[]; picked?: PickedElement }
      ): Promise<QueuedMessage> => ipcRenderer.invoke('vibe:queue:add', projectId, input),
      edit: (projectId: string, id: string, text: string): Promise<void> => ipcRenderer.invoke('vibe:queue:edit', projectId, id, text),
      remove: (projectId: string, id: string): Promise<void> => ipcRenderer.invoke('vibe:queue:remove', projectId, id),
      move: (projectId: string, id: string, by: -1 | 1): Promise<void> => ipcRenderer.invoke('vibe:queue:move', projectId, id, by),
      resume: (projectId: string): Promise<void> => ipcRenderer.invoke('vibe:queue:resume', projectId),
      sendNow: (projectId: string, id: string): Promise<void> => ipcRenderer.invoke('vibe:queue:sendNow', projectId, id),
      onChanged: (cb: (projectId: string, state: QueueState) => void): (() => void) => {
        const listener = (_event: unknown, projectId: string, state: QueueState): void => cb(projectId, state)
        ipcRenderer.on('vibe:queue:changed', listener)
        return () => ipcRenderer.removeListener('vibe:queue:changed', listener)
      },
      /** A queued message started: its Undo point and picture thumbnails, for the message the chat shows. */
      onSent: (cb: (projectId: string, text: string, result: { snapshot?: string; thumbnails?: string[] }) => void): (() => void) => {
        const listener = (_event: unknown, projectId: string, text: string, result: { snapshot?: string; thumbnails?: string[] }): void =>
          cb(projectId, text, result)
        ipcRenderer.on('vibe:queue:sent', listener)
        return () => ipcRenderer.removeListener('vibe:queue:sent', listener)
      }
    },

    /** A to-do done by Codex or the API model in a copy of the project, merged in when it's done (one per project). */
    background: {
      get: (projectId: string): Promise<BackgroundJob | null> => ipcRenderer.invoke('vibe:background:get', projectId),
      start: (projectId: string, input: { text: string; todoId?: string }): Promise<BackgroundJob> =>
        ipcRenderer.invoke('vibe:background:start', projectId, input),
      stop: (projectId: string): Promise<void> => ipcRenderer.invoke('vibe:background:stop', projectId),
      resolve: (projectId: string, id: string, choice: BackgroundChoice): Promise<void> =>
        ipcRenderer.invoke('vibe:background:resolve', projectId, id, choice),
      onChanged: (cb: (projectId: string, job: BackgroundJob | null) => void): (() => void) => {
        const listener = (_event: unknown, projectId: string, job: BackgroundJob | null): void => cb(projectId, job)
        ipcRenderer.on('vibe:background:changed', listener)
        return () => ipcRenderer.removeListener('vibe:background:changed', listener)
      }
    },

    /** A failed hand-off's half-done changes: remove them (file by file), or put them back. */
    handoff: {
      cleanup: (
        projectId: string,
        input: { id: string; agent: string; before: string; after: string; action: 'removed' | 'restored' }
      ): Promise<{ undone: string[]; kept: string[] }> => ipcRenderer.invoke('vibe:handoff:cleanup', projectId, input)
    },

    schedules: {
      list: (projectId: string): Promise<Schedule[]> => ipcRenderer.invoke('vibe:schedules:list', projectId),
      /** Every project's, with the project's name (Settings). */
      all: (): Promise<(Schedule & { projectName: string })[]> => ipcRenderer.invoke('vibe:schedules:all'),
      save: (projectId: string, input: ScheduleInput & { id?: string }): Promise<Schedule> => ipcRenderer.invoke('vibe:schedules:save', projectId, input),
      setEnabled: (id: string, enabled: boolean): Promise<Schedule | undefined> => ipcRenderer.invoke('vibe:schedules:setEnabled', id, enabled),
      remove: (id: string): Promise<void> => ipcRenderer.invoke('vibe:schedules:remove', id),
      runNow: (id: string): Promise<{ started: boolean; reason?: string }> => ipcRenderer.invoke('vibe:schedules:runNow', id),
      onChanged: (cb: (projectId: string) => void): (() => void) => {
        const listener = (_event: unknown, projectId: string): void => cb(projectId)
        ipcRenderer.on('vibe:schedules:changed', listener)
        return () => ipcRenderer.removeListener('vibe:schedules:changed', listener)
      }
    },

    github: {
      /** How this computer's project compares with its GitHub copy (fetch: ask GitHub first). */
      status: (projectId: string, projectPath: string, fetch = true): Promise<GitHubSync> =>
        ipcRenderer.invoke('vibe:github:status', projectId, projectPath, fetch),
      backup: (projectId: string, projectPath: string): Promise<string> => ipcRenderer.invoke('vibe:github:backup', projectId, projectPath),
      setAutoBackup: (projectId: string, enabled: boolean): Promise<GitHubSync | null> =>
        ipcRenderer.invoke('vibe:github:setAutoBackup', projectId, enabled),
      getLatest: (projectId: string, projectPath: string): Promise<GitHubGetResult> =>
        ipcRenderer.invoke('vibe:github:getLatest', projectId, projectPath),
      useGitHubVersion: (projectId: string, projectPath: string): Promise<{ keptAs: string }> =>
        ipcRenderer.invoke('vibe:github:useGitHubVersion', projectId, projectPath),
      account: (): Promise<{ ghInstalled: boolean; loggedIn: boolean; login?: string }> => ipcRenderer.invoke('vibe:github:account'),
      repos: (): Promise<GitHubRepoInfo[]> => ipcRenderer.invoke('vibe:github:repos'),
      defaultFolder: (): Promise<string> => ipcRenderer.invoke('vibe:github:defaultFolder'),
      pickFolder: (): Promise<string | null> => ipcRenderer.invoke('vibe:github:pickFolder'),
      clone: (repo: string, parent: string): Promise<ProjectRecord> => ipcRenderer.invoke('vibe:github:clone', repo, parent),
      onChanged: (cb: (projectId: string) => void): (() => void) => {
        const listener = (_event: unknown, projectId: string): void => cb(projectId)
        ipcRenderer.on('vibe:github:changed', listener)
        return () => ipcRenderer.removeListener('vibe:github:changed', listener)
      }
    },

    backup: {
      status: (): Promise<{ dir: string; defaultDir: string; backups: BackupInfo[]; passwordSet: boolean }> =>
        ipcRenderer.invoke('vibe:backup:status'),
      /** What restoring would bring back here: can its secrets be opened on this computer? */
      inspect: (path: string): Promise<{ info: BackupInfo; secrets: BackupSecrets }> => ipcRenderer.invoke('vibe:backup:inspect', path),
      /** The backup password (null removes it): backups then carry the secrets locked with it. */
      setPassword: (password: string | null): Promise<boolean> => ipcRenderer.invoke('vibe:backup:setPassword', password),
      now: (): Promise<BackupInfo> => ipcRenderer.invoke('vibe:backup:now'),
      export: (folder: string): Promise<BackupInfo> => ipcRenderer.invoke('vibe:backup:export', folder),
      /** Puts the backup in place and restarts VibeApp. */
      restore: (path: string, password?: string): Promise<BackupInfo> => ipcRenderer.invoke('vibe:backup:restore', path, password)
    },

    phone: {
      setup: (): Promise<{ topic: string; url: string }> => ipcRenderer.invoke('vibe:phone:setup'),
      newTopic: (): Promise<{ topic: string; url: string }> => ipcRenderer.invoke('vibe:phone:newTopic'),
      test: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('vibe:phone:test')
    },

    todos: {
      list: (projectId: string): Promise<TodoItem[]> => ipcRenderer.invoke('vibe:todos:list', projectId),
      add: (projectId: string, text: string, top?: boolean): Promise<TodoItem[]> =>
        ipcRenderer.invoke('vibe:todos:add', projectId, text, top),
      update: (projectId: string, id: string, patch: { text?: string; done?: boolean }): Promise<TodoItem[]> =>
        ipcRenderer.invoke('vibe:todos:update', projectId, id, patch),
      remove: (projectId: string, id: string): Promise<TodoItem[]> => ipcRenderer.invoke('vibe:todos:remove', projectId, id),
      clearDone: (projectId: string): Promise<TodoItem[]> => ipcRenderer.invoke('vibe:todos:clearDone', projectId),
      reorder: (projectId: string, ids: string[]): Promise<TodoItem[]> => ipcRenderer.invoke('vibe:todos:reorder', projectId, ids),
      onChanged: (cb: (projectId: string) => void): (() => void) => {
        const listener = (_event: unknown, projectId: string): void => cb(projectId)
        ipcRenderer.on('vibe:todos:changed', listener)
        return () => ipcRenderer.removeListener('vibe:todos:changed', listener)
      }
    },

    notes: {
      get: (projectId: string): Promise<{ text: string; updatedAt: string | null }> => ipcRenderer.invoke('vibe:notes:get', projectId),
      set: (projectId: string, text: string): Promise<{ updatedAt: string }> => ipcRenderer.invoke('vibe:notes:set', projectId, text),
      onChanged: (cb: (projectId: string, updatedAt: string) => void): (() => void) => {
        const listener = (_event: unknown, projectId: string, updatedAt: string): void => cb(projectId, updatedAt)
        ipcRenderer.on('vibe:notes:changed', listener)
        return () => ipcRenderer.removeListener('vibe:notes:changed', listener)
      }
    },

    /** Plugins: approve them, open their panels, run their commands. */
    plugins: {
      list: (projectId: string): Promise<PluginList> => ipcRenderer.invoke('vibe:plugins:list', projectId),
      /** `hash` is the fingerprint shown when you looked: a plugin changed since isn't approved. */
      approve: (projectId: string, key: string, hash: string): Promise<PluginInfo> => ipcRenderer.invoke('vibe:plugins:approve', projectId, key, hash),
      setOff: (projectId: string, key: string, off: boolean): Promise<PluginInfo> => ipcRenderer.invoke('vibe:plugins:setOff', projectId, key, off),
      addExample: (name?: string): Promise<void> => ipcRenderer.invoke('vibe:plugins:addExample', name),
      /** Runs one of an approved plugin's commands (a button) and resolves when it's done. */
      run: (projectId: string, key: string, command: string): Promise<PluginRun> => ipcRenderer.invoke('vibe:plugins:run', projectId, key, command),
      stop: (projectId: string, key: string): Promise<boolean> => ipcRenderer.invoke('vibe:plugins:stop', projectId, key),
      runs: (projectId: string, key: string): Promise<PluginRun[]> => ipcRenderer.invoke('vibe:plugins:runs', projectId, key),
      /** Pauses every plugin, or resumes them (also leaving safe mode). */
      setPaused: (paused: boolean): Promise<void> => ipcRenderer.invoke('vibe:plugins:setPaused', paused),
      /** A project's plugins changed (a run started or ended, one was turned off, an agent edited one). */
      onChanged: (cb: (projectId: string) => void): (() => void) => {
        const listener = (_event: unknown, projectId: string): void => cb(projectId)
        ipcRenderer.on('vibe:plugins:changed', listener)
        return () => ipcRenderer.removeListener('vibe:plugins:changed', listener)
      },
      /** Something happened that an open panel (by its token) may hear about. */
      onEvent: (cb: (token: string, event: PluginEvent) => void): (() => void) => {
        const listener = (_event: unknown, token: string, event: PluginEvent): void => cb(token, event)
        ipcRenderer.on('vibe:plugins:event', listener)
        return () => ipcRenderer.removeListener('vibe:plugins:event', listener)
      },
      openPanel: (projectId: string, key: string, panelId: string): Promise<OpenedPanel> => ipcRenderer.invoke('vibe:plugins:openPanel', projectId, key, panelId),
      closePanel: (token: string): Promise<void> => ipcRenderer.invoke('vibe:plugins:closePanel', token),
      /** A call from an open panel (its token), answered within its plugin's permissions. */
      call: (token: string, method: string, args: unknown[]): Promise<unknown> => ipcRenderer.invoke('vibe:plugins:call', token, method, args),
      openFolder: (projectId: string, which: 'project' | 'global'): Promise<void> => ipcRenderer.invoke('vibe:plugins:openFolder', projectId, which)
    },
    files: {
      list: (projectId: string): Promise<ProjectFileList> => ipcRenderer.invoke('vibe:files:list', projectId),
      read: (projectId: string, path: string): Promise<ProjectFileContent> => ipcRenderer.invoke('vibe:files:read', projectId, path),
      /** Opens it in its own program, on this computer (not from a browser). */
      open: (projectId: string, path: string): Promise<void> => ipcRenderer.invoke('vibe:files:open', projectId, path)
    },

    extensions: {
      list: (): Promise<{ installed: ExtensionInfo[]; catalog: ExtensionCatalogItem[]; nodeAvailable: boolean }> =>
        ipcRenderer.invoke('vibe:extensions:list'),
      add: (draft: ExtensionDraft): Promise<ExtensionInfo> => ipcRenderer.invoke('vibe:extensions:add', draft),
      setEnabled: (id: string, enabled: boolean): Promise<void> =>
        ipcRenderer.invoke('vibe:extensions:setEnabled', id, enabled),
      setEnv: (id: string, env: Record<string, string>): Promise<void> =>
        ipcRenderer.invoke('vibe:extensions:setEnv', id, env),
      /** Whether the API model's and the local model's hand-offs get it too. */
      setHelpers: (id: string, helpers: { forApi?: boolean; forLocal?: boolean }): Promise<void> =>
        ipcRenderer.invoke('vibe:extensions:setHelpers', id, helpers),
      remove: (id: string): Promise<void> => ipcRenderer.invoke('vibe:extensions:remove', id),
      check: (id: string): Promise<ExtensionCheck> => ipcRenderer.invoke('vibe:extensions:check', id)
    },

    publish: {
      status: (projectId: string, projectPath: string): Promise<PublishStatus> =>
        ipcRenderer.invoke('vibe:publish:status', projectId, projectPath),
      github: (
        projectId: string,
        projectPath: string,
        options: { name: string; visibility: 'private' | 'public' }
      ): Promise<string> => ipcRenderer.invoke('vibe:publish:github', projectId, projectPath, options),
      ghInstall: (): Promise<string> => ipcRenderer.invoke('vibe:publish:ghInstall'),
      ghLogin: (): Promise<string> => ipcRenderer.invoke('vibe:publish:ghLogin')
    },

    update: {
      /** What's known about a newer VibeApp on GitHub Releases. */
      state: (): Promise<UpdateState> => ipcRenderer.invoke('vibe:update:state'),
      /** Looks on GitHub now. */
      check: (): Promise<UpdateState> => ipcRenderer.invoke('vibe:update:check'),
      /** Downloads it, then VibeApp closes, installs it and starts again. Refused while a project is working, unless `anyway`. */
      install: (anyway?: boolean): Promise<UpdateState> => ipcRenderer.invoke('vibe:update:install', anyway),
      onChanged: (cb: (state: UpdateState) => void): (() => void) => {
        const listener = (_event: unknown, state: UpdateState): void => cb(state)
        ipcRenderer.on('vibe:update:changed', listener)
        return () => ipcRenderer.removeListener('vibe:update:changed', listener)
      }
    },

    tools: {
      /** The Codex and Claude SDK versions in use here, and the newest on npm. */
      versions: (): Promise<ToolVersions> => ipcRenderer.invoke('vibe:tools:versions'),
      /** Looks now. */
      check: (): Promise<ToolVersions> => ipcRenderer.invoke('vibe:tools:check'),
      /** Updates Codex to the newest version (the one the notice names), then checks it works with Starwright. */
      update: (tool: 'codex', version: string): Promise<unknown> => ipcRenderer.invoke('vibe:tools:update', tool, version),
      /** Puts back the version from before an update. */
      rollBack: (tool: 'codex'): Promise<void> => ipcRenderer.invoke('vibe:tools:rollBack', tool),
      /** Keeps a new version that failed Starwright's check. */
      keep: (tool: 'codex'): Promise<unknown> => ipcRenderer.invoke('vibe:tools:keep', tool),
      /** Runs the check on the new version again. */
      recheck: (tool: 'codex'): Promise<void> => ipcRenderer.invoke('vibe:tools:recheck', tool),
      /** Forgets a finished update's message. */
      dismiss: (tool: 'codex'): Promise<void> => ipcRenderer.invoke('vibe:tools:dismiss', tool),
      onChanged: (cb: (v: ToolVersions) => void): (() => void) => {
        const listener = (_event: unknown, v: ToolVersions): void => cb(v)
        ipcRenderer.on('vibe:tools:changed', listener)
        return () => ipcRenderer.removeListener('vibe:tools:changed', listener)
      }
    },

    api: {
      /** Whether the API model can take work, and what it has spent this month. */
      status: (): Promise<ApiStatus> => ipcRenderer.invoke('vibe:api:status'),
      /** Whether a key is saved for a service (its last four characters); the chosen service when none is named. */
      keyStatus: (provider?: ApiProviderId): Promise<{ saved: boolean; hint?: string }> => ipcRenderer.invoke('vibe:api:keyStatus', provider),
      /** Saves the key once the service accepts it (rejects with its reason otherwise); null removes it. */
      setKey: (provider: ApiProviderId, key: string | null): Promise<{ saved: boolean; hint?: string; models?: number }> =>
        ipcRenderer.invoke('vibe:api:setKey', provider, key),
      /** The service's models, with context and prices when it lists them. */
      models: (refresh?: boolean, provider?: ApiProviderId): Promise<ApiModel[]> => ipcRenderer.invoke('vibe:api:models', refresh, provider),
      /** One tiny request (a fraction of a cent): the key, model and address all work? */
      check: (): Promise<{ ok: boolean; message: string; model?: string; seconds: number; costUsd?: number }> => ipcRenderer.invoke('vibe:api:check')
    },

    team: {
      /** Whether each team agent can take work now, and why not. */
      status: (): Promise<TeamStatus[]> => ipcRenderer.invoke('vibe:team:status'),
      /** The models on a saved local agent's server. */
      localModels: (id: string): Promise<LmStudioStatus> => ipcRenderer.invoke('vibe:team:localModels', id),
      /** One tiny request on an agent's model. */
      check: (id: string): Promise<{ ok: boolean; message: string; seconds: number; costUsd?: number }> => ipcRenderer.invoke('vibe:team:check', id)
    },

    lmStudio: {
      /** Whether LM Studio's server answers at the saved address, and its chat models. */
      status: (): Promise<LmStudioStatus> => ipcRenderer.invoke('vibe:lmstudio:status'),
      /** A tiny live run on the model background jobs would use. */
      check: (): Promise<{ ok: boolean; message: string; model?: string; seconds: number }> => ipcRenderer.invoke('vibe:lmstudio:check')
    },

    dashboard: {
      /** The Dashboard's numbers over the last `days` calendar days. */
      stats: (days: number): Promise<DashboardStats> => ipcRenderer.invoke('vibe:dashboard:stats', days)
    },
    usage: {
      get: (cli: UsageSource, force?: boolean): Promise<UsageSnapshot> =>
        ipcRenderer.invoke('vibe:usage:get', cli, force),
      /** Tokens by kind of work over the last N days (from VibeApp's own log). */
      summary: (days: number): Promise<UsageSummaryRow[]> => ipcRenderer.invoke('vibe:usage:summary', days),
      /** A written report: by project, by kind of work, the Claude/Codex split, the most expensive requests. */
      report: (days: number, projectId?: string): Promise<string> => ipcRenderer.invoke('vibe:usage:report', days, projectId),
      /** Who did the work over the last `days`, per route (Claude, Codex, the API model, the local model). */
      work: (days: number): Promise<Record<WorkRoute, RouteWork>> => ipcRenderer.invoke('vibe:usage:work', days)
    },

    /** The work equalizer's Calibrate: standard coding tasks on each agent (uses real plan usage). */
    calibrate: {
      /** The running calibration, or the last one finished. */
      state: (): Promise<CalibrateState> => ipcRenderer.invoke('vibe:calibrate:state'),
      start: (options: CalibrateOptions): Promise<CalibrateState> => ipcRenderer.invoke('vibe:calibrate:start', options),
      stop: (): Promise<CalibrateState> => ipcRenderer.invoke('vibe:calibrate:stop'),
      onChanged: (cb: (state: CalibrateState) => void): (() => void) => {
        const listener = (_event: unknown, state: CalibrateState): void => cb(state)
        ipcRenderer.on('vibe:calibrate:changed', listener)
        return () => ipcRenderer.removeListener('vibe:calibrate:changed', listener)
      }
    }
  }
}

export type VibeApi = ReturnType<typeof createVibeApi>
