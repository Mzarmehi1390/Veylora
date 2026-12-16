/**
 * Veylora's host for real VS Code extensions.
 *
 * The extension API, activation logic, module interception, storage, telemetry
 * and RPC protocol are the vendored upstream implementation
 * (`vs/workbench/api/common`). This file is only the glue the workbench would
 * normally provide: init data, an in-memory transport, the main-thread handlers
 * and a CommonJS module loader that answers `require('vscode')`.
 */
import fs from 'node:fs/promises'
import Module from 'node:module'
import path from 'node:path'
import { URI } from 'vs/base/common/uri'
import { isCancellationError } from 'vs/base/common/errors'
import {
  getSingletonServiceDescriptors,
  InstantiationType,
  registerSingleton,
} from 'vs/platform/instantiation/common/extensions'
import { SyncDescriptor } from 'vs/platform/instantiation/common/descriptors'
import { InstantiationService } from 'vs/platform/instantiation/common/instantiationService'
import { ServiceCollection } from 'vs/platform/instantiation/common/serviceCollection'
import { IInstantiationService, type ServicesAccessor } from 'vs/platform/instantiation/common/instantiation'
import { ExtensionIdentifier, TargetPlatform, type IExtensionDescription } from 'vs/platform/extensions/common/extensions'
import { ILogService, LogLevel } from 'vs/platform/log/common/log'
import type { IMessagePassingProtocol } from 'vs/base/parts/ipc/common/ipc'
import { RPCProtocol } from 'vs/workbench/services/extensions/common/rpcProtocol'
import { UIKind, type IExtensionHostInitData } from 'vs/workbench/services/extensions/common/extensionHostProtocol'
import { ActivationKind } from 'vs/workbench/services/extensions/common/extensions'
import { MainContext, ExtHostContext, type IWorkspaceData } from 'vs/workbench/api/common/extHost.protocol'
import { ExtHostRpcService, IExtHostRpcService } from 'vs/workbench/api/common/extHostRpcService'
import { URITransformerService, IURITransformerService } from 'vs/workbench/api/common/extHostUriTransformerService'
import { IExtHostInitDataService } from 'vs/workbench/api/common/extHostInitDataService'
import { IExtensionStoragePaths } from 'vs/workbench/api/common/extHostStoragePaths'
import {
  AbstractExtHostExtensionService,
  IExtHostExtensionService,
  IHostUtils,
} from 'vs/workbench/api/common/extHostExtensionService'
import type { ExtensionActivationTimesBuilder } from 'vs/workbench/api/common/extHostExtensionActivator'
import { IExtHostWorkspace } from 'vs/workbench/api/common/extHostWorkspace'
import {
  ExtHostConfiguration,
  IExtHostConfiguration,
  type ExtHostConfigProvider,
} from 'vs/workbench/api/common/extHostConfiguration'
import { IExtHostTunnelService } from 'vs/workbench/api/common/extHostTunnelService'
import { IExtHostTerminalService } from 'vs/workbench/api/common/extHostTerminalService'
import { IExtHostLocalizationService } from 'vs/workbench/api/common/extHostLocalizationService'
import { IExtHostManagedSockets } from 'vs/workbench/api/common/extHostManagedSockets'
import { IExtHostLanguageModels } from 'vs/workbench/api/common/extHostLanguageModels'
import { ExtHostLogService } from 'vs/workbench/api/common/extHostLogService'
import { ExtHostAuthentication, IExtHostAuthentication } from 'vs/workbench/api/common/extHostAuthentication'
import { ExtHostTelemetry, IExtHostTelemetry } from 'vs/workbench/api/common/extHostTelemetry'
import { ExtensionRuntime } from 'vs/workbench/api/common/extHostTypes'
import type { WorkbenchMode } from 'vs/platform/workspace/common/workspace'
import {
  createApiFactoryAndRegisterActors,
  type IExtensionApiFactory,
  type IExtensionRegistries,
} from 'vs/workbench/api/common/extHost.api.impl'
import 'vs/workbench/api/common/extHost.common.services'

import { createInMemoryChannelPair, type ChannelPair } from './channel'
import { createCoreHandlers, type HostHooks } from './main-thread-handlers'
import { registerMainThreadActors, type MainThreadHandlers } from './main-thread'

export interface ExtHostExtensionInput {
  /** Full identifier, `publisher.name`. */
  id: string
  name?: string
  displayName?: string
  description?: string
  version: string
  publisher: string
  /** Absolute folder that contains the `package.json`. */
  extensionPath: string
  main?: string
  engines?: { vscode: string }
  activationEvents?: readonly string[]
  contributes?: Record<string, unknown>
  extensionDependencies?: readonly string[]
  extensionPack?: readonly string[]
  enabledApiProposals?: readonly string[]
  isBuiltin?: boolean
  enabled?: boolean
}

export interface ExtHostRuntimeOptions {
  extensions: readonly ExtHostExtensionInput[]
  workspaceRoot?: string | null
  /** Folder for global storage; created on demand by the host. */
  storageHome: string
  workspaceStorageHome?: string
  logsHome?: string
  appName?: string
  appUriScheme?: string
  version?: string
  quality?: string
  commit?: string
  logLevel?: LogLevel
  autoStart?: boolean
  /** Veylora services the extension host talks to. */
  host?: HostHooks
  /** Extra or overriding `MainThread*` handlers. */
  handlers?: MainThreadHandlers
  onLog?(message: string, level: 'info' | 'error'): void
}

let servicesRegistered = false

/**
 * `WorkbenchMode.Editor` from `vs/platform/workspace/common/workspace`. That
 * enum is a `const enum` (erased at build time), so the value is inlined here
 * rather than imported into the bundle.
 */
const WORKBENCH_MODE_EDITOR = 1 as WorkbenchMode

/** The registrations VS Code's node/worker bootstrap adds on top of common. */
function registerExtHostServices(): void {
  if (servicesRegistered) return
  servicesRegistered = true
  registerSingleton(ILogService, new SyncDescriptor(ExtHostLogService, [false], false))
  registerSingleton(IExtHostAuthentication, ExtHostAuthentication, InstantiationType.Eager)
  // Not delayed: these build loggers through the main thread, so they must be
  // constructed while the RPC channel is alive (see `dispose`).
  registerSingleton(IExtHostTelemetry, new SyncDescriptor(ExtHostTelemetry, [false], false))
}

export function toExtensionDescription(input: ExtHostExtensionInput): IExtensionDescription {
  const [, nameFromId] = input.id.split('.')
  return {
    identifier: new ExtensionIdentifier(input.id),
    name: input.name ?? nameFromId ?? input.id,
    displayName: input.displayName,
    description: input.description,
    publisher: input.publisher,
    version: input.version,
    engines: input.engines ?? { vscode: '*' },
    main: input.main,
    activationEvents: [...(input.activationEvents ?? [])],
    contributes: input.contributes as IExtensionDescription['contributes'],
    extensionDependencies: [...(input.extensionDependencies ?? [])],
    extensionPack: [...(input.extensionPack ?? [])],
    enabledApiProposals: input.enabledApiProposals,
    targetPlatform: TargetPlatform.UNDEFINED,
    isBuiltin: input.isBuiltin ?? false,
    isUserBuiltin: false,
    isUnderDevelopment: false,
    extensionLocation: URI.file(input.extensionPath),
    preRelease: false,
  }
}

export class ExtHostRuntime {
  private readonly commands = new Set<string>()
  private readonly mainThreadCalls = new Set<string>()
  private channel: ChannelPair | null = null
  private hostRpc: RPCProtocol | null = null
  private mainRpc: RPCProtocol | null = null
  private extensionService: RuntimeExtensionService | null = null
  private apiFactory: IExtensionApiFactory | null = null
  private started = false
  private stopPromise: Promise<void> | null = null

  constructor(private readonly options: ExtHostRuntimeOptions) {}

  /** Commands registered by activated extensions (main-thread view). */
  get registeredCommands(): readonly string[] {
    return [...this.commands]
  }

  /** Unique `MainThread*` methods the host has called, for diagnostics. */
  get calledMainThreadMethods(): readonly string[] {
    return [...this.mainThreadCalls]
  }

  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    registerExtHostServices()

    const channel = createInMemoryChannelPair()
    const hostRpc = new RPCProtocol(channel.host)
    const mainRpc = new RPCProtocol(channel.main)
    this.channel = channel
    this.hostRpc = hostRpc
    this.mainRpc = mainRpc

    const descriptions = this.options.extensions
      .filter((extension) => extension.enabled !== false)
      .map(toExtensionDescription)
    const workspaceData = this.workspaceData()

    registerMainThreadActors(mainRpc, {
      handlers: this.handlers(),
      onCall: (name, method) => this.mainThreadCalls.add(`${name}.${method}`),
    })

    const services = new ServiceCollection(...getSingletonServiceDescriptors())
    services.set(IExtHostInitDataService, {
      _serviceBrand: undefined,
      ...this.initData(descriptions),
    })
    services.set(IExtHostRpcService, new ExtHostRpcService(hostRpc))
    services.set(IURITransformerService, new URITransformerService(null))
    services.set(IHostUtils, {
      _serviceBrand: undefined,
      pid: process.pid,
      exit: (code) => {
        this.options.onLog?.(`extension host requested exit(${code})`, 'error')
      },
    })
    services.set(IExtensionStoragePaths, this.storagePaths())

    const instantiationService = new InstantiationService(services, true)
    const resolve = <T>(id: Parameters<ServicesAccessor['get']>[0]): T =>
      instantiationService.invokeFunction((accessor) => accessor.get(id) as T)

    const extensionService = new RuntimeExtensionService(
      {
        getApiFactory: () => {
          if (!this.apiFactory) throw new Error('vscode API factory is not ready')
          return this.apiFactory
        },
        onLog: this.options.onLog,
      },
      resolve(IInstantiationService),
      resolve<IHostUtils>(IHostUtils),
      resolve<IExtHostRpcService>(IExtHostRpcService),
      resolve<IExtHostWorkspace>(IExtHostWorkspace),
      resolve<ExtHostConfiguration>(IExtHostConfiguration),
      resolve<ILogService>(ILogService),
      resolve<IExtHostInitDataService>(IExtHostInitDataService),
      resolve<IExtensionStoragePaths>(IExtensionStoragePaths),
      resolve<IExtHostTunnelService>(IExtHostTunnelService),
      resolve<IExtHostTerminalService>(IExtHostTerminalService),
      resolve<IExtHostLocalizationService>(IExtHostLocalizationService),
      resolve<IExtHostManagedSockets>(IExtHostManagedSockets),
      resolve<IExtHostLanguageModels>(IExtHostLanguageModels),
    )
    this.extensionService = extensionService
    services.set(IExtHostExtensionService, extensionService)

    const accessor: ServicesAccessor = {
      get: <T>(id: Parameters<ServicesAccessor['get']>[0]) =>
        extensionService.serviceAccessor.get(id) as T,
    }
    this.apiFactory = createApiFactoryAndRegisterActors(accessor)

    extensionService.initialize()

    // The workbench performs this handshake once the transport is up.
    mainRpc
      .getProxy(ExtHostContext.ExtHostWorkspace)
      .$initializeWorkspace(workspaceData, WORKBENCH_MODE_EDITOR, true)
    mainRpc.getProxy(ExtHostContext.ExtHostConfiguration).$initializeConfiguration(this.configurationData())
  }

  async activateByEvent(event: string, kind: ActivationKind = ActivationKind.Normal): Promise<void> {
    const rpc = this.requireMainRpc()
    await rpc.getProxy(ExtHostContext.ExtHostExtensionService).$activateByEvent(event, kind)
  }

  async activate(extensionId: string): Promise<boolean> {
    const rpc = this.requireMainRpc()
    return rpc.getProxy(ExtHostContext.ExtHostExtensionService).$activate(
      new ExtensionIdentifier(extensionId),
      { startup: false, activationEvent: 'api' } as never,
    )
  }

  async executeCommand(id: string, ...args: unknown[]): Promise<unknown> {
    const rpc = this.requireMainRpc()
    return rpc.getProxy(ExtHostContext.ExtHostCommands).$executeContributedCommand(id, ...args)
  }

  /**
   * Stops the host after letting state that extensions already wrote reach the
   * workbench.
   *
   * `vscode.Memento.update()` is debounced onto a 0 ms timer, so a synchronous
   * teardown would cancel those writes and leave extensions with rejected
   * promises they never handle.
   */
  stop(): Promise<void> {
    this.stopPromise ??= this.doStop()
    return this.stopPromise
  }

  /** Fire-and-forget `stop()` for `IDisposable` call sites. */
  dispose(): void {
    void this.stop()
  }

  private async doStop(): Promise<void> {
    // Let the 0 ms memento timers scheduled by extensions run first.
    await new Promise((resolve) => setTimeout(resolve, 0))

    // `RPCProtocol.dispose()` rejects every in-flight request with a
    // `CancellationError`. The real host process ignores those (see
    // `api/node/extensionHostProcess.ts`), but here they would surface as
    // unhandled rejections in the workbench process, so they are absorbed
    // during teardown only.
    const unexpected: unknown[] = []
    const absorbCancellation = (reason: unknown): void => {
      if (!isCancellationError(reason)) unexpected.push(reason)
    }
    process.on('unhandledRejection', absorbCancellation)
    try {
      this.extensionService?.dispose()
      this.hostRpc?.dispose()
      this.mainRpc?.dispose()
      this.channel?.dispose()
      await new Promise((resolve) => setImmediate(resolve))
    } finally {
      process.off('unhandledRejection', absorbCancellation)
    }
    this.extensionService = null
    this.hostRpc = null
    this.mainRpc = null
    this.channel = null
    for (const reason of unexpected) {
      this.options.onLog?.(`extension host shutdown error: ${safeStringify(reason)}`, 'error')
    }
  }

  private requireMainRpc(): RPCProtocol {
    if (!this.mainRpc) throw new Error('extension host is not started')
    return this.mainRpc
  }

  private workspaceData(): IWorkspaceData | null {
    const root = this.options.workspaceRoot
    if (!root) return null
    const name = path.basename(root)
    return {
      id: `file://${root}`,
      name,
      configuration: null,
      isUntitled: false,
      folders: [{ uri: URI.file(root).toJSON(), name, index: 0 }],
    }
  }

  private configurationData() {
    const empty = { contents: {}, keys: [], overrides: [] }
    return {
      defaults: empty,
      policy: empty,
      application: empty,
      userLocal: empty,
      userRemote: empty,
      workspace: empty,
      folders: [] as [],
      configurationScopes: [] as [],
    }
  }

  private storagePaths(): IExtensionStoragePaths {
    const globalStorage = URI.file(path.join(this.options.storageHome, 'global'))
    return {
      _serviceBrand: undefined,
      whenReady: Promise.resolve(),
      workspaceValue: () => undefined,
      globalValue: () => globalStorage,
      onWillDeactivateAll: () => undefined,
    }
  }

  private initData(descriptions: readonly IExtensionDescription[]): IExtensionHostInitData {
    const options = this.options
    const storageHome = URI.file(options.storageHome)
    const activationEvents: Record<string, string[]> = {}
    for (const description of descriptions) {
      activationEvents[description.identifier.value] = [...(description.activationEvents ?? [])]
    }
    return {
      version: options.version ?? '1.150.0',
      quality: options.quality ?? 'stable',
      commit: options.commit ?? 'veylora',
      date: new Date().toISOString(),
      parentPid: 0,
      environment: {
        isExtensionDevelopmentDebug: false,
        appName: options.appName ?? 'Veylora',
        appHost: 'desktop',
        appLanguage: 'en',
        isExtensionTelemetryLoggingOnly: true,
        appUriScheme: options.appUriScheme ?? 'veylora',
        globalStorageHome: URI.file(path.join(storageHome.fsPath, 'global')),
        workspaceStorageHome: URI.file(
          options.workspaceStorageHome ?? path.join(storageHome.fsPath, 'workspace'),
        ),
      },
      workspace: null,
      extensions: {
        versionId: 1,
        allExtensions: [...descriptions],
        activationEvents,
        myExtensions: descriptions.map((description) => description.identifier),
      },
      telemetryInfo: {
        sessionId: 'veylora-session',
        machineId: 'veylora-machine',
        sqmId: '',
        devDeviceId: 'veylora-device',
        firstSessionDate: new Date(0).toISOString(),
      },
      logLevel: options.logLevel ?? LogLevel.Info,
      loggers: [],
      logsLocation: URI.file(options.logsHome ?? path.join(storageHome.fsPath, 'logs')),
      autoStart: options.autoStart ?? true,
      remote: { isRemote: false, authority: undefined, connectionData: null },
      consoleForward: { includeStack: false, logNative: false },
      uiKind: UIKind.Desktop,
    }
  }

  private handlers(): MainThreadHandlers {
    const log = (message: string, level: 'info' | 'error' = 'info') => this.options.onLog?.(message, level)
    return mergeHandlers(
      createCoreHandlers({
        log,
        commands: this.commands,
        host: this.options.host,
        storage: {
          read: (shared, extensionId) => this.readStorage(shared, extensionId),
          write: (shared, extensionId, value) => this.writeStorage(shared, extensionId, value),
        },
        acceptDocuments: (delta) =>
          this.requireMainRpc()
            .getProxy(ExtHostContext.ExtHostDocumentsAndEditors)
            .$acceptDocumentsAndEditorsDelta(delta),
      }),
      this.options.handlers,
    )
  }

  /**
   * Extension state lives in the same folders VS Code uses
   * (`globalStorage` / `workspaceStorage`), so a later switch to the
   * out-of-process host keeps existing state.
   */
  private storageFile(shared: boolean, extensionId: string): URI {
    const base = shared
      ? path.join(this.options.storageHome, 'globalStorage')
      : (this.options.workspaceStorageHome ?? path.join(this.options.storageHome, 'workspaceStorage'))
    return URI.file(path.join(base, extensionId.toLowerCase(), 'state.json'))
  }

  private async readStorage(shared: boolean, extensionId: string): Promise<string | undefined> {
    try {
      return await fs.readFile(this.storageFile(shared, extensionId).fsPath, 'utf8')
    } catch {
      return undefined
    }
  }

  private async writeStorage(shared: boolean, extensionId: string, value: unknown): Promise<void> {
    const file = this.storageFile(shared, extensionId).fsPath
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, JSON.stringify(value ?? null), 'utf8')
  }
}

interface RuntimeExtensionServiceOptions {
  getApiFactory(): IExtensionApiFactory
  onLog?(message: string, level: 'info' | 'error'): void
}

class RuntimeExtensionService extends AbstractExtHostExtensionService {
  readonly extensionRuntime = ExtensionRuntime.Node

  constructor(
    private readonly runtime: RuntimeExtensionServiceOptions,
    instaService: IInstantiationService,
    hostUtils: IHostUtils,
    rpcService: IExtHostRpcService,
    workspace: IExtHostWorkspace,
    configuration: ExtHostConfiguration,
    logService: ILogService,
    initData: IExtHostInitDataService,
    storagePaths: IExtensionStoragePaths,
    tunnelService: IExtHostTunnelService,
    terminalService: IExtHostTerminalService,
    localizationService: IExtHostLocalizationService,
    managedSockets: IExtHostManagedSockets,
    languageModels: IExtHostLanguageModels,
  ) {
    super(
      instaService,
      hostUtils,
      rpcService,
      workspace,
      configuration,
      logService,
      initData,
      storagePaths,
      tunnelService,
      terminalService,
      localizationService,
      managedSockets,
      languageModels,
    )
  }

  get serviceAccessor(): ServicesAccessor {
    return {
      get: <T>(id: Parameters<ServicesAccessor['get']>[0]) => this._instaService.invokeFunction((accessor) => accessor.get(id) as T),
    }
  }

  protected async _beforeAlmostReadyToRunExtensions(): Promise<void> {}

  /** Veylora's host is local-only, so `env` is the host process environment. */
  async $setRemoteEnvironment(env: { [key: string]: string | null }): Promise<void> {
    if (!this._initData.remote.isRemote) return
    for (const [key, value] of Object.entries(env)) {
      if (value === null) delete process.env[key]
      else process.env[key] = value
    }
  }

  protected _getEntryPoint(description: IExtensionDescription): string | undefined {
    return description.main
  }

  protected async _loadCommonJSModule<T extends object | undefined>(
    extension: IExtensionDescription | null,
    moduleUri: URI,
    _activationTimes: ExtensionActivationTimesBuilder,
  ): Promise<T> {
    if (!extension) throw new Error('extension host test entry points are not supported')
    const configProvider: ExtHostConfigProvider = await this._extHostConfiguration.getConfigProvider()
    const registries: IExtensionRegistries = {
      mine: this._myRegistry,
      all: this._globalRegistry,
    }
    const api = this.runtime.getApiFactory()(extension, registries, configProvider)
    const file = moduleUri.fsPath
    const extensionRequire = Module.createRequire(file)
    const loader = Module as unknown as {
      _load(request: string, parent: NodeModule | undefined, isMain: boolean): unknown
    }
    const originalLoad = loader._load
    loader._load = function load(request, parent, isMain) {
      if (request === 'vscode') return api
      return originalLoad.call(this, request, parent, isMain)
    }
    try {
      return extensionRequire(file) as T
    } finally {
      loader._load = originalLoad
    }
  }

  protected async _loadESMModule<T>(): Promise<T> {
    throw new Error('ES module extensions need the ESM loader and are not supported yet')
  }
}

function mergeHandlers(base: MainThreadHandlers, extra?: MainThreadHandlers): MainThreadHandlers {
  if (!extra) return base
  const merged: MainThreadHandlers = { ...base }
  for (const [name, handlers] of Object.entries(extra)) {
    merged[name] = { ...merged[name], ...handlers }
  }
  return merged
}

function safeStringify(value: unknown): string {
  try {
    return typeof value === 'string' ? value : JSON.stringify(value)
  } catch {
    return String(value)
  }
}

