import { createInterface } from 'node:readline'
import { ExtensionHost, type HostedExtension } from './extension-host'
import type { ExtensionEvent, ExtensionRequest, Settings, TestEvent, WebviewHostEvent } from '../shared/types'

const rawWrite = process.stdout.write.bind(process.stdout)

function writeLine(message: unknown): void {
  try {
    rawWrite(`${JSON.stringify(message)}\n`)
  } catch (error) {
    rawWrite(`${JSON.stringify({ type: 'log', message: `protocol write failed: ${String(error)}`, level: 'error' })}\n`)
  }
}

function log(message: string, level: 'info' | 'error' = 'info'): void {
  process.stderr.write(`[extension-host] ${message}\n`)
  void level
}

function describe(value: unknown): string {
  if (typeof value === 'string') return value
  if (value instanceof Error) return value.stack ?? value.message
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

// Keep stdout reserved for the protocol: console output goes to stderr.
const consoleRedirect = (...args: unknown[]): void => {
  process.stderr.write(`${args.map(describe).join(' ')}\n`)
}
console.log = consoleRedirect
console.info = consoleRedirect
console.warn = consoleRedirect
console.error = consoleRedirect
console.debug = consoleRedirect
process.stdout.write = ((chunk: unknown, encoding?: unknown, callback?: unknown) =>
  (process.stderr.write as (...args: unknown[]) => boolean)(chunk, encoding, callback)) as typeof process.stdout.write

let settings = {} as Settings
let workspaceRoot: string | null = null
let userDataDir = process.cwd()
let appRoot = process.cwd()
let version = '1.0.0'
let extensions: HostedExtension[] = []
let host: ExtensionHost | null = null

const rpcPending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
let rpcCounter = 0

function rpc(method: string, params: Record<string, unknown>): Promise<unknown> {
  const id = ++rpcCounter
  return new Promise((resolve, reject) => {
    rpcPending.set(id, { resolve, reject })
    writeLine({ type: 'rpc', id, method, params })
  })
}

function ensureHost(): ExtensionHost {
  if (!host) {
    host = new ExtensionHost({
      getWorkspaceRoot: () => workspaceRoot,
      getSettings: () => settings,
      userDataDir,
      appRoot,
      version,
      sendEvent: (event: ExtensionEvent) => writeLine({ type: 'event', event }),
      sendTestEvent: (event: TestEvent) => writeLine({ type: 'testEvent', event }),
      sendWebview: (event: WebviewHostEvent) => writeLine({ type: 'webview', event }),
      sendRequest: (request: ExtensionRequest) => writeLine({ type: 'request', request }),
      rpc,
      onLog: (message: string, level?: 'info' | 'error') => writeLine({ type: 'log', message, level: level ?? 'info' }),
    })
  }
  return host
}

async function handleInit(params: Record<string, unknown>): Promise<void> {
  if (params.settings && typeof params.settings === 'object') settings = params.settings as Settings
  workspaceRoot = typeof params.workspaceRoot === 'string' ? params.workspaceRoot : null
  if (typeof params.userDataDir === 'string' && params.userDataDir) userDataDir = params.userDataDir
  if (typeof params.appRoot === 'string' && params.appRoot) appRoot = params.appRoot
  if (typeof params.version === 'string' && params.version) version = params.version
  extensions = Array.isArray(params.extensions) ? (params.extensions as HostedExtension[]) : []
  const instance = ensureHost()
  instance.setExtensions(extensions)
  await instance.init()
}

function handleUpdate(params: Record<string, unknown>): void {
  if (params.settings !== undefined) settings = params.settings as Settings
  if (params.workspaceRoot !== undefined) {
    workspaceRoot = typeof params.workspaceRoot === 'string' ? params.workspaceRoot : null
  }
  if (Array.isArray(params.extensions)) {
    extensions = params.extensions as HostedExtension[]
    host?.setExtensions(extensions)
  }
}

async function handleCommand(method: string, params: Record<string, unknown>): Promise<unknown> {
  switch (method) {
    case 'init':
      await handleInit(params)
      return null
    case 'reload':
      await ensureHost().reload()
      return null
    case 'activateAll':
      await ensureHost().activateAll()
      return null
    case 'activateForLanguage':
      await ensureHost().activateForLanguage(String(params.languageId ?? ''))
      return null
    case 'activateForView':
      await ensureHost().activateForView(String(params.viewId ?? ''))
      return null
    case 'executeCommand':
      return ensureHost().executeCommand(
        String(params.command ?? ''),
        Array.isArray(params.args) ? (params.args as unknown[]) : [],
      )
    case 'provideLanguage':
      return ensureHost().provideLanguage(params.request as never)
    case 'treeChildren':
      return ensureHost().treeChildren(String(params.viewId ?? ''), typeof params.navId === 'string' ? params.navId : undefined)
    case 'resolveWebviewView':
      return ensureHost().resolveWebviewView(String(params.viewId ?? ''))
    case 'webviewMessage':
      ensureHost().deliverWebviewMessage(String(params.id ?? ''), params.message)
      return null
    case 'webviewDisposed':
      ensureHost().webviewDisposedByRenderer(String(params.id ?? ''))
      return null
    case 'notify':
      ensureHost().notifyFromRenderer(params.event as never)
      return null
    case 'testsSnapshot':
      return ensureHost().testSnapshot()
    case 'testsActivate':
      await ensureHost().activateAll()
      return null
    case 'testsRun':
      return ensureHost().runTests(
        String(params.controllerKey ?? ''),
        (params.profileId as string | null | undefined) ?? null,
        Array.isArray(params.itemIds) ? (params.itemIds as string[]) : undefined,
      )
    case 'testsResolve':
      await ensureHost().resolveTestItem(
        String(params.controllerKey ?? ''),
        typeof params.itemId === 'string' ? params.itemId : undefined,
      )
      return null
    case 'testsRefresh':
      await ensureHost().refreshTests(typeof params.controllerKey === 'string' ? params.controllerKey : undefined)
      return null
    case 'testsCancel':
      ensureHost().cancelTestRun(String(params.runId ?? ''))
      return null
    case 'shutdown':
      await ensureHost().dispose()
      return null
    default:
      throw new Error(`Unknown sidecar method: ${method}`)
  }
}

let queue: Promise<void> = Promise.resolve()

const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
input.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let message: Record<string, unknown>
  try {
    message = JSON.parse(trimmed) as Record<string, unknown>
  } catch {
    log(`Ignoring malformed message: ${trimmed.slice(0, 200)}`, 'error')
    return
  }
  const type = message.type
  if (type === 'command') {
    const id = Number(message.id ?? 0)
    const method = String(message.method ?? '')
    const params = (message.params && typeof message.params === 'object' ? message.params : {}) as Record<string, unknown>
    queue = queue.then(async () => {
      try {
        const result = await handleCommand(method, params)
        if (id) writeLine({ type: 'result', id, result: result === undefined ? null : result })
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error)
        if (id) writeLine({ type: 'result', id, error: text })
        else log(`${method} failed: ${text}`, 'error')
      }
    })
    return
  }
  if (type === 'update') {
    handleUpdate(message)
    return
  }
  if (type === 'extensionResponse') {
    ensureHost().handleResponse(
      String(message.id ?? ''),
      message.result ?? undefined,
      typeof message.error === 'string' ? message.error : undefined,
    )
    return
  }
  if (type === 'rpcResult') {
    const id = Number(message.id ?? 0)
    const pending = rpcPending.get(id)
    if (!pending) return
    rpcPending.delete(id)
    if (typeof message.error === 'string') pending.reject(new Error(message.error))
    else pending.resolve(message.result)
  }
})

input.on('close', () => {
  void (async () => {
    try {
      await host?.dispose()
    } catch {
      /* ignore */
    }
    process.exit(0)
  })()
})

process.on('uncaughtException', (error) => {
  log(`uncaught exception: ${error.stack ?? error.message}`, 'error')
})
process.on('unhandledRejection', (reason) => {
  log(`unhandled rejection: ${describe(reason)}`, 'error')
})
