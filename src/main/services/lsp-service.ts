import { app, BrowserWindow } from 'electron'
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type {
  LanguageServerConfig,
  LspDiagnosticEvent,
  LspServerStatus,
  SerializedDiagnostic,
  Settings,
} from '../../shared/types'

export interface LspServiceOptions {
  getWindow(): BrowserWindow | null
  getWorkspaceRoot(): string | null
  getSettings(): Settings
  onLog?(message: string, level?: 'info' | 'error'): void
}

/**
 * Built-in language server recipes. Veylora starts the first one whose executable
 * exists on PATH, so Python, Go, Rust, C/C++, Lua and friends get real
 * IntelliSense with zero configuration when their language server is installed.
 */
const BUILTIN_SERVERS: Record<string, LanguageServerConfig[]> = {
  python: [
    { id: 'pyright', language: 'python', command: 'pyright-langserver', args: ['--stdio'] },
    { id: 'basedpyright', language: 'python', command: 'basedpyright-langserver', args: ['--stdio'] },
    { id: 'pylsp', language: 'python', command: 'pylsp', args: [] },
    { id: 'jedi-language-server', language: 'python', command: 'jedi-language-server', args: [] },
  ],
  rust: [{ id: 'rust-analyzer', language: 'rust', command: 'rust-analyzer', args: [] }],
  go: [{ id: 'gopls', language: 'go', command: 'gopls', args: [] }],
  c: [{ id: 'clangd', language: 'c', command: 'clangd', args: [] }],
  cpp: [{ id: 'clangd', language: 'cpp', command: 'clangd', args: [] }],
  lua: [{ id: 'lua-language-server', language: 'lua', command: 'lua-language-server', args: [] }],
  shell: [{ id: 'bash-language-server', language: 'shell', command: 'bash-language-server', args: ['start'] }],
  bash: [{ id: 'bash-language-server', language: 'bash', command: 'bash-language-server', args: ['start'] }],
  yaml: [{ id: 'yaml-language-server', language: 'yaml', command: 'yaml-language-server', args: ['--stdio'] }],
  ruby: [{ id: 'solargraph', language: 'ruby', command: 'solargraph', args: ['stdio'] }],
  php: [
    { id: 'intelephense', language: 'php', command: 'intelephense', args: ['--stdio'] },
    { id: 'phpactor', language: 'php', command: 'phpactor', args: ['language-server'] },
  ],
  java: [{ id: 'jdtls', language: 'java', command: 'jdtls', args: [] }],
  kotlin: [{ id: 'kotlin-language-server', language: 'kotlin', command: 'kotlin-language-server', args: [] }],
  dart: [{ id: 'dart', language: 'dart', command: 'dart', args: ['language-server'] }],
  swift: [{ id: 'sourcekit-lsp', language: 'swift', command: 'sourcekit-lsp', args: [] }],
  csharp: [{ id: 'omnisharp', language: 'csharp', command: 'OmniSharp', args: ['-lsp'] }],
  zig: [{ id: 'zls', language: 'zig', command: 'zls', args: [] }],
  elixir: [{ id: 'elixir-ls', language: 'elixir', command: 'language_server.sh', args: [] }],
  css: [{ id: 'css-language-server', language: 'css', command: 'vscode-css-language-server', args: ['--stdio'] }],
  html: [{ id: 'html-language-server', language: 'html', command: 'vscode-html-language-server', args: ['--stdio'] }],
  json: [{ id: 'json-language-server', language: 'json', command: 'vscode-json-language-server', args: ['--stdio'] }],
}

const existedCommandCache = new Map<string, boolean>()

/** Quotes an argument for `cmd.exe` when spawning with `shell: true`. */
function quoteShellArgument(value: string): string {
  if (value.length === 0) return '""'
  if (!/[\s"&|<>^]/.test(value)) return value
  return `"${value.replace(/"/g, '\\"')}"`
}

function commandExists(command: string): boolean {  const cached = existedCommandCache.get(command)
  if (cached !== undefined) return cached
  let exists = false
  try {
    if (path.isAbsolute(command)) {
      exists = existsSync(command)
    } else if (process.platform === 'win32') {
      exists = spawnSync('where', [command], { windowsHide: true, timeout: 4000 }).status === 0
    } else {
      exists = spawnSync('sh', ['-c', `command -v "${command}"`], { timeout: 4000 }).status === 0
    }
  } catch {
    exists = false
  }
  existedCommandCache.set(command, exists)
  return exists
}

interface PendingRequest {
  resolve(value: unknown): void
  reject(error: Error): void
  timer: NodeJS.Timeout
}

interface LspMessage {
  jsonrpc?: string
  id?: number | string
  method?: string
  params?: unknown
  result?: unknown
  error?: { code?: number; message?: string }
}

export class LspConnection {
  readonly config: LanguageServerConfig
  readonly root: string
  private child: ChildProcessWithoutNullStreams
  private buffer = Buffer.alloc(0)
  private nextId = 1
  private pending = new Map<number, PendingRequest>()
  private diagnostics = new Map<string, SerializedDiagnostic[]>()
  private opened = new Set<string>()
  private stopped = false
  capabilities: string[] = []
  private hooks: {
    onDiagnostics: (event: LspDiagnosticEvent) => void
    onLog: (message: string, level?: 'info' | 'error') => void
  }

  private constructor(
    config: LanguageServerConfig,
    root: string,
    child: ChildProcessWithoutNullStreams,
    hooks: { onDiagnostics: (event: LspDiagnosticEvent) => void; onLog: (message: string, level?: 'info' | 'error') => void },
  ) {
    this.config = config
    this.root = root
    this.child = child
    this.hooks = hooks
    child.stdout.on('data', (chunk: Buffer) => this.consume(chunk))
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim()
      if (text) this.hooks.onLog(`[${config.id}] ${text.slice(0, 400)}`)
    })
    child.on('exit', (code) => {
      if (this.stopped) return
      this.hooks.onLog(`[${config.id}] exited with code ${code ?? 'unknown'}`, 'error')
      this.stopped = true
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer)
        pending.resolve(null)
      }
      this.pending.clear()
    })
    child.on('error', (error) => {
      this.hooks.onLog(`[${config.id}] ${error.message}`, 'error')
    })
  }

  static async start(
    config: LanguageServerConfig,
    root: string,
    hooks: {
      onDiagnostics: (event: LspDiagnosticEvent) => void
      onLog: (message: string, level?: 'info' | 'error') => void
    },
  ): Promise<LspConnection | null> {
    let child: ChildProcessWithoutNullStreams
    try {
      // Node concatenates command and args when `shell` is enabled on Windows,
      // so paths containing spaces (for example `C:\Program Files\...`) must be
      // quoted explicitly.
      const shell = process.platform === 'win32'
      const command = shell ? quoteShellArgument(config.command) : config.command
      const args = shell ? config.args.map(quoteShellArgument) : config.args
      child = spawn(command, args, {
        cwd: root,
        env: { ...process.env, ...(config.env ?? {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell,
      }) as ChildProcessWithoutNullStreams
    } catch (error) {
      hooks.onLog(`Unable to start ${config.command}: ${String(error)}`, 'error')
      return null
    }
    if (!child.stdin || !child.stdout) return null
    const connection = new LspConnection(config, root, child, hooks)
    try {
      await connection.initialize()
      return connection
    } catch (error) {
      hooks.onLog(`Language server ${config.id} failed to initialize: ${String(error)}`, 'error')
      connection.stop()
      return null
    }
  }

  private async initialize(): Promise<void> {
    const result = await this.sendRequest(
      'initialize',
      {
        processId: process.pid,
        clientInfo: { name: 'Veylora', version: app.getVersion() },
        locale: 'en',
        rootPath: this.root,
        rootUri: pathToFileURL(this.root).toString(),
        initializationOptions: this.config.initializationOptions ?? null,
        workspaceFolders: [{ uri: pathToFileURL(this.root).toString(), name: path.basename(this.root) }],
        capabilities: {
          workspace: {
            applyEdit: true,
            workspaceEdit: { documentChanges: true, resourceOperations: ['create', 'rename', 'delete'] },
            configuration: true,
            workspaceFolders: true,
            symbol: { symbolKind: { valueSet: Array.from({ length: 26 }, (_, index) => index + 1) } },
          },
          textDocument: {
            synchronization: { dynamicRegistration: false, didSave: true, willSave: false },
            completion: {
              dynamicRegistration: false,
              contextSupport: true,
              completionItem: {
                snippetSupport: true,
                commitCharactersSupport: true,
                documentationFormat: ['markdown', 'plaintext'],
                deprecatedSupport: true,
                preselectSupport: true,
                insertReplaceSupport: true,
                resolveSupport: { properties: ['documentation', 'detail', 'additionalTextEdits'] },
              },
            },
            hover: { dynamicRegistration: false, contentFormat: ['markdown', 'plaintext'] },
            definition: { dynamicRegistration: false, linkSupport: true },
            references: { dynamicRegistration: false },
            documentSymbol: {
              dynamicRegistration: false,
              hierarchicalDocumentSymbolSupport: true,
              symbolKind: { valueSet: Array.from({ length: 26 }, (_, index) => index + 1) },
            },
            signatureHelp: {
              dynamicRegistration: false,
              signatureInformation: {
                documentationFormat: ['markdown', 'plaintext'],
                parameterInformation: { labelOffsetSupport: true },
                activeParameterSupport: true,
              },
            },
            codeAction: {
              dynamicRegistration: false,
              codeActionLiteralSupport: {
                codeActionKind: {
                  valueSet: ['quickfix', 'refactor', 'refactor.extract', 'refactor.inline', 'refactor.rewrite', 'source', 'source.fixAll', 'source.organizeImports'],
                },
              },
              isPreferredSupport: true,
              disabledSupport: true,
              dataSupport: true,
              resolveSupport: { properties: ['edit'] },
            },
            formatting: { dynamicRegistration: false },
            rangeFormatting: { dynamicRegistration: false },
            rename: { dynamicRegistration: false, prepareSupport: true },
            foldingRange: { dynamicRegistration: false, lineFoldingOnly: true },
            documentHighlight: { dynamicRegistration: false },
            callHierarchy: { dynamicRegistration: false },
            typeHierarchy: { dynamicRegistration: false },
            inlayHint: { dynamicRegistration: false },
            documentLink: { dynamicRegistration: false, tooltipSupport: true },
            publishDiagnostics: {
              relatedInformation: true,
              versionSupport: false,
              tagSupport: { valueSet: [1, 2] },
            },
          },
          window: { workDoneProgress: true, showMessage: { messageActionItem: { additionalPropertiesSupport: false } } },
          general: { positionEncodings: ['utf-16'] },
        },
        trace: 'off',
      },
      45_000,
    )
    this.capabilities = capabilityNames((result as { capabilities?: Record<string, unknown> } | undefined)?.capabilities)
    this.sendNotification('initialized', {})
  }

  private consume(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk])
    for (;;) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n')
      if (headerEnd === -1) return
      const header = this.buffer.subarray(0, headerEnd).toString('ascii')
      const match = /content-length:\s*(\d+)/i.exec(header)
      const start = headerEnd + 4
      if (!match) {
        this.buffer = this.buffer.subarray(start)
        continue
      }
      const length = Number(match[1])
      if (this.buffer.length < start + length) return
      const body = this.buffer.subarray(start, start + length).toString('utf8')
      this.buffer = this.buffer.subarray(start + length)
      try {
        this.handleMessage(JSON.parse(body) as LspMessage)
      } catch {
        /* Ignore malformed frames. */
      }
    }
  }

  private handleMessage(message: LspMessage): void {
    if (message.id !== undefined && message.method) {
      this.handleServerRequest(message)
      return
    }
    if (message.method) {
      this.handleNotification(message.method, message.params)
      return
    }
    if (message.id === undefined) return
    const pending = this.pending.get(Number(message.id))
    if (!pending) return
    this.pending.delete(Number(message.id))
    clearTimeout(pending.timer)
    if (message.error) pending.reject(new Error(message.error.message ?? 'Language server error'))
    else pending.resolve(message.result)
  }

  private handleServerRequest(message: LspMessage): void {
    let result: unknown = null
    switch (message.method) {
      case 'workspace/configuration': {
        const items = (message.params as { items?: unknown[] } | undefined)?.items ?? []
        result = items.map(() => null)
        break
      }
      case 'workspace/workspaceFolders':
        result = [{ uri: pathToFileURL(this.root).toString(), name: path.basename(this.root) }]
        break
      case 'window/workDoneProgress/create':
      case 'client/registerCapability':
      case 'client/unregisterCapability':
      case 'window/showMessageRequest':
      default:
        result = null
        break
    }
    this.write({ jsonrpc: '2.0', id: message.id, result })
  }

  private handleNotification(method: string, params: unknown): void {
    if (method !== 'textDocument/publishDiagnostics') return
    const payload = params as {
      uri?: string
      diagnostics?: {
        range?: { start?: { line?: number; character?: number }; end?: { line?: number; character?: number } }
        severity?: number
        message?: string
        source?: string
        code?: unknown
      }[]
    }
    if (!payload?.uri) return
    const target = uriToPath(payload.uri)
    if (!target) return
    const diagnostics: SerializedDiagnostic[] = (payload.diagnostics ?? []).map((item) => ({
      message: item.message ?? '',
      severity: Math.max(0, Math.min(3, (item.severity ?? 1) - 1)),
      source: item.source ?? this.config.id,
      code: item.code === undefined ? undefined : String(item.code),
      startLine: item.range?.start?.line ?? 0,
      startColumn: item.range?.start?.character ?? 0,
      endLine: item.range?.end?.line ?? item.range?.start?.line ?? 0,
      endColumn: item.range?.end?.character ?? item.range?.start?.character ?? 0,
    }))
    this.diagnostics.set(target, diagnostics)
    this.hooks.onDiagnostics({ path: target, serverId: this.config.id, diagnostics })
  }

  private write(message: unknown): void {
    if (this.stopped || this.child.stdin.destroyed) return
    const body = JSON.stringify(message)
    try {
      this.child.stdin.write(`Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`)
    } catch {
      /* ignore broken pipe */
    }
  }

  sendRequest(method: string, params: unknown, timeoutMs = 15_000): Promise<unknown> {
    if (this.stopped) return Promise.resolve(null)
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        resolve(null)
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  sendNotification(method: string, params: unknown): void {
    this.write({ jsonrpc: '2.0', method, params })
  }

  didOpen(uri: string, languageId: string, version: number, text: string): void {
    if (this.opened.has(uri)) return
    this.opened.add(uri)
    this.sendNotification('textDocument/didOpen', {
      textDocument: { uri, languageId, version, text },
    })
  }

  didChange(uri: string, version: number, text: string): void {
    if (!this.opened.has(uri)) return
    this.sendNotification('textDocument/didChange', {
      textDocument: { uri, version },
      contentChanges: [{ text }],
    })
  }

  didSave(uri: string, text: string): void {
    if (!this.opened.has(uri)) return
    this.sendNotification('textDocument/didSave', {
      textDocument: { uri },
      text,
    })
  }

  didClose(uri: string): void {
    if (!this.opened.delete(uri)) return
    this.sendNotification('textDocument/didClose', { textDocument: { uri } })
    const target = uriToPath(uri)
    if (target) {
      this.diagnostics.delete(target)
      this.hooks.onDiagnostics({ path: target, serverId: this.config.id, diagnostics: [] })
    }
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    try {
      this.write({ jsonrpc: '2.0', id: this.nextId++, method: 'shutdown', params: null })
      this.write({ jsonrpc: '2.0', method: 'exit', params: null })
    } catch {
      /* ignore */
    }
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.resolve(null)
    }
    this.pending.clear()
    setTimeout(() => {
      try {
        this.child.kill()
      } catch {
        /* ignore */
      }
    }, 300)
  }

  isAlive(): boolean {
    return !this.stopped
  }
}

export class LspService {
  private options: LspServiceOptions
  private connections = new Map<string, LspConnection>()
  private starting = new Map<string, Promise<LspConnection | null>>()
  private unavailable = new Map<string, number>()
  private statuses = new Map<string, LspServerStatus>()

  constructor(options: LspServiceOptions) {
    this.options = options
  }

  private get root(): string {
    return this.options.getWorkspaceRoot() ?? process.cwd()
  }

  private log(message: string, level: 'info' | 'error' = 'info'): void {
    this.options.onLog?.(message, level)
  }

  private send(channel: string, payload: unknown): void {
    const win = this.options.getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }

  private configsFor(language: string): LanguageServerConfig[] {
    const settings = this.options.getSettings()
    const custom = (settings.lsp?.servers ?? []).filter(
      (server) => server.language === language && !server.disabled && server.command,
    )
    const builtin = settings.lsp?.enabled === false ? [] : (BUILTIN_SERVERS[language] ?? [])
    return [...custom, ...builtin]
  }

  languages(): string[] {
    const settings = this.options.getSettings()
    const set = new Set<string>(Object.keys(BUILTIN_SERVERS))
    for (const server of settings.lsp?.servers ?? []) if (server.language) set.add(server.language)
    return [...set].sort()
  }

  async ensure(language: string, filePath?: string): Promise<boolean> {
    const connection = await this.connection(language, filePath)
    return Boolean(connection)
  }

  private async connection(language: string, filePath?: string): Promise<LspConnection | null> {
    const existing = this.connections.get(language)
    if (existing?.isAlive()) return existing
    const failedAt = this.unavailable.get(language)
    if (failedAt && Date.now() - failedAt < 60_000) return null
    const running = this.starting.get(language)
    if (running) return running
    const promise = this.startConnection(language, filePath).finally(() => this.starting.delete(language))
    this.starting.set(language, promise)
    return promise
  }

  private async startConnection(language: string, filePath?: string): Promise<LspConnection | null> {
    const configs = this.configsFor(language).filter((config) => commandExists(config.command))
    if (configs.length === 0) {
      this.unavailable.set(language, Date.now())
      this.log(`No language server found for "${language}".`, 'info')
      this.publishStatus(language, {
        id: `${language}:none`,
        language,
        command: '',
        root: this.root,
        state: 'stopped',
        message: 'No language server installed',
      })
      return null
    }
    const root = this.resolveRoot(configs[0], filePath)
    for (const config of configs) {
      this.publishStatus(language, {
        id: config.id,
        language,
        command: config.command,
        root,
        state: 'starting',
      })
      const connection = await LspConnection.start(config, root, {
        onDiagnostics: (event) => this.send('lsp:diagnostics', event),
        onLog: (message, level) => this.log(message, level),
      })
      if (!connection) continue
      this.connections.set(language, connection)
      this.unavailable.delete(language)
      this.log(`Language server ${config.id} is ready for ${language}.`)
      this.publishStatus(language, {
        id: config.id,
        language,
        command: config.command,
        root,
        state: 'ready',
        features: connection.capabilities,
      })
      return connection
    }
    this.unavailable.set(language, Date.now())
    this.publishStatus(language, {
      id: `${language}:failed`,
      language,
      command: configs[0].command,
      root,
      state: 'error',
      message: 'Language server failed to start',
    })
    return null
  }

  private resolveRoot(config: LanguageServerConfig, filePath?: string): string {
    const workspace = this.options.getWorkspaceRoot()
    if (workspace) {
      if (config.rootPatterns?.length) {
        let current = filePath ? path.dirname(filePath) : workspace
        while (current.startsWith(workspace)) {
          for (const pattern of config.rootPatterns) {
            if (existsSync(path.join(current, pattern))) return current
          }
          const parent = path.dirname(current)
          if (parent === current) break
          current = parent
        }
      }
      return workspace
    }
    return filePath ? path.dirname(filePath) : process.cwd()
  }

  private publishStatus(language: string, status: LspServerStatus): void {
    this.statuses.set(language, status)
    this.send('lsp:status', [...this.statuses.values()])
  }

  status(): LspServerStatus[] {
    return [...this.statuses.values()]
  }

  async request(options: { language: string; method: string; params?: unknown; path?: string }): Promise<unknown> {
    const connection = await this.connection(options.language, options.path)
    if (!connection) return null
    return connection.sendRequest(options.method, options.params)
  }

  async notify(options: { language: string; method: string; params?: unknown; path?: string }): Promise<void> {
    const connection = await this.connection(options.language, options.path)
    if (!connection) return
    const params = options.params as
      | { textDocument?: { uri?: string; languageId?: string; version?: number; text?: string }; text?: string }
      | undefined
    switch (options.method) {
      case 'textDocument/didOpen': {
        const uri = params?.textDocument?.uri
        if (!uri) return
        connection.didOpen(uri, params.textDocument?.languageId ?? options.language, params.textDocument?.version ?? 1, params.textDocument?.text ?? params.text ?? '')
        return
      }
      case 'textDocument/didChange': {
        const uri = params?.textDocument?.uri
        if (!uri) return
        connection.didChange(uri, params.textDocument?.version ?? 1, params.text ?? params.textDocument?.text ?? '')
        return
      }
      case 'textDocument/didSave': {
        const uri = params?.textDocument?.uri
        if (!uri) return
        connection.didSave(uri, params.text ?? params.textDocument?.text ?? '')
        return
      }
      case 'textDocument/didClose': {
        const uri = params?.textDocument?.uri
        if (!uri) return
        connection.didClose(uri)
        return
      }
      default:
        connection.sendNotification(options.method, options.params)
    }
  }

  async restart(language: string): Promise<boolean> {
    this.connections.get(language)?.stop()
    this.connections.delete(language)
    this.unavailable.delete(language)
    this.statuses.delete(language)
    return this.ensure(language)
  }

  reset(): void {
    for (const connection of this.connections.values()) connection.stop()
    this.connections.clear()
    this.starting.clear()
    this.unavailable.clear()
    this.statuses.clear()
  }

  dispose(): void {
    this.reset()
  }
}

function uriToPath(uri: string): string | null {
  try {
    if (uri.startsWith('file://')) return fileURLToPath(uri)
    return null
  } catch {
    return null
  }
}

function capabilityNames(capabilities: Record<string, unknown> | undefined): string[] {
  if (!capabilities) return []
  const names: string[] = []
  const walk = (value: Record<string, unknown>, prefix: string, depth: number): void => {
    if (depth > 2) return
    for (const [key, child] of Object.entries(value)) {
      const name = prefix ? `${prefix}/${key}` : key
      if (child && typeof child === 'object' && !Array.isArray(child)) {
        walk(child as Record<string, unknown>, name, depth + 1)
      } else {
        names.push(name)
      }
    }
  }
  walk(capabilities, '', 0)
  return names.slice(0, 80)
}
