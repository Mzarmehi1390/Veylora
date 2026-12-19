import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  shell,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import type {
  AiRequest,
  DebugBreakpoint,
  DebugLaunchConfig,
  SearchOptions,
  Settings,
  TerminalCreateOptions,
} from '../shared/types'
import type { MessageDialogOptions, SaveFileOptions } from '../shared/api'
import { takeLaunchFolder } from './launch-folder'
import type { AiService } from './services/ai-service'
import type { DebugService } from './services/debug-service'
import type { ExtensionsService } from './services/extensions-service'
import type { FsService } from './services/fs-service'
import type { GitService } from './services/git-service'
import type { LocalHistoryService } from './services/local-history-service'
import type { LspService } from './services/lsp-service'
import type { SearchService } from './services/search-service'
import type { SettingsService } from './services/settings-service'
import type { TasksService } from './services/tasks-service'
import type { TerminalService } from './services/terminal-service'
import type { WorkspaceService } from './services/workspace-service'

export interface IpcContext {
  workspace: WorkspaceService
  fs: FsService
  search: SearchService
  git: GitService
  terminal: TerminalService
  settings: SettingsService
  ai: AiService
  lsp: LspService
  tasks: TasksService
  debug: DebugService
  extensions: ExtensionsService
  history: LocalHistoryService
  reloadWatcher: (root: string | null) => void
  getWindow: (sender: WebContents) => BrowserWindow | null
}

export function registerIpc(context: IpcContext): void {
  const { workspace, fs: fsService, search, git, terminal, settings, ai, lsp, tasks, debug, extensions, history } = context

  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    home: app.getPath('home'),
  }))
  ipcMain.handle('app:get-path', (_event, name: string) => {
    const allowed = ['home', 'userData', 'logs', 'desktop', 'documents'] as const
    const key = allowed.includes(name as (typeof allowed)[number]) ? (name as (typeof allowed)[number]) : 'home'
    return app.getPath(key)
  })
  ipcMain.handle('app:open-external', async (_event, url: string) => {
    if (/^https?:\/\//i.test(url) || /^mailto:/i.test(url)) await shell.openExternal(url)
  })
  ipcMain.handle('app:show-item', (_event, target: string) => {
    shell.showItemInFolder(target)
  })
  ipcMain.handle('app:take-launch-folder', () => takeLaunchFolder())
  ipcMain.handle('app:quit', () => app.quit())
  ipcMain.handle('app:relaunch', () => {
    app.relaunch()
    app.exit(0)
  })

  ipcMain.on('window:minimize', (event) => context.getWindow(event.sender)?.minimize())
  ipcMain.on('window:toggle-maximize', (event) => {
    const win = context.getWindow(event.sender)
    if (!win) return
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  ipcMain.on('window:close', (event) => context.getWindow(event.sender)?.close())
  ipcMain.handle('window:is-maximized', (event) => context.getWindow(event.sender)?.isMaximized() ?? false)
  ipcMain.handle('window:set-fullscreen', (event, value: boolean) => {
    const win = context.getWindow(event.sender)
    if (!win) return false
    win.setFullScreen(Boolean(value))
    return win.isFullScreen()
  })
  ipcMain.handle('window:is-fullscreen', (event) => context.getWindow(event.sender)?.isFullScreen() ?? false)
  ipcMain.handle('window:zoom', (event, delta: number) => {
    const contents = event.sender
    const current = contents.getZoomLevel()
    const next = Math.min(5, Math.max(-3, current + delta))
    contents.setZoomLevel(next)
    return next
  })
  ipcMain.handle('window:reset-zoom', (event) => {
    event.sender.setZoomLevel(0)
  })

  ipcMain.handle('dialog:open-folder', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'], title: 'Open Folder' })
    return result.canceled ? null : result.filePaths[0]
  })
  ipcMain.handle('dialog:open-file', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openFile'], title: 'Open File' })
    return result.canceled ? null : result.filePaths[0]
  })
  ipcMain.handle('dialog:save-file', async (event, options: SaveFileOptions = {}) => {
    const win = context.getWindow(event.sender)
    const dialogOptions: Electron.SaveDialogOptions = {
      defaultPath: options.defaultPath,
      filters: options.filters,
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    }
    const result = win
      ? await dialog.showSaveDialog(win, dialogOptions)
      : await dialog.showSaveDialog(dialogOptions)
    return result.canceled ? null : result.filePath
  })
  ipcMain.handle('dialog:message', async (event, options: MessageDialogOptions) => {
    const win = context.getWindow(event.sender)
    const dialogOptions = {
      type: options.type ?? ('info' as const),
      title: options.title,
      message: options.message,
      detail: options.detail,
      buttons: options.buttons ?? ['OK'],
      defaultId: options.defaultId ?? 0,
      cancelId: options.cancelId ?? 0,
      noLink: true,
    }
    const result = win ? await dialog.showMessageBox(win, dialogOptions) : await dialog.showMessageBox(dialogOptions)
    return result.response
  })

  ipcMain.handle('workspace:bootstrap', async () => ({
    recentFolders: workspace.getRecent(),
    lastFolder: workspace.getLastFolder(),
    settings: settings.get(),
    version: app.getVersion(),
    platform: process.platform,
    home: app.getPath('home'),
  }))
  ipcMain.handle('workspace:open', async (_event, folderPath?: string) => {
    const info = await workspace.open(folderPath)
    if (info) {
      git.setRoot(info.root)
      context.reloadWatcher(info.root)
      lsp.reset()
      await settings.setWorkspaceRoot(info.root)
    }
    return info
  })
  ipcMain.handle('workspace:close', async () => {
    await workspace.close()
    git.setRoot(null)
    context.reloadWatcher(null)
    lsp.reset()
    await settings.setWorkspaceRoot(null)
  })
  ipcMain.handle('workspace:get-root', () => workspace.getRoot())
  ipcMain.handle('workspace:recent', () => workspace.getRecent())
  ipcMain.handle('workspace:remove-recent', (_event, folderPath: string) => workspace.removeRecent(folderPath))
  ipcMain.handle('workspace:list-files', async () => {
    const root = workspace.getRoot()
    if (!root) return []
    return listFiles(root)
  })

  ipcMain.handle('fs:read-dir', (_event, target: string) => fsService.readDir(target))
  ipcMain.handle('fs:read-file', (_event, target: string) => fsService.readFile(target))
  ipcMain.handle('fs:read-binary', (_event, target: string) => fsService.readBinary(target))
  ipcMain.handle('fs:write-file', async (_event, target: string, content: string, options) => {
    await history.captureBeforeWrite(target)
    return fsService.writeFile(target, content, options)
  })
  ipcMain.handle('fs:create-file', (_event, target: string, content?: string) =>
    fsService.createFile(target, content ?? ''),
  )
  ipcMain.handle('fs:create-dir', (_event, target: string) => fsService.createDir(target))
  ipcMain.handle('fs:rename', (_event, from: string, to: string) => fsService.rename(from, to))
  ipcMain.handle('history:list', (_event, target: string) => history.list(target))
  ipcMain.handle('history:read', (_event, target: string, id: string) => history.read(target, id))
  ipcMain.handle('history:restore', (_event, target: string, id: string) => history.restore(target, id))
  ipcMain.handle('history:delete', (_event, target: string, id: string) => history.delete(target, id))
  ipcMain.handle('history:clear', (_event, target: string) => history.clear(target))
  ipcMain.handle('fs:delete', (_event, target: string) => fsService.delete(target))
  ipcMain.handle('fs:exists', (_event, target: string) => fsService.exists(target))
  ipcMain.handle('fs:stat', (_event, target: string) => fsService.stat(target))
  ipcMain.handle('fs:copy-path', (_event, target: string) => fsService.copyPath(target))
  ipcMain.handle('fs:reveal', (_event, target: string) => fsService.reveal(target))

  ipcMain.handle('search:run', (_event, options: SearchOptions) => {
    const root = workspace.getRoot()
    if (!root) return { files: [], totalMatches: 0, totalFiles: 0, truncated: false, tookMs: 0 }
    return search.search(root, options)
  })
  ipcMain.handle('search:replace-all', (_event, options: SearchOptions) => {
    const root = workspace.getRoot()
    if (!root) return { filesChanged: 0, replacements: 0 }
    return search.replaceAll(root, options)
  })

  ipcMain.handle('git:status', () => git.status())
  ipcMain.handle('git:diff', (_event, target: string, staged?: boolean) => git.diff(target, staged))
  ipcMain.handle('git:blame', (_event, target: string) => git.blame(target))
  ipcMain.handle('git:staged-diff', () => git.stagedDiff())
  ipcMain.handle('git:stage', (_event, paths: string[]) => git.stage(paths))
  ipcMain.handle('git:unstage', (_event, paths: string[]) => git.unstage(paths))
  ipcMain.handle('git:discard', (_event, paths: string[]) => git.discard(paths))
  ipcMain.handle('git:commit', (_event, message: string) => git.commit(message))
  ipcMain.handle('git:branches', () => git.branches())
  ipcMain.handle('git:checkout', (_event, branch: string) => git.checkout(branch))
  ipcMain.handle('git:checkout-remote', (_event, branch: string) => git.checkoutRemoteBranch(branch))
  ipcMain.handle('git:init', () => git.init())
  ipcMain.handle('git:log', (_event, limit?: number) => git.log(limit))
  ipcMain.handle('git:branch-listing', () => git.branchListing())
  ipcMain.handle('git:create-branch', (_event, name: string, checkout?: boolean) =>
    git.createBranch(name, checkout),
  )
  ipcMain.handle('git:delete-branch', (_event, name: string, force?: boolean) => git.deleteBranch(name, force))
  ipcMain.handle('git:rename-branch', (_event, from: string, to: string) => git.renameBranch(from, to))
  ipcMain.handle('git:merge', (_event, branch: string) => git.merge(branch))
  ipcMain.handle('git:fetch', () => git.fetch())
  ipcMain.handle('git:pull', () => git.pull())
  ipcMain.handle('git:push', (_event, setUpstream?: boolean) => git.push(setUpstream))
  ipcMain.handle('git:stash', (_event, message?: string) => git.stash(message))
  ipcMain.handle('git:stash-list', () => git.stashList())
  ipcMain.handle('git:stash-apply', (_event, index: number) => git.stashApply(index))
  ipcMain.handle('git:stash-pop', (_event, index: number) => git.stashPop(index))
  ipcMain.handle('git:stash-drop', (_event, index: number) => git.stashDrop(index))
  ipcMain.handle('git:commit-details', (_event, hash: string) => git.commitDetails(hash))
  ipcMain.handle('git:commit-file-diff', (_event, hash: string, target: string) =>
    git.commitFileDiff(hash, target),
  )

  ipcMain.handle('terminal:create', (event, options: TerminalCreateOptions) => terminal.create(options, event.sender))
  ipcMain.handle('terminal:profiles', () => terminal.getProfiles())
  ipcMain.on('terminal:write', (_event, id: string, data: string) => terminal.write(id, data))
  ipcMain.on('terminal:resize', (_event, id: string, cols: number, rows: number) => terminal.resize(id, cols, rows))
  ipcMain.on('terminal:kill', (_event, id: string) => terminal.kill(id))

  ipcMain.handle('settings:get', () => settings.get())
  ipcMain.handle('settings:update', (_event, patch: Partial<Settings>, target?: 'user' | 'workspace') =>
    settings.update(patch, target === 'workspace' ? 'workspace' : 'user'),
  )
  ipcMain.handle('settings:scope', () => settings.getScopeInfo())
  ipcMain.handle('settings:reload-workspace', () => settings.reloadWorkspace())
  ipcMain.handle('settings:open-file', async (_event, target?: 'user' | 'workspace') => {
    const scope = settings.getScopeInfo()
    const file = target === 'workspace' && scope.workspacePath ? scope.workspacePath : path.join(app.getPath('userData'), 'settings.json')
    if (target === 'workspace' && !scope.workspacePath) return false
    await fs.mkdir(path.dirname(file), { recursive: true }).catch(() => undefined)
    const error = await shell.openPath(file)
    return !error
  })

  ipcMain.on('ai:start', (event, request: AiRequest) => ai.start(request, settings.get(), event.sender))
  ipcMain.on('ai:abort', (_event, id: string) => ai.abort(id))

  ipcMain.handle('lsp:ensure', (_event, language: string, filePath?: string) => lsp.ensure(language, filePath))
  ipcMain.handle('lsp:request', (_event, options) => lsp.request(options))
  ipcMain.handle('lsp:notify', (_event, options) => lsp.notify(options))
  ipcMain.handle('lsp:status', () => lsp.status())
  ipcMain.handle('lsp:languages', () => lsp.languages())
  ipcMain.handle('lsp:restart', (_event, language: string) => lsp.restart(language))

  ipcMain.handle('tasks:list', (_event, force?: boolean) => tasks.list(Boolean(force)))
  ipcMain.handle('tasks:run', (_event, taskId: string) => tasks.run(taskId))
  ipcMain.handle('tasks:run-label', (_event, label: string) => tasks.runLabel(label))
  ipcMain.handle('tasks:terminate', (_event, runId: string) => tasks.terminate(runId))
  ipcMain.handle('tasks:running', () => tasks.runningTasks())

  ipcMain.handle(
    'debug:start',
    (
      _event,
      config: DebugLaunchConfig,
      breakpoints?: Record<string, DebugBreakpoint[]>,
      functionBreakpoints?: string[],
    ) => debug.start(config, breakpoints ?? {}, functionBreakpoints ?? []),
  )
  ipcMain.handle('debug:stop', () => debug.stop())
  ipcMain.handle('debug:restart', () => debug.restart())
  ipcMain.handle('debug:continue', () => debug.continue())
  ipcMain.handle('debug:pause', () => debug.pause())
  ipcMain.handle('debug:step', (_event, kind: 'over' | 'into' | 'out') => debug.step(kind))
  ipcMain.handle('debug:set-breakpoints', (_event, target: string, breakpoints: DebugBreakpoint[]) =>
    debug.setBreakpoints(target, breakpoints),
  )
  ipcMain.handle('debug:set-function-breakpoints', (_event, names: string[]) =>
    debug.setFunctionBreakpoints(names),
  )
  ipcMain.handle('debug:scopes', (_event, frameId: number) => debug.scopes(frameId))
  ipcMain.handle('debug:set-exception-breakpoints', (_event, filters: string[]) =>
    debug.setExceptionBreakpoints(filters),
  )
  ipcMain.handle('debug:variables', (_event, reference: number) => debug.variables(reference))
  ipcMain.handle('debug:evaluate', (_event, expression: string, frameId?: number) =>
    debug.evaluate(expression, frameId),
  )
  ipcMain.handle('debug:session', () => debug.getSession())

  ipcMain.handle('extensions:list', () => extensions.list())
  ipcMain.handle('extensions:contributions', () => extensions.contributions())
  ipcMain.handle('extensions:search', (_event, query: string) => extensions.search(query))
  ipcMain.handle('extensions:install', (_event, id: string) => extensions.install(id))
  ipcMain.handle('extensions:install-vsix', () => extensions.installFromDialog())
  ipcMain.handle('extensions:uninstall', (_event, id: string) => extensions.uninstall(id))
  ipcMain.handle('extensions:set-enabled', (_event, id: string, enabled: boolean) => extensions.setEnabled(id, enabled))
  ipcMain.handle('extensions:open-folder', () => extensions.openFolder())
  ipcMain.handle('extensions:reload', () => extensions.reload())
  ipcMain.handle('extensions:activate-all', () => extensions.activateAll())
  ipcMain.handle('extensions:activate-language', (_event, languageId: string) => extensions.activateForLanguage(languageId))
  ipcMain.handle('extensions:execute-command', (_event, id: string, args?: unknown[]) => extensions.executeCommand(id, args))
  ipcMain.handle('extensions:provide-language', (_event, request) => extensions.provideLanguage(request))
  ipcMain.handle('extensions:activate-view', (_event, viewId: string) => extensions.activateView(viewId))
  ipcMain.handle('extensions:tree-children', (_event, viewId: string, navId?: string) =>
    extensions.treeChildren(viewId, navId),
  )
  ipcMain.handle('extensions:resolve-webview-view', (_event, viewId: string) => extensions.resolveWebviewView(viewId))
  ipcMain.on('extensions:webview-message', (_event, id: string, message: unknown) =>
    extensions.webviewMessage(id, message),
  )
  ipcMain.on('extensions:webview-disposed', (_event, id: string) => extensions.webviewDisposed(id))
  ipcMain.on('extensions:notify', (_event, event) => extensions.notify(event))
  ipcMain.handle('tests:snapshot', () => extensions.testSnapshot())
  ipcMain.handle('tests:activate', () => extensions.activateForTests())
  ipcMain.handle('tests:run', (_event, controllerKey: string, profileId?: string | null, itemIds?: string[]) =>
    extensions.runTests(controllerKey, profileId, itemIds),
  )
  ipcMain.handle('tests:resolve', (_event, controllerKey: string, itemId?: string) =>
    extensions.resolveTestItem(controllerKey, itemId),
  )
  ipcMain.handle('tests:refresh', (_event, controllerKey?: string) => extensions.refreshTests(controllerKey))
  ipcMain.on('tests:cancel', (_event, runId: string) => extensions.cancelTestRun(runId))
  ipcMain.on('extensions:respond', (_event, id: string, result?: unknown, error?: string) =>
    extensions.respond(id, result, error),
  )
}

async function listFiles(root: string): Promise<string[]> {
  const fs = await import('node:fs/promises')
  const path = await import('node:path')
  const results: string[] = []
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (results.length > 40000 || depth > 18) return
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) await walk(full, depth + 1)
      else if (entry.isFile()) results.push(full)
    }
  }
  await walk(root, 0)
  return results
}
