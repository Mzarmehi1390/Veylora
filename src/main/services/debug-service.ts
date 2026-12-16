import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { BrowserWindow } from 'electron'
import type {
  DebugBreakpoint,
  DebugEvaluateResult,
  DebugEvent,
  DebugLaunchConfig,
  DebugScope,
  DebugSessionInfo,
  DebugStackFrame,
  DebugVariable,
} from '../../shared/types'
import { DapSession } from './dap-client'
import { buildCdpBreakpointCondition } from './cdp-breakpoints'

interface DebugServiceOptions {
  getWindow: () => BrowserWindow | null
  getWorkspaceRoot: () => string | null
  onLog?: (message: string, level: 'info' | 'error') => void
}

interface WebSocketLike {
  readyState: number
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: (() => void) | null
  onclose: (() => void) | null
  send(data: string): void
  close(code?: number, reason?: string): void
}

type WebSocketConstructor = new (url: string) => WebSocketLike

interface CdpRemoteObject {
  type?: string
  subtype?: string
  value?: unknown
  unserializableValue?: string
  description?: string
  objectId?: string
  preview?: {
    overflow?: boolean
    properties?: { name: string; type: string; value?: string; subtype?: string }[]
  }
}

interface CdpProperty {
  name: string
  enumerable?: boolean
  value?: CdpRemoteObject
  get?: CdpRemoteObject
  set?: CdpRemoteObject
  symbol?: CdpRemoteObject
  isOwn?: boolean
}

interface CdpScope {
  type: string
  object: CdpRemoteObject
  name?: string
  expensive?: boolean
}

interface CdpCallFrame {
  callFrameId: string
  functionName: string
  url?: string
  location: { scriptId: string; lineNumber: number; columnNumber: number }
  scopeChain: CdpScope[]
}

interface CdpMessage {
  id?: number
  method?: string
  params?: Record<string, unknown>
  result?: Record<string, unknown>
  error?: { code: number; message: string }
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface RefEntry {
  objectId: string
}

interface DebugSession {
  id: string
  info: DebugSessionInfo
  config: DebugLaunchConfig
  socket: WebSocketLike | null
  child: ChildProcessWithoutNullStreams | null
  seq: number
  pending: Map<number, PendingRequest>
  scripts: Map<string, string>
  appliedBreakpoints: Map<string, string[]>
  appliedFunctionBreakpoints: Map<string, string>
  callFrames: CdpCallFrame[]
  refs: Map<number, RefEntry>
  nextRef: number
  entryPauseHandled: boolean
  ended: boolean
  stderrBuffer: string
  mainContextId: number | null
}

const INSPECTOR_TIMEOUT = 20_000
const REQUEST_TIMEOUT = 20_000

/**
 * A built-in Node.js debugger speaking the Chrome DevTools Protocol to Node's
 * inspector. It supports launch/attach launch configurations, line breakpoints,
 * stepping, call stacks, scopes, variables, watch expressions and REPL
 * evaluation. Other debug types are rejected with an actionable message.
 */
export class DebugService {
  private session: DebugSession | null = null
  private dap: DapSession | null = null
  private breakpoints = new Map<string, DebugBreakpoint[]>()
  private lastStart: {
    config: DebugLaunchConfig
    breakpoints: Record<string, DebugBreakpoint[]>
    functionBreakpoints: string[]
  } | null = null
  private exceptionFilters: string[] | null = null
  private functionBreakpoints: string[] = []

  constructor(private readonly options: DebugServiceOptions) {}

  getSession(): DebugSessionInfo | null {
    return this.session?.info ?? this.dap?.info ?? null
  }

  async start(
    config: DebugLaunchConfig,
    breakpoints: Record<string, DebugBreakpoint[]> = {},
    functionBreakpoints: string[] = [],
  ): Promise<DebugSessionInfo> {
    await this.stop()
    if (!config.name) config = { ...config, name: 'Debug' }
    this.functionBreakpoints = [...functionBreakpoints]
    this.lastStart = { config, breakpoints, functionBreakpoints: [...functionBreakpoints] }
    this.breakpoints = new Map(Object.entries(breakpoints))

    const type = normalizeType(config.type)
    if (type !== 'node') {
      return this.startDap(config, breakpoints)
    }

    const session: DebugSession = {
      id: randomUUID(),
      info: {
        id: '',
        name: config.name,
        type: config.type,
        request: config.request ?? 'launch',
        state: 'starting',
        program: config.program,
        cwd: config.cwd ?? this.options.getWorkspaceRoot() ?? undefined,
        supportsFunctionBreakpoints: true,
        supportsConditionalBreakpoints: true,
      },
      config,
      socket: null,
      child: null,
      seq: 0,
      pending: new Map(),
      scripts: new Map(),
      appliedBreakpoints: new Map(),
      appliedFunctionBreakpoints: new Map(),
      callFrames: [],
      refs: new Map(),
      nextRef: 0,
      entryPauseHandled: false,
      ended: false,
      stderrBuffer: '',
      mainContextId: null,
    }
    session.info.id = session.id
    this.session = session
    this.emit({ type: 'state', session: { ...session.info } })
    this.emit({
      type: 'exceptionFilters',
      filters: [
        { filter: 'uncaught', label: 'Uncaught Exceptions', default: true },
        { filter: 'caught', label: 'Caught Exceptions' },
      ],
      active: this.exceptionFilters ?? ['uncaught'],
    })

    try {
      const url =
        config.request === 'attach'
          ? await this.discoverInspector(config)
          : await this.launchNode(session, config)
      await this.connect(session, url)
      if (session.info.state !== 'paused') {
        session.info.state = 'running'
        this.emit({ type: 'state', session: { ...session.info } })
      }
      return { ...session.info }
    } catch (error) {
      if (this.session === session) this.session = null
      await this.disposeSession(session, false)
      this.emit({ type: 'stopped', reason: 'failed' })
      throw new Error(error instanceof Error ? error.message : String(error))
    }
  }

  private async startDap(
    config: DebugLaunchConfig,
    breakpoints: Record<string, DebugBreakpoint[]>,
  ): Promise<DebugSessionInfo> {
    const dap = new DapSession(config, breakpoints, {
      getWorkspaceRoot: () => this.options.getWorkspaceRoot(),
      emit: (event) => this.emit(event),
      log: (message) => this.log(message),
      initialExceptionFilters: this.exceptionFilters ?? undefined,
      initialFunctionBreakpoints: this.functionBreakpoints,
      onFinish: () => {
        if (this.dap === dap) this.dap = null
      },
    })
    this.dap = dap
    try {
      return await dap.start()
    } catch (error) {
      if (this.dap === dap) this.dap = null
      dap.dispose()
      this.emit({ type: 'stopped', reason: 'failed' })
      throw new Error(error instanceof Error ? error.message : String(error))
    }
  }

  async stop(): Promise<void> {
    const dap = this.dap
    if (dap) {
      this.dap = null
      await dap.stop()
      this.emit({ type: 'stopped', reason: 'stopped' })
      this.log('Debug session stopped')
      return
    }
    const session = this.session
    if (!session) return
    this.session = null
    await this.disposeSession(session, true)
    this.emit({ type: 'stopped', reason: 'stopped' })
    this.log('Debug session stopped')
  }

  async restart(): Promise<void> {
    const last = this.lastStart
    if (!last) {
      throw new Error('There is no debug session to restart.')
    }
    await this.stop()
    await this.start(last.config, Object.fromEntries(this.breakpoints), last.functionBreakpoints)
  }

  async continue(): Promise<void> {
    if (this.dap) return this.dap.continue()
    await this.request(this.requireSession(), 'Debugger.resume')
  }

  async pause(): Promise<void> {
    if (this.dap) return this.dap.pause()
    await this.request(this.requireSession(), 'Debugger.pause')
  }

  async step(kind: 'over' | 'into' | 'out'): Promise<void> {
    if (this.dap) return this.dap.step(kind)
    const session = this.requireSession()
    const method =
      kind === 'over' ? 'Debugger.stepOver' : kind === 'into' ? 'Debugger.stepInto' : 'Debugger.stepOut'
    await this.request(session, method)
  }

  async setBreakpoints(file: string, breakpoints: DebugBreakpoint[]): Promise<DebugBreakpoint[]> {
    this.breakpoints.set(file, breakpoints)
    if (this.dap) return this.dap.setBreakpoints(file, breakpoints)
    const session = this.session
    if (!session || session.ended) return breakpoints
    return this.applyBreakpoints(session, file, breakpoints)
  }

  async setFunctionBreakpoints(names: string[]): Promise<void> {
    this.functionBreakpoints = [...names]
    if (this.lastStart) this.lastStart.functionBreakpoints = [...names]
    if (this.dap) {
      await this.dap.setFunctionBreakpoints(names)
      return
    }
    const session = this.session
    if (session && !session.ended) await this.applyFunctionBreakpoints(session)
  }

  async setExceptionBreakpoints(filters: string[]): Promise<void> {
    this.exceptionFilters = [...filters]
    if (this.dap) {
      await this.dap.updateExceptionFilters(filters)
      return
    }
    const session = this.session
    if (!session || session.ended) return
    await this.request(session, 'Debugger.setPauseOnExceptions', {
      state: cdpPauseState(filters),
    }).catch(() => undefined)
  }

  async scopes(frameId: number): Promise<DebugScope[]> {
    if (this.dap) return this.dap.scopes(frameId)
    const session = this.requireSession()
    const frame = session.callFrames[frameId - 1]
    if (!frame) return []
    return frame.scopeChain.map((scope) => ({
      name: scopeLabel(scope.type, scope.name),
      variablesReference: this.addRef(session, scope.object.objectId),
      expensive: Boolean(scope.expensive),
    }))
  }

  async variables(variablesReference: number): Promise<DebugVariable[]> {
    if (this.dap) return this.dap.variables(variablesReference)
    const session = this.requireSession()
    const entry = session.refs.get(variablesReference)
    if (!entry) return []
    const response = await this.request<{ result?: CdpProperty[] }>(session, 'Runtime.getProperties', {
      objectId: entry.objectId,
      ownProperties: true,
      accessorPropertiesOnly: false,
      generatePreview: true,
      nonIndexedPropertiesOnly: false,
    })
    const properties = response.result ?? []
    return properties
      .filter((property) => property.enumerable !== false && !property.symbol)
      .map((property) => {
        if (!property.value && property.get) {
          return {
            name: property.name,
            value: '(getter)',
            type: 'accessor',
            variablesReference: 0,
          }
        }
        const value = property.value
        return {
          name: property.name,
          value: describeRemote(value),
          type: value?.type,
          variablesReference: value?.objectId ? this.addRef(session, value.objectId) : 0,
          evaluateName: property.name,
        }
      })
  }

  async evaluate(expression: string, frameId?: number): Promise<DebugEvaluateResult> {
    if (this.dap) return this.dap.evaluate(expression, frameId)
    const session = this.requireSession()
    try {
      let result: CdpRemoteObject | undefined
      if (frameId && session.callFrames[frameId - 1]) {
        const response = await this.request<{
          result?: CdpRemoteObject
          exceptionDetails?: { text?: string; exception?: CdpRemoteObject }
        }>(session, 'Debugger.evaluateOnCallFrame', {
          callFrameId: session.callFrames[frameId - 1].callFrameId,
          expression,
          generatePreview: true,
          includeCommandLineAPI: true,
          throwOnSideEffect: false,
          silent: false,
        })
        if (response.exceptionDetails) {
          return {
            ok: false,
            value: exceptionText(response.exceptionDetails),
          }
        }
        result = response.result
      } else {
        const response = await this.request<{
          result?: CdpRemoteObject
          exceptionDetails?: { text?: string; exception?: CdpRemoteObject }
        }>(session, 'Runtime.evaluate', {
          expression,
          generatePreview: true,
          includeCommandLineAPI: true,
          awaitPromise: true,
          silent: false,
        })
        if (response.exceptionDetails) {
          return {
            ok: false,
            value: exceptionText(response.exceptionDetails),
          }
        }
        result = response.result
      }
      return {
        ok: true,
        value: describeRemote(result),
        type: result?.type,
        variablesReference: result?.objectId ? this.addRef(session, result.objectId) : 0,
      }
    } catch (error) {
      return {
        ok: false,
        value: error instanceof Error ? error.message : String(error),
      }
    }
  }

  dispose(): void {
    const dap = this.dap
    this.dap = null
    dap?.dispose()
    const session = this.session
    this.session = null
    if (session) void this.disposeSession(session, true)
  }

  private async launchNode(session: DebugSession, config: DebugLaunchConfig): Promise<string> {
    const root = this.options.getWorkspaceRoot()
    const cwd = config.cwd ? expand(config.cwd, root) : config.program ? path.dirname(resolveProgram(config.program, root)) : root ?? process.cwd()
    const program = config.program ? resolveProgram(config.program, root) : null
    if (!program) {
      throw new Error('The launch configuration is missing a "program" entry.')
    }
    const runtime = config.runtimeExecutable ? expand(config.runtimeExecutable, root) : 'node'
    const host = config.host ?? '127.0.0.1'
    const port = Number(config.port) || 0
    const args = [
      ...(config.runtimeArgs ?? []).map((arg) => expand(String(arg), root)),
      `--inspect-brk=${host}:${port}`,
      program,
      ...(config.args ?? []).map((arg) => expand(String(arg), root)),
    ]
    const env: NodeJS.ProcessEnv = { ...process.env }
    for (const [key, value] of Object.entries(config.env ?? {})) {
      if (value === null) delete env[key]
      else env[key] = expand(String(value), root)
    }

    this.log(`Launching ${runtime} ${args.join(' ')}`)
    const child = spawn(runtime, args, {
      cwd,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    session.child = child

    child.stdout.on('data', (chunk: Buffer) => {
      this.emit({ type: 'output', category: 'stdout', text: chunk.toString() })
    })
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString()
      const clean = stripDebuggerBanner(text)
      if (clean) this.emit({ type: 'output', category: 'stderr', text: clean })
    })
    child.on('error', (error) => {
      if (session.ended) return
      this.emit({ type: 'error', message: `Could not start ${runtime}: ${error.message}` })
      void this.finishSession(session, 'failed')
    })
    child.on('exit', (code, signal) => {
      void this.finishSession(session, signal ? `signal ${signal}` : `exit code ${code ?? 0}`)
    })

    return new Promise<string>((resolvePromise, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        reject(
          new Error(
            `Timed out waiting for the Node inspector. Make sure "${runtime}" supports --inspect and the program starts.`,
          ),
        )
      }, INSPECTOR_TIMEOUT)
      const onData = (chunk: Buffer): void => {
        if (settled) return
        session.stderrBuffer = (session.stderrBuffer + chunk.toString()).slice(-8192)
        const match = session.stderrBuffer.match(/ws:\/\/[^\s"']+/)
        if (!match) return
        settled = true
        clearTimeout(timer)
        child.stderr.off('data', onData)
        resolvePromise(match[0])
      }
      child.stderr.on('data', onData)
      child.once('exit', (code) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        child.stderr.off('data', onData)
        reject(new Error(`The process exited before the debugger attached (code ${code ?? 0}).`))
      })
    })
  }

  private async discoverInspector(config: DebugLaunchConfig): Promise<string> {
    const host = config.host ?? (typeof config.address === 'string' ? config.address : '127.0.0.1')
    const port = Number(config.port) || 9229
    const endpoint = `http://${host}:${port}/json/list`
    let list: { webSocketDebuggerUrl?: string; type?: string }[]
    try {
      const response = await fetch(endpoint, { signal: AbortSignal.timeout(5000) })
      list = (await response.json()) as typeof list
    } catch (error) {
      throw new Error(
        `Could not reach the Node inspector at ${endpoint}. Start the target with --inspect and check the port. (${error instanceof Error ? error.message : String(error)})`,
      )
    }
    const target = list.find((entry) => typeof entry.webSocketDebuggerUrl === 'string')
    if (!target?.webSocketDebuggerUrl) {
      throw new Error(`No debuggable Node target was found at ${endpoint}.`)
    }
    return target.webSocketDebuggerUrl
  }

  private async connect(session: DebugSession, url: string): Promise<void> {
    const Socket = (globalThis as { WebSocket?: WebSocketConstructor }).WebSocket
    if (!Socket) {
      throw new Error('This Electron runtime does not expose the WebSocket API required by the debugger.')
    }
    const socket = new Socket(url)
    session.socket = socket
    socket.onmessage = (event) => this.handleMessage(session, event.data)
    socket.onclose = () => {
      if (!session.ended) void this.finishSession(session, 'disconnected')
    }
    socket.onerror = () => {
      if (!session.ended) this.emit({ type: 'error', message: 'The debugger connection reported an error.' })
    }

    await new Promise<void>((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('Timed out connecting to the debugger WebSocket.'))
      }, 10_000)
      socket.onopen = () => {
        clearTimeout(timer)
        resolvePromise()
      }
      socket.onerror = () => {
        clearTimeout(timer)
        reject(new Error('Could not connect to the debugger WebSocket.'))
      }
      socket.onclose = () => {
        clearTimeout(timer)
        reject(new Error('The debugger WebSocket closed before it was ready.'))
      }
    })
    socket.onerror = null
    socket.onclose = () => {
      if (!session.ended) void this.finishSession(session, 'disconnected')
    }

    await this.request(session, 'Runtime.enable')
    await this.request(session, 'Debugger.enable')
    await this.request(session, 'Debugger.setAsyncCallStackDepth', { maxDepth: 32 })
    await this.request(session, 'Debugger.setPauseOnExceptions', {
      state: cdpPauseState(this.exceptionFilters ?? ['uncaught']),
    })

    for (const [file, breakpoints] of this.breakpoints) {
      if (breakpoints.length > 0) await this.applyBreakpoints(session, file, breakpoints)
    }
    await this.applyFunctionBreakpoints(session)

    try {
      await this.request(session, 'Runtime.runIfWaitingForDebugger')
    } catch {
      // Attach sessions are usually already running.
    }
  }

  private async applyBreakpoints(
    session: DebugSession,
    file: string,
    breakpoints: DebugBreakpoint[],
  ): Promise<DebugBreakpoint[]> {
    const url = pathToFileURL(file).href
    const previous = session.appliedBreakpoints.get(url) ?? []
    for (const breakpointId of previous) {
      await this.request(session, 'Debugger.removeBreakpoint', { breakpointId }).catch(() => undefined)
    }
    session.appliedBreakpoints.delete(url)

    const assigned: string[] = []
    const resolved: DebugBreakpoint[] = []
    for (const breakpoint of breakpoints) {
      if (breakpoint.enabled === false) {
        resolved.push({ ...breakpoint, verified: false })
        continue
      }
      try {
        const response = await this.request<{
          breakpointId: string
          locations?: { lineNumber: number; columnNumber: number }[]
        }>(session, 'Debugger.setBreakpointByUrl', {
          url,
          lineNumber: Math.max(0, breakpoint.line - 1),
          columnNumber: breakpoint.column ? Math.max(0, breakpoint.column - 1) : 0,
          condition: buildCdpBreakpointCondition(breakpoint),
        })
        assigned.push(response.breakpointId)
        resolved.push({
          ...breakpoint,
          id: response.breakpointId,
          verified: Array.isArray(response.locations) && response.locations.length > 0,
        })
      } catch {
        resolved.push({ ...breakpoint, verified: false })
      }
    }
    session.appliedBreakpoints.set(url, assigned)
    this.emit({ type: 'breakpoints', path: file, breakpoints: resolved })
    return resolved
  }

  /**
   * Resolves function breakpoint names in the running program and installs
   * `Debugger.setBreakpointOnFunctionCall` breakpoints. Names that are not yet
   * in scope stay pending and are retried on the next pause.
   */
  private hasResolvedFunctionBreakpoint(session: DebugSession, name: string): boolean {
    return session.appliedFunctionBreakpoints.has(name)
  }

  private async applyFunctionBreakpoints(session: DebugSession): Promise<void> {
    if (session.ended) return
    // Drop breakpoints whose names are no longer configured.
    for (const [name, breakpointId] of [...session.appliedFunctionBreakpoints]) {
      if (this.functionBreakpoints.includes(name)) continue
      await this.request(session, 'Debugger.removeBreakpoint', { breakpointId }).catch(() => undefined)
      session.appliedFunctionBreakpoints.delete(name)
    }

    const pending = this.functionBreakpoints.filter(
      (name) => !this.hasResolvedFunctionBreakpoint(session, name),
    )
    if (pending.length === 0) return
    await this.request(session, 'Runtime.releaseObjectGroup', {
      objectGroup: 'veylora-function-breakpoints',
    }).catch(() => undefined)
    for (const name of pending) {
      try {
        const frameId = session.callFrames[0]?.callFrameId
        const evaluated = frameId
          ? await this.request<{ result?: { objectId?: string; type?: string } }>(
              session,
              'Debugger.evaluateOnCallFrame',
              {
                callFrameId: frameId,
                expression: name,
                objectGroup: 'veylora-function-breakpoints',
                throwOnSideEffect: true,
              },
            )
          : await this.request<{ result?: { objectId?: string; type?: string } }>(
              session,
              'Runtime.evaluate',
              { expression: name, silent: true, objectGroup: 'veylora-function-breakpoints' },
            )
        const objectId = evaluated.result?.objectId
        if (!objectId) continue
        const response = await this.request<{ breakpointId?: string }>(
          session,
          'Debugger.setBreakpointOnFunctionCall',
          { objectId },
        )
        if (response.breakpointId) {
          session.appliedFunctionBreakpoints.set(name, response.breakpointId)
        }
      } catch {
        // The name is not defined yet; it is retried on the next pause.
      }
    }
  }

  private handleMessage(session: DebugSession, raw: unknown): void {
    let message: CdpMessage
    try {
      message = JSON.parse(dataToString(raw)) as CdpMessage
    } catch {
      return
    }
    if (typeof message.id === 'number') {
      const pending = session.pending.get(message.id)
      if (!pending) return
      session.pending.delete(message.id)
      clearTimeout(pending.timer)
      if (message.error) pending.reject(new Error(message.error.message))
      else pending.resolve(message.result ?? {})
      return
    }
    if (message.method) void this.handleEvent(session, message.method, message.params ?? {})
  }

  private async handleEvent(
    session: DebugSession,
    method: string,
    params: Record<string, unknown>,
  ): Promise<void> {
    switch (method) {
      case 'Runtime.executionContextCreated': {
        if (session.mainContextId === null) {
          const context = params.context as
            | { id?: number; auxData?: { isDefault?: boolean; type?: string } }
            | undefined
          if (context?.id !== undefined && (context.auxData?.isDefault !== false || context.auxData?.type === 'node')) {
            session.mainContextId = context.id
          }
        }
        break
      }
      case 'Runtime.executionContextDestroyed': {
        const id = Number(params.executionContextId)
        if (session.mainContextId === null || id === session.mainContextId) {
          await this.finishSession(session, 'exited')
        }
        break
      }
      case 'Debugger.scriptParsed': {
        const scriptId = String(params.scriptId ?? '')
        const url = typeof params.url === 'string' ? params.url : ''
        if (scriptId && url) session.scripts.set(scriptId, url)
        break
      }
      case 'Debugger.paused': {
        const callFrames = (params.callFrames as CdpCallFrame[] | undefined) ?? []
        const reason = String(params.reason ?? 'other')
        const hitBreakpoints = (params.hitBreakpoints as string[] | undefined) ?? []
        session.callFrames = callFrames
        session.refs.clear()
        session.nextRef = 0

        if (!session.entryPauseHandled) {
          session.entryPauseHandled = true
          const stopOnEntry = session.config.stopOnEntry === true
          if (!stopOnEntry && hitBreakpoints.length === 0 && reason !== 'exception' && reason !== 'promiseRejection') {
            await this.request(session, 'Debugger.resume').catch(() => undefined)
            return
          }
        }

        session.info.state = 'paused'
        this.emit({ type: 'state', session: { ...session.info } })
        this.emit({
          type: 'paused',
          reason,
          description: pauseDescription(reason, params.data),
          frames: callFrames.map((frame, index) => this.toFrame(session, frame, index)),
          hitBreakpointIds: hitBreakpoints,
        })
        if (this.functionBreakpoints.length > 0) void this.applyFunctionBreakpoints(session)
        break
      }
      case 'Debugger.resumed': {
        session.callFrames = []
        session.refs.clear()
        session.nextRef = 0
        if (!session.ended) {
          session.info.state = 'running'
          this.emit({ type: 'state', session: { ...session.info } })
        }
        this.emit({ type: 'resumed' })
        break
      }
      case 'Runtime.consoleAPICalled': {
        const args = (params.args as CdpRemoteObject[] | undefined) ?? []
        this.emit({
          type: 'output',
          category: 'console',
          text: `${args.map((arg) => describeRemote(arg, true)).join(' ')}\n`,
        })
        break
      }
      case 'Runtime.exceptionThrown': {
        const details = params.exceptionDetails as
          | { text?: string; exception?: CdpRemoteObject; lineNumber?: number }
          | undefined
        if (details) {
          this.emit({ type: 'output', category: 'stderr', text: `${exceptionText(details)}\n` })
        }
        break
      }
      default:
        break
    }
  }

  private toFrame(session: DebugSession, frame: CdpCallFrame, index: number): DebugStackFrame {
    let filePath: string | undefined
    const url = frame.url || session.scripts.get(frame.location.scriptId) || ''
    if (url.startsWith('file://')) {
      try {
        filePath = fileURLToPath(url)
      } catch {
        filePath = undefined
      }
    }
    return {
      id: index + 1,
      name: frame.functionName || '(anonymous)',
      path: filePath,
      line: frame.location.lineNumber + 1,
      column: frame.location.columnNumber + 1,
    }
  }

  private addRef(session: DebugSession, objectId: string | undefined): number {
    if (!objectId) return 0
    session.nextRef += 1
    session.refs.set(session.nextRef, { objectId })
    return session.nextRef
  }

  private request<T = Record<string, unknown>>(
    session: DebugSession,
    method: string,
    params?: Record<string, unknown>,
  ): Promise<T> {
    return new Promise<T>((resolvePromise, reject) => {
      if (!session.socket || session.ended) {
        reject(new Error('There is no active debug session.'))
        return
      }
      session.seq += 1
      const id = session.seq
      const timer = setTimeout(() => {
        if (session.pending.delete(id)) reject(new Error(`${method} timed out.`))
      }, REQUEST_TIMEOUT)
      session.pending.set(id, {
        resolve: (value) => resolvePromise(value as T),
        reject,
        timer,
      })
      try {
        session.socket.send(JSON.stringify({ id, method, params }))
      } catch (error) {
        session.pending.delete(id)
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  private requireSession(): DebugSession {
    if (!this.session || this.session.ended) throw new Error('There is no active debug session.')
    return this.session
  }

  private async finishSession(session: DebugSession, reason: string): Promise<void> {
    if (session.ended) return
    session.ended = true
    if (this.session === session) this.session = null
    this.rejectPending(session, 'The debug session ended.')
    try {
      session.socket?.close(1000, 'session ended')
    } catch {
      // The socket may already be closed.
    }
    session.socket = null
    if (session.child && !session.child.killed) {
      session.child.kill()
    }
    this.emit({ type: 'stopped', reason })
  }

  private async disposeSession(session: DebugSession, kill: boolean): Promise<void> {
    session.ended = true
    this.rejectPending(session, 'The debug session was stopped.')
    try {
      session.socket?.close(1000, 'stopped')
    } catch {
      // Ignore close failures.
    }
    session.socket = null
    if (kill && session.child && !session.child.killed) {
      session.child.kill()
    }
    session.child = null
    session.callFrames = []
    session.refs.clear()
  }

  private rejectPending(session: DebugSession, message: string): void {
    for (const pending of session.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error(message))
    }
    session.pending.clear()
  }

  private emit(event: DebugEvent): void {
    const win = this.options.getWindow()
    if (!win || win.isDestroyed()) return
    win.webContents.send('debug:event', event)
  }

  private log(message: string): void {
    this.options.onLog?.(message, 'info')
  }
}

function normalizeType(type: string): 'node' | 'other' {
  return type === 'node' || type === 'pwa-node' ? 'node' : 'other'
}

function cdpPauseState(filters: string[]): 'none' | 'uncaught' | 'all' {
  if (filters.includes('caught') || filters.includes('all')) return 'all'
  if (filters.length > 0) return 'uncaught'
  return 'none'
}

function resolveProgram(program: string, root: string | null): string {
  const expanded = expand(program, root)
  return path.isAbsolute(expanded) ? expanded : path.resolve(root ?? process.cwd(), expanded)
}

function expand(value: string, root: string | null): string {
  const expanded = root
    ? value.replace(/\$\{workspaceFolder\}/g, root).replace(/\$\{workspaceRoot\}/g, root)
    : value
  return expanded.replace(/\$\{env:([^}]+)\}/g, (_match, name: string) => process.env[name] ?? '')
}

function dataToString(raw: unknown): string {
  if (typeof raw === 'string') return raw
  if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString('utf8')
  if (ArrayBuffer.isView(raw)) {
    return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8')
  }
  return String(raw)
}

function describeRemote(value: CdpRemoteObject | undefined, raw = false): string {
  if (!value) return 'undefined'
  if (value.type === 'undefined') return 'undefined'
  if (value.subtype === 'null') return 'null'
  if (value.unserializableValue) return value.unserializableValue
  if (value.value !== undefined) {
    if (typeof value.value === 'string') return raw ? value.value : JSON.stringify(value.value)
    if (value.value === null) return 'null'
    return String(value.value)
  }
  if (value.description) return value.description
  if (value.preview?.properties?.length) {
    const items = value.preview.properties
      .slice(0, 5)
      .map((property) => `${property.name}: ${property.value ?? property.type}`)
    const suffix = value.preview.overflow || value.preview.properties.length > 5 ? ', …' : ''
    return `${value.description ?? (value.subtype === 'array' ? 'Array' : 'Object')} {${items.join(', ')}${suffix}}`
  }
  if (value.subtype === 'array') return 'Array'
  if (value.type === 'function') return `ƒ ${value.description ?? 'anonymous'}`
  return value.type ?? 'undefined'
}

function exceptionText(details: { text?: string; exception?: CdpRemoteObject }): string {
  if (details.exception) return describeRemote(details.exception, true)
  return details.text ?? 'Exception'
}

function pauseDescription(reason: string, data: unknown): string | undefined {
  if (data && typeof data === 'object') {
    const record = data as { description?: string; value?: unknown }
    if (typeof record.description === 'string') return record.description
    if (typeof record.value === 'string') return record.value
  }
  if (reason === 'exception' || reason === 'promiseRejection') return 'Paused on an exception'
  if (reason === 'Break on start' || reason === 'entry') return 'Paused on entry'
  return undefined
}

function scopeLabel(type: string, name?: string): string {
  const labels: Record<string, string> = {
    local: 'Local',
    closure: 'Closure',
    global: 'Global',
    block: 'Block',
    script: 'Script',
    with: 'With',
    catch: 'Catch',
    module: 'Module',
    eval: 'Eval',
  }
  return labels[type] ?? name ?? type
}

/** Hides Node's inspector banner noise from the Debug Console. */
function stripDebuggerBanner(text: string): string {
  const filtered = text
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim()
      if (!trimmed) return true
      return !/^(Debugger listening on|For help, see:|Debugger attached\.?$|Debugger ending|Waiting for the debugger to disconnect)/.test(
        trimmed,
      )
    })
    .join('\n')
  return filtered.trim() ? filtered : ''
}
