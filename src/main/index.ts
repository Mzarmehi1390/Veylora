import { app, BrowserWindow, net, protocol, session, shell } from 'electron'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { AiService } from './services/ai-service'
import { DebugService } from './services/debug-service'
import { ExtensionsService } from './services/extensions-service'
import { FsService } from './services/fs-service'
import { GitService } from './services/git-service'
import { LocalHistoryService } from './services/local-history-service'
import { LspService } from './services/lsp-service'
import { SearchService } from './services/search-service'
import { SettingsService } from './services/settings-service'
import { TasksService } from './services/tasks-service'
import { TerminalService } from './services/terminal-service'
import { WorkspaceService } from './services/workspace-service'
import { WatcherService } from './services/watcher-service'
import { registerIpc, type IpcContext } from './ipc'
import { setLaunchFolder } from './launch-folder'
import { closeMainLogging, initMainLogging } from './logging'
import { loadWindowState, trackWindowState } from './window-state'

initMainLogging()

/** Milliseconds from process start, used for startup timing lines in the log. */
const bootStartedAt = performance.now()

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'veylora',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
  {
    scheme: 'veylora-webview',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
])

const isDev = Boolean(process.env.ELECTRON_RENDERER_URL)
const rendererRoot = path.join(__dirname, '../renderer')

let mainWindow: BrowserWindow | null = null
let watcher: WatcherService | null = null
let gitDebounce: NodeJS.Timeout | null = null

const workspace = new WorkspaceService()
const fsService = new FsService()
const searchService = new SearchService()
const gitService = new GitService()
const terminalService = new TerminalService()
const settingsService = new SettingsService()
const aiService = new AiService()
const lspService = new LspService({
  getWindow: () => mainWindow,
  getWorkspaceRoot: () => workspace.getRoot(),
  getSettings: () => settingsService.get(),
  onLog: (message, level) => {
    if (level === 'error') console.error(`[lsp] ${message}`)
    else console.log(`[lsp] ${message}`)
  },
})
const tasksService = new TasksService({
  getWindow: () => mainWindow,
  getWorkspaceRoot: () => workspace.getRoot(),
  getSettings: () => settingsService.get(),
  onLog: (message, level) => {
    if (level === 'error') console.error(`[tasks] ${message}`)
    else console.log(`[tasks] ${message}`)
  },
})
const debugService = new DebugService({
  getWindow: () => mainWindow,
  getWorkspaceRoot: () => workspace.getRoot(),
  onLog: (message) => console.log(`[debug] ${message}`),
})
const extensionsService = new ExtensionsService({
  getWindow: () => mainWindow,
  getWorkspaceRoot: () => workspace.getRoot(),
  getSettings: () => settingsService.get(),
  onLog: (message, level) => {
    if (level === 'error') console.error(`[extensions] ${message}`)
    else console.log(`[extensions] ${message}`)
  },
})
const historyService = new LocalHistoryService({
  getWorkspaceRoot: () => workspace.getRoot(),
  onLog: (message, level) => {
    if (level === 'error') console.error(`[history] ${message}`)
  },
})

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
    const folder = resolveWorkspaceArgument(argv)
    if (!folder) return
    if (mainWindow) mainWindow.webContents.send('menu:command', `open-folder:${folder}`)
    else void openWorkspaceWindow(folder)
  })

  app.whenReady().then(bootstrap).catch((error) => {
    console.error('Failed to start Veylora', error)
    app.quit()
  })
}

/**
 * Finds the workspace folder an invocation asks for (`veylora .`, `veylora C:\src`,
 * or a shortcut with a folder argument). Electron passes its own switches and
 * the executable path first, so those are skipped.
 */
function resolveWorkspaceArgument(argv: readonly string[]): string | null {
  // In development Electron passes the app directory as an argument, which is
  // not what the user asked to open.
  if (isDev) return null
  for (const argument of argv.slice(1)) {
    if (!argument || argument.startsWith('-')) continue
    if (/\.exe$/i.test(argument)) continue
    if (argument.includes('electron') && argument.endsWith('.js')) continue
    try {
      if (!fsSync.statSync(argument).isDirectory()) continue
    } catch {
      continue
    }
    return path.resolve(argument)
  }
  return null
}

async function bootstrap(): Promise<void> {
  app.setAppUserModelId('com.veylora.app')
  await settingsService.init()
  await workspace.init()

  if (!isDev) {
    protocol.handle('veylora', (request) => {
      const url = new URL(request.url)
      const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '')
      const target = path.normalize(path.join(rendererRoot, relative || 'index.html'))
      if (!target.startsWith(path.normalize(rendererRoot))) {
        return new Response('Forbidden', { status: 403 })
      }
      return net.fetch(pathToFileURL(target).toString())
    })
  }

  // Extension webviews load local media/fonts/scripts through this scheme.
  protocol.handle('veylora-webview', async (request) => {
    try {
      const url = new URL(request.url)
      const segments = url.pathname
        .split('/')
        .filter(Boolean)
        .map((part) => decodeURIComponent(part))
      const extensionId = segments[0]
      const relative = segments.slice(1).join('/')
      if (!extensionId || !relative) return new Response('Not found', { status: 404 })
      const target = extensionsService.resolveWebviewResource(extensionId, relative)
      if (!target) return new Response('Not found', { status: 404 })
      const data = await fs.readFile(target)
      return new Response(new Uint8Array(data), {
        headers: {
          'Content-Type': mimeFor(target),
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-cache',
        },
      })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })

  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'clipboard-sanitized-write' || permission === 'clipboard-read')
  })

  registerIpc({
    workspace,
    fs: fsService,
    search: searchService,
    git: gitService,
    terminal: terminalService,
    settings: settingsService,
    ai: aiService,
    lsp: lspService,
    tasks: tasksService,
    debug: debugService,
    extensions: extensionsService,
    history: historyService,
    reloadWatcher,
    getWindow: (sender) => BrowserWindow.fromWebContents(sender),
  } satisfies IpcContext)

  await createWindow()

  // `veylora .` (or a shortcut carrying a folder) opens that folder. The renderer
  // pulls it on startup, so no message can be missed before React mounts.
  setLaunchFolder(resolveWorkspaceArgument(process.argv))

  // The extension host scans disk and boots extensions; the editor is fully
  // usable without it, so keep it off the critical path to first paint. Every
  // `ExtensionsService` method awaits `init()` on its own.
  void extensionsService.init().catch((error) => {
    console.error('[extensions] failed to start extension host', error)
  })
}

async function createWindow(): Promise<BrowserWindow> {
  const state = await loadWindowState()
  const win = new BrowserWindow({
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: 760,
    minHeight: 480,
    show: false,
    frame: false,
    backgroundColor: '#0b0d12',
    title: 'Veylora',
    roundedCorners: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      webviewTag: false,
      backgroundThrottling: false,
      // Compiling the renderer bundle costs time on every launch; V8's code
      // cache removes most of it after the first run.
      v8CacheOptions: 'code',
    },
  })

  mainWindow = win
  win.setMenuBarVisibility(false)
  trackWindowState(win)

  if (state.maximized) win.maximize()

  win.once('ready-to-show', () => {
    win.show()
    if (!state.maximized) win.focus()
    console.log(`[timing] window shown in ${Math.round(performance.now() - bootStartedAt)} ms`)
  })

  win.webContents.once('did-finish-load', () => {
    console.log(`[timing] renderer loaded in ${Math.round(performance.now() - bootStartedAt)} ms`)
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (event, url) => {
    const allowed = isDev && process.env.ELECTRON_RENDERER_URL && url.startsWith(process.env.ELECTRON_RENDERER_URL)
    if (!allowed) event.preventDefault()
  })

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') {
      win.webContents.toggleDevTools()
      event.preventDefault()
    }
  })

  // A renderer crash (a broken extension, an out-of-memory webview) should not
  // leave a dead window behind: reload once, and only report if it crashes
  // again.
  let recovered = false
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error(`renderer gone: ${details.reason} (exit code ${details.exitCode})`)
    if (details.reason === 'clean-exit' || recovered || win.isDestroyed()) return
    recovered = true
    setTimeout(() => {
      if (!win.isDestroyed()) win.reload()
    }, 500)
  })
  win.webContents.on('did-finish-load', () => {
    // Only clear the guard once the page has stayed up for a while, so a
    // crash-on-load cannot turn into a reload loop.
    setTimeout(() => {
      recovered = false
    }, 10_000).unref?.()
  })

  if (isDev) {
    await win.loadURL(process.env.ELECTRON_RENDERER_URL as string)
  } else {
    await win.loadURL('veylora://app/index.html')
  }

  win.on('closed', () => {
    mainWindow = null
    debugService.dispose()
    terminalService.killAll()
    watcher?.close()
    watcher = null
  })

  return win
}

function reloadWatcher(root: string | null): void {
  watcher?.close()
  watcher = null
  if (!root) return
  watcher = new WatcherService()
  watcher.watch(root, (paths) => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send('fs:changed', paths)
    if (paths.some((target) => /[\\/]\.vscode[\\/]settings\.json$/i.test(target))) {
      void settingsService.reloadWorkspace()
    }
    if (gitDebounce) clearTimeout(gitDebounce)
    gitDebounce = setTimeout(() => {
      mainWindow?.webContents.send('git:changed')
    }, 500)
  })
}

async function openWorkspaceWindow(folder: string): Promise<void> {
  const win = await createWindow()
  win.webContents.once('did-finish-load', () => {
    win.webContents.send('menu:command', `open-folder:${folder}`)
  })
}

app.on('before-quit', () => {
  debugService.dispose()
  void extensionsService.dispose()
  lspService.dispose()
  tasksService.terminateAll()
})

app.on('will-quit', () => {
  closeMainLogging()
})

// Utility/GPU/renderer subprocesses die from time to time; log it so a user
// report contains the reason instead of silence.
app.on('child-process-gone', (_event, details) => {
  console.error(`child process gone: ${details.type} ${details.reason} (exit code ${details.exitCode})`)
})

app.on('window-all-closed', () => {
  terminalService.killAll()
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) void createWindow()
})

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.wasm': 'application/wasm',
  '.md': 'text/markdown; charset=utf-8',
}

function mimeFor(file: string): string {
  return MIME_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
}
