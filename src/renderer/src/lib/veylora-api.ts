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
import type {
  DebugBreakpoint,
  DebugEvaluateResult,
  DebugEvent,
  DebugScope,
  DebugSessionInfo,
  DebugVariable,
  ExtensionContributionBundle,
  GitBranchListing,
  GitCommitDetails,
  GitDiff,
  GitLogEntry,
  GitOperationResult,
  GitStashEntry,
  GitStatus,
  LspDiagnosticEvent,
  LspServerStatus,
  TerminalCreateOptions,
  TerminalInfo,
  TerminalProfile,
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

function notAvailable(feature: string): Promise<never> {
  return Promise.reject(new Error(`${feature} is not available yet in this build.`))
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

const EMPTY_CONTRIBUTIONS: ExtensionContributionBundle = {
  commands: [],
  languages: [],
  themes: [],
  snippets: [],
  grammars: [],
  keybindings: [],
  configuration: {},
  views: [],
  viewContainers: [],
  menus: [],
}

const aiChunkListeners = new Set<(id: string, text: string) => void>()
const aiDoneListeners = new Set<(id: string) => void>()
const aiErrorListeners = new Set<(id: string, message: string) => void>()

const noop = (): void => undefined
const unsubscribeNone = (): (() => void) => noop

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
    close: () => invoke<void>('workspace_close'),
    getRoot: () => invoke<string | null>('workspace_get_root'),
    recent: () => invoke('workspace_recent'),
    removeRecent: (path) => invoke<void>('workspace_remove_recent', { folderPath: path }),
    listFiles: () => invoke<string[]>('workspace_list_files'),
    onChanged: (cb) => subscribe<string | null>('workspace:changed', cb),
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
    list: () => Promise.resolve([]),
    read: () => notAvailable('Local history'),
    restore: () => notAvailable('Local history'),
    delete: () => Promise.resolve(),
    clear: () => Promise.resolve(),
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
    start: (request) => {
      setTimeout(() => {
        for (const listener of aiErrorListeners) {
          listener(request.id, 'AI requests are not available yet in this build.')
        }
      }, 0)
    },
    abort: noop,
    onChunk: (cb) => {
      aiChunkListeners.add(cb)
      return () => aiChunkListeners.delete(cb)
    },
    onDone: (cb) => {
      aiDoneListeners.add(cb)
      return () => aiDoneListeners.delete(cb)
    },
    onError: (cb) => {
      aiErrorListeners.add(cb)
      return () => aiErrorListeners.delete(cb)
    },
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
    list: () => Promise.resolve([]),
    run: () => Promise.resolve(null),
    runLabel: () => Promise.resolve(null),
    terminate: () => Promise.resolve(),
    running: () => Promise.resolve([]),
    onEvent: () => unsubscribeNone(),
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
    list: () => Promise.resolve([]),
    contributions: () => Promise.resolve(EMPTY_CONTRIBUTIONS),
    search: () => Promise.resolve([]),
    install: () => notAvailable('Extensions'),
    installVsix: () => notAvailable('Extensions'),
    uninstall: () => notAvailable('Extensions'),
    setEnabled: () => notAvailable('Extensions'),
    openFolder: () => Promise.resolve(),
    reload: () => Promise.resolve(),
    activateAll: () => Promise.resolve(),
    activateForLanguage: () => Promise.resolve(),
    executeCommand: () => Promise.resolve(undefined),
    provideLanguage: () => Promise.resolve(null),
    activateView: () => Promise.resolve(),
    treeChildren: () => Promise.resolve({ items: [] }),
    resolveWebviewView: () => Promise.resolve(null),
    webviewMessage: noop,
    webviewDisposed: noop,
    notify: noop,
    onEvent: () => unsubscribeNone(),
    onRequest: () => unsubscribeNone(),
    onWebview: () => unsubscribeNone(),
    respond: noop,
  },

  tests: {
    snapshot: () => Promise.resolve([]),
    activate: () => Promise.resolve(),
    run: () => Promise.resolve(null),
    resolve: () => Promise.resolve(),
    refresh: () => Promise.resolve(),
    cancel: noop,
    onEvent: () => unsubscribeNone(),
  },
}

window.veylora = api
