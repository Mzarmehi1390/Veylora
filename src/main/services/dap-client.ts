import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import type {
  DebugBreakpoint,
  DebugEvent,
  DebugEvaluateResult,
  DebugLaunchConfig,
  DebugScope,
  DebugSessionInfo,
  DebugStackFrame,
  DebugVariable,
} from '../../shared/types'

interface DapClientOptions {
  getWorkspaceRoot: () => string | null
  emit: (event: DebugEvent) => void
  log: (message: string) => void
  onFinish?: () => void
  initialExceptionFilters?: string[]
  initialFunctionBreakpoints?: string[]
}

interface DapMessage {
  seq?: number
  type?: 'request' | 'response' | 'event'
  command?: string
  event?: string
  request_seq?: number
  success?: boolean
  message?: string
  arguments?: Record<string, unknown>
  body?: Record<string, unknown>
}

interface DapStackFrame {
  id: number
  name: string
  line: number
  column?: number
  source?: { path?: string; name?: string }
}

interface DapScope {
  name: string
  variablesReference: number
  expensive?: boolean
}

interface DapVariable {
  name: string
  value: string
  type?: string
  variablesReference?: number
  evaluateName?: string
}

interface PendingRequest {
  resolve: (value: Record<string, unknown>) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const DEFAULT_TIMEOUT = 20_000
const LAUNCH_TIMEOUT = 120_000
const PYTHON_TYPES = new Set(['python', 'debugpy', 'python-debugpy', 'python-debugger'])

/**
 * A generic Debug Adapter Protocol client. It can spawn any DAP adapter over
 * stdin/stdout, connect to an adapter acting as a TCP server, or drive the
 * bundled Python debugger (debugpy) transparently.
 */
export class DapSession {
  readonly info: DebugSessionInfo
  private readonly config: DebugLaunchConfig
  private readonly options: DapClientOptions
  private child: ChildProcessWithoutNullStreams | null = null
  private socket: net.Socket | null = null
  private terminals = new Set<ChildProcess>()
  private buffer = Buffer.alloc(0)
  private seq = 0
  private pending = new Map<number, PendingRequest>()
  private capabilities: Record<string, unknown> = {}
  private initialized = false
  private adapterReady = false
  private ended = false
  private stopping = false
  private lastThreadId: number | null = null
  private stoppedThreadId: number | null = null
  private outputBuffers: Record<'stdout' | 'stderr' | 'console', string> = {
    stdout: '',
    stderr: '',
    console: '',
  }
  private initializedWaiters: (() => void)[] = []
  private breakpointsByFile = new Map<string, DebugBreakpoint[]>()
  private functionBreakpoints: string[] = []
  private recentTerminalOutput = new Map<string, { count: number; time: number }>()
  private pythonInterpreter: string | null = null
  private exceptionFilters: string[]
  private hasExplicitFilters: boolean
  private exceptionFilterList: { filter: string; label: string; description?: string; default?: boolean }[] = []

  constructor(
    config: DebugLaunchConfig,
    breakpoints: Record<string, DebugBreakpoint[]>,
    options: DapClientOptions,
  ) {
    this.config = config
    this.options = options
    const configuredFilters = filtersFromConfig(config)
    this.hasExplicitFilters =
      options.initialExceptionFilters !== undefined ||
      configuredFilters.length > 0 ||
      config.exceptions === 'none' ||
      config.exceptionBreakpoints === 'none'
    this.exceptionFilters = options.initialExceptionFilters ?? configuredFilters
    this.functionBreakpoints = [...(options.initialFunctionBreakpoints ?? [])]
    for (const [file, list] of Object.entries(breakpoints)) {
      if (list.length > 0) this.breakpointsByFile.set(file, list)
    }
    this.info = {
      id: `${config.type}:${Date.now().toString(36)}`,
      name: config.name || 'Debug',
      type: config.type,
      request: config.request ?? 'launch',
      state: 'starting',
      program: config.program,
      cwd: config.cwd ?? options.getWorkspaceRoot() ?? undefined,
    }
  }

  async start(): Promise<DebugSessionInfo> {
    this.options.emit({ type: 'state', session: { ...this.info } })
    try {
      await this.startTransport()
      this.adapterReady = true
      await this.initialize()
      this.sendLaunch()
      await this.applyInitialBreakpoints()
      await this.setFunctionBreakpoints()
      await this.setExceptionBreakpoints()
      await this.configurationDone()
      if (!this.ended) {
        this.info.state = 'running'
        this.options.emit({ type: 'state', session: { ...this.info } })
      }
      return { ...this.info }
    } catch (error) {
      this.ended = true
      this.disposeTransport()
      this.rejectPending('The debug adapter failed to start.')
      throw error
    }
  }

  async stop(): Promise<void> {
    if (this.ended) return
    this.stopping = true
    this.flushOutput()
    if (this.adapterReady) {
      await this.request('disconnect', { terminateDebuggee: true }, 3000).catch(() => undefined)
    }
    this.ended = true
    this.rejectPending('The debug session was stopped.')
    this.disposeTransport()
  }

  dispose(): void {
    this.stopping = true
    this.ended = true
    this.rejectPending('The debug session was disposed.')
    this.disposeTransport()
  }

  async setBreakpoints(file: string, breakpoints: DebugBreakpoint[]): Promise<DebugBreakpoint[]> {
    this.breakpointsByFile.set(file, breakpoints)
    if (!this.adapterReady || this.ended) {
      return breakpoints.map((breakpoint) => ({ ...breakpoint, verified: false }))
    }
    try {
      const response = await this.request<{ breakpoints?: { verified?: boolean; line?: number; id?: number }[] }>(
        'setBreakpoints',
        {
          source: { path: file, name: path.basename(file) },
          breakpoints: breakpoints
            .filter((breakpoint) => breakpoint.enabled !== false)
            .map((breakpoint) => ({
              line: breakpoint.line,
              column: breakpoint.column,
              condition: breakpoint.condition || undefined,
              hitCondition: breakpoint.hitCondition || undefined,
              logMessage: breakpoint.logMessage || undefined,
            })),
        },
      )
      const assigned = response.breakpoints ?? []
      let index = 0
      const resolved = breakpoints.map((breakpoint) => {
        if (breakpoint.enabled === false) return { ...breakpoint, verified: false }
        const entry = assigned[index]
        index += 1
        return {
          ...breakpoint,
          verified: entry?.verified === true,
          id: entry?.id !== undefined ? String(entry.id) : breakpoint.id,
        }
      })
      this.options.emit({ type: 'breakpoints', path: file, breakpoints: resolved })
      return resolved
    } catch {
      const resolved = breakpoints.map((breakpoint) => ({ ...breakpoint, verified: false }))
      this.options.emit({ type: 'breakpoints', path: file, breakpoints: resolved })
      return resolved
    }
  }

  /** Replaces the adapter's function breakpoints (break on a named function). */
  async setFunctionBreakpoints(names?: string[]): Promise<void> {
    if (names) this.functionBreakpoints = [...names]
    if (!this.adapterReady || this.ended) return
    try {
      await this.request('setFunctionBreakpoints', {
        breakpoints: this.functionBreakpoints
          .filter((name) => typeof name === 'string' && name.trim().length > 0)
          .map((name) => ({ name: name.trim() })),
      })
    } catch (error) {
      this.options.log(
        `Unable to set function breakpoints: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  async scopes(frameId: number): Promise<DebugScope[]> {    try {
      const response = await this.request<{ scopes?: DapScope[] }>('scopes', { frameId })
      return (response.scopes ?? []).map((scope) => ({
        name: scope.name,
        variablesReference: scope.variablesReference,
        expensive: scope.expensive === true,
      }))
    } catch {
      return []
    }
  }

  async variables(variablesReference: number): Promise<DebugVariable[]> {
    try {
      const response = await this.request<{ variables?: DapVariable[] }>('variables', {
        variablesReference,
        start: 0,
        count: 0,
      })
      return (response.variables ?? []).map((variable) => ({
        name: variable.name,
        value: variable.value ?? '',
        type: variable.type,
        variablesReference: variable.variablesReference ?? 0,
        evaluateName: variable.evaluateName,
      }))
    } catch {
      return []
    }
  }

  async evaluate(expression: string, frameId?: number): Promise<DebugEvaluateResult> {
    try {
      const args: Record<string, unknown> = { expression, context: 'repl' }
      if (frameId) args.frameId = frameId
      const response = await this.request<{ result?: string; type?: string; variablesReference?: number }>(
        'evaluate',
        args,
      )
      return {
        ok: true,
        value: response.result ?? '',
        type: response.type,
        variablesReference: response.variablesReference ?? 0,
      }
    } catch (error) {
      return { ok: false, value: error instanceof Error ? error.message : String(error) }
    }
  }

  async continue(): Promise<void> {
    const threadId = await this.threadIdForRequest()
    if (threadId === null) throw new Error('The debug adapter did not report a thread to continue.')
    await this.request('continue', { threadId })
  }

  async pause(): Promise<void> {
    const threadId = await this.threadIdForRequest()
    if (threadId === null) throw new Error('The debug adapter did not report a thread to pause.')
    await this.request('pause', { threadId })
  }

  async step(kind: 'over' | 'into' | 'out'): Promise<void> {
    const threadId = await this.threadIdForRequest()
    if (threadId === null) throw new Error('The debug adapter did not report a thread to step.')
    const command = kind === 'over' ? 'next' : kind === 'into' ? 'stepIn' : 'stepOut'
    await this.request(command, { threadId })
  }

  private async startTransport(): Promise<void> {
    const server = resolveServer(this.config)
    const command = resolveAdapterCommand(this.config, this.options.getWorkspaceRoot())
    if (PYTHON_TYPES.has(this.config.type) && command) this.pythonInterpreter = command.command
    if (!command && !server) {
      throw new Error(
        `No debug adapter is configured for type "${this.config.type}". Add "debugServer" or "adapterCommand" to the launch configuration, or install an extension that provides this debugger.`,
      )
    }
    if (server) {
      await this.connectSocket(server.host, server.port)
      return
    }
    if (command) {
      this.spawnAdapter(command.command, command.args)
      return
    }
    throw new Error('Unable to start the debug adapter.')
  }

  private spawnAdapter(command: string, args: string[]): void {
    const root = this.options.getWorkspaceRoot()
    const cwd = this.config.cwd ? path.resolve(expand(String(this.config.cwd), root)) : root ?? process.cwd()
    this.options.log(`Starting debug adapter: ${command} ${args.join(' ')}`)
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...(this.envFromConfig() as NodeJS.ProcessEnv) },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = child
    child.stdout.on('data', (chunk: Buffer) => this.handleChunk(chunk))
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString()
      if (text.trim()) this.options.emit({ type: 'output', category: 'stderr', text })
      if (/no module named ['"]?debugpy/i.test(text)) {
        this.options.emit({
          type: 'error',
          message:
            'The Python debugger requires the "debugpy" package. Install it with: python -m pip install debugpy',
        })
      }
    })
    child.on('error', (error) => {
      this.options.emit({ type: 'error', message: `Could not start the debug adapter: ${error.message}` })
      void this.finish('failed')
    })
    child.on('exit', (code) => {
      if (!this.ended) void this.finish(`adapter exited with code ${code ?? 0}`)
    })
  }

  private async connectSocket(host: string, port: number): Promise<void> {
    const deadline = Date.now() + 12_000
    let lastError: Error | null = null
    while (Date.now() < deadline) {
      try {
        this.socket = await new Promise<net.Socket>((resolve, reject) => {
          const socket = net.createConnection({ host, port })
          socket.setNoDelay(true)
          socket.once('connect', () => resolve(socket))
          socket.once('error', (error) => {
            socket.destroy()
            reject(error)
          })
        })
        break
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error))
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
    }
    if (!this.socket) {
      throw new Error(
        `Could not connect to the debug adapter at ${host}:${port}${lastError ? ` (${lastError.message})` : ''}.`,
      )
    }
    const socket = this.socket
    socket.on('data', (chunk) => this.handleChunk(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    socket.on('error', () => {
      if (!this.ended) this.options.emit({ type: 'error', message: 'The debug adapter connection failed.' })
    })
    socket.on('close', () => {
      if (!this.ended) void this.finish('disconnected')
    })
    this.options.log(`Connected to debug adapter at ${host}:${port}`)
  }

  private async initialize(): Promise<void> {
    const response = await this.request<{ [key: string]: unknown }>(
      'initialize',
      {
        clientID: 'nova-code',
        clientName: 'Nova Code',
        adapterID: this.config.type,
        locale: 'en-US',
        linesStartAt1: true,
        columnsStartAt1: true,
        pathFormat: 'path',
        supportsVariableType: true,
        supportsVariablePaging: true,
        supportsRunInTerminalRequest: true,
        supportsMemoryReferences: false,
        supportsInvalidatedEvent: true,
        supportsProgressReporting: true,
        supportsANSIStyling: false,
      },
      DEFAULT_TIMEOUT,
    )
    this.capabilities = response
    this.info.supportsFunctionBreakpoints = response.supportsFunctionBreakpoints === true
    this.info.supportsConditionalBreakpoints = response.supportsConditionalBreakpoints !== false
    this.options.emit({ type: 'state', session: { ...this.info } })
    const rawFilters = response.exceptionBreakpointFilters
    if (Array.isArray(rawFilters)) {
      this.exceptionFilterList = rawFilters
        .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object')
        .map((entry) => ({
          filter: String(entry.filter ?? ''),
          label: String(entry.label ?? entry.filter ?? 'Exceptions'),
          description: typeof entry.description === 'string' ? entry.description : undefined,
          default: entry.default === true,
        }))
        .filter((entry) => entry.filter.length > 0)
      if (!this.hasExplicitFilters) {
        const defaults = this.exceptionFilterList.filter((entry) => entry.default).map((entry) => entry.filter)
        this.exceptionFilters = defaults
      }
      if (this.exceptionFilterList.length > 0) {
        this.options.emit({
          type: 'exceptionFilters',
          filters: this.exceptionFilterList,
          active: this.exceptionFilters,
        })
      }
    }
    if (!this.initialized) {
      await this.waitForInitialized(5000)
    }
  }

  private waitForInitialized(timeout: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(), timeout)
      this.initializedWaiters.push(() => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  private sendLaunch(): void {
    const command = this.config.request === 'attach' ? 'attach' : 'launch'
    const args = this.launchArguments()
    void this.request(command, args, LAUNCH_TIMEOUT).catch((error) => {
      if (this.ended || this.stopping) return
      this.options.emit({ type: 'error', message: error.message })
      void this.finish('failed')
    })
  }

  private launchArguments(): Record<string, unknown> {
    const root = this.options.getWorkspaceRoot()
    const args: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(this.config)) {
      if (key === 'name' || key === 'type' || key === 'request') continue
      if (
        key === 'debugServer' ||
        key === 'adapterCommand' ||
        key === 'debugAdapterExecutable' ||
        key === 'adapterProcess' ||
        key === 'preLaunchTask' ||
        key === 'postDebugTask'
      ) {
        continue
      }
      args[key] = typeof value === 'string' ? expand(value, root) : value
    }
    args.name = this.config.name
    args.type = this.config.type
    args.request = this.config.request ?? 'launch'
    if (this.config.program) {
      args.program = resolvePath(String(this.config.program), root)
    }
    if (this.config.cwd) args.cwd = resolvePath(String(this.config.cwd), root)
    if (args.console === undefined) args.console = 'internalConsole'
    if (args.redirectOutput === undefined) args.redirectOutput = true
    if (PYTHON_TYPES.has(this.config.type)) {
      if (args.justMyCode === undefined) args.justMyCode = true
      const interpreter =
        this.pythonInterpreter ||
        (typeof this.config.pythonPath === 'string' && this.config.pythonPath) ||
        (typeof this.config.runtimeExecutable === 'string' && this.config.runtimeExecutable)
      if (interpreter) args.pythonPath = expand(String(interpreter), root)
    }
    return args
  }

  private async applyInitialBreakpoints(): Promise<void> {
    for (const [file, breakpoints] of this.breakpointsByFile) {
      if (breakpoints.length === 0) continue
      await this.setBreakpoints(file, breakpoints)
    }
  }

  async updateExceptionFilters(filters: string[]): Promise<void> {
    this.exceptionFilters = [...filters]
    if (!this.adapterReady || this.ended) return
    await this.setExceptionBreakpoints()
    if (this.exceptionFilterList.length > 0) {
      this.options.emit({
        type: 'exceptionFilters',
        filters: this.exceptionFilterList,
        active: this.exceptionFilters,
      })
    }
  }

  private async setExceptionBreakpoints(): Promise<void> {
    const filters = this.exceptionFilters
    try {
      await this.request('setExceptionBreakpoints', { filters }, 5000)
    } catch {
      /* The adapter may not support exception breakpoints. */
    }
  }

  private async configurationDone(): Promise<void> {
    if (this.capabilities.supportsConfigurationDoneRequest === false) return
    await this.request('configurationDone', {}, 30_000).catch(() => undefined)
  }

  private async threadIdForRequest(): Promise<number | null> {
    if (this.stoppedThreadId !== null && this.info.state === 'paused') return this.stoppedThreadId
    if (this.lastThreadId !== null) return this.lastThreadId
    try {
      const response = await this.request<{ threads?: { id: number }[] }>('threads', {})
      const id = response.threads?.[0]?.id ?? null
      if (id !== null) this.lastThreadId = id
      return id
    } catch {
      return null
    }
  }

  private handleChunk(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk])
    for (;;) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n')
      if (headerEnd === -1) return
      const header = this.buffer.subarray(0, headerEnd).toString('ascii')
      const match = /content-length:\s*(\d+)/i.exec(header)
      if (!match) {
        this.buffer = this.buffer.subarray(headerEnd + 4)
        continue
      }
      const length = Number(match[1])
      const start = headerEnd + 4
      if (this.buffer.length < start + length) return
      const body = this.buffer.subarray(start, start + length).toString('utf8')
      this.buffer = this.buffer.subarray(start + length)
      try {
        this.handleMessage(JSON.parse(body) as DapMessage)
      } catch {
        /* Ignore malformed adapter output. */
      }
    }
  }

  private handleMessage(message: DapMessage): void {
    if (message.type === 'response') {
      const pending = message.request_seq !== undefined ? this.pending.get(message.request_seq) : undefined
      if (!pending) return
      this.pending.delete(message.request_seq!)
      clearTimeout(pending.timer)
      if (message.success === false) {
        pending.reject(new Error(message.message || `The debug adapter rejected ${message.command ?? 'the request'}.`))
      } else {
        pending.resolve(message.body ?? {})
      }
      return
    }
    if (message.type === 'event' && message.event) {
      void this.handleEvent(message.event, message.body ?? {})
      return
    }
    if (message.type === 'request' && message.command) {
      this.respondToReverseRequest(message)
    }
  }

  private respondToReverseRequest(message: DapMessage): void {
    if (message.command === 'runInTerminal') {
      void this.runInTerminal(message)
      return
    }
    this.writeMessage({
      seq: ++this.seq,
      type: 'response',
      request_seq: message.seq,
      command: message.command,
      success: false,
      message: `Nova Code does not support the "${message.command}" reverse request.`,
    })
  }

  /**
   * Runs a program the adapter asked us to host in a terminal, streaming its
   * output to the debug console. debugpy uses this for "integratedTerminal".
   */
  private async runInTerminal(message: DapMessage): Promise<void> {
    const args = (message.arguments ?? {}) as {
      args?: string[]
      cwd?: string
      env?: Record<string, string | null>
    }
    const argv = Array.isArray(args.args) ? args.args.map(String) : []
    const fail = (reason: string): void => {
      this.writeMessage({
        seq: ++this.seq,
        type: 'response',
        request_seq: message.seq,
        command: message.command,
        success: false,
        message: reason,
      })
    }
    if (argv.length === 0) {
      fail('No command was supplied to runInTerminal.')
      return
    }
    const root = this.options.getWorkspaceRoot()
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(args.env ?? {})) {
      if (value !== null && value !== undefined) env[key] = String(value)
    }
    try {
      const child = spawn(argv[0], argv.slice(1), {
        cwd: args.cwd ? path.resolve(args.cwd) : root ?? process.cwd(),
        env: { ...process.env, ...env } as NodeJS.ProcessEnv,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      this.terminals.add(child)
      const flush = (): void => {
        this.terminals.delete(child)
      }
      child.stdout?.on('data', (chunk: Buffer) => {
        this.emitOutput('stdout', chunk.toString(), 'terminal')
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        this.emitOutput('stderr', chunk.toString(), 'terminal')
      })
      child.on('error', (error) => {
        flush()
        this.options.emit({ type: 'error', message: `Failed to run ${argv[0]}: ${error.message}` })
      })
      child.on('exit', () => {
        flush()
        this.flushOutput()
      })
      this.writeMessage({
        seq: ++this.seq,
        type: 'response',
        request_seq: message.seq,
        command: message.command,
        success: true,
        body: { processId: child.pid ?? 0, shellProcessId: child.pid ?? 0 },
      })
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error))
    }
  }

  private async handleEvent(event: string, body: Record<string, unknown>): Promise<void> {
    switch (event) {
      case 'initialized': {
        this.initialized = true
        for (const resolve of this.initializedWaiters.splice(0)) resolve()
        break
      }
      case 'capabilities': {
        this.capabilities = { ...this.capabilities, ...body }
        break
      }
      case 'stopped': {
        this.flushOutput()
        const reason = String(body.reason ?? 'other')
        const threadId = typeof body.threadId === 'number' ? body.threadId : this.lastThreadId
        if (threadId !== null) {
          this.lastThreadId = threadId
          this.stoppedThreadId = threadId
        }
        const hit = Array.isArray(body.hitBreakpointIds) ? body.hitBreakpointIds.map(String) : []
        if (this.config.stopOnEntry !== true && reason === 'entry' && hit.length === 0) {
          await this.continue().catch(() => undefined)
          return
        }
        this.info.state = 'paused'
        this.options.emit({ type: 'state', session: { ...this.info } })
        let frames: DebugStackFrame[] = []
        if (threadId !== null) {
          frames = await this.stackFrames(threadId)
        }
        this.options.emit({
          type: 'paused',
          reason,
          description: describeStop(reason, body),
          frames,
          hitBreakpointIds: hit,
        })
        break
      }
      case 'continued': {
        this.flushOutput()
        this.stoppedThreadId = null
        this.info.state = 'running'
        this.options.emit({ type: 'state', session: { ...this.info } })
        this.options.emit({ type: 'resumed' })
        break
      }
      case 'thread': {
        const reason = String(body.reason ?? '')
        const threadId = typeof body.threadId === 'number' ? body.threadId : null
        if (threadId !== null && (reason === 'started' || reason === 'exited')) {
          this.lastThreadId = threadId
        }
        break
      }
      case 'output': {
        const category = String(body.category ?? 'console')
        if (category === 'telemetry') break
        const text = String(body.output ?? '')
        if (!text) break
        if (category === 'stderr') this.emitOutput('stderr', text)
        else if (category === 'stdout') this.emitOutput('stdout', text)
        else this.emitOutput('console', text)
        break
      }
      case 'breakpoint': {
        const breakpoint = body.breakpoint as { id?: number; verified?: boolean; line?: number } | undefined
        if (breakpoint?.id === undefined) break
        for (const [file, list] of this.breakpointsByFile) {
          const index = list.findIndex((item) => item.id === String(breakpoint.id))
          if (index === -1) continue
          const next = list.map((item, itemIndex) =>
            itemIndex === index
              ? { ...item, verified: breakpoint.verified === true, line: breakpoint.line ?? item.line }
              : item,
          )
          this.breakpointsByFile.set(file, next)
          this.options.emit({ type: 'breakpoints', path: file, breakpoints: next })
          break
        }
        break
      }
      case 'exited': {
        const code = body.exitCode
        if (code !== undefined) this.options.log(`Debuggee exited with code ${String(code)}`)
        break
      }
      case 'terminated': {
        this.flushOutput()
        if (!this.ended && !this.stopping) await this.finish('exited')
        break
      }
      default:
        break
    }
  }

  private async stackFrames(threadId: number): Promise<DebugStackFrame[]> {
    try {
      const response = await this.request<{ stackFrames?: DapStackFrame[] }>('stackTrace', {
        threadId,
        startFrame: 0,
        levels: Number(this.config.stackTraceLevels) || 24,
      })
      return (response.stackFrames ?? []).map((frame) => ({
        id: frame.id,
        name: frame.name,
        path: frame.source?.path,
        line: frame.line ?? 1,
        column: frame.column ?? 1,
      }))
    } catch {
      return []
    }
  }

  /**
   * debugpy may stream the same program output both through the terminal we
   * host and as DAP output events. Completed lines seen from the terminal are
   * suppressed when they arrive again from the adapter.
   */
  private emitOutput(
    category: 'stdout' | 'stderr' | 'console',
    text: string,
    source: 'terminal' | 'adapter' = 'adapter',
  ): void {
    const combined = this.outputBuffers[category] + text
    const lastNewline = combined.lastIndexOf('\n')
    if (lastNewline === -1) {
      this.outputBuffers[category] = combined
      return
    }
    const ready = combined.slice(0, lastNewline + 1)
    this.outputBuffers[category] = combined.slice(lastNewline + 1)
    const now = Date.now()
    for (const [key, entry] of this.recentTerminalOutput) {
      if (now - entry.time > 3000) this.recentTerminalOutput.delete(key)
    }
    let output = ''
    for (const line of ready.split(/(?<=\n)/)) {
      const key = line.replace(/\r/g, '').trimEnd()
      if (key) {
        const entry = this.recentTerminalOutput.get(key)
        if (source === 'terminal') {
          this.recentTerminalOutput.set(key, { count: (entry?.count ?? 0) + 1, time: now })
        } else if (entry && entry.count > 0) {
          entry.count -= 1
          if (entry.count === 0) this.recentTerminalOutput.delete(key)
          continue
        }
      }
      output += line
    }
    if (output) this.options.emit({ type: 'output', category, text: output })
  }

  private flushOutput(): void {
    for (const category of ['stdout', 'stderr', 'console'] as const) {
      const pending = this.outputBuffers[category]
      if (!pending) continue
      this.outputBuffers[category] = ''
      this.options.emit({ type: 'output', category, text: pending })
    }
  }

  private request<T = Record<string, unknown>>(
    command: string,
    args: Record<string, unknown>,
    timeout = DEFAULT_TIMEOUT,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.ended) {
        reject(new Error('There is no active debug session.'))
        return
      }
      const id = ++this.seq
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`${command} timed out.`))
      }, timeout)
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      })
      try {
        this.writeMessage({ seq: id, type: 'request', command, arguments: args })
      } catch (error) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  private writeMessage(message: Record<string, unknown>): void {
    const body = JSON.stringify(message)
    const frame = `Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`
    if (this.child) {
      this.child.stdin.write(frame)
    } else if (this.socket) {
      this.socket.write(frame)
    } else {
      throw new Error('The debug adapter is not connected.')
    }
  }

  private envFromConfig(): Record<string, string> {
    const root = this.options.getWorkspaceRoot()
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(this.config.env ?? {})) {
      if (value === null) continue
      env[key] = expand(String(value), root)
    }
    return env
  }

  private async finish(reason: string): Promise<void> {
    if (this.ended || this.stopping) return
    this.ended = true
    this.flushOutput()
    this.rejectPending('The debug session ended.')
    this.disposeTransport()
    this.options.emit({ type: 'stopped', reason })
    this.options.onFinish?.()
  }

  private rejectPending(message: string): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error(message))
    }
    this.pending.clear()
  }

  private disposeTransport(): void {
    for (const terminal of this.terminals) {
      try {
        terminal.kill()
      } catch {
        /* ignore */
      }
    }
    this.terminals.clear()
    if (this.child) {
      const child = this.child
      this.child = null
      try {
        child.stdin.end()
      } catch {
        /* Ignore stream teardown failures. */
      }
      if (!child.killed) {
        try {
          child.kill()
        } catch {
          /* The adapter may already have exited. */
        }
      }
    }
    if (this.socket) {
      const socket = this.socket
      this.socket = null
      try {
        socket.destroy()
      } catch {
        /* Ignore socket teardown failures. */
      }
    }
  }
}

function resolveAdapterCommand(
  config: DebugLaunchConfig,
  root: string | null,
): { command: string; args: string[] } | null {
  if (PYTHON_TYPES.has(config.type)) {
    return { command: resolvePythonInterpreter(config, root), args: ['-m', 'debugpy.adapter'] }
  }
  const raw =
    config.adapterCommand ?? config.debugAdapterExecutable ?? config.adapterProcess ?? config.adapter ?? null
  if (typeof raw === 'string' && raw.trim()) {
    const parts = splitCommand(raw)
    if (parts.length > 0) return { command: parts[0], args: parts.slice(1) }
  }
  if (Array.isArray(raw) && raw.length > 0) {
    return { command: String(raw[0]), args: raw.slice(1).map(String) }
  }
  return null
}

function filtersFromConfig(config: DebugLaunchConfig): string[] {
  const raw = config.exceptions ?? config.exceptionBreakpoints
  if (Array.isArray(raw)) return raw.map(String)
  if (typeof raw === 'string' && raw !== 'none') return [raw]
  if (raw === 'none') return []
  return []
}

function resolvePythonInterpreter(config: DebugLaunchConfig, root: string | null): string {
  const configured =
    (typeof config.pythonPath === 'string' && config.pythonPath) ||
    (typeof config.runtimeExecutable === 'string' && config.runtimeExecutable)
  if (configured) return expand(configured, root)
  const virtualEnv = process.env.VIRTUAL_ENV
  const candidates: string[] = []
  if (virtualEnv) {
    candidates.push(
      process.platform === 'win32'
        ? path.join(virtualEnv, 'Scripts', 'python.exe')
        : path.join(virtualEnv, 'bin', 'python3'),
    )
  }
  if (root) {
    const names = ['.venv', 'venv', 'env']
    for (const name of names) {
      candidates.push(
        process.platform === 'win32'
          ? path.join(root, name, 'Scripts', 'python.exe')
          : path.join(root, name, 'bin', 'python3'),
      )
      if (process.platform !== 'win32') candidates.push(path.join(root, name, 'bin', 'python'))
    }
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate
    } catch {
      /* Ignore unreadable paths. */
    }
  }
  return 'python'
}

function resolveServer(config: DebugLaunchConfig): { host: string; port: number } | null {
  const debugServer = config.debugServer
  if (typeof debugServer === 'number' && debugServer > 0) {
    return { host: config.host ?? '127.0.0.1', port: debugServer }
  }
  if (typeof debugServer === 'string' && debugServer.trim()) {
    const value = debugServer.trim()
    const [host, port] = value.includes(':') ? value.split(':') : ['127.0.0.1', value]
    const parsed = Number(port)
    if (parsed > 0) return { host: host || '127.0.0.1', port: parsed }
  }
  const connect = config.connect as { host?: string; port?: number } | undefined
  if (connect && Number(connect.port) > 0) {
    return { host: connect.host ?? '127.0.0.1', port: Number(connect.port) }
  }
  if (config.request === 'attach' && Number(config.port) > 0) {
    return { host: config.host ?? '127.0.0.1', port: Number(config.port) }
  }
  return null
}

function splitCommand(value: string): string[] {
  const parts: string[] = []
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g
  for (const match of value.matchAll(pattern)) {
    parts.push(match[1] ?? match[2] ?? match[3])
  }
  return parts.filter(Boolean)
}

function resolvePath(value: string, root: string | null): string {
  const expanded = expand(value, root)
  return path.isAbsolute(expanded) ? expanded : path.resolve(root ?? process.cwd(), expanded)
}

function expand(value: string, root: string | null): string {
  const expanded = root
    ? value.replace(/\$\{workspaceFolder\}/g, root).replace(/\$\{workspaceRoot\}/g, root)
    : value
  return expanded.replace(/\$\{env:([^}]+)\}/g, (_match, name: string) => process.env[name] ?? '')
}

function describeStop(reason: string, body: Record<string, unknown>): string | undefined {
  if (typeof body.description === 'string') return body.description
  if (typeof body.text === 'string') return body.text
  switch (reason) {
    case 'exception':
      return 'Paused on exception'
    case 'breakpoint':
      return 'Paused on breakpoint'
    case 'step':
      return 'Paused after stepping'
    case 'entry':
      return 'Paused on entry'
    case 'pause':
      return 'Paused'
    default:
      return undefined
  }
}
