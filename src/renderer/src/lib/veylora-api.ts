/**
 * The Tauri bridge.
 *
 * Installs `window.veylora` with the same typed `VeyloraApi` the rest of the
 * renderer already talks to. The shell features (window controls, dialogs,
 * settings, workspace and file access) are served by the Rust core; services
 * that have not been ported to Rust yet resolve to empty results or report
 * `… is not available yet in this build.` until their milestone lands.
 */
import { Channel, invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { MessageDialogOptions, VeyloraApi } from '@shared/api'
import type { PerfMetrics, PerfSnapshot } from '@shared/perf'
import type {
  AiCommandResult,
  AiRequest,
  DebugBreakpoint,
  DebugEvaluateResult,
  DebugEvent,
  DebugScope,
  DebugSessionInfo,
  DebugVariable,
  ExtensionContributionBundle,
  ExtensionEvent,
  ExtensionInfo,
  ExtensionLanguageRequest,
  ExtensionRequest,
  GitBranchListing,
  GitCommitDetails,
  GitDiff,
  GitLogEntry,
  GitOperationResult,
  GitStashEntry,
  GitStatus,
  LocalHistoryEntry,
  LspDiagnosticEvent,
  LspServerStatus,
  RemoteProfile,
  RemoteProfileInput,
  RemoteStatus,
  TaskDefinition,
  TaskEvent,
  TaskRunInfo,
  TerminalCreateOptions,
  TerminalInfo,
  TerminalProfile,
  TestControllerSnapshot,
  TestEvent,
  TreeChildrenResult,
  WebviewHostEvent,
  WebviewViewInfo,
} from '@shared/types'

function subscribe<T>(event: string, callback: (payload: T) => void): () => void {
  let disposed = false
  let unlisten: (() => void) | null = null
  void listen<T>(event, (message) => callback(message.payload))
    .then((off) => {
      if (disposed) off()
      else unlisten = off
    })
    .catch(() => undefined)
  return () => {
    disposed = true
    unlisten?.()
  }
}

function fire(command: string, args?: Record<string, unknown>): void {
  void invoke(command, args).catch(() => undefined)
}

function detectPlatform(): string {
  const agent = navigator.userAgent
  if (/Windows/i.test(agent)) return 'win32'
  if (/Macintosh|Mac OS X/i.test(agent)) return 'darwin'
  return 'linux'
}

/** Modal for `dialog.message`: returns the index of the pressed button. */
function showMessageDialog(options: MessageDialogOptions): Promise<number> {
  const buttons = options.buttons && options.buttons.length > 0 ? options.buttons : ['OK']
  const defaultId = Math.min(Math.max(options.defaultId ?? 0, 0), buttons.length - 1)
  const cancelId = Math.min(Math.max(options.cancelId ?? defaultId, 0), buttons.length - 1)
  return new Promise((resolve) => {
    const backdrop = document.createElement('div')
    backdrop.className = 'modal-backdrop'
    const dialog = document.createElement('div')
    dialog.className = 'modal fade-in'
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    const header = document.createElement('div')
    header.className = 'modal-header'
    header.textContent = options.title
    const body = document.createElement('div')
    body.className = 'modal-body'
    const message = document.createElement('p')
    message.textContent = options.message
    body.appendChild(message)
    if (options.detail) {
      const detail = document.createElement('p')
      detail.className = 'faint'
      detail.style.fontSize = '12px'
      detail.textContent = options.detail
      body.appendChild(detail)
    }
    const footer = document.createElement('div')
    footer.className = 'modal-footer'
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close(cancelId)
      } else if (event.key === 'Enter') {
        event.preventDefault()
        event.stopPropagation()
        close(defaultId)
      }
    }
    const close = (index: number): void => {
      document.removeEventListener('keydown', onKey, true)
      backdrop.remove()
      resolve(index)
    }
    buttons.forEach((label, index) => {
      const button = document.createElement('button')
      button.className = `btn ${index === defaultId ? 'primary' : 'ghost'}`
      button.textContent = label
      button.addEventListener('click', () => close(index))
      footer.appendChild(button)
    })
    backdrop.addEventListener('mousedown', (event) => {
      if (event.target === backdrop) close(cancelId)
    })
    document.addEventListener('keydown', onKey, true)
    dialog.append(header, body, footer)
    backdrop.appendChild(dialog)
    document.body.appendChild(backdrop)
    const target = footer.children[defaultId] as HTMLElement | undefined
    target?.focus()
  })
}

type TerminalChannelEvent =
  | { kind: 'data'; data: string; bytes: number }
  | { kind: 'exit'; code: number }

const terminalDataListeners = new Set<(id: string, data: string) => void>()
const terminalExitListeners = new Set<(id: string, exitCode: number) => void>()
const terminalChannels = new Map<string, Channel<TerminalChannelEvent>>()

/**
 * Starts a terminal session backed by a pty in the Rust core. Output streams
 * over a dedicated channel; every chunk is acknowledged once it has been
 * handed to the renderer so the backend can pace heavy output.
 */
function createTerminalSession(options: TerminalCreateOptions): Promise<TerminalInfo> {
  const channel = new Channel<TerminalChannelEvent>()
  let sessionId: string | null = null
  let queued: TerminalChannelEvent[] = []
  const deliver = (event: TerminalChannelEvent): void => {
    if (sessionId === null) {
      queued.push(event)
      return
    }
    const id = sessionId
    if (event.kind === 'data') {
      for (const listener of terminalDataListeners) listener(id, event.data)
      fire('terminal_ack', { id, bytes: event.bytes })
      return
    }
    terminalChannels.delete(id)
    for (const listener of terminalExitListeners) listener(id, event.code)
  }
  channel.onmessage = deliver
  return invoke<TerminalInfo>('terminal_create', { options, onEvent: channel }).then((info) => {
    sessionId = info.id
    terminalChannels.set(info.id, channel)
    if (queued.length > 0) {
      const pending = queued
      queued = []
      for (const event of pending) deliver(event)
    }
    return info
  })
}

const api: VeyloraApi = {
  platform: detectPlatform(),

  app: {
    info: () => invoke('app_info'),
    getPath: (name) => invoke<string>('app_get_path', { name }),
    openExternal: (url) => invoke<void>('app_open_external', { url }),
    showItemInFolder: (path) => invoke<void>('app_show_item_in_folder', { path }),
    quit: () => invoke<void>('app_quit'),
    relaunch: () => invoke<void>('app_relaunch'),
    takeLaunchFolder: () => invoke<string | null>('app_take_launch_folder'),
    onMenuCommand: (cb) => subscribe<string>('menu:command', cb),
  },

  window: {
    minimize: () => fire('window_minimize'),
    toggleMaximize: () => fire('window_toggle_maximize'),
    close: () => fire('window_close'),
    isMaximized: () => invoke<boolean>('window_is_maximized'),
    onMaximizeChange: (cb) => subscribe<boolean>('window:maximize-changed', cb),
    onFocusChange: (cb) => subscribe<boolean>('window:focus-changed', cb),
    setFullScreen: (value) => invoke<boolean>('window_set_fullscreen', { value }),
    isFullScreen: () => invoke<boolean>('window_is_fullscreen'),
    zoom: (delta) => invoke<number>('window_zoom', { delta }),
    resetZoom: () => invoke<void>('window_reset_zoom'),
  },

  dialog: {
    openFolder: () => invoke<string | null>('dialog_open_folder'),
    openFile: () => invoke<string | null>('dialog_open_file'),
    saveFile: (options) => invoke<string | null>('dialog_save_file', { options: options ?? null }),
    message: (options) => showMessageDialog(options),
  },

  workspace: {
    bootstrap: () => invoke('workspace_bootstrap'),
    open: (path) => invoke('workspace_open', { folderPath: path ?? null }),
    restore: () => invoke('workspace_restore'),
    createFile: (filePath) => invoke('workspace_create_file', { filePath }),
    addRoot: (folderPath) => invoke('workspace_add_root', { folderPath }),
    removeRoot: (folderPath) => invoke('workspace_remove_root', { folderPath }),
    setActiveRoot: (folderPath) => invoke('workspace_set_active_root', { folderPath }),
    close: () => invoke<void>('workspace_close'),
    getRoot: () => invoke<string | null>('workspace_get_root'),
    recent: () => invoke('workspace_recent'),
    removeRecent: (path) => invoke<void>('workspace_remove_recent', { folderPath: path }),
    listFiles: () => invoke<string[]>('workspace_list_files'),
    onChanged: (cb) => subscribe<string | null>('workspace:changed', cb),
  },

  remote: {
    profiles: () => invoke<RemoteProfile[]>('remote_profiles'),
    saveProfile: (profile: RemoteProfileInput) =>
      invoke<RemoteProfile>('remote_save_profile', { profile }),
    deleteProfile: (id) => invoke<void>('remote_delete_profile', { id }),
    connect: (profileId, path) =>
      invoke<string>('remote_connect', { profileId, path: path ?? null }),
    disconnect: () => invoke<void>('remote_disconnect'),
    status: () => invoke<RemoteStatus>('remote_status'),
    reconnect: () => invoke<RemoteStatus>('remote_reconnect'),
    onStatus: (cb) => subscribe<RemoteStatus>('remote:status', cb),
  },

  fs: {
    readDir: (path) => invoke('fs_read_dir', { path }),
    readFile: (path) => invoke('fs_read_file', { path }),
    readBinary: (path) => invoke('fs_read_binary', { path }),
    writeFile: (path, content, options) =>
      invoke('fs_write_file', { path, content, options: options ?? null }),
    createFile: (path, content) => invoke<void>('fs_create_file', { path, content: content ?? null }),
    createDir: (path) => invoke<void>('fs_create_dir', { path }),
    rename: (from, to) => invoke<void>('fs_rename', { from, to }),
    delete: (path) => invoke<void>('fs_delete', { path }),
    exists: (path) => invoke<boolean>('fs_exists', { path }),
    stat: (path) => invoke('fs_stat', { path }),
    copyPath: (path) => invoke<void>('fs_copy_path', { path }),
    reveal: (path) => invoke<void>('fs_reveal', { path }),
    onChanged: (cb) => subscribe<string[]>('fs:changed', cb),
  },

  history: {
    list: (path) => invoke<LocalHistoryEntry[]>('history_list', { path }),
    read: (path, id) => invoke<string>('history_read', { path, id }),
    restore: (path, id) => invoke<string>('history_restore', { path, id }),
    delete: (path, id) => invoke<void>('history_delete', { path, id }),
    clear: (path) => invoke<void>('history_clear', { path }),
  },

  search: {
    search: (options) => invoke('search_run', { options }),
    replaceAll: (options) => invoke('search_replace_all', { options }),
  },

  git: {
    status: () => invoke<GitStatus>('git_status'),
    diff: (path, staged) => invoke<GitDiff>('git_diff', { path, staged: staged ?? false }),
    blame: (path) =>
      invoke<
        { line: number; hash: string; shortHash: string; author: string; date: string; summary: string }[]
      >('git_blame', { path }),
    stagedDiff: () => invoke<string>('git_staged_diff'),
    stage: (paths) => invoke<void>('git_stage', { paths }),
    unstage: (paths) => invoke<void>('git_unstage', { paths }),
    discard: (paths) => invoke<void>('git_discard', { paths }),
    commit: (message) => invoke<GitOperationResult>('git_commit', { message }),
    branches: () => invoke<{ current: string | null; all: string[] }>('git_branches'),
    checkout: (branch) => invoke<void>('git_checkout', { branch }),
    checkoutRemote: (branch) =>
      invoke<GitOperationResult>('git_checkout_remote', { branch }),
    init: () => invoke<void>('git_init'),
    log: (limit) => invoke<GitLogEntry[]>('git_log', { limit: limit ?? null }),
    branchListing: () => invoke<GitBranchListing>('git_branch_listing'),
    createBranch: (name, checkout) =>
      invoke<GitOperationResult>('git_create_branch', { name, checkout: checkout ?? true }),
    deleteBranch: (name, force) =>
      invoke<GitOperationResult>('git_delete_branch', { name, force: force ?? false }),
    renameBranch: (from, to) => invoke<GitOperationResult>('git_rename_branch', { from, to }),
    merge: (branch) => invoke<GitOperationResult>('git_merge', { branch }),
    fetch: () => invoke<GitOperationResult>('git_fetch'),
    pull: () => invoke<GitOperationResult>('git_pull'),
    push: (setUpstream) =>
      invoke<GitOperationResult>('git_push', { setUpstream: setUpstream ?? false }),
    stash: (message) =>
      invoke<GitOperationResult>('git_stash', { message: message ?? null }),
    stashList: () => invoke<GitStashEntry[]>('git_stash_list'),
    stashApply: (index) => invoke<GitOperationResult>('git_stash_apply', { index }),
    stashPop: (index) => invoke<GitOperationResult>('git_stash_pop', { index }),
    stashDrop: (index) => invoke<GitOperationResult>('git_stash_drop', { index }),
    commitDetails: (hash) =>
      invoke<GitCommitDetails | null>('git_commit_details', { hash }),
    commitFileDiff: (hash, path) => invoke<GitDiff>('git_commit_file_diff', { hash, path }),
    onChanged: (cb) => subscribe('git:changed', cb),
  },

  terminal: {
    create: (options) => createTerminalSession(options),
    profiles: () => invoke<TerminalProfile[]>('terminal_profiles'),
    write: (id, data) => fire('terminal_write', { id, data }),
    resize: (id, cols, rows) => fire('terminal_resize', { id, cols, rows }),
    kill: (id) => fire('terminal_kill', { id }),
    onData: (cb) => {
      terminalDataListeners.add(cb)
      return () => terminalDataListeners.delete(cb)
    },
    onExit: (cb) => {
      terminalExitListeners.add(cb)
      return () => terminalExitListeners.delete(cb)
    },
  },

  settings: {
    get: () => invoke('settings_get'),
    update: (patch, target) => invoke('settings_update', { patch, target: target ?? null }),
    scope: () => invoke('settings_scope'),
    reloadWorkspace: () => invoke('settings_reload_workspace'),
    onChanged: (cb) => subscribe('settings:changed', cb),
    openFile: (target) => invoke<boolean>('settings_open_file', { target: target ?? null }),
  },

  ai: {
    start: (request: AiRequest) => fire('ai_start', { request }),
    abort: (id) => fire('ai_abort', { id }),
    runCommand: (command, cwd) =>
      invoke<AiCommandResult>('ai_run_command', { command, cwd: cwd ?? null }),
    onChunk: (cb) =>
      subscribe<{ id: string; text: string }>('ai:chunk', (payload) => cb(payload.id, payload.text)),
    onDone: (cb) => subscribe<{ id: string }>('ai:done', (payload) => cb(payload.id)),
    onError: (cb) =>
      subscribe<{ id: string; message: string }>('ai:error', (payload) => cb(payload.id, payload.message)),
  },

  lsp: {
    ensure: (language, path) =>
      invoke<boolean>('lsp_ensure', { language, path: path ?? null }),
    request: (options) => invoke<unknown>('lsp_request', { options }),
    notify: (options) => invoke<void>('lsp_notify', { options }),
    status: () => invoke<LspServerStatus[]>('lsp_status'),
    languages: () => invoke<string[]>('lsp_languages'),
    restart: (language) => invoke<boolean>('lsp_restart', { language }),
    onDiagnostics: (cb) => subscribe<LspDiagnosticEvent>('lsp:diagnostics', cb),
    onStatus: (cb) => subscribe<LspServerStatus[]>('lsp:status', cb),
  },

  tasks: {
    list: (force) => invoke<TaskDefinition[]>('tasks_list', { force: force ?? false }),
    run: (taskId) => invoke<TaskRunInfo | null>('tasks_run', { taskId }),
    runLabel: (label) => invoke<TaskRunInfo | null>('tasks_run_label', { label }),
    terminate: (runId) => invoke<void>('tasks_terminate', { runId }),
    running: () => invoke<TaskRunInfo[]>('tasks_running'),
    onEvent: (cb) => subscribe<TaskEvent>('tasks:event', cb),
  },

  debug: {
    start: (config, breakpoints, functionBreakpoints) =>
      invoke<DebugSessionInfo>('debug_start', {
        config,
        breakpoints,
        functionBreakpoints: functionBreakpoints ?? [],
      }),
    stop: () => invoke<void>('debug_stop'),
    restart: () => invoke<void>('debug_restart'),
    continue: () => invoke<void>('debug_continue'),
    pause: () => invoke<void>('debug_pause'),
    step: (kind) => invoke<void>('debug_step', { kind }),
    setBreakpoints: (path, breakpoints) =>
      invoke<DebugBreakpoint[]>('debug_set_breakpoints', { path, breakpoints }),
    setFunctionBreakpoints: (names) =>
      invoke<void>('debug_set_function_breakpoints', { names }),
    setExceptionBreakpoints: (filters) =>
      invoke<void>('debug_set_exception_breakpoints', { filters }),
    scopes: (frameId) => invoke<DebugScope[]>('debug_scopes', { frameId }),
    variables: (variablesReference) =>
      invoke<DebugVariable[]>('debug_variables', { variablesReference }),
    evaluate: (expression, frameId) =>
      invoke<DebugEvaluateResult>('debug_evaluate', {
        expression,
        frameId: frameId ?? null,
      }),
    session: () => invoke<DebugSessionInfo | null>('debug_session'),
    onEvent: (cb) => subscribe<DebugEvent>('debug:event', cb),
  },

  extensions: {
    list: () => invoke<ExtensionInfo[]>('extensions_list'),
    contributions: () => invoke<ExtensionContributionBundle>('extensions_contributions'),
    search: (query) => invoke<ExtensionInfo[]>('extensions_search', { query }),
    install: (id) => invoke<ExtensionInfo>('extensions_install', { id }),
    installVsix: () => invoke<ExtensionInfo | null>('extensions_install_vsix'),
    uninstall: (id) => invoke<void>('extensions_uninstall', { id }),
    setEnabled: (id, enabled) => invoke<void>('extensions_set_enabled', { id, enabled }),
    openFolder: () => invoke<void>('extensions_open_folder'),
    reload: () => invoke<void>('extensions_reload'),
    activateAll: () => invoke<void>('extensions_activate_all'),
    activateForLanguage: (languageId) =>
      invoke<void>('extensions_activate_language', { languageId }),
    executeCommand: (id, args) =>
      invoke<unknown>('extensions_execute_command', { id, args: args ?? null }),
    provideLanguage: (request: ExtensionLanguageRequest) =>
      invoke<unknown>('extensions_provide_language', { request }),
    activateView: (viewId) => invoke<void>('extensions_activate_view', { viewId }),
    treeChildren: (viewId, navId) =>
      invoke<TreeChildrenResult>('extensions_tree_children', { viewId, navId: navId ?? null }),
    resolveWebviewView: (viewId) =>
      invoke<WebviewViewInfo | null>('extensions_resolve_webview_view', { viewId }),
    webviewMessage: (id, message) => fire('extensions_webview_message', { id, message }),
    webviewDisposed: (id) => fire('extensions_webview_disposed', { id }),
    notify: (event) => fire('extensions_notify', { event }),
    onEvent: (cb) => subscribe<ExtensionEvent>('extensions:event', cb),
    onRequest: (cb) => subscribe<ExtensionRequest>('extensions:request', cb),
    onWebview: (cb) => subscribe<WebviewHostEvent>('extensions:webview', cb),
    respond: (id, result, error) =>
      fire('extensions_respond', { id, result: result ?? null, error: error ?? null }),
  },

  tests: {
    snapshot: () => invoke<TestControllerSnapshot[]>('tests_snapshot'),
    activate: () => invoke<void>('tests_activate'),
    run: (controllerId, profileId, itemIds) =>
      invoke<string | null>('tests_run', {
        controllerKey: controllerId,
        profileId: profileId ?? null,
        itemIds: itemIds ?? null,
      }),
    resolve: (controllerId, itemId) =>
      invoke<void>('tests_resolve', { controllerKey: controllerId, itemId: itemId ?? null }),
    refresh: (controllerId) =>
      invoke<void>('tests_refresh', { controllerKey: controllerId ?? null }),
    cancel: (runId) => fire('tests_cancel', { runId }),
    onEvent: (cb) => subscribe<TestEvent>('tests:event', cb),
  },

  performance: {
    snapshot: () => invoke<PerfSnapshot>('perf_snapshot'),
    mark: (name, rendererMs) =>
      fire('perf_mark', { name, rendererMs: rendererMs ?? null }),
    interactive: (rendererReadyMs) =>
      fire('perf_interactive', { rendererReadyMs }),
    reportMetrics: (metrics: PerfMetrics) => fire('perf_report_metrics', { metrics }),
  },
}

window.veylora = api
