import type {
  PerfMetrics,
  PerfSnapshot,
} from './perf'
import type {
  AiCommandResult,
  AiRequest,
  AppInfo,
  Bootstrap,
  DebugBreakpoint,
  DebugEvaluateResult,
  DebugEvent,
  DebugLaunchConfig,
  DebugScope,
  DebugSessionInfo,
  DebugVariable,
  ExtensionContributionBundle,
  ExtensionEvent,
  ExtensionInfo,
  ExtensionLanguageRequest,
  ExtensionRequest,
  FileEntry,
  FileStat,
  GitDiff,
  GitBranchListing,
  GitCommitDetails,
  GitLogEntry,
  GitOperationResult,
  GitStashEntry,
  GitStatus,
  LspDiagnosticEvent,
  LspRequestOptions,
  LspServerStatus,
  LocalHistoryEntry,
  ReadFileResult,
  RecentFolder,
  RemoteProfile,
  RemoteProfileInput,
  RemoteStatus,
  ReplaceResponse,
  SearchOptions,
  SearchResponse,
  Settings,
  TaskDefinition,
  TaskEvent,
  TaskRunInfo,
  TerminalCreateOptions,
  TerminalInfo,
  TerminalProfile,
  TestControllerSnapshot,
  TestEvent,
  TreeChildrenResult,
  Unsubscribe,
  WebviewHostEvent,
  WebviewViewInfo,
  WorkspaceInfo,
  WriteResult,
} from './types'

export interface MessageDialogOptions {
  type?: 'none' | 'info' | 'error' | 'question' | 'warning'
  title: string
  message: string
  detail?: string
  buttons?: string[]
  defaultId?: number
  cancelId?: number
}

export interface SaveFileOptions {
  defaultPath?: string
  filters?: { name: string; extensions: string[] }[]
}

export interface VeyloraApi {
  platform: string
  app: {
    info(): Promise<AppInfo>
    getPath(name: 'home' | 'userData' | 'logs' | 'desktop' | 'documents'): Promise<string>
    openExternal(url: string): Promise<void>
    showItemInFolder(path: string): Promise<void>
    quit(): Promise<void>
    relaunch(): Promise<void>
    /** Folder passed on the command line (`veylora .`), returned once. */
    takeLaunchFolder(): Promise<string | null>
    onMenuCommand(cb: (action: string) => void): Unsubscribe
  }
  window: {
    minimize(): void
    toggleMaximize(): void
    close(): void
    isMaximized(): Promise<boolean>
    onMaximizeChange(cb: (maximized: boolean) => void): Unsubscribe
    onFocusChange(cb: (focused: boolean) => void): Unsubscribe
    setFullScreen(value: boolean): Promise<boolean>
    isFullScreen(): Promise<boolean>
    zoom(delta: number): Promise<number>
    resetZoom(): Promise<void>
  }
  dialog: {
    openFolder(): Promise<string | null>
    openFile(): Promise<string | null>
    saveFile(options?: SaveFileOptions): Promise<string | null>
    message(options: MessageDialogOptions): Promise<number>
  }
  workspace: {
    bootstrap(): Promise<Bootstrap>
    open(path?: string): Promise<WorkspaceInfo | null>
    restore(): Promise<WorkspaceInfo | null>
    createFile(filePath: string): Promise<WorkspaceInfo>
    addRoot(folderPath: string): Promise<WorkspaceInfo>
    removeRoot(folderPath: string): Promise<WorkspaceInfo>
    setActiveRoot(folderPath: string): Promise<WorkspaceInfo>
    close(): Promise<void>
    getRoot(): Promise<string | null>
    recent(): Promise<RecentFolder[]>
    removeRecent(path: string): Promise<void>
    listFiles(): Promise<string[]>
    onChanged(cb: (root: string | null) => void): Unsubscribe
  }
  remote: {
    profiles(): Promise<RemoteProfile[]>
    saveProfile(profile: RemoteProfileInput): Promise<RemoteProfile>
    deleteProfile(id: string): Promise<void>
    connect(profileId: string, path?: string): Promise<string>
    disconnect(): Promise<void>
    status(): Promise<RemoteStatus>
    reconnect(): Promise<RemoteStatus>
    onStatus(cb: (status: RemoteStatus) => void): Unsubscribe
  }
  fs: {
    readDir(path: string): Promise<FileEntry[]>
    readFile(path: string): Promise<ReadFileResult>
    readBinary(path: string): Promise<{ dataUrl: string; size: number }>
    writeFile(path: string, content: string, options?: { eol?: 'LF' | 'CRLF'; bom?: boolean }): Promise<WriteResult>
    createFile(path: string, content?: string): Promise<void>
    createDir(path: string): Promise<void>
    rename(from: string, to: string): Promise<void>
    delete(path: string): Promise<void>
    exists(path: string): Promise<boolean>
    stat(path: string): Promise<FileStat>
    copyPath(path: string): Promise<void>
    reveal(path: string): Promise<void>
    onChanged(cb: (paths: string[]) => void): Unsubscribe
  }
  history: {
    list(path: string): Promise<LocalHistoryEntry[]>
    read(path: string, id: string): Promise<string>
    restore(path: string, id: string): Promise<string>
    delete(path: string, id: string): Promise<void>
    clear(path: string): Promise<void>
  }
  search: {
    search(options: SearchOptions): Promise<SearchResponse>
    replaceAll(options: SearchOptions): Promise<ReplaceResponse>
  }
  git: {
    status(): Promise<GitStatus>
    diff(path: string, staged?: boolean): Promise<GitDiff>
    blame(path: string): Promise<{ line: number; hash: string; shortHash: string; author: string; date: string; summary: string }[]>
    stagedDiff(): Promise<string>
    stage(paths: string[]): Promise<void>
    unstage(paths: string[]): Promise<void>
    discard(paths: string[]): Promise<void>
    commit(message: string): Promise<{ ok: boolean; output: string }>
    branches(): Promise<{ current: string | null; all: string[] }>
    checkout(branch: string): Promise<void>
    checkoutRemote(branch: string): Promise<GitOperationResult>
    init(): Promise<void>
    log(limit?: number): Promise<GitLogEntry[]>
    branchListing(): Promise<GitBranchListing>
    createBranch(name: string, checkout?: boolean): Promise<GitOperationResult>
    deleteBranch(name: string, force?: boolean): Promise<GitOperationResult>
    renameBranch(from: string, to: string): Promise<GitOperationResult>
    merge(branch: string): Promise<GitOperationResult>
    fetch(): Promise<GitOperationResult>
    pull(): Promise<GitOperationResult>
    push(setUpstream?: boolean): Promise<GitOperationResult>
    stash(message?: string): Promise<GitOperationResult>
    stashList(): Promise<GitStashEntry[]>
    stashApply(index: number): Promise<GitOperationResult>
    stashPop(index: number): Promise<GitOperationResult>
    stashDrop(index: number): Promise<GitOperationResult>
    commitDetails(hash: string): Promise<GitCommitDetails | null>
    commitFileDiff(hash: string, path: string): Promise<GitDiff>
    onChanged(cb: () => void): Unsubscribe
  }
  terminal: {
    create(options: TerminalCreateOptions): Promise<TerminalInfo>
    profiles(): Promise<TerminalProfile[]>
    write(id: string, data: string): void
    resize(id: string, cols: number, rows: number): void
    kill(id: string): void
    onData(cb: (id: string, data: string) => void): Unsubscribe
    onExit(cb: (id: string, exitCode: number) => void): Unsubscribe
  }
  settings: {
    get(): Promise<Settings>
    update(patch: Partial<Settings>, target?: 'user' | 'workspace'): Promise<Settings>
    scope(): Promise<{ hasWorkspace: boolean; workspacePath: string | null; userPath: string }>
    reloadWorkspace(): Promise<Settings>
    onChanged(cb: (settings: Settings) => void): Unsubscribe
    openFile(target?: 'user' | 'workspace'): Promise<boolean>
  }
  ai: {
    start(request: AiRequest): void
    abort(id: string): void
    runCommand(command: string, cwd?: string): Promise<AiCommandResult>
    onChunk(cb: (id: string, text: string) => void): Unsubscribe
    onDone(cb: (id: string) => void): Unsubscribe
    onError(cb: (id: string, message: string) => void): Unsubscribe
  }
  lsp: {
    ensure(language: string, path?: string): Promise<boolean>
    request(options: LspRequestOptions): Promise<unknown>
    notify(options: LspRequestOptions): Promise<void>
    status(): Promise<LspServerStatus[]>
    languages(): Promise<string[]>
    restart(language: string): Promise<boolean>
    onDiagnostics(cb: (event: LspDiagnosticEvent) => void): Unsubscribe
    onStatus(cb: (statuses: LspServerStatus[]) => void): Unsubscribe
  }
  tasks: {
    list(force?: boolean): Promise<TaskDefinition[]>
    run(taskId: string): Promise<TaskRunInfo | null>
    runLabel(label: string): Promise<TaskRunInfo | null>
    terminate(runId: string): Promise<void>
    running(): Promise<TaskRunInfo[]>
    onEvent(cb: (event: TaskEvent) => void): Unsubscribe
  }
  debug: {
    start(
      config: DebugLaunchConfig,
      breakpoints: Record<string, DebugBreakpoint[]>,
      functionBreakpoints?: string[],
    ): Promise<DebugSessionInfo>
    stop(): Promise<void>
    restart(): Promise<void>
    continue(): Promise<void>
    pause(): Promise<void>
    step(kind: 'over' | 'into' | 'out'): Promise<void>
    setBreakpoints(path: string, breakpoints: DebugBreakpoint[]): Promise<DebugBreakpoint[]>
    setFunctionBreakpoints(names: string[]): Promise<void>
    setExceptionBreakpoints(filters: string[]): Promise<void>
    scopes(frameId: number): Promise<DebugScope[]>
    variables(variablesReference: number): Promise<DebugVariable[]>
    evaluate(expression: string, frameId?: number): Promise<DebugEvaluateResult>
    session(): Promise<DebugSessionInfo | null>
    onEvent(cb: (event: DebugEvent) => void): Unsubscribe
  },
  extensions: {
    list(): Promise<ExtensionInfo[]>
    contributions(): Promise<ExtensionContributionBundle>
    search(query: string): Promise<ExtensionInfo[]>
    install(id: string): Promise<ExtensionInfo>
    installVsix(): Promise<ExtensionInfo | null>
    uninstall(id: string): Promise<void>
    setEnabled(id: string, enabled: boolean): Promise<void>
    openFolder(): Promise<void>
    reload(): Promise<void>
    activateAll(): Promise<void>
    activateForLanguage(languageId: string): Promise<void>
    executeCommand(id: string, args?: unknown[]): Promise<unknown>
    provideLanguage(request: ExtensionLanguageRequest): Promise<unknown>
    activateView(viewId: string): Promise<void>
    treeChildren(viewId: string, navId?: string): Promise<TreeChildrenResult>
    resolveWebviewView(viewId: string): Promise<WebviewViewInfo | null>
    webviewMessage(id: string, message: unknown): void
    webviewDisposed(id: string): void
    notify(event: { type: 'save' | 'change' | 'active' | 'close'; path?: string; languageId?: string; text?: string }): void
    onEvent(cb: (event: ExtensionEvent) => void): Unsubscribe
    onRequest(cb: (request: ExtensionRequest) => void): Unsubscribe
    onWebview(cb: (event: WebviewHostEvent) => void): Unsubscribe
    respond(id: string, result?: unknown, error?: string): void
  }
  tests: {
    snapshot(): Promise<TestControllerSnapshot[]>
    activate(): Promise<void>
    run(controllerId: string, profileId?: string | null, itemIds?: string[]): Promise<string | null>
    resolve(controllerId: string, itemId?: string): Promise<void>
    refresh(controllerId?: string): Promise<void>
    cancel(runId: string): void
    onEvent(cb: (event: TestEvent) => void): Unsubscribe
  }
  performance: {
    snapshot(): Promise<PerfSnapshot>
    mark(name: string, rendererMs?: number): void
    interactive(rendererReadyMs: number): void
    reportMetrics(metrics: PerfMetrics): void
  }
}
