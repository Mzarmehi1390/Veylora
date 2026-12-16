/**
 * Runtime probe for the vendored VS Code extension host.
 *
 * It boots the real upstream extension host (`vendor/vscode/src/workbench/api/
 * common`), talks to it over the real `RPCProtocol`, activates a real extension
 * from disk and executes one of its commands. Everything under `vs/...` is
 * upstream code; this file only plays the role the workbench will play later
 * (message channel, main-thread handlers, module loader).
 *
 * Run with `npm run vendor:probe-exthost`.
 */
import fs from 'node:fs'
import Module from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(import.meta.dirname, '..')
const BUILD = pathToFileURL(path.join(root, 'vendor', 'vscode', 'build')).href + '/'
const load = (file) => import(BUILD + file)

let failures = 0
const check = (name, ok, detail) => {
  if (ok) console.log('OK', name)
  else {
    failures += 1
    console.log('FAIL', name, detail ?? '')
  }
}

const { Emitter } = await load('base/common/event.js')
const { URI } = await load('base/common/uri.js')
const { LogLevel, ILogService } = await load('platform/log/common/log.js')
const { ServiceCollection } = await load('platform/instantiation/common/serviceCollection.js')
const { InstantiationService } = await load('platform/instantiation/common/instantiationService.js')
const { getSingletonServiceDescriptors, registerSingleton, InstantiationType } = await load(
  'platform/instantiation/common/extensions.js',
)
const { SyncDescriptor } = await load('platform/instantiation/common/descriptors.js')
const { IInstantiationService } = await load('platform/instantiation/common/instantiation.js')
const { ExtensionIdentifier } = await load('platform/extensions/common/extensions.js')
const { RPCProtocol } = await load('workbench/services/extensions/common/rpcProtocol.js')
const { UIKind } = await load('workbench/services/extensions/common/extensionHostProtocol.js')
const { MainContext, ExtHostContext } = await load('workbench/api/common/extHost.protocol.js')
const { ExtHostRpcService, IExtHostRpcService } = await load('workbench/api/common/extHostRpcService.js')
const { URITransformerService, IURITransformerService } = await load(
  'workbench/api/common/extHostUriTransformerService.js',
)
const { IExtHostInitDataService } = await load('workbench/api/common/extHostInitDataService.js')
const { IExtensionStoragePaths } = await load('workbench/api/common/extHostStoragePaths.js')
const { IExtHostExtensionService, AbstractExtHostExtensionService, IHostUtils } = await load(
  'workbench/api/common/extHostExtensionService.js',
)
const { ExtensionRuntime } = await load('workbench/api/common/extHostTypes.js')
const { IExtHostWorkspace } = await load('workbench/api/common/extHostWorkspace.js')
const { IExtHostConfiguration } = await load('workbench/api/common/extHostConfiguration.js')
const { IExtHostTunnelService } = await load('workbench/api/common/extHostTunnelService.js')
const { IExtHostTerminalService } = await load('workbench/api/common/extHostTerminalService.js')
const { IExtHostLocalizationService } = await load('workbench/api/common/extHostLocalizationService.js')
const { IExtHostManagedSockets } = await load('workbench/api/common/extHostManagedSockets.js')
const { IExtHostLanguageModels } = await load('workbench/api/common/extHostLanguageModels.js')
const { ExtHostLogService } = await load('workbench/api/common/extHostLogService.js')
const { ExtHostAuthentication, IExtHostAuthentication } = await load('workbench/api/common/extHostAuthentication.js')
const { ExtHostTelemetry, IExtHostTelemetry } = await load('workbench/api/common/extHostTelemetry.js')
const { createApiFactoryAndRegisterActors } = await load('workbench/api/common/extHost.api.impl.js')
// Side-effect import: registers every ext host singleton in the DI registry.
await load('workbench/api/common/extHost.common.services.js')
// The registrations VS Code's node/worker bootstrap adds on top of the common
// ones (see `api/worker/extHost.worker.services.ts`), minus the platform
// implementations Veylora itself provides.
registerSingleton(ILogService, new SyncDescriptor(ExtHostLogService, [false], true))
registerSingleton(IExtHostAuthentication, ExtHostAuthentication, InstantiationType.Eager)
registerSingleton(IExtHostTelemetry, new SyncDescriptor(ExtHostTelemetry, [false], true))

// ---------------------------------------------------------------------------
// In-memory message channel (`IMessagePassingProtocol`)
// ---------------------------------------------------------------------------
function createChannelPair() {
  const leftIncoming = new Emitter()
  const rightIncoming = new Emitter()
  return {
    left: { send: (buffer) => queueMicrotask(() => rightIncoming.fire(buffer)), onMessage: leftIncoming.event },
    right: { send: (buffer) => queueMicrotask(() => leftIncoming.fire(buffer)), onMessage: rightIncoming.event },
  }
}

// ---------------------------------------------------------------------------
// Stub main thread: one actor per MainContext identifier, recording every call.
// ---------------------------------------------------------------------------
const mainCalls = []
function createMainThreadStub() {
  const overrides = {
    MainThreadConsole: {
      $logExtensionHostMessage: (message) => console.log('EH LOG', JSON.stringify(message)?.slice(0, 400)),
    },
    MainThreadWindow: {
      $getInitialState: () => ({ isFocused: true, isActive: true }),
    },
    MainThreadWorkspace: {
      $getWorkspaceFolders: () => null,
    },
    MainThreadConfiguration: {
      $getConfiguration: () => ({ contents: {}, keys: [], defaults: {}, overrides: [] }),
    },
  }
  const actors = new Map()
  for (const [name, identifier] of Object.entries(MainContext)) {
    const actor = new Proxy(
      {},
      {
        get(_target, prop) {
          if (typeof prop !== 'string') return undefined
          const override = overrides[name]?.[prop]
          return (...args) => {
            mainCalls.push(`${name}.${prop}`)
            return override ? override(...args) : []
          }
        },
      },
    )
    actors.set(identifier, actor)
  }
  return actors
}

// ---------------------------------------------------------------------------
// Fixture: a real CommonJS extension on disk.
// ---------------------------------------------------------------------------
const fixtureRoot = path.join(os.tmpdir(), 'veylora-exthost-fixture')
const extensionDir = path.join(fixtureRoot, 'hello')
fs.rmSync(fixtureRoot, { recursive: true, force: true })
fs.mkdirSync(extensionDir, { recursive: true })
fs.writeFileSync(
  path.join(extensionDir, 'package.json'),
  JSON.stringify(
    { name: 'hello', publisher: 'probe', version: '1.0.0', engines: { vscode: '*' }, main: './extension.js', activationEvents: ['*'] },
    null,
    2,
  ),
)
fs.writeFileSync(
  path.join(extensionDir, 'extension.js'),
  `const vscode = require('vscode');
exports.activate = function activate(context) {
  context.subscriptions.push(vscode.commands.registerCommand('probe.hello', () => 'hello from real exthost'));
};
exports.deactivate = function deactivate() {};
`,
)

// ---------------------------------------------------------------------------
// Extension host bootstrap (what `ExtensionHostMain` does, plus access to the
// insta service so the probe can act as the main thread).
// ---------------------------------------------------------------------------
const identifier = new ExtensionIdentifier('probe.hello')
const extensionLocation = URI.file(extensionDir)
const extensionDescription = {
  identifier,
  name: 'hello',
  publisher: 'probe',
  version: '1.0.0',
  engines: { vscode: '*' },
  main: './extension.js',
  activationEvents: ['*'],
  targetPlatform: 'undefined-undefined',
  isBuiltin: false,
  isUserBuiltin: false,
  isUnderDevelopment: false,
  extensionLocation,
  preRelease: false,
  extensionDependencies: [],
  extensionPack: [],
}

const storageHome = URI.file(path.join(fixtureRoot, 'storage'))
const initData = {
  version: '1.150.0',
  quality: 'stable',
  commit: 'c1c08d4b',
  date: new Date().toISOString(),
  parentPid: 0,
  environment: {
    isExtensionDevelopmentDebug: false,
    appName: 'veylora',
    appHost: 'desktop',
    appRoot: URI.file(fixtureRoot),
    appLanguage: 'en',
    isExtensionTelemetryLoggingOnly: true,
    appUriScheme: 'veylora',
    globalStorageHome: URI.file(path.join(storageHome.fsPath, 'global')),
    workspaceStorageHome: URI.file(path.join(storageHome.fsPath, 'workspace')),
  },
  workspace: null,
  extensions: {
    versionId: 1,
    allExtensions: [extensionDescription],
    activationEvents: { 'probe.hello': ['*'] },
    myExtensions: [identifier],
  },
  telemetryInfo: {
    sessionId: 'probe-session',
    machineId: 'probe-machine',
    sqmId: 'probe-sqm',
    devDeviceId: 'probe-dev',
    firstSessionDate: '2026-01-01T00:00:00.000Z',
  },
  logLevel: LogLevel.Trace,
  loggers: [],
  logsLocation: URI.file(path.join(storageHome.fsPath, 'logs')),
  autoStart: true,
  remote: { isRemote: false, authority: undefined, connectionData: null },
  consoleForward: { includeStack: false, logNative: false },
  uiKind: UIKind.Desktop,
}

const channel = createChannelPair()
const extHostRpc = new RPCProtocol(channel.left)
const mainRpc = new RPCProtocol(channel.right)
for (const [id, actor] of createMainThreadStub()) mainRpc.set(id, actor)

const services = new ServiceCollection(...getSingletonServiceDescriptors())
services.set(IExtHostInitDataService, { _serviceBrand: undefined, ...initData })
services.set(IExtHostRpcService, new ExtHostRpcService(extHostRpc))
services.set(IURITransformerService, new URITransformerService(null))
services.set(IHostUtils, {
  _serviceBrand: undefined,
  pid: process.pid,
  exit: (code) => {
    throw new Error(`extension host requested exit(${code})`)
  },
})
services.set(IExtensionStoragePaths, {
  _serviceBrand: undefined,
  whenReady: Promise.resolve(),
  workspaceValue: () => undefined,
  globalValue: () => URI.file(path.join(storageHome.fsPath, 'global-storage')),
  onWillDeactivateAll: () => undefined,
})

const instantiationService = new InstantiationService(services, true)
const resolve = (id) => instantiationService.invokeFunction((accessor) => accessor.get(id))

let apiFactory
let extensionApi
class ProbeExtensionService extends AbstractExtHostExtensionService {
  constructor(deps) {
    super(...deps)
    this.extensionRuntime = ExtensionRuntime.Node
  }

  async _beforeAlmostReadyToRunExtensions() {}

  _getEntryPoint(description) {
    return description.main
  }

  async _loadCommonJSModule(extension, moduleUri) {
    const configProvider = await resolve(IExtHostConfiguration).getConfigProvider()
    const api = apiFactory(
      extension,
      { globalRegistry: this._globalRegistry, myRegistry: this._myRegistry },
      configProvider,
    )
    const file = moduleUri.fsPath
    const extensionRequire = Module.createRequire(file)
    const originalLoad = Module._load
    Module._load = function load(request, parent, isMain) {
      if (request === 'vscode') return api
      return originalLoad.call(this, request, parent, isMain)
    }
    try {
      const module = extensionRequire(file)
      extensionApi = api
      return module
    } finally {
      Module._load = originalLoad
    }
  }

  async _loadESMModule() {
    throw new Error('the probe only loads CommonJS extensions')
  }
}

const extensionService = new ProbeExtensionService([
  resolve(IInstantiationService),
  resolve(IHostUtils),
  resolve(IExtHostRpcService),
  resolve(IExtHostWorkspace),
  resolve(IExtHostConfiguration),
  resolve(ILogService),
  resolve(IExtHostInitDataService),
  resolve(IExtensionStoragePaths),
  resolve(IExtHostTunnelService),
  resolve(IExtHostTerminalService),
  resolve(IExtHostLocalizationService),
  resolve(IExtHostManagedSockets),
  resolve(IExtHostLanguageModels),
])
services.set(IExtHostExtensionService, extensionService)

apiFactory = createApiFactoryAndRegisterActors({
  get: (id) => extensionService._instaService.invokeFunction((accessor) => accessor.get(id)),
})
check('createApiFactoryAndRegisterActors returns an API factory', typeof apiFactory === 'function')

extensionService.initialize()

// What the workbench sends right after the host connects: workspace data and
// configuration. Both are barriers the ext host waits on.
mainRpc.getProxy(ExtHostContext.ExtHostWorkspace).$initializeWorkspace(null, 1 /* WorkbenchMode.Editor */, true)
const emptyModel = { contents: {}, keys: [], overrides: [] }
mainRpc.getProxy(ExtHostContext.ExtHostConfiguration).$initializeConfiguration({
  defaults: emptyModel,
  policy: emptyModel,
  application: emptyModel,
  userLocal: emptyModel,
  userRemote: emptyModel,
  workspace: emptyModel,
  folders: [],
  configurationScopes: [],
})

const extensionsProxy = mainRpc.getProxy(ExtHostContext.ExtHostExtensionService)
const commandsProxy = mainRpc.getProxy(ExtHostContext.ExtHostCommands)

const withTimeout = (promise, label) =>
  Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => {
        const state = {
          almostReady: extensionService._almostReadyToRunExtensions?.isOpen(),
          readyToStart: extensionService._readyToStartExtensionHost?.isOpen(),
          readyToRun: extensionService._readyToRunExtensions?.isOpen(),
          started: extensionService._started,
          calls: [...new Set(mainCalls)],
        }
        reject(new Error(`${label} timed out: ${JSON.stringify(state)}`))
      }, 15000),
    ),
  ])

await withTimeout(extensionsProxy.$activateByEvent('*'), '$activateByEvent("*")')
check('$activateByEvent("*") activates the extension', true)

const commandResult = await withTimeout(commandsProxy.$executeContributedCommand('probe.hello'), 'command execution')
check('extension command returned its value', commandResult === 'hello from real exthost', JSON.stringify(commandResult))
check('extension received a real `vscode` API object', typeof extensionApi?.window?.showInformationMessage === 'function')
check('command registration reached the main thread', mainCalls.includes('MainThreadCommands.$registerCommand'))
check('activation was reported to the main thread', mainCalls.includes('MainThreadExtensionService.$onDidActivateExtension'))

console.log('main-thread calls:', [...new Set(mainCalls)].join(', '))
console.log(failures === 0 ? 'ALL PASS' : `FAILURES ${failures}`)
process.exit(failures === 0 ? 0 : 1)
