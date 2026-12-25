import chokidar from 'chokidar'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import Module, { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { languageForPath } from '../shared/language'
import type {
  ExtensionEvent,
  ExtensionLanguageRequest,
  ExtensionRequest,
  LanguageProviderKind,
  SerializedDiagnostic,
  SerializedTreeItem,
  Settings,
  TestControllerSnapshot,
  TestEvent,
  TestItemSnapshot,
  TestItemStatus,
  TestRunProfileSnapshot,
  TreeChildrenResult,
  WebviewHostEvent,
  WebviewOptionsRecord,
  WebviewViewInfo,
} from '../shared/types'

export interface HostedExtension {
  id: string
  displayName: string
  description: string
  version: string
  publisher: string
  extensionPath: string
  main?: string
  activationEvents: string[]
  contributes: Record<string, unknown>
  enabled: boolean
}

export interface ExtensionHostOptions {
  getWorkspaceRoot(): string | null
  getSettings(): Settings
  userDataDir: string
  appRoot: string
  version: string
  sendEvent(event: ExtensionEvent): void
  sendTestEvent(event: TestEvent): void
  sendWebview(event: WebviewHostEvent): void
  sendRequest(request: ExtensionRequest): void
  rpc(method: string, params: Record<string, unknown>): Promise<unknown>
  onLog?(message: string, level?: 'info' | 'error'): void
}

interface ActivatedExtension {
  extension: HostedExtension
  api: Record<string, unknown>
  module: Record<string, unknown> | null
  subscriptions: { dispose(): unknown }[]
  active: boolean
  exports: unknown
}

interface ProviderEntry {
  id: string
  extensionId: string
  kind: string
  languages: string[]
  provider: Record<string, unknown>
}

interface TreeProviderLike {
  getChildren?: (element?: unknown) => unknown
  getTreeItem?: (element: unknown) => unknown
  getParent?: (element: unknown) => unknown
  resolveTreeItem?: (item: unknown, element: unknown, token: unknown) => unknown
  onDidChangeTreeData?: (listener: (element?: unknown) => unknown) => { dispose(): unknown }
}

interface TreeViewState {
  viewId: string
  extensionId: string
  provider: TreeProviderLike
  title?: string
  description?: string
  badge?: { value: number; tooltip?: string }
  visible: boolean
  selection: unknown[]
  changeDisposable?: { dispose(): unknown }
  expandEmitter: ReturnType<typeof createEmitter<unknown>>
  collapseEmitter: ReturnType<typeof createEmitter<unknown>>
  selectionEmitter: ReturnType<typeof createEmitter<unknown>>
  visibilityEmitter: ReturnType<typeof createEmitter<unknown>>
}

interface WebviewPanelState {
  id: string
  extensionId: string
  title: string
  viewType: string
  html: string
  options: Record<string, unknown>
  messageEmitter: ReturnType<typeof createEmitter<unknown>>
  disposeEmitter: ReturnType<typeof createEmitter<void>>
  viewStateEmitter: ReturnType<typeof createEmitter<unknown>>
  webview: Record<string, unknown>
  panel: Record<string, unknown>
  visible: boolean
  active: boolean
}

interface WebviewViewState {
  viewId: string
  extensionId: string
  title?: string
  description?: string
  badge?: { value: number; tooltip?: string }
  html: string
  options: Record<string, unknown>
  messageEmitter: ReturnType<typeof createEmitter<unknown>>
  visibilityEmitter: ReturnType<typeof createEmitter<unknown>>
  webview: Record<string, unknown>
  view: Record<string, unknown>
}

interface PendingRequest {
  resolve(value: unknown): void
  reject(error: Error): void
  timer: NodeJS.Timeout
}

interface HostTestItemLike {
  id: string
  label: string
  description?: string
  uri?: { fsPath?: string; path?: string }
  range?: { start: { line: number; character: number }; end: { line: number; character: number } }
  canResolveChildren: boolean
  busy: boolean
  tags: unknown[]
  error?: unknown
  parent?: HostTestItemLike
  children: {
    forEach(cb: (item: HostTestItemLike) => void): void
    get(id: string): HostTestItemLike | undefined
  }
}

interface HostTestProfile {
  id: string
  label: string
  kind: number
  isDefault: boolean
  description?: string
  tag?: unknown
  handler: (request: unknown, token: unknown) => unknown
}

interface HostTestController {
  key: string
  id: string
  label: string
  extensionId: string
  items: {
    forEach(cb: (item: HostTestItemLike) => void): void
    get(id: string): HostTestItemLike | undefined
  }
  profiles: Map<string, HostTestProfile>
  resolveHandler?: (item?: unknown) => unknown
  refreshHandler?: () => unknown
  disposed: boolean
}

class HostCancellationTokenSource {
  isCancellationRequested = false
  private listeners = new Set<() => void>()
  readonly token = {
    isCancellationRequested: false,
    onCancellationRequested: (listener: () => void) => {
      this.listeners.add(listener)
      return { dispose: () => this.listeners.delete(listener) }
    },
  }

  cancel(): void {
    if (this.isCancellationRequested) return
    this.isCancellationRequested = true
    this.token.isCancellationRequested = true
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch {
        /* Ignore listener failures during cancellation. */
      }
    }
    this.listeners.clear()
  }
}

function findTestItem(item: HostTestItemLike, id: string): HostTestItemLike | null {
  if (item.id === id) return item
  const children: HostTestItemLike[] = []
  item.children.forEach((child) => children.push(child))
  for (const child of children) {
    const found = findTestItem(child, id)
    if (found) return found
  }
  return null
}

function findTestItemInCollection(
  collection: { forEach(cb: (item: HostTestItemLike) => void): void },
  id: string,
): HostTestItemLike | null {
  const children: HostTestItemLike[] = []
  collection.forEach((item) => children.push(item))
  for (const child of children) {
    const found = findTestItem(child, id)
    if (found) return found
  }
  return null
}

function collectTestItems(
  collection: { forEach(cb: (item: HostTestItemLike) => void): void },
  target: HostTestItemLike[] = [],
): HostTestItemLike[] {
  collection.forEach((item) => {
    target.push(item)
    collectTestItems(item.children, target)
  })
  return target
}

interface TextLineLike {
  lineNumber: number
  text: string
  range: unknown
  rangeIncludingLineBreak: unknown
  firstNonWhitespaceCharacterIndex: number
  isEmptyOrWhitespace: boolean
}

type Listener<T> = (event: T) => unknown

export class ExtensionHost {
  private options: ExtensionHostOptions
  private extensions: HostedExtension[] = []
  private activated = new Map<string, ActivatedExtension>()
  private activating = new Map<string, Promise<ActivatedExtension | null>>()
  private commands = new Map<string, { extensionId: string; callback: (...args: unknown[]) => unknown }>()
  private providers: ProviderEntry[] = []
  private diagnostics = new Map<string, Map<string, SerializedDiagnostic[]>>()
  private documents = new Map<string, TextDocumentShim>()
  private activeDocumentPath: string | null = null
  private pending = new Map<string, PendingRequest>()
  private disposables: { dispose(): unknown }[] = []
  private configStore: Record<string, unknown> = {}
  private globalStateStore: Record<string, Record<string, unknown>> = {}
  private workspaceStateStore: Record<string, Record<string, unknown>> = {}
  private secretsStore: Record<string, Record<string, string>> = {}
  private genericApi: Record<string, unknown> | null = null
  private fileSystemWatchers = new Set<{ close(): unknown }>()
  private treeProviders = new Map<string, TreeViewState>()
  private treeNodes = new Map<string, { viewId: string; element: unknown }>()
  private webviewPanels = new Map<string, WebviewPanelState>()
  private webviewViews = new Map<string, WebviewViewState>()
  private webviewViewProviders = new Map<string, { extensionId: string; provider: Record<string, unknown> }>()
  private contentProviders = new Map<string, Record<string, unknown>>()
  private uriHandler: Record<string, unknown> | null = null
  private testControllers = new Map<string, HostTestController>()
  private testResults = new Map<string, Map<string, { status: TestItemStatus; duration?: number; message?: string }>>()
  private testRuns = new Map<
    string,
    {
      controllerKey: string
      items: Map<string, TestItemStatus>
      tokenSource: { cancel(): void }
    }
  >()
  private testRunCounter = 0
  private testProfileCounter = 0
  private testSnapshotTimer: NodeJS.Timeout | null = null
  private emitters = {
    activeEditor: createEmitter<unknown>(),
    visibleEditors: createEmitter<unknown>(),
    saveDocument: createEmitter<unknown>(),
    openDocument: createEmitter<unknown>(),
    closeDocument: createEmitter<unknown>(),
    changeDocument: createEmitter<unknown>(),
    changeConfiguration: createEmitter<unknown>(),
    changeSelection: createEmitter<unknown>(),
    changeWindowState: createEmitter<unknown>(),
    changeWorkspaceFolders: createEmitter<unknown>(),
    openTerminal: createEmitter<unknown>(),
    closeTerminal: createEmitter<unknown>(),
    diagnosticsChanged: createEmitter<unknown>(),
  }

  constructor(options: ExtensionHostOptions) {
    this.options = options
    installModuleLoader((filename) => this.apiForFilename(filename))
  }

  async init(): Promise<void> {
    await this.loadState()
  }

  setExtensions(extensions: HostedExtension[]): void {
    this.extensions = extensions
  }

  private get root(): string | null {
    return this.options.getWorkspaceRoot()
  }

  get treeProvidersForApi(): Map<string, TreeViewState> {
    return this.treeProviders
  }

  get webviewViewProvidersForApi(): Map<string, { extensionId: string; provider: Record<string, unknown> }> {
    return this.webviewViewProviders
  }

  get uriHandlerForApi(): Record<string, unknown> | null {
    return this.uriHandler
  }

  set uriHandlerForApi(handler: Record<string, unknown> | null) {
    this.uriHandler = handler
  }

  private get stateDir(): string {
    return path.join(this.options.userDataDir, 'extension-host')
  }

  private async loadState(): Promise<void> {
    await fs.mkdir(this.stateDir, { recursive: true })
    this.configStore = await readJson<Record<string, unknown>>(path.join(this.stateDir, 'configuration.json'), {})
    this.globalStateStore = await readJson(path.join(this.stateDir, 'global-state.json'), {})
    this.workspaceStateStore = await readJson(path.join(this.stateDir, 'workspace-state.json'), {})
    this.secretsStore = await readJson(path.join(this.stateDir, 'secrets.json'), {})
  }

  private async persistConfig(): Promise<void> {
    await writeJson(path.join(this.stateDir, 'configuration.json'), this.configStore)
  }

  private async persistState(kind: 'global' | 'workspace'): Promise<void> {
    const file = kind === 'global' ? 'global-state.json' : 'workspace-state.json'
    await writeJson(path.join(this.stateDir, file), kind === 'global' ? this.globalStateStore : this.workspaceStateStore)
  }

  private async persistSecrets(): Promise<void> {
    await writeJson(path.join(this.stateDir, 'secrets.json'), this.secretsStore)
  }

  private workspaceKey(): string {
    return this.root ?? 'no-workspace'
  }

  sendEvent(event: ExtensionEvent): void {
    this.options.sendEvent(event)
  }

  private sendTestEvent(event: TestEvent): void {
    this.options.sendTestEvent(event)
  }

  registerTestController(controller: HostTestController): void {
    this.testControllers.set(controller.key, controller)
    this.scheduleTestSnapshot()
  }

  removeTestController(controller: HostTestController): void {
    controller.disposed = true
    this.testControllers.delete(controller.key)
    this.testResults.delete(controller.key)
    this.scheduleTestSnapshot()
  }

  scheduleTestSnapshot(): void {
    if (this.testSnapshotTimer) return
    this.testSnapshotTimer = setTimeout(() => {
      this.testSnapshotTimer = null
      this.sendTestEvent({ type: 'snapshot', controllers: this.testSnapshot() })
    }, 30)
  }

  testSnapshot(): TestControllerSnapshot[] {
    const snapshots: TestControllerSnapshot[] = []
    for (const controller of this.testControllers.values()) {
      if (controller.disposed) continue
      const results = this.testResults.get(controller.key)
      const roots: HostTestItemLike[] = []
      controller.items.forEach((item) => roots.push(item))
      const items = roots.map((item) => this.serializeTestItem(item, results))
      const profiles: TestRunProfileSnapshot[] = [...controller.profiles.values()].map((profile) => ({
        id: profile.id,
        label: profile.label,
        kind: profile.kind === 2 ? 'debug' : profile.kind === 3 ? 'coverage' : 'run',
        isDefault: profile.isDefault,
        description: profile.description,
      }))
      snapshots.push({
        id: controller.key,
        label: controller.label,
        extensionId: controller.extensionId,
        canRefresh: Boolean(controller.refreshHandler || controller.resolveHandler),
        profiles,
        items,
      })
    }
    return snapshots
  }

  private serializeTestItem(
    item: HostTestItemLike,
    results: Map<string, { status: TestItemStatus; duration?: number; message?: string }> | undefined,
  ): TestItemSnapshot {
    const result = results?.get(item.id)
    const children: TestItemSnapshot[] = []
    item.children.forEach((child) => children.push(this.serializeTestItem(child, results)))
    let status: TestItemStatus = result?.status ?? 'unset'
    if (children.length > 0 && (status === 'unset' || status === 'queued' || status === 'running')) {
      const statuses = new Set<string>()
      const collect = (list: TestItemSnapshot[]): void => {
        for (const child of list) {
          if (child.status !== 'unset') statuses.add(child.status)
          collect(child.children)
        }
      }
      collect(children)
      if (statuses.has('running')) status = 'running'
      else if (statuses.has('queued')) status = 'queued'
      else if (statuses.has('failed')) status = 'failed'
      else if (statuses.has('errored')) status = 'errored'
      else if (statuses.has('passed')) status = 'passed'
      else if (statuses.has('skipped')) status = 'skipped'
    }
    const uri = item.uri
    return {
      id: item.id,
      label: item.label,
      description: item.description,
      path: uri ? (uri.fsPath ?? uri.path) : undefined,
      line: item.range ? item.range.start.line + 1 : undefined,
      column: item.range ? item.range.start.character + 1 : undefined,
      endLine: item.range ? item.range.end.line + 1 : undefined,
      endColumn: item.range ? item.range.end.character + 1 : undefined,
      canResolveChildren: item.canResolveChildren,
      busy: item.busy,
      tags: item.tags
        .map((tag) => {
          if (typeof tag === 'string') return tag
          const record = tag as { id?: unknown } | null
          return record && typeof record === 'object' && record.id !== undefined ? String(record.id) : ''
        })
        .filter(Boolean),
      error: item.error ? String(item.error instanceof Error ? item.error.message : item.error) : undefined,
      status,
      duration: result?.duration,
      message: result?.message,
      children,
    }
  }

  private resultsFor(controllerKey: string): Map<string, { status: TestItemStatus; duration?: number; message?: string }> {
    const existing = this.testResults.get(controllerKey)
    if (existing) return existing
    const created = new Map<string, { status: TestItemStatus; duration?: number; message?: string }>()
    this.testResults.set(controllerKey, created)
    return created
  }

  async runTests(controllerKey: string, profileId?: string | null, itemIds?: string[]): Promise<string | null> {
    const controller = this.testControllers.get(controllerKey)
    if (!controller) throw new Error('The test controller could not be found.')
    const profiles = [...controller.profiles.values()]
    const profile =
      (profileId ? controller.profiles.get(profileId) : undefined) ??
      profiles.find((entry) => entry.isDefault && entry.kind === 1) ??
      profiles.find((entry) => entry.kind === 1) ??
      profiles[0]
    if (!profile) throw new Error(`No run profile is registered for "${controller.label}".`)
    const factory = profile as HostTestProfile & {
      createRun?: (request: unknown, name?: string) => { id: string; token: unknown }
      createRequest?: (items?: unknown[]) => unknown
    }
    if (!factory.createRun || !factory.createRequest) throw new Error('This test profile cannot be executed.')

    const include = itemIds && itemIds.length > 0
      ? itemIds
          .map((id) => findTestItemInCollection(controller.items, id))
          .filter((item): item is HostTestItemLike => item !== null)
      : []
    const affected = include.length > 0 ? include : collectTestItems(controller.items)
    const results = this.resultsFor(controllerKey)
    for (const item of affected) results.set(item.id, { status: 'queued' })
    this.scheduleTestSnapshot()

    const request = factory.createRequest(include.length > 0 ? include : undefined)
    const run = factory.createRun(request, profile.label)
    try {
      await profile.handler(request, run.token)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.sendTestEvent({ type: 'error', message: `Test run failed: ${message}` })
      this.endTestRun(run.id)
    }
    return run.id
  }

  async resolveTestItem(controllerKey: string, itemId?: string): Promise<void> {
    const controller = this.testControllers.get(controllerKey)
    if (!controller || !controller.resolveHandler) return
    const item = itemId ? findTestItemInCollection(controller.items, itemId) : null
    if (itemId && !item) return
    if (item) item.busy = true
    this.scheduleTestSnapshot()
    try {
      await controller.resolveHandler(item ?? undefined)
    } catch (error) {
      this.logMessage(`Test resolver failed: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      if (item) item.busy = false
      this.scheduleTestSnapshot()
    }
  }

  async refreshTests(controllerKey?: string): Promise<void> {
    const targets = controllerKey
      ? [this.testControllers.get(controllerKey)].filter((entry): entry is HostTestController => Boolean(entry))
      : [...this.testControllers.values()]
    for (const controller of targets) {
      if (controller.disposed) continue
      try {
        if (controller.refreshHandler) await controller.refreshHandler()
        else if (controller.resolveHandler) await controller.resolveHandler(undefined)
      } catch (error) {
        this.logMessage(`Test refresh failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    this.scheduleTestSnapshot()
  }

  beginTestRun(controllerKey: string, runId: string, tokenSource: HostCancellationTokenSource): void {
    this.testRuns.set(runId, { controllerKey, tokenSource, items: new Map() })
    const profile = [...(this.testControllers.get(controllerKey)?.profiles.values() ?? [])].find((entry) => entry.isDefault)
    this.sendTestEvent({
      type: 'run-started',
      runId,
      controllerId: controllerKey,
      profileId: profile?.id ?? '',
    })
  }

  updateTestStatus(
    controllerKey: string,
    itemId: string,
    status: TestItemStatus,
    duration?: number,
    message?: string,
    runId?: string,
  ): void {
    this.resultsFor(controllerKey).set(itemId, { status, duration, message })
    if (runId) {
      const run = this.testRuns.get(runId)
      if (run) run.items.set(itemId, status)
    }
    this.scheduleTestSnapshot()
  }

  endTestRun(runId: string): void {
    const run = this.testRuns.get(runId)
    if (!run) return
    this.testRuns.delete(runId)
    const stats = { passed: 0, failed: 0, skipped: 0 }
    for (const status of run.items.values()) {
      if (status === 'passed') stats.passed += 1
      else if (status === 'failed' || status === 'errored') stats.failed += 1
      else if (status === 'skipped') stats.skipped += 1
    }
    this.sendTestEvent({ type: 'run-ended', runId, ...stats })
    this.scheduleTestSnapshot()
  }

  cancelTestRun(runId: string): void {
    const run = this.testRuns.get(runId)
    if (!run) return
    run.tokenSource.cancel()
    const results = this.resultsFor(run.controllerKey)
    for (const [itemId, status] of run.items) {
      if (status === 'queued' || status === 'running') results.set(itemId, { status: 'skipped' })
    }
    this.endTestRun(runId)
  }

  emitTestOutput(runId: string, text: string): void {
    this.sendTestEvent({ type: 'output', runId, text })
  }

  /** Exposed so the test API classes can report an error to the renderer. */
  reportTestError(message: string): void {
    this.sendTestEvent({ type: 'error', message })
  }

  private logMessage(message: string): void {
    this.options.onLog?.(message, 'error')
  }

  async activateAll(): Promise<void> {
    const root = this.root
    for (const extension of this.extensions) {
      if (!extension.enabled || !extension.main) continue
      const events = extension.activationEvents
      const startup =
        events.includes('*') ||
        events.includes('onStartupFinished') ||
        (events.length === 0 && false)
      const workspaceContains = events.some((event) => event.startsWith('workspaceContains:'))
      if (!startup && !workspaceContains) continue
      if (workspaceContains && !(await this.matchesWorkspaceContains(extension, root))) continue
      await this.activate(extension.id).catch((error) => this.reportError(extension, error))
    }
  }

  private async matchesWorkspaceContains(extension: HostedExtension, root: string | null): Promise<boolean> {
    if (!root) return false
    for (const event of extension.activationEvents) {
      if (!event.startsWith('workspaceContains:')) continue
      const pattern = event.slice('workspaceContains:'.length)
      if (pattern.includes('*')) return true
      if (existsSync(path.join(root, pattern))) return true
    }
    return false
  }

  async activateForCommand(commandId: string): Promise<void> {
    const owner = this.extensions.find((extension) => {
      const commands = ((extension.contributes.commands as { command?: string }[] | undefined) ?? []).map((item) => item.command)
      return commands.includes(commandId) || extension.activationEvents.includes(`onCommand:${commandId}`)
    })
    if (owner) await this.activate(owner.id).catch((error) => this.reportError(owner, error))
  }

  async activateForLanguage(languageId: string): Promise<void> {
    for (const extension of this.extensions) {
      if (!extension.enabled || !extension.main) continue
      if (!extension.activationEvents.includes(`onLanguage:${languageId}`)) continue
      await this.activate(extension.id).catch((error) => this.reportError(extension, error))
    }
  }

  async activateForView(viewId: string): Promise<void> {
    const owners = this.extensions.filter((extension) => {
      if (!extension.enabled || !extension.main) return false
      if (extension.activationEvents.includes(`onView:${viewId}`)) return true
      return viewIdsOf(extension).includes(viewId)
    })
    for (const extension of owners) {
      await this.activate(extension.id).catch((error) => this.reportError(extension, error))
    }
  }

  /* ---------------------------------------------------------------- */
  /* Tree views                                                        */
  /* ---------------------------------------------------------------- */

  registerTreeProvider(
    viewId: string,
    extensionId: string,
    provider: TreeProviderLike,
    options: { title?: string; description?: string; badge?: { value: number; tooltip?: string } } = {},
  ): { dispose(): void } {
    const existing = this.treeProviders.get(viewId)
    if (existing?.changeDisposable) {
      try {
        existing.changeDisposable.dispose()
      } catch {
        /* ignore */
      }
    }
    const state: TreeViewState = {
      viewId,
      extensionId,
      provider,
      title: options.title,
      description: options.description,
      badge: options.badge,
      visible: true,
      selection: [],
      expandEmitter: createEmitter<unknown>(),
      collapseEmitter: createEmitter<unknown>(),
      selectionEmitter: createEmitter<unknown>(),
      visibilityEmitter: createEmitter<unknown>(),
    }
    if (typeof provider.onDidChangeTreeData === 'function') {
      const disposable = provider.onDidChangeTreeData(() => {
        this.sendEvent({ type: 'tree-refresh', viewId, extensionId })
      })
      if (disposable && typeof disposable.dispose === 'function') state.changeDisposable = disposable
    }
    this.treeProviders.set(viewId, state)
    this.sendEvent({ type: 'tree-refresh', viewId, extensionId })
    return {
      dispose: () => {
        const current = this.treeProviders.get(viewId)
        if (current !== state) return
        try {
          state.changeDisposable?.dispose()
        } catch {
          /* ignore */
        }
        this.treeProviders.delete(viewId)
        this.sendEvent({ type: 'tree-refresh', viewId, extensionId })
      },
    }
  }

  async treeChildren(viewId: string, navId?: string): Promise<TreeChildrenResult> {
    const state = this.treeProviders.get(viewId)
    if (!state) return { items: [] }
    let element: unknown
    if (navId) {
      const node = this.treeNodes.get(navId)
      if (node && node.viewId === viewId) element = node.element
    }
    if (this.treeNodes.size > 40_000) this.treeNodes.clear()
    let raw: unknown[] = []
    try {
      const value = state.provider.getChildren ? await state.provider.getChildren(element) : []
      if (Array.isArray(value)) raw = value
      else if (value && typeof value === 'object' && Array.isArray((value as { children?: unknown[] }).children)) {
        raw = (value as { children: unknown[] }).children
      }
    } catch (error) {
      this.log(`Tree provider ${viewId} getChildren failed: ${String(error)}`, 'error')
      return { items: [], title: state.title, description: state.description, message: String(error) }
    }
    const items: SerializedTreeItem[] = []
    for (const child of raw) {
      try {
        const item = typeof state.provider.getTreeItem === 'function' ? await state.provider.getTreeItem(child) : child
        const serialized = this.serializeTreeItem(state, item, child)
        if (serialized) items.push(serialized)
      } catch (error) {
        this.log(`Tree provider ${viewId} getTreeItem failed: ${String(error)}`, 'error')
      }
    }
    return { items, title: state.title, description: state.description }
  }

  private serializeTreeItem(state: TreeViewState, itemValue: unknown, element: unknown): SerializedTreeItem | null {
    if (!itemValue) return null
    const item = itemValue as Record<string, unknown>
    const labelValue = item.label
    const label =
      typeof labelValue === 'string'
        ? labelValue
        : (labelValue as { label?: string } | undefined)?.label ?? (typeof item.resourceUri === 'string' ? path.basename(item.resourceUri) : '')
    const navId = crypto.randomUUID()
    this.treeNodes.set(navId, { viewId: state.viewId, element })
    const iconPath = item.iconPath
    let icon: string | undefined
    let iconUrl: string | undefined
    let iconColor: string | undefined
    if (iconPath) {
      if (typeof iconPath === 'string') {
        iconUrl = this.extensionResourceUrl(state.extensionId, iconPath)
      } else if (typeof iconPath === 'object') {
        const record = iconPath as { id?: string; color?: unknown; light?: unknown; dark?: unknown; fsPath?: string; scheme?: string }
        if (typeof record.id === 'string') {
          icon = record.id
          if (record.color && typeof record.color === 'object' && typeof (record.color as { id?: string }).id === 'string') {
            iconColor = (record.color as { id: string }).id
          }
        } else if (record.light || record.dark) {
          const target = record.dark ?? record.light
          iconUrl = this.extensionResourceUrl(state.extensionId, target)
        } else if (typeof record.fsPath === 'string') {
          iconUrl = this.extensionResourceUrl(state.extensionId, record.fsPath)
        }
      }
    }
    const tooltipValue = item.tooltip
    const tooltip =
      typeof tooltipValue === 'string'
        ? tooltipValue
        : tooltipValue && typeof tooltipValue === 'object' && typeof (tooltipValue as { value?: string }).value === 'string'
          ? (tooltipValue as { value: string }).value
          : undefined
    const commandValue = item.command as { command?: string; title?: string; arguments?: unknown[] } | undefined
    return {
      navId,
      label,
      description: typeof item.description === 'string' ? item.description : undefined,
      tooltip,
      collapsibleState: typeof item.collapsibleState === 'number' ? item.collapsibleState : 0,
      icon,
      iconUrl,
      iconColor,
      command:
        commandValue && typeof commandValue.command === 'string'
          ? { command: commandValue.command, title: commandValue.title, arguments: commandValue.arguments }
          : undefined,
      contextValue: typeof item.contextValue === 'string' ? item.contextValue : undefined,
      resourceUri: uriPath(item.resourceUri) ?? undefined,
    }
  }

  setTreeSelection(viewId: string, navIds: string[]): void {
    const state = this.treeProviders.get(viewId)
    if (!state) return
    const elements = navIds
      .map((navId) => this.treeNodes.get(navId))
      .filter((node): node is { viewId: string; element: unknown } => Boolean(node) && node!.viewId === viewId)
      .map((node) => node.element)
    state.selection = elements
    state.selectionEmitter.fire(elements)
  }

  treeVisibilityChanged(viewId: string, visible: boolean): void {
    const state = this.treeProviders.get(viewId)
    if (!state) return
    state.visible = visible
    state.visibilityEmitter.fire(visible)
  }

  /* ---------------------------------------------------------------- */
  /* Webviews                                                          */
  /* ---------------------------------------------------------------- */

  sendWebview(event: WebviewHostEvent): void {
    this.options.sendWebview(event)
  }

  extensionResourceUrl(extensionId: string, target: unknown): string | undefined {
    const targetPath = uriPath(target) ?? (typeof target === 'string' ? target : undefined)
    if (!targetPath) return undefined
    const extension = this.extensions.find((item) => item.id === extensionId)
    const absolute = path.isAbsolute(targetPath)
      ? targetPath
      : path.resolve(extension?.extensionPath ?? this.root ?? process.cwd(), targetPath)
    const base = extension?.extensionPath ?? this.root ?? process.cwd()
    if (isInside(base, absolute)) {
      try {
        const bytes = readFileSync(absolute)
        return `data:${mimeForPath(absolute)};base64,${bytes.toString('base64')}`
      } catch {
        /* fall back to the logical URL below */
      }
    }
    const relative = isInside(base, absolute) ? path.relative(base, absolute) : path.basename(absolute)
    const encoded = relative.split(/[\\/]/).filter(Boolean).map((part) => encodeURIComponent(part)).join('/')
    return `veylora-webview://ext/${encodeURIComponent(extensionId)}/${encoded}`
  }

  asWebviewUri(extensionId: string, target: unknown): unknown {
    const url = this.extensionResourceUrl(extensionId, target) ?? `veylora-webview://ext/${encodeURIComponent(extensionId)}/`
    const urlValue = new URL(url)
    return {
      scheme: 'veylora-webview',
      authority: urlValue.host,
      path: decodeURIComponent(urlValue.pathname),
      query: '',
      fragment: '',
      fsPath: uriPath(target) ?? '',
      with: (change: Record<string, string | undefined>) => ({
        ...urlValue,
        scheme: change.scheme ?? 'veylora-webview',
        path: change.path ?? urlValue.pathname,
        toString: () => url,
      }),
      toString: () => url,
    }
  }

  createWebviewPanel(
    extensionId: string,
    viewType: string,
    title: string,
    options: Record<string, unknown> = {},
  ): Record<string, unknown> {
    const id = crypto.randomUUID()
    const messageEmitter = createEmitter<unknown>()
    const disposeEmitter = createEmitter<void>()
    const viewStateEmitter = createEmitter<unknown>()
    const state = {} as WebviewPanelState
    const webview: Record<string, unknown> = {
      options: { ...options },
      get cspSource() {
        return 'data: blob: https:'
      },
      postMessage: async (message: unknown) => {
        this.sendWebview({ kind: 'panel:post', id, message })
        return true
      },
      onDidReceiveMessage: (listener: (message: unknown) => unknown) => messageEmitter.event(listener),
      asWebviewUri: (uri: unknown) => this.asWebviewUri(extensionId, uri),
    }
    Object.defineProperty(webview, 'html', {
      get: () => state.html ?? '',
      set: (value: string) => {
        state.html = String(value ?? '')
        this.sendWebview({ kind: 'panel:html', id, html: state.html })
      },
    })
    const panel: Record<string, unknown> = {
      viewType,
      title,
      webview,
      get visible() {
        return state.visible
      },
      get active() {
        return state.active
      },
      viewColumn: 1,
      onDidDispose: (listener: () => unknown) => disposeEmitter.event(listener as (value: void) => unknown),
      onDidChangeViewState: (listener: (event: unknown) => unknown) => viewStateEmitter.event(listener),
      reveal: () => {
        state.visible = true
        state.active = true
        this.sendWebview({ kind: 'panel:reveal', id })
        viewStateEmitter.fire({ webviewPanel: panel, visible: true, active: true })
      },
      dispose: () => this.disposePanel(id),
    }
    Object.assign(state, {
      id,
      extensionId,
      title,
      viewType,
      html: '',
      options,
      messageEmitter,
      disposeEmitter,
      viewStateEmitter,
      webview,
      panel,
      visible: true,
      active: true,
    })
    this.webviewPanels.set(id, state)
    this.sendWebview({
      kind: 'panel:create',
      id,
      extensionId,
      viewType,
      title,
      html: '',
      options: options as WebviewOptionsRecord,
    })
    return panel
  }

  private disposePanel(id: string): void {
    const state = this.webviewPanels.get(id)
    if (!state) return
    this.webviewPanels.delete(id)
    try {
      state.disposeEmitter.fire()
    } catch {
      /* ignore */
    }
    this.sendWebview({ kind: 'panel:dispose', id })
  }

  setPanelVisibility(id: string, visible: boolean, active: boolean): void {
    const state = this.webviewPanels.get(id)
    if (!state) return
    state.visible = visible
    state.active = active
    state.viewStateEmitter.fire({ webviewPanel: state.panel, visible, active })
  }

  async resolveWebviewView(viewId: string): Promise<WebviewViewInfo | null> {
    const self = this
    const existing = this.webviewViews.get(viewId)
    if (existing) return { viewId, title: existing.title, description: existing.description, html: existing.html }
    const registration = this.webviewViewProviders.get(viewId)
    if (!registration) return null
    const messageEmitter = createEmitter<unknown>()
    const visibilityEmitter = createEmitter<unknown>()
    const state = {} as WebviewViewState
    const webview: Record<string, unknown> = {
      options: {},
      get cspSource() {
        return 'data: blob: https:'
      },
      postMessage: async (message: unknown) => {
        this.sendWebview({ kind: 'view:post', id: viewId, message })
        return true
      },
      onDidReceiveMessage: (listener: (message: unknown) => unknown) => messageEmitter.event(listener),
      asWebviewUri: (uri: unknown) => this.asWebviewUri(registration.extensionId, uri),
    }
    Object.defineProperty(webview, 'html', {
      get: () => state.html ?? '',
      set: (value: string) => {
        state.html = String(value ?? '')
        this.sendWebview({ kind: 'view:html', id: viewId, html: state.html })
      },
    })
    const view: Record<string, unknown> = {
      viewType: viewId,
      webview,
      get title() {
        return state.title
      },
      set title(value: string | undefined) {
        state.title = value
        self.sendWebview({ kind: 'view:meta', id: viewId, title: value, description: state.description })
      },
      get description() {
        return state.description
      },
      set description(value: string | undefined) {
        state.description = value
        self.sendWebview({ kind: 'view:meta', id: viewId, title: state.title, description: value })
      },
      get badge() {
        return state.badge
      },
      set badge(value: { value: number; tooltip?: string } | undefined) {
        state.badge = value
        self.sendWebview({ kind: 'view:meta', id: viewId, title: state.title, description: state.description, badge: value })
      },
      get visible() {
        return true
      },
      show: () => undefined,
      onDidChangeVisibility: (listener: (value: unknown) => unknown) => visibilityEmitter.event(listener),
      onDidDispose: () => ({ dispose: () => undefined }),
      onDidChangeBadge: () => ({ dispose: () => undefined }),
    }
    Object.assign(state, {
      viewId,
      extensionId: registration.extensionId,
      title: undefined,
      description: undefined,
      badge: undefined,
      html: '',
      options: {},
      messageEmitter,
      visibilityEmitter,
      webview,
      view,
    })
    this.webviewViews.set(viewId, state)
    try {
      const resolve = registration.provider.resolveWebviewView as
        | ((view: unknown, context: unknown, token: unknown) => unknown)
        | undefined
      if (typeof resolve === 'function') {
        await resolve.call(registration.provider, view, { state: undefined }, createCancellationToken())
      }
    } catch (error) {
      this.log(`Webview view ${viewId} failed to resolve: ${String(error)}`, 'error')
    }
    return { viewId, title: state.title, description: state.description, html: state.html }
  }

  deliverWebviewMessage(id: string, message: unknown): void {
    const panel = this.webviewPanels.get(id)
    if (panel) {
      panel.messageEmitter.fire(message)
      return
    }
    const view = this.webviewViews.get(id)
    if (view) view.messageEmitter.fire(message)
  }

  webviewDisposedByRenderer(id: string): void {
    const panel = this.webviewPanels.get(id)
    if (panel) {
      this.webviewPanels.delete(id)
      try {
        panel.disposeEmitter.fire()
      } catch {
        /* ignore */
      }
      return
    }
    const view = this.webviewViews.get(id)
    if (view) {
      view.visibilityEmitter.fire(false)
    }
  }

  disposeView(viewId: string): void {
    const view = this.webviewViews.get(viewId)
    if (!view) return
    this.webviewViews.delete(viewId)
    this.sendWebview({ kind: 'view:dispose', id: viewId })
  }

  setContext(): void {
    /* Context keys are accepted for API compatibility. */
  }

  async activate(id: string): Promise<ActivatedExtension | null> {
    const extension = this.extensions.find((item) => item.id === id)
    if (!extension) return null
    const existing = this.activated.get(id)
    if (existing?.active) return existing
    const running = this.activating.get(id)
    if (running) return running

    const promise = this.doActivate(extension).finally(() => this.activating.delete(id))
    this.activating.set(id, promise)
    return promise
  }

  private async doActivate(extension: HostedExtension): Promise<ActivatedExtension | null> {
    if (!extension.main) return null
    const entry = path.resolve(extension.extensionPath, extension.main)
    if (!existsSync(entry)) {
      this.sendEvent({
        type: 'error',
        extensionId: extension.id,
        message: `Entry point not found: ${extension.main}`,
      })
      return null
    }

    this.disposeActivated(extension.id)
    const api = this.createApi(extension)
    const state: ActivatedExtension = {
      extension,
      api,
      module: null,
      subscriptions: [],
      active: true,
      exports: undefined,
    }
    this.activated.set(extension.id, state)

    const context = {
      subscriptions: state.subscriptions,
      extensionPath: extension.extensionPath,
      extensionUri: api.Uri ? (api.Uri as { file(path: string): unknown }).file(extension.extensionPath) : undefined,
      globalState: this.createMemento('global', extension.id),
      workspaceState: this.createMemento('workspace', extension.id),
      secrets: this.createSecrets(extension.id),
      storageUri: api.Uri ? (api.Uri as { file(path: string): unknown }).file(path.join(this.stateDir, 'storage', extension.id)) : undefined,
      globalStorageUri: api.Uri
        ? (api.Uri as { file(path: string): unknown }).file(path.join(this.stateDir, 'global-storage', extension.id))
        : undefined,
      logUri: api.Uri ? (api.Uri as { file(path: string): unknown }).file(path.join(this.stateDir, 'logs', extension.id)) : undefined,
      extensionMode: 1,
      environmentVariableCollection: {
        persistent: false,
        replace: () => undefined,
        append: () => undefined,
        prepend: () => undefined,
        get: () => undefined,
        forEach: () => undefined,
        delete: () => undefined,
        clear: () => undefined,
        getScoped: () => undefined,
      },
      extension: {
        id: extension.id,
        extensionUri: api.Uri ? (api.Uri as { file(path: string): unknown }).file(extension.extensionPath) : undefined,
        extensionPath: extension.extensionPath,
        isActive: true,
        packageJSON: extension.contributes,
        exports: undefined,
      },
      asAbsolutePath: (relative: string) => path.join(extension.extensionPath, relative),
    }

    try {
      clearRequireCache(extension.extensionPath)
      const req = createRequire(entry)
      let loaded: Record<string, unknown>
      try {
        loaded = req(entry) as Record<string, unknown>
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ERR_REQUIRE_ESM') throw error
        loaded = (await import(/* @vite-ignore */ `${pathToFileURL(entry).href}?v=${Date.now()}`)) as Record<string, unknown>
      }
      state.module = loaded
      const activate = (loaded.activate ?? (loaded.default as Record<string, unknown> | undefined)?.activate) as
        | ((context: unknown) => unknown)
        | undefined
      if (typeof activate === 'function') await activate(context)
      this.sendEvent({ type: 'activated', extensionId: extension.id })
      this.log(`Activated ${extension.displayName}`)
      return state
    } catch (error) {
      state.active = false
      this.activated.delete(extension.id)
      this.reportError(extension, error)
      return null
    }
  }

  private async deactivate(id: string): Promise<void> {
    const state = this.activated.get(id)
    if (!state) return
    try {
      const deactivate = (state.module?.deactivate ??
        (state.module?.default as Record<string, unknown> | undefined)?.deactivate) as (() => unknown) | undefined
      if (typeof deactivate === 'function') await deactivate()
    } catch (error) {
      this.log(`Deactivate failed for ${id}: ${String(error)}`, 'error')
    }
    this.disposeActivated(id)
    this.sendEvent({ type: 'deactivated', extensionId: id })
  }

  private disposeActivated(id: string): void {
    const state = this.activated.get(id)
    if (!state) return
    for (const disposable of state.subscriptions.splice(0)) {
      try {
        disposable.dispose()
      } catch {
        /* ignore */
      }
    }
    for (const [commandId, entry] of this.commands) {
      if (entry.extensionId === id) {
        this.commands.delete(commandId)
        this.sendEvent({ type: 'command-removed', id: commandId, extensionId: id })
      }
    }
    this.providers = this.providers.filter((provider) => provider.extensionId !== id)
    for (const [viewId, tree] of [...this.treeProviders]) {
      if (tree.extensionId !== id) continue
      try {
        tree.changeDisposable?.dispose()
      } catch {
        /* ignore */
      }
      this.treeProviders.delete(viewId)
      this.sendEvent({ type: 'tree-refresh', viewId, extensionId: id })
    }
    for (const [viewId, registration] of [...this.webviewViewProviders]) {
      if (registration.extensionId !== id) continue
      this.webviewViewProviders.delete(viewId)
      this.disposeView(viewId)
    }
    for (const panelId of [...this.webviewPanels.keys()]) {
      const panel = this.webviewPanels.get(panelId)
      if (panel?.extensionId === id) this.disposePanel(panelId)
    }
    for (const [key, collections] of this.diagnostics) {
      if (!key.startsWith(`${id}:`)) continue
      for (const target of collections.keys()) {
        this.sendEvent({ type: 'diagnostics', path: target, extensionId: id, collection: key, diagnostics: [] })
      }
      this.diagnostics.delete(key)
    }
    for (const watcher of this.fileSystemWatchers) {
      try {
        watcher.close()
      } catch {
        /* ignore */
      }
    }
    this.fileSystemWatchers.clear()
    this.activated.delete(id)
    clearRequireCache(state.extension.extensionPath)
  }

  async deactivateAll(): Promise<void> {
    for (const id of [...this.activated.keys()]) await this.deactivate(id)
  }

  async reload(): Promise<void> {
    await this.deactivateAll()
    this.commands.clear()
    this.providers = []
    await this.activateAll()
  }

  async executeCommand(id: string, args: unknown[] = []): Promise<unknown> {
    await this.activateForCommand(id)
    const handler = this.commands.get(id)
    if (handler) {
      try {
        return await handler.callback(...args)
      } catch (error) {
        this.log(`Command ${id} failed: ${String(error)}`, 'error')
        throw error
      }
    }
    if (isBuiltinCommand(id)) return this.executeBuiltin(id, args)
    const extension = this.extensions.find((item) => item.id === 'unknown') ?? null
    return this.request('executeCommand', { command: id, args }, extension?.id ?? 'veylora')
  }

  private async executeBuiltin(id: string, args: unknown[]): Promise<unknown> {
    if (id === 'setContext') return undefined
    if (id === 'vscode.open' || id === 'vscode.openWith') {
      const target = args[0]
      const targetPath = uriPath(target)
      if (targetPath) {
        await this.request('openPath', { path: targetPath }, 'veylora')
      }
      return undefined
    }
    if (id === 'vscode.diff') {
      const targetPath = uriPath(args[1]) ?? uriPath(args[0])
      if (targetPath) await this.request('openPath', { path: targetPath }, 'veylora')
      return undefined
    }
    if (id === 'vscode.openFolder') {
      const targetPath = uriPath(args[0])
      return this.request('executeCommand', { command: 'file.openFolder', args: targetPath ? [targetPath] : [] }, 'veylora')
    }
    return this.request('executeCommand', { command: id, args }, 'veylora')
  }

  notifyFromRenderer(event: { type: 'save' | 'change' | 'active' | 'close'; path?: string; languageId?: string; text?: string }): void {
    if (!event.path) return
    const document = this.documents.get(event.path) ?? this.createDocument(event.path, event.text ?? '', event.languageId)
    if (event.text !== undefined) {
      document.content = event.text
      document.version += 1
    }
    if (event.type === 'active') {
      this.activeDocumentPath = event.path
      this.emitters.activeEditor.fire({ document, selection: this.selectionFor(document) })
      this.emitters.visibleEditors.fire([this.createEditor(document)])
    } else if (event.type === 'save') {
      document.dirty = false
      this.emitters.saveDocument.fire(document)
    } else if (event.type === 'change') {
      document.dirty = true
      this.emitters.changeDocument.fire({ document, contentChanges: [{ text: event.text ?? '' }], reason: undefined })
    } else if (event.type === 'close') {
      this.documents.delete(event.path)
      this.emitters.closeDocument.fire(document)
    }
  }

  handleResponse(id: string, result: unknown, error?: string): void {
    const pending = this.pending.get(id)
    if (!pending) return
    this.pending.delete(id)
    clearTimeout(pending.timer)
    if (error) pending.reject(new Error(error))
    else pending.resolve(result)
  }

  async provideLanguage(request: ExtensionLanguageRequest): Promise<unknown> {
    const document = this.createDocument(request.path, request.text, request.languageId)
    document.content = request.text
    document.languageId = request.languageId
    const position = { line: request.line, character: request.column }
    const endPosition = { line: request.endLine ?? request.line, character: request.endColumn ?? request.column }
    const range = { start: position, end: endPosition }
    const token = createCancellationToken()
    const settings = this.options.getSettings()
    const formatOptions = { tabSize: settings.tabSize, insertSpaces: settings.insertSpaces }
    const entries = this.providers.filter(
      (provider) =>
        provider.kind === request.kind &&
        (provider.languages.includes('*') || provider.languages.includes(request.languageId)),
    )
    if (entries.length === 0) return null

    const invoke = async (entry: ProviderEntry, method: string, args: unknown[]): Promise<unknown> => {
      const provider = entry.provider as Record<string, unknown>
      const fn = provider[method]
      if (typeof fn !== 'function') return undefined
      try {
        return await (fn as (...values: unknown[]) => unknown).apply(provider, args)
      } catch (error) {
        this.log(`${request.kind} provider ${entry.id} failed: ${String(error)}`, 'error')
        return undefined
      }
    }

    switch (request.kind) {
      case 'completion': {
        const result: unknown[] = []
        for (const entry of entries) {
          const value = await invoke(entry, 'provideCompletionItems', [
            document,
            position,
            token,
            { triggerKind: request.triggerKind ?? 1, triggerCharacter: request.triggerCharacter },
          ])
          const items = Array.isArray(value) ? value : ((value as { items?: unknown[] } | undefined)?.items ?? [])
          for (const item of items) {
            const serialized = serializeCompletion(item, entry.id)
            if (serialized) result.push(serialized)
          }
        }
        return result
      }

      case 'hover': {
        for (const entry of entries) {
          const value = await invoke(entry, 'provideHover', [document, position, token])
          if (value) return serializeHover(value)
        }
        return null
      }

      case 'definition': {
        const result: unknown[] = []
        for (const entry of entries) {
          const value = await invoke(entry, 'provideDefinition', [document, position, token])
          const list = Array.isArray(value) ? value : value ? [value] : []
          for (const location of list) result.push(serializeLocation(location))
        }
        return result.filter(Boolean)
      }

      case 'documentSymbol': {
        const result: unknown[] = []
        for (const entry of entries) {
          const value = await invoke(entry, 'provideDocumentSymbols', [document, token])
          const list = Array.isArray(value) ? value : []
          for (const symbol of list) {
            const serialized = serializeSymbol(symbol)
            if (serialized) result.push(serialized)
          }
        }
        return result
      }

      case 'reference': {
        const result: unknown[] = []
        for (const entry of entries) {
          const value = await invoke(entry, 'provideReferences', [
            document,
            position,
            { includeDeclaration: true },
            token,
          ])
          const list = Array.isArray(value) ? value : []
          for (const location of list) {
            const serialized = serializeLocation(location)
            if (serialized) result.push(serialized)
          }
        }
        return result
      }

      case 'documentHighlight': {
        const result: unknown[] = []
        for (const entry of entries) {
          const value = await invoke(entry, 'provideDocumentHighlights', [document, position, token])
          const list = Array.isArray(value) ? value : []
          for (const item of list) {
            const highlight = item as { range?: RangeLike; kind?: number }
            if (!highlight.range) continue
            result.push({ range: serializeRange(highlight.range), kind: highlight.kind ?? 1 })
          }
        }
        return result
      }

      case 'signatureHelp': {
        for (const entry of entries) {
          const value = await invoke(entry, 'provideSignatureHelp', [
            document,
            position,
            token,
            { triggerKind: 1, triggerCharacter: request.triggerCharacter, isRetrigger: false },
          ])
          if (value) return serializeSignatureHelp(value)
        }
        return null
      }

      case 'foldingRange': {
        const result: unknown[] = []
        for (const entry of entries) {
          const value = await invoke(entry, 'provideFoldingRanges', [document, {}, token])
          const list = Array.isArray(value) ? value : []
          for (const item of list) {
            const folding = item as { start?: number; end?: number; kind?: string }
            if (typeof folding.start !== 'number' || typeof folding.end !== 'number') continue
            result.push({ startLine: folding.start, endLine: folding.end, kind: folding.kind })
          }
        }
        return result
      }

      case 'inlayHint': {
        const result: unknown[] = []
        for (const entry of entries) {
          const value = await invoke(entry, 'provideInlayHints', [document, range, token])
          const list = Array.isArray(value) ? value : []
          for (const item of list) {
            const hint = item as { position?: PositionLike; label?: unknown; kind?: number; tooltip?: unknown; paddingLeft?: boolean; paddingRight?: boolean }
            if (!hint.position) continue
            result.push({
              position: { line: hint.position.line, character: hint.position.character },
              label: stringifyHintLabel(hint.label),
              kind: hint.kind,
              tooltip: typeof hint.tooltip === 'string' ? hint.tooltip : undefined,
              paddingLeft: hint.paddingLeft,
              paddingRight: hint.paddingRight,
            })
          }
        }
        return result
      }

      case 'codeAction': {
        const diagnostics: unknown[] = []
        for (const collection of this.diagnostics.values()) {
          const list = collection.get(request.path)
          if (!list) continue
          for (const item of list) {
            diagnostics.push({
              range: {
                start: { line: item.startLine, character: item.startColumn },
                end: { line: item.endLine, character: item.endColumn },
              },
              message: item.message,
              severity: item.severity,
              code: item.code,
              source: item.source,
            })
          }
        }
        const result: unknown[] = []
        for (const entry of entries) {
          const value = await invoke(entry, 'provideCodeActions', [
            document,
            range,
            { diagnostics, only: undefined, triggerKind: 1 },
            token,
          ])
          const list = Array.isArray(value) ? value : []
          for (const action of list) {
            const serialized = serializeCodeAction(action)
            if (serialized) result.push(serialized)
          }
        }
        return result
      }

      case 'codeLens': {
        const result: unknown[] = []
        for (const entry of entries) {
          const value = await invoke(entry, 'provideCodeLenses', [document, token])
          const list = Array.isArray(value) ? value : []
          for (const item of list) {
            const lens = item as { range?: RangeLike; command?: { command?: string; title?: string; arguments?: unknown[] } }
            if (!lens.range || !lens.command?.command) continue
            result.push({
              range: serializeRange(lens.range),
              command: {
                command: lens.command.command,
                title: lens.command.title ?? lens.command.command,
                arguments: lens.command.arguments,
              },
            })
          }
        }
        return result
      }

      case 'documentFormatting':
      case 'documentRangeFormatting': {
        for (const entry of entries) {
          const value =
            request.kind === 'documentFormatting'
              ? await invoke(entry, 'provideDocumentFormattingEdits', [document, formatOptions, token])
              : await invoke(entry, 'provideDocumentRangeFormattingEdits', [
                  document,
                  range,
                  formatOptions,
                  token,
                ])
          const list = Array.isArray(value) ? value : value ? [value] : []
          const edits = list.map((item) => serializeTextEdit(item)).filter(Boolean)
          if (edits.length > 0) return edits
        }
        return []
      }

      case 'rename': {
        const newName = request.newName ?? ''
        for (const entry of entries) {
          const value = await invoke(entry, 'provideRenameEdits', [document, position, newName, token])
          if (value) return serializeWorkspaceEdit(value)
        }
        return null
      }

      case 'prepareRename': {
        for (const entry of entries) {
          const value = await invoke(entry, 'prepareRename', [document, position, token])
          if (!value) continue
          const record = value as { range?: RangeLike; placeholder?: string }
          if (record.range) return { range: serializeRange(record.range), placeholder: record.placeholder }
          if (typeof value === 'object' && 'start' in (value as object) && 'end' in (value as object)) {
            return { range: serializeRange(value as RangeLike) }
          }
        }
        return null
      }

      case 'workspaceSymbol': {
        const result: unknown[] = []
        for (const entry of entries) {
          const value = await invoke(entry, 'provideWorkspaceSymbols', [request.query ?? '', token])
          const list = Array.isArray(value) ? value : []
          for (const symbol of list) {
            const serialized = serializeSymbol(symbol)
            if (serialized) result.push(serialized)
          }
        }
        return result
      }

      case 'documentLink': {
        const result: unknown[] = []
        for (const entry of entries) {
          const value = await invoke(entry, 'provideDocumentLinks', [document, token])
          const list = Array.isArray(value) ? value : []
          for (const item of list) {
            const link = item as { range?: RangeLike; target?: unknown; tooltip?: string }
            if (!link.range) continue
            result.push({ range: serializeRange(link.range), target: typeof link.target === 'string' ? link.target : uriPath(link.target) ?? undefined, tooltip: link.tooltip })
          }
        }
        return result
      }

      default:
        return null
    }
  }

  private request(kind: string, payload: Record<string, unknown>, extensionId: string): Promise<unknown> {
    const id = crypto.randomUUID()
    const request = { ...payload, id, kind, extensionId } as ExtensionRequest
    this.options.sendRequest(request)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        resolve(undefined)
      }, 30_000)
      this.pending.set(id, { resolve, reject, timer })
    })
  }

  private createDocument(filePath: string, content: string, languageId?: string): TextDocumentShim {
    const existing = this.documents.get(filePath)
    if (existing) {
      if (existing.content !== content && content) existing.content = content
      return existing
    }
    const document = new TextDocumentShim(filePath, content, languageId ?? languageForPath(filePath))
    this.documents.set(filePath, document)
    this.emitters.openDocument.fire(document)
    return document
  }

  private selectionFor(document: TextDocumentShim): unknown {
    void document
    return {
      start: { line: 1, character: 1 },
      end: { line: 1, character: 1 },
      active: { line: 1, character: 1 },
      anchor: { line: 1, character: 1 },
      isEmpty: true,
    }
  }

  private createEditor(document: TextDocumentShim): Record<string, unknown> {
    const host = this
    return {
      document,
      selection: host.selectionFor(document),
      selections: [host.selectionFor(document)],
      viewColumn: 1,
      options: {},
      visibleRanges: [{ start: { line: 1, character: 1 }, end: { line: document.lineCount, character: 1 } }],
      edit: async (callback: (builder: unknown) => void) => {
        const edits: { startLine: number; startColumn: number; endLine: number; endColumn: number; text: string }[] = []
        callback({
          replace: (range: RangeLike, text: string) => {
            edits.push(toEdit(range, text))
          },
          insert: (position: PositionLike, text: string) => {
            edits.push(toEdit({ start: position, end: position }, text))
          },
          delete: (range: RangeLike) => edits.push(toEdit(range, '')),
          setEndOfLine: () => undefined,
        })
        const applied = await host.request('applyEdits', { path: document.fileName, edits }, host.extensionIdForDocument(document) ?? 'veylora')
        if (applied) {
          document.content = applyEditsToText(document.content, edits)
          document.version += 1
        }
        return Boolean(applied)
      },
      revealRange: (range?: RangeLike) => {
        if (!range) return
        void host.request(
          'revealRange',
          {
            path: document.fileName,
            startLine: range.start.line,
            startColumn: range.start.character,
            endLine: range.end.line,
            endColumn: range.end.character,
          },
          host.extensionIdForDocument(document) ?? 'veylora',
        )
      },
      show: () => {
        void host.request('openPath', { path: document.fileName }, host.extensionIdForDocument(document) ?? 'veylora')
      },
      hide: () => undefined,
      setDecorations: () => undefined,
      insertSnippet: () => Promise.resolve(true),
    }
  }

  private extensionIdForDocument(_document: TextDocumentShim): string | null {
    return null
  }

  private createMemento(kind: 'global' | 'workspace', extensionId: string): Record<string, unknown> {
    const store = kind === 'global' ? this.globalStateStore : this.workspaceStateStore
    const key = kind === 'global' ? extensionId : `${this.workspaceKey()}::${extensionId}`
    if (!store[key]) store[key] = {}
    const host = this
    return {
      keys: () => Object.keys(store[key]),
      get<T>(name: string, defaultValue?: T): T | undefined {
        return name in store[key] ? (store[key][name] as T) : defaultValue
      },
      update(name: string, value: unknown) {
        store[key][name] = value
        return host.persistState(kind)
      },
      setKeysForSync: () => undefined,
    }
  }

  private createSecrets(extensionId: string): Record<string, unknown> {
    if (!this.secretsStore[extensionId]) this.secretsStore[extensionId] = {}
    const host = this
    return {
      get: async (key: string) => {
        const value = host.secretsStore[extensionId][key]
        if (!value) return undefined
        return Buffer.from(value, 'base64').toString('utf8')
      },
      store: async (key: string, value: string) => {
        host.secretsStore[extensionId][key] = Buffer.from(value, 'utf8').toString('base64')
        await host.persistSecrets()
      },
      delete: async (key: string) => {
        delete host.secretsStore[extensionId][key]
        await host.persistSecrets()
      },
      onDidChange: () => ({ dispose: () => undefined }),
    }
  }

  private apiForFilename(filename: string | undefined): Record<string, unknown> {
    if (filename) {
      const extension = this.extensions.find((item) => isInside(item.extensionPath, filename))
      if (extension) return this.createApi(extension)
    }
    if (!this.genericApi) {
      this.genericApi = this.createApi({
        id: 'veylora.host',
        displayName: 'Veylora',
        description: '',
        version: this.options.version,
        publisher: 'Veylora',
        extensionPath: this.options.appRoot,
        activationEvents: [],
        contributes: {},
        enabled: true,
      })
    }
    return this.genericApi
  }

  private createApi(extension: HostedExtension): Record<string, unknown> {
    const host = this
    const isGeneric = extension.id === 'veylora.host'

    class Uri {
      scheme: string
      authority: string
      path: string
      query: string
      fragment: string
      fsPath: string

      constructor(scheme: string, authority: string, uriPath: string, query = '', fragment = '') {
        this.scheme = scheme
        this.authority = authority
        this.path = uriPath
        this.query = query
        this.fragment = fragment
        this.fsPath = uriPath
      }

      static file(filePath: string): Uri {
        return new Uri('file', '', path.resolve(filePath))
      }

      static parse(value: string): Uri {
        if (/^[a-zA-Z]:[\\/]/.test(value) || value.startsWith('/')) return Uri.file(value)
        try {
          const url = new URL(value)
          return new Uri(url.protocol.replace(':', ''), url.host, decodeURIComponent(url.pathname), url.search.slice(1), url.hash.slice(1))
        } catch {
          return Uri.file(value)
        }
      }

      static joinPath(base: Uri, ...parts: string[]): Uri {
        return new Uri(base.scheme, base.authority, path.join(base.path, ...parts), base.query, base.fragment)
      }

      with(change: Record<string, string | undefined>): Uri {
        return new Uri(
          change.scheme ?? this.scheme,
          change.authority ?? this.authority,
          change.path ?? this.path,
          change.query ?? this.query,
          change.fragment ?? this.fragment,
        )
      }

      toString(): string {
        if (this.scheme === 'file') return pathToFileURL(this.path).toString()
        return `${this.scheme}://${this.authority}${this.path}`
      }
    }

    class Position {
      line: number
      character: number
      constructor(line: number, character: number) {
        this.line = line
        this.character = character
      }
      isBefore(other: Position): boolean {
        return this.line < other.line || (this.line === other.line && this.character < other.character)
      }
      isBeforeOrEqual(other: Position): boolean {
        return this.isBefore(other) || (this.line === other.line && this.character === other.character)
      }
      isAfter(other: Position): boolean {
        return other.isBefore(this)
      }
      isAfterOrEqual(other: Position): boolean {
        return other.isBeforeOrEqual(this)
      }
      isEqual(other: Position): boolean {
        return this.line === other.line && this.character === other.character
      }
      compareTo(other: Position): number {
        if (this.line !== other.line) return this.line - other.line
        return this.character - other.character
      }
      translate(lineDelta = 0, characterDelta = 0): Position {
        return new Position(this.line + lineDelta, this.character + characterDelta)
      }
      with(line = this.line, character = this.character): Position {
        return new Position(line, character)
      }
    }

    class Range {
      start: Position
      end: Position
      constructor(startLine: number | Position, startColumn?: number | Position, endLine?: number, endColumn?: number) {
        if (startLine instanceof Position && startColumn instanceof Position) {
          this.start = startLine
          this.end = startColumn
        } else {
          this.start = new Position(startLine as number, startColumn as number)
          this.end = new Position(endLine ?? (startLine as number), endColumn ?? (startColumn as number))
        }
      }
      get isEmpty(): boolean {
        return this.start.isEqual(this.end)
      }
      get isSingleLine(): boolean {
        return this.start.line === this.end.line
      }
      contains(positionOrRange: Position | Range): boolean {
        const [start, end] = positionOrRange instanceof Range ? [positionOrRange.start, positionOrRange.end] : [positionOrRange, positionOrRange]
        return !start.isBefore(this.start) && !end.isAfter(this.end)
      }
      isEqual(other: Range): boolean {
        return this.start.isEqual(other.start) && this.end.isEqual(other.end)
      }
      intersection(other: Range): Range | undefined {
        const start = this.start.isAfter(other.start) ? this.start : other.start
        const end = this.end.isBefore(other.end) ? this.end : other.end
        return start.isAfter(end) ? undefined : new Range(start, end)
      }
      union(other: Range): Range {
        const start = this.start.isBefore(other.start) ? this.start : other.start
        const end = this.end.isAfter(other.end) ? this.end : other.end
        return new Range(start, end)
      }
      with(start?: Position, end?: Position): Range {
        return new Range(start ?? this.start, end ?? this.end)
      }
    }

    class Selection extends Range {
      anchor: Position
      active: Position
      constructor(anchorLine: number | Position, anchorCharacter?: number | Position, activeLine?: number, activeCharacter?: number) {
        if (anchorLine instanceof Position && anchorCharacter instanceof Position) {
          super(anchorLine, anchorCharacter)
          this.anchor = anchorLine
          this.active = anchorCharacter
        } else {
          super(anchorLine as number, anchorCharacter as number, activeLine, activeCharacter)
          this.anchor = new Position(anchorLine as number, anchorCharacter as number)
          this.active = new Position(activeLine ?? (anchorLine as number), activeCharacter ?? (anchorCharacter as number))
        }
      }
      get isReversed(): boolean {
        return this.anchor.isAfter(this.active)
      }
    }

    class Disposable {
      private callback: () => void
      constructor(callback: () => void) {
        this.callback = callback
      }
      static from(...items: { dispose(): unknown }[]): Disposable {
        return new Disposable(() => items.forEach((item) => item.dispose()))
      }
      dispose(): void {
        this.callback()
      }
    }

    class EventEmitter<T> {
      private listeners = new Set<Listener<T>>()
      event = (listener: Listener<T>) => {
        this.listeners.add(listener)
        return new Disposable(() => this.listeners.delete(listener))
      }
      fire(value: T): void {
        for (const listener of [...this.listeners]) listener(value)
      }
      dispose(): void {
        this.listeners.clear()
      }
    }

    class MarkdownString {
      value: string
      isTrusted = false
      supportThemeIcons = false
      constructor(value = '') {
        this.value = value
      }
      appendText(value: string): MarkdownString {
        this.value += value
        return this
      }
      appendMarkdown(value: string): MarkdownString {
        this.value += value
        return this
      }
      appendCodeblock(value: string, language = ''): MarkdownString {
        this.value += `\n\`\`\`${language}\n${value}\n\`\`\`\n`
        return this
      }
    }

    class SnippetString {
      value: string
      constructor(value = '') {
        this.value = value
      }
      appendText(value: string): SnippetString {
        this.value += value.replace(/\$|}|\\/g, '\\$&')
        return this
      }
      appendTabstop(value = 0): SnippetString {
        this.value += `$${value === 0 ? '0' : value}`
        return this
      }
      appendPlaceholder(value: string, number = 0): SnippetString {
        this.value += `\${${number}:${value}}`
        return this
      }
    }

    class ThemeIcon {
      id: string
      color?: unknown
      constructor(id: string, color?: unknown) {
        this.id = id
        this.color = color
      }
    }

    class ThemeColor {
      id: string
      constructor(id: string) {
        this.id = id
      }
    }

    class RelativePattern {
      base: string
      pattern: string
      constructor(base: string | Uri | { uri?: Uri }, pattern: string) {
        this.base = typeof base === 'string' ? base : base instanceof Uri ? base.fsPath : base.uri?.fsPath ?? ''
        this.pattern = pattern
      }
    }

    class CancellationTokenSource {
      private emitter = new EventEmitter<void>()
      token = {
        isCancellationRequested: false,
        onCancellationRequested: this.emitter.event,
      }
      cancel(): void {
        this.token.isCancellationRequested = true
        this.emitter.fire()
      }
      dispose(): void {
        this.emitter.dispose()
      }
    }

    class TextEdit {
      range: Range
      newText: string
      constructor(range: Range, newText: string) {
        this.range = range
        this.newText = newText
      }
      static replace(range: Range, newText: string): TextEdit {
        return new TextEdit(range, newText)
      }
      static insert(position: Position, newText: string): TextEdit {
        return new TextEdit(new Range(position, position), newText)
      }
      static delete(range: Range): TextEdit {
        return new TextEdit(range, '')
      }
      static setEndOfLine(): TextEdit {
        return new TextEdit(new Range(0, 0), '')
      }
    }

    class WorkspaceEdit {
      private textEdits: { uri: string; edits: RangeLikeTextEdit[] }[] = []
      private operations: { kind: string; uri: string; target?: string }[] = []
      get size(): number {
        return this.textEdits.length + this.operations.length
      }
      replace(uri: Uri | string, range: Range, newText: string): void {
        this.addEdit(uri, { range, newText })
      }
      insert(uri: Uri | string, position: Position, newText: string): void {
        this.addEdit(uri, { range: new Range(position, position), newText })
      }
      delete(uri: Uri | string, range: Range): void {
        this.addEdit(uri, { range, newText: '' })
      }
      createFile(uri: Uri | string, options?: { overwrite?: boolean; ignoreIfExists?: boolean }): void {
        this.operations.push({ kind: options?.overwrite ? 'create-overwrite' : 'create', uri: uriPath(uri) ?? '' })
      }
      deleteFile(uri: Uri | string, options?: { recursive?: boolean; ignoreIfNotExists?: boolean }): void {
        this.operations.push({ kind: options?.ignoreIfNotExists ? 'delete-if-exists' : 'delete', uri: uriPath(uri) ?? '' })
      }
      renameFile(oldUri: Uri | string, newUri: Uri | string, options?: { overwrite?: boolean }): void {
        this.operations.push({
          kind: options?.overwrite ? 'rename-overwrite' : 'rename',
          uri: uriPath(oldUri) ?? '',
          target: uriPath(newUri) ?? '',
        })
      }
      entries(): { uri: string; edits: RangeLikeTextEdit[] }[] {
        return this.textEdits
      }
      fileOperations(): { kind: string; uri: string; target?: string }[] {
        return this.operations
      }
      get(uri: Uri | string): RangeLikeTextEdit[] {
        return this.textEdits.find((entry) => entry.uri === uriPath(uri))?.edits ?? []
      }
      has(uri: Uri | string): boolean {
        return this.textEdits.some((entry) => entry.uri === uriPath(uri))
      }
      set(): void {
        /* no-op compatibility */
      }
      private addEdit(uri: Uri | string, edit: RangeLikeTextEdit): void {
        const target = uriPath(uri) ?? ''
        const entry = this.textEdits.find((item) => item.uri === target)
        if (entry) entry.edits.push(edit)
        else this.textEdits.push({ uri: target, edits: [edit] })
      }
    }

    class Diagnostic {
      range: Range
      message: string
      severity: number
      source?: string
      code?: string
      relatedInformation?: unknown[]
      tags?: number[]
      constructor(range: Range, message: string, severity = 0) {
        this.range = range
        this.message = message
        this.severity = severity
      }
    }

    class CompletionItem {
      label: string | { label: string }
      kind?: number
      detail?: string
      documentation?: unknown
      sortText?: string
      filterText?: string
      insertText?: string | SnippetString
      range?: Range
      textEdit?: unknown
      commitCharacters?: string[]
      preselect?: boolean
      constructor(label: string | { label: string }, kind?: number) {
        this.label = label
        this.kind = kind
      }
    }

    class Hover {
      contents: unknown[]
      range?: Range
      constructor(contents: unknown, range?: Range) {
        this.contents = Array.isArray(contents) ? contents : [contents]
        this.range = range
      }
    }

    class Location {
      uri: Uri
      range: Range
      constructor(uri: Uri, positionOrRange: Position | Range) {
        this.uri = uri
        this.range = positionOrRange instanceof Range ? positionOrRange : new Range(positionOrRange, positionOrRange)
      }
    }

    class DocumentSymbol {
      name: string
      detail = ''
      kind: number
      range: Range
      selectionRange: Range
      children: DocumentSymbol[] = []
      constructor(name: string, detail: string, kind: number, range: Range, selectionRange: Range) {
        this.name = name
        this.detail = detail
        this.kind = kind
        this.range = range
        this.selectionRange = selectionRange
      }
    }

    class SymbolInformation {
      name: string
      kind: number
      location: Location
      containerName: string
      constructor(name: string, kind: number, containerName: string, location: Location) {
        this.name = name
        this.kind = kind
        this.containerName = containerName
        this.location = location
      }
    }

    const configuration = {
      get<T>(section: string, defaultValue?: T): T | undefined {
        const value = getConfigValue(section)
        return (value === undefined ? defaultValue : value) as T | undefined
      },
      has(section: string): boolean {
        return getConfigValue(section) !== undefined
      },
      inspect(section: string): unknown {
        const value = getConfigValue(section)
        return { key: section, defaultValue: value, globalValue: value, workspaceValue: undefined, workspaceFolderValue: undefined }
      },
      async update(section: string, value: unknown): Promise<void> {
        host.setConfigValue(section, value)
      },
    }

    function getConfigValue(section: string): unknown {
      const settings = host.options.getSettings() as unknown as Record<string, unknown>
      const direct = readPath(settings, section)
      if (direct !== undefined) return direct
      return host.configStore[section]
    }

    const statusItems = new Map<string, Record<string, unknown>>()
    let statusCounter = 0

    const outputChannels = new Map<string, Record<string, unknown>>()

    const textDocuments: TextDocumentShim[] = []
    const docRegistry = {
      get(filePath: string) {
        const found = textDocuments.find((doc) => doc.fileName === filePath)
        if (found) return found
        return host.documents.get(filePath)
      },
      add(doc: TextDocumentShim) {
        if (!textDocuments.includes(doc)) textDocuments.push(doc)
      },
    }

    const TestRunProfileKind = { Run: 1, Debug: 2, Coverage: 3 }

    class TestTag {
      id: string
      constructor(id: string) {
        this.id = String(id)
      }
      toString(): string {
        return this.id
      }
    }

    class TestMessage {
      message: string
      expected?: string
      actual?: string
      location?: unknown
      constructor(message: string | { message?: string }) {
        this.message = typeof message === 'string' ? message : String(message?.message ?? '')
      }
    }

    class TestItemCollection {
      private readonly entries = new Map<string, TestItem>()
      private readonly changeEmitter = createEmitter<unknown>()
      readonly onDidChange = this.changeEmitter.event
      constructor(
        private readonly controller: TestController,
        private readonly parent: TestItem | null,
      ) {}

      get size(): number {
        return this.entries.size
      }

      add(item: TestItem): void {
        if (!item || !item.id || this.entries.has(item.id)) return
        item.parent = this.parent ?? undefined
        this.entries.set(item.id, item)
        this.fire()
      }

      delete(itemOrId: TestItem | string): void {
        const id = typeof itemOrId === 'string' ? itemOrId : itemOrId?.id
        if (!id || !this.entries.delete(id)) return
        this.fire()
      }

      replace(items: readonly TestItem[]): void {
        this.entries.clear()
        for (const item of items ?? []) {
          if (!item || !item.id) continue
          item.parent = this.parent ?? undefined
          this.entries.set(item.id, item)
        }
        this.fire()
      }

      get(id: string): TestItem | undefined {
        return this.entries.get(id)
      }

      forEach(callback: (item: TestItem) => unknown): void {
        for (const item of this.entries.values()) callback(item)
      }

      [Symbol.iterator](): IterableIterator<TestItem> {
        return this.entries.values()
      }

      private fire(): void {
        this.changeEmitter.fire(undefined)
        host.scheduleTestSnapshot()
      }
    }

    class TestRunRequest {
      readonly include?: readonly TestItem[]
      readonly exclude?: readonly TestItem[]
      readonly profile?: HostTestProfile
      readonly continuous: boolean
      readonly preserveFocus: boolean
      constructor(
        include?: readonly TestItem[],
        exclude?: readonly TestItem[],
        profile?: HostTestProfile,
        continuous = false,
        preserveFocus = false,
      ) {
        this.include = include
        this.exclude = exclude
        this.profile = profile
        this.continuous = continuous
        this.preserveFocus = preserveFocus
      }
    }

    class TestRun {
      readonly id: string
      readonly name?: string
      readonly token: unknown
      readonly request: unknown
      private readonly tokenSource = new HostCancellationTokenSource()
      private readonly controllerKey: string
      private ended = false

      constructor(controller: TestController, request: unknown, name?: string) {
        this.id = `run-${++host.testRunCounter}`
        this.name = name
        this.request = request
        this.controllerKey = controller.key
        this.token = this.tokenSource.token
        host.beginTestRun(controller.key, this.id, this.tokenSource)
      }

      enqueued(items: TestItem | readonly TestItem[]): void {
        for (const item of Array.isArray(items) ? items : [items]) this.update(item, 'queued')
      }

      started(item: TestItem): void {
        this.update(item, 'running')
      }

      passed(item: TestItem, duration?: number): void {
        this.update(item, 'passed', duration)
      }

      failed(item: TestItem, message: unknown, duration?: number): void {
        this.update(item, 'failed', duration, testMessageText(message))
      }

      errored(item: TestItem, message: unknown, duration?: number): void {
        this.update(item, 'errored', duration, testMessageText(message))
      }

      skipped(item: TestItem): void {
        this.update(item, 'skipped')
      }

      appendOutput(output: unknown): void {
        host.emitTestOutput(this.id, String(output ?? ''))
      }

      appendTrace(trace: unknown): void {
        host.emitTestOutput(this.id, String(trace ?? ''))
      }

      end(): void {
        if (this.ended) return
        this.ended = true
        host.endTestRun(this.id)
      }

      private update(
        item: TestItem,
        status: TestItemStatus,
        duration?: number,
        message?: string,
      ): void {
        if (!item || item.controllerKey !== this.controllerKey) return
        host.updateTestStatus(
          this.controllerKey,
          item.id,
          status,
          typeof duration === 'number' && Number.isFinite(duration) ? duration : undefined,
          message,
          this.id,
        )
      }
    }

    class TestItem {
      readonly id: string
      label: string
      uri?: unknown
      range?: unknown
      canResolveChildren = false
      busy = false
      tags: unknown[] = []
      error?: unknown
      parent: TestItem | undefined
      readonly children: TestItemCollection
      readonly controller: TestController

      constructor(controller: TestController, id: string, label: string, uri?: unknown, range?: unknown) {
        this.controller = controller
        this.id = String(id)
        this.label = String(label)
        this.uri = uri
        this.range = range
        this.children = new TestItemCollection(controller, this)
      }

      get controllerKey(): string {
        return this.controller.key
      }
    }

    class TestController {
      readonly id: string
      readonly key: string
      readonly label: string
      readonly items: TestItemCollection
      readonly profiles = new Map<
        string,
        HostTestProfile & {
          createRun?: (request: unknown, name?: string) => TestRun
          createRequest?: (items?: readonly TestItem[]) => TestRunRequest
        }
      >()
      resolveHandler?: (item?: TestItem) => unknown
      refreshHandler?: () => unknown
      private disposed = false

      constructor(id: string, label: string) {
        this.id = String(id)
        this.key = `${extension.id}:${this.id}`
        this.label = String(label)
        this.items = new TestItemCollection(this, null)
        host.registerTestController(this as unknown as HostTestController)
      }

      createTestItem(id: string, label: string, uri?: unknown): TestItem {
        return new TestItem(this, id, label, uri)
      }

      createRunProfile(
        label: string,
        kind: number,
        runHandler: (request: unknown, token: unknown) => unknown,
        isDefault = false,
        tag?: unknown,
        description?: string,
      ): HostTestProfile {
        const profile: HostTestProfile & {
          createRun?: (request: unknown, name?: string) => TestRun
          createRequest?: (items?: readonly TestItem[]) => TestRunRequest
        } = {
          id: `profile-${++host.testProfileCounter}`,
          label: String(label),
          kind: Number(kind) || TestRunProfileKind.Run,
          isDefault: Boolean(isDefault),
          description: typeof description === 'string' ? description : undefined,
          handler: runHandler,
          tag,
        }
        profile.createRequest = (include) => new TestRunRequest(include, undefined, profile)
        profile.createRun = (request, runName) => new TestRun(this, request, runName)
        this.profiles.set(profile.id, profile)
        host.scheduleTestSnapshot()
        return profile
      }

      createTestRun(request: TestRunRequest, name?: string): TestRun {
        return new TestRun(this, request, typeof name === 'string' ? name : undefined)
      }

      invalidateTest(_item?: TestItem): void {
        host.scheduleTestSnapshot()
      }

      dispose(): void {
        this.disposed = true
        host.removeTestController(this as unknown as HostTestController)
      }
    }

    function testMessageText(message: unknown): string {
      if (message === undefined || message === null) return ''
      if (typeof message === 'string') return message
      if (message instanceof Error) return message.message
      if (Array.isArray(message)) return message.map(testMessageText).filter(Boolean).join('\n')
      const record = message as { message?: unknown; expected?: unknown; actual?: unknown }
      const base = typeof record.message === 'string' ? record.message : String(message)
      const details: string[] = []
      if (record.expected !== undefined) details.push(`Expected: ${String(record.expected)}`)
      if (record.actual !== undefined) details.push(`Actual: ${String(record.actual)}`)
      return details.length > 0 ? `${base}\n${details.join('\n')}` : base
    }

    const api: Record<string, unknown> = {
      version: host.options.version,
      Uri,
      Position,
      Range,
      Selection,
      Location,
      Disposable,
      EventEmitter,
      CancellationTokenSource,
      CancellationToken: { None: { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => undefined }) } },
      CancellationError: class CancellationError extends Error {},
      RelativePattern,
      ThemeColor,
      ThemeIcon,
      MarkdownString,
      SnippetString,
      TextEdit,
      WorkspaceEdit,
      Diagnostic,
      CompletionItem,
      CompletionList: class CompletionList {
        items: unknown[]
        isIncomplete: boolean
        constructor(items: unknown[] = [], isIncomplete = false) {
          this.items = items
          this.isIncomplete = isIncomplete
        }
      },
      Hover,
      DocumentSymbol,
      SymbolInformation,
      CodeAction: class CodeAction {
        title: string
        kind?: unknown
        edit?: WorkspaceEdit
        command?: unknown
        diagnostics?: unknown[]
        constructor(title: string, kind?: unknown) {
          this.title = title
          this.kind = kind
        }
      },
      CodeActionKind: {
        Empty: '',
        QuickFix: 'quickfix',
        Refactor: 'refactor',
        RefactorExtract: 'refactor.extract',
        RefactorInline: 'refactor.inline',
        RefactorRewrite: 'refactor.rewrite',
        Source: 'source',
        SourceFixAll: 'source.fixAll',
      },
      TestTag,
      TestMessage,
      TestItem,
      TestController,
      TestRun,
      TestRunRequest,
      TestRunProfileKind,
      DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
      CompletionItemKind: {
        Text: 0,
        Method: 1,
        Function: 2,
        Constructor: 3,
        Field: 4,
        Variable: 5,
        Class: 6,
        Interface: 7,
        Module: 8,
        Property: 9,
        Unit: 10,
        Value: 11,
        Enum: 12,
        Keyword: 13,
        Snippet: 14,
        Color: 15,
        File: 16,
        Reference: 17,
        Folder: 18,
        EnumMember: 19,
        Constant: 20,
        Struct: 21,
        Event: 22,
        Operator: 23,
        TypeParameter: 24,
      },
      StatusBarAlignment: { Left: 1, Right: 2 },
      ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 },
      ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
      FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
      UIKind: { Desktop: 1, Web: 2 },
      ExtensionMode: { Production: 1, Development: 2, Test: 3 },
      ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
      QuickPickItemKind: { Separator: -1, Default: 0 },
      TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
      SymbolKind: {
        File: 0,
        Module: 1,
        Namespace: 2,
        Package: 3,
        Class: 4,
        Method: 5,
        Property: 6,
        Field: 7,
        Constructor: 8,
        Enum: 9,
        Interface: 10,
        Function: 11,
        Variable: 12,
        Constant: 13,
        String: 14,
        Number: 15,
        Boolean: 16,
        Array: 17,
        Object: 18,
        Key: 19,
        Null: 20,
        EnumMember: 21,
        Struct: 22,
        Event: 23,
        Operator: 24,
        TypeParameter: 25,
      },
      EndOfLine: { LF: 1, CRLF: 2 },
      TextEditorRevealType: { Default: 0, InCenter: 1, InCenterIfOutsideViewport: 2, AtTop: 3 },
      TextEditorSelectionChangeKind: { Keyboard: 1, Mouse: 2, Command: 3 },
      OverviewRulerLane: { Left: 1, Center: 2, Right: 4, Full: 7 },
      DecorationRangeBehavior: { OpenOpen: 0, ClosedClosed: 1, OpenClosed: 2, ClosedOpen: 3 },
      env: {
        appName: 'Veylora',
        appRoot: extension.extensionPath,
        appHost: 'desktop',
        language: 'en',
        machineId: machineId(host.options.userDataDir),
        sessionId: crypto.randomUUID(),
        isNewAppInstall: false,
        isTelemetryEnabled: false,
        onDidChangeTelemetryEnabled: () => ({ dispose: () => undefined }),
        uriScheme: 'veylora',
        remoteName: undefined,
        uiKind: 1,
        clipboard: {
          readText: async () => String((await host.options.rpc('clipboardRead', {})) ?? ''),
          writeText: async (value: string) => {
            await host.options.rpc('clipboardWrite', { value })
          },
        },
        openExternal: async (uri: Uri) => {
          const target = typeof uri === 'string' ? uri : uri.toString()
          if (/^(https?:|mailto:)/i.test(target)) await host.options.rpc('openExternal', { url: target })
        },
        asExternalUri: async (uri: Uri) => uri,
      },
      commands: {
        registerCommand(command: string, callback: (...args: unknown[]) => unknown, thisArg?: unknown) {
          host.commands.set(command, {
            extensionId: extension.id,
            callback: thisArg ? callback.bind(thisArg) : callback,
          })
          host.sendEvent({
            type: 'command',
            id: command,
            title: command,
            extensionId: extension.id,
          })
          return new Disposable(() => {
            const current = host.commands.get(command)
            if (current?.extensionId === extension.id) host.commands.delete(command)
          })
        },
        registerTextEditorCommand(command: string, callback: (...args: unknown[]) => unknown) {
          return (
            api.commands as {
              registerCommand(command: string, callback: (...args: unknown[]) => unknown): { dispose(): void }
            }
          ).registerCommand(command, callback)
        },
        executeCommand(command: string, ...args: unknown[]) {
          return host.executeCommand(command, args)
        },
        getCommands: async () => [...host.commands.keys(), ...manifestCommandIds(extension)],
        registerDiffInformationCommand: () => new Disposable(() => undefined),
      },
      window: {
        get activeTextEditor() {
          const doc = host.activeDocumentPath ? docRegistry.get(host.activeDocumentPath) : undefined
          return doc ? host.createEditor(doc) : undefined
        },
        get visibleTextEditors() {
          const doc = host.activeDocumentPath ? docRegistry.get(host.activeDocumentPath) : undefined
          return doc ? [host.createEditor(doc)] : []
        },
        get state() {
          return { focused: true, active: true }
        },
        showInformationMessage(message: string, ...rest: unknown[]) {
          return showMessage('info', message, rest)
        },
        showWarningMessage(message: string, ...rest: unknown[]) {
          return showMessage('warning', message, rest)
        },
        showErrorMessage(message: string, ...rest: unknown[]) {
          return showMessage('error', message, rest)
        },
        showInputBox(options: Record<string, unknown> = {}) {
          return host.request(
            'showInput',
            {
              title: options.title,
              prompt: options.prompt,
              value: options.value,
              password: options.password,
            },
            extension.id,
          )
        },
        showQuickPick(items: unknown, options: Record<string, unknown> = {}) {
          const list = Array.isArray(items) ? items : []
          return host
            .request(
              'showQuickPick',
              {
                items: list.map((item) => ({
                  label: typeof item === 'string' ? item : (item as { label?: string }).label ?? String(item),
                  description: (item as { description?: string }).description,
                  detail: (item as { detail?: string }).detail,
                  picked: (item as { picked?: boolean }).picked,
                })),
                placeholder: options.placeHolder ?? options.title,
              },
              extension.id,
            )
            .then((index) => (typeof index === 'number' ? list[index] : undefined))
        },
        showOpenDialog(options: Record<string, unknown> = {}) {
          return showDialog('open', options)
        },
        showSaveDialog(options: Record<string, unknown> = {}) {
          return showDialog('save', options)
        },
        showTextDocument(target: unknown, options: Record<string, unknown> = {}) {
          const doc = target instanceof TextDocumentShim ? target : docRegistry.get(uriPath(target) ?? '')
          if (!doc) return Promise.resolve(undefined)
          return host
            .request(
              'openPath',
              {
                path: doc.fileName,
                line: (options.selection as RangeLike | undefined)?.start.line,
                column: (options.selection as RangeLike | undefined)?.start.character,
              },
              extension.id,
            )
            .then(() => host.createEditor(doc))
        },
        createOutputChannel(name: string) {
          const existing = outputChannels.get(name)
          if (existing) return existing
          let visible = false
          const channel: Record<string, unknown> = {
            name,
            append: (text: string) => host.sendEvent({ type: 'output', channel: name, text, extensionId: extension.id }),
            appendLine: (text: string) => host.sendEvent({ type: 'output', channel: name, text: `${text}\n`, extensionId: extension.id }),
            replace: (text: string) => host.sendEvent({ type: 'output', channel: name, text, extensionId: extension.id }),
            clear: () => host.sendEvent({ type: 'output', channel: name, text: '\x1b[clear]', extensionId: extension.id }),
            show: () => {
              visible = true
              return Promise.resolve()
            },
            hide: () => {
              visible = false
            },
            dispose: () => outputChannels.delete(name),
          }
          Object.defineProperty(channel, 'visible', { get: () => visible })
          outputChannels.set(name, channel)
          return channel
        },
        createStatusBarItem(alignmentOrId?: unknown, priorityOrAlignment?: number, priority?: number) {
          const id = `${extension.id}.status.${++statusCounter}`
          const alignment = alignmentOrId === 2 || alignmentOrId === 'right' ? 'right' : 'left'
          const level = typeof priorityOrAlignment === 'number' ? priorityOrAlignment : priority ?? 0
          const target = {
            id,
            text: '',
            tooltip: '' as string | undefined,
            command: undefined as string | undefined,
            alignment,
            priority: level,
            visible: false,
          }
          const sync = () => {
            host.sendEvent({
              type: 'status',
              id,
              text: target.text,
              tooltip: target.tooltip,
              command: target.command,
              alignment: target.alignment as 'left' | 'right',
              priority: target.priority,
              visible: target.visible,
              extensionId: extension.id,
            })
          }
          const item = {
            get id() {
              return id
            },
            get text() {
              return target.text
            },
            set text(value: string) {
              target.text = value
              sync()
            },
            get tooltip() {
              return target.tooltip
            },
            set tooltip(value: string | undefined) {
              target.tooltip = value
              sync()
            },
            get command() {
              return target.command
            },
            set command(value: string | undefined) {
              target.command = value
              sync()
            },
            get backgroundColor() {
              return undefined
            },
            set backgroundColor(_value: unknown) {
              /* no-op */
            },
            show: () => {
              target.visible = true
              sync()
            },
            hide: () => {
              target.visible = false
              sync()
            },
            dispose: () => {
              target.visible = false
              sync()
            },
          }
          return item
        },
        createStatusBarItemLegacy: () => undefined,
        createTerminal(options: Record<string, unknown> = {}) {
          return {
            name: options.name ?? 'Extension Terminal',
            processId: Promise.resolve(undefined),
            creationOptions: options,
            exitStatus: undefined,
            state: { isInteractedWith: false },
            sendText: () => undefined,
            show: () => undefined,
            hide: () => undefined,
            dispose: () => undefined,
            onDidClose: () => new Disposable(() => undefined),
          }
        },
        onDidChangeActiveTextEditor: host.emitters.activeEditor.event,
        onDidChangeVisibleTextEditors: host.emitters.visibleEditors.event,
        onDidChangeTextEditorSelection: host.emitters.changeSelection.event,
        onDidChangeWindowState: host.emitters.changeWindowState.event,
        onDidChangeTextEditorVisibleRanges: () => new Disposable(() => undefined),
        onDidOpenTerminal: host.emitters.openTerminal.event,
        onDidCloseTerminal: host.emitters.closeTerminal.event,
        withProgress(_options: unknown, task: (...args: unknown[]) => unknown) {
          return task({ report: () => undefined }, createCancellationToken())
        },
        setStatusBarMessage(text: string, timeoutOrThenable?: unknown) {
          host.sendEvent({ type: 'status', id: `${extension.id}.message`, text, alignment: 'left', priority: 0, visible: true, extensionId: extension.id })
          if (typeof timeoutOrThenable === 'number') {
            setTimeout(() => {
              host.sendEvent({ type: 'status', id: `${extension.id}.message`, text: '', alignment: 'left', priority: 0, visible: false, extensionId: extension.id })
            }, timeoutOrThenable)
          }
          return new Disposable(() => {
            host.sendEvent({ type: 'status', id: `${extension.id}.message`, text: '', alignment: 'left', priority: 0, visible: false, extensionId: extension.id })
          })
        },
        createWebviewPanel(viewType: string, title: string, _showOptions?: unknown, options: Record<string, unknown> = {}) {
          return host.createWebviewPanel(extension.id, viewType, title, options)
        },
        registerWebviewPanelSerializer(_viewType: string, _serializer: unknown) {
          return new Disposable(() => undefined)
        },
        registerWebviewViewProvider(viewId: string, provider: Record<string, unknown>) {
          if (!viewId || !provider) return new Disposable(() => undefined)
          host.webviewViewProvidersForApi.set(viewId, { extensionId: extension.id, provider })
          return new Disposable(() => {
            const current = host.webviewViewProvidersForApi.get(viewId)
            if (current?.extensionId === extension.id) {
              host.webviewViewProvidersForApi.delete(viewId)
              host.disposeView(viewId)
            }
          })
        },
        registerTreeDataProvider(viewId: string, provider: TreeProviderLike) {
          return host.registerTreeProvider(viewId, extension.id, provider)
        },
        createTreeView(viewId: string, options: { treeDataProvider?: TreeProviderLike; showCollapseAll?: boolean }) {
          const provider = options?.treeDataProvider
          const registration = provider
            ? host.registerTreeProvider(viewId, extension.id, provider)
            : { dispose: () => undefined }
          const state = host.treeProvidersForApi.get(viewId)
          return {
            viewId,
            get selection() {
              return host.treeProvidersForApi.get(viewId)?.selection ?? []
            },
            get visible() {
              return host.treeProvidersForApi.get(viewId)?.visible ?? true
            },
            get title() {
              return host.treeProvidersForApi.get(viewId)?.title
            },
            set title(value: string | undefined) {
              const target = host.treeProvidersForApi.get(viewId)
              if (target) target.title = value
            },
            get description() {
              return host.treeProvidersForApi.get(viewId)?.description
            },
            set description(value: string | undefined) {
              const target = host.treeProvidersForApi.get(viewId)
              if (target) target.description = value
            },
            badge: undefined,
            message: undefined,
            reveal: async () => undefined,
            onDidChangeSelection: (listener: (value: unknown) => unknown) =>
              host.treeProvidersForApi.get(viewId)?.selectionEmitter.event(listener as (value: unknown) => unknown) ??
              new Disposable(() => undefined),
            onDidChangeVisibility: (listener: (value: unknown) => unknown) =>
              host.treeProvidersForApi.get(viewId)?.visibilityEmitter.event(listener as (value: unknown) => unknown) ??
              new Disposable(() => undefined),
            onDidExpandElement: (listener: (value: unknown) => unknown) =>
              host.treeProvidersForApi.get(viewId)?.expandEmitter.event(listener as (value: unknown) => unknown) ??
              new Disposable(() => undefined),
            onDidCollapseElement: (listener: (value: unknown) => unknown) =>
              host.treeProvidersForApi.get(viewId)?.collapseEmitter.event(listener as (value: unknown) => unknown) ??
              new Disposable(() => undefined),
            dispose: () => {
              registration.dispose()
              void state
            },
          }
        },
        registerUriHandler(handler: Record<string, unknown>) {
          host.uriHandlerForApi = handler
          return new Disposable(() => {
            if (host.uriHandlerForApi === handler) host.uriHandlerForApi = null
          })
        },
        registerFileDecorationProvider() {
          return new Disposable(() => undefined)
        },
        createOutputChannel2: () => undefined,
      },
      workspace: {
        get name() {
          return host.root ? path.basename(host.root) : undefined
        },
        get rootPath() {
          return host.root ?? undefined
        },
        get workspaceFolders() {
          return host.root
            ? [{ uri: Uri.file(host.root), name: path.basename(host.root), index: 0 }]
            : undefined
        },
        get textDocuments() {
          return [...host.documents.values()]
        },
        getWorkspaceFolder(uri: unknown) {
          const target = uriPath(uri)
          if (!host.root || !target || !isInside(host.root, target)) return undefined
          return { uri: Uri.file(host.root), name: path.basename(host.root), index: 0 }
        },
        asRelativePath(uri: unknown) {
          const target = uriPath(uri)
          if (!target || !host.root) return target ?? ''
          return path.relative(host.root, target)
        },
        getConfiguration(section?: string) {
          void section
          return configuration
        },
        openTextDocument: async (target?: unknown) => {
          if (target && typeof target === 'object' && 'content' in (target as Record<string, unknown>)) {
            const options = target as { content: string; language?: string }
            const doc = new TextDocumentShim(`untitled:Untitled-${Date.now()}`, options.content, options.language ?? 'plaintext', true)
            docRegistry.add(doc)
            return doc
          }
          const targetPath = uriPath(target)
          if (!targetPath) throw new Error('openTextDocument requires a file path or Uri')
          const existing = docRegistry.get(targetPath)
          if (existing) return existing
          const content = await fs.readFile(targetPath, 'utf8')
          const doc = host.createDocument(targetPath, content)
          docRegistry.add(doc)
          return doc
        },
        applyEdit: async (edit: WorkspaceEdit) => {
          let applied = true
          for (const operation of edit.fileOperations()) {
            try {
              if (operation.kind.startsWith('create')) await fs.mkdir(path.dirname(operation.uri), { recursive: true }).then(() => fs.writeFile(operation.uri, '', { flag: operation.kind === 'create' ? 'wx' : 'w' }))
              else if (operation.kind.startsWith('delete')) await fs.rm(operation.uri, { recursive: true, force: operation.kind === 'delete-if-exists' })
              else if (operation.kind.startsWith('rename') && operation.target) await fs.rename(operation.uri, operation.target)
            } catch {
              applied = false
            }
          }
          for (const entry of edit.entries()) {
            const edits = entry.edits.map((item) => ({
              startLine: item.range.start.line,
              startColumn: item.range.start.character,
              endLine: item.range.end.line,
              endColumn: item.range.end.character,
              text: item.newText,
            }))
            const result = await host.request('applyEdits', { path: entry.uri, edits }, extension.id)
            if (!result) applied = false
          }
          return applied
        },
        saveAll: async (includeUntitled = false) => {
          let saved = false
          for (const document of host.documents.values()) {
            if (document.isUntitled && !includeUntitled) continue
            if (!document.dirty) continue
            try {
              if (!document.isUntitled) await fs.writeFile(document.fileName, document.content, 'utf8')
              document.dirty = false
              saved = true
              host.emitters.saveDocument.fire(document)
            } catch {
              /* ignore */
            }
          }
          return saved
        },
        findFiles: async (include: string, exclude?: string) => host.findFiles(include, exclude),
        createFileSystemWatcher: (globPattern: unknown, _ignoreCreate?: boolean, _ignoreChange?: boolean, _ignoreDelete?: boolean) =>
          host.createWatcher(globPattern),
        onDidSaveTextDocument: host.emitters.saveDocument.event,
        onDidOpenTextDocument: host.emitters.openDocument.event,
        onDidCloseTextDocument: host.emitters.closeDocument.event,
        onDidChangeTextDocument: host.emitters.changeDocument.event,
        onDidChangeConfiguration: host.emitters.changeConfiguration.event,
        onDidChangeWorkspaceFolders: host.emitters.changeWorkspaceFolders.event,
        onDidChangeTextDocument2: () => new Disposable(() => undefined),
        registerTextDocumentContentProvider() {
          return new Disposable(() => undefined)
        },
        registerFileSystemProvider() {
          return new Disposable(() => undefined)
        },
        fs: {
          async readFile(uri: unknown) {
            return new Uint8Array(await fs.readFile(uriPath(uri) ?? ''))
          },
          async writeFile(uri: unknown, content: Uint8Array) {
            const target = uriPath(uri)
            if (!target) throw new Error('Invalid file uri')
            await fs.mkdir(path.dirname(target), { recursive: true })
            await fs.writeFile(target, content)
          },
          async readDirectory(uri: unknown) {
            const target = uriPath(uri) ?? ''
            const entries = await fs.readdir(target, { withFileTypes: true })
            return entries.map((entry) => [
              entry.name,
              entry.isDirectory() ? 2 : entry.isSymbolicLink() ? 64 : 1,
            ])
          },
          async stat(uri: unknown) {
            const stat = await fs.stat(uriPath(uri) ?? '')
            return {
              type: stat.isDirectory() ? 2 : 1,
              ctime: stat.ctimeMs,
              mtime: stat.mtimeMs,
              size: stat.size,
            }
          },
          async delete(uri: unknown, options?: { recursive?: boolean }) {
            await fs.rm(uriPath(uri) ?? '', { recursive: Boolean(options?.recursive), force: true })
          },
          async createDirectory(uri: unknown) {
            await fs.mkdir(uriPath(uri) ?? '', { recursive: true })
          },
          async rename(oldUri: unknown, newUri: unknown, options?: { overwrite?: boolean }) {
            const from = uriPath(oldUri) ?? ''
            const to = uriPath(newUri) ?? ''
            if (!options?.overwrite && existsSync(to)) throw new Error('Target already exists')
            await fs.rename(from, to)
          },
          async copy(source: unknown, target: unknown, options?: { overwrite?: boolean }) {
            const from = uriPath(source) ?? ''
            const to = uriPath(target) ?? ''
            await fs.cp(from, to, { recursive: true, force: Boolean(options?.overwrite) })
          },
          isWritableFileSystem: () => true,
        },
      },
      languages: {
        registerCompletionItemProvider(selector: unknown, provider: Record<string, unknown>, ...triggers: string[]) {
          return host.registerProvider('completion', selector, provider, extension.id, triggers)
        },
        registerHoverProvider(selector: unknown, provider: Record<string, unknown>) {
          return host.registerProvider('hover', selector, provider, extension.id)
        },
        registerDefinitionProvider(selector: unknown, provider: Record<string, unknown>) {
          return host.registerProvider('definition', selector, provider, extension.id)
        },
        registerDocumentSymbolProvider(selector: unknown, provider: Record<string, unknown>) {
          return host.registerProvider('documentSymbol', selector, provider, extension.id)
        },
        registerCodeActionsProvider(selector: unknown, provider: Record<string, unknown>) {
          return host.registerProvider('codeAction', selector, provider, extension.id)
        },
        registerCodeLensProvider(selector: unknown, provider: Record<string, unknown>) {
          return host.registerProvider('codeLens', selector, provider, extension.id)
        },
        registerDocumentFormattingEditProvider(selector: unknown, provider: Record<string, unknown>) {
          return host.registerProvider('documentFormatting', selector, provider, extension.id)
        },
        registerDocumentRangeFormattingEditProvider(selector: unknown, provider: Record<string, unknown>) {
          return host.registerProvider('documentRangeFormatting', selector, provider, extension.id)
        },
        registerRenameProvider(selector: unknown, provider: Record<string, unknown>) {
          return host.registerProvider('rename', selector, provider, extension.id)
        },
        registerReferenceProvider(selector: unknown, provider: Record<string, unknown>) {
          return host.registerProvider('reference', selector, provider, extension.id)
        },
        registerSignatureHelpProvider(selector: unknown, provider: Record<string, unknown>, ...triggers: unknown[]) {
          return host.registerProvider('signatureHelp', selector, provider, extension.id, triggers.map(String))
        },
        registerDocumentHighlightProvider(selector: unknown, provider: Record<string, unknown>) {
          return host.registerProvider('documentHighlight', selector, provider, extension.id)
        },
        registerFoldingRangeProvider(selector: unknown, provider: Record<string, unknown>) {
          return host.registerProvider('foldingRange', selector, provider, extension.id)
        },
        registerSelectionRangeProvider() {
          return new Disposable(() => undefined)
        },
        registerCallHierarchyProvider() {
          return new Disposable(() => undefined)
        },
        registerTypeHierarchyProvider() {
          return new Disposable(() => undefined)
        },
        registerInlayHintsProvider(selector: unknown, provider: Record<string, unknown>) {
          return host.registerProvider('inlayHint', selector, provider, extension.id)
        },
        registerDocumentLinkProvider(selector: unknown, provider: Record<string, unknown>) {
          return host.registerProvider('documentLink', selector, provider, extension.id)
        },
        registerWorkspaceSymbolProvider(provider: Record<string, unknown>) {
          return host.registerProvider('workspaceSymbol', '*', provider, extension.id)
        },
        createDiagnosticCollection(name = 'default') {
          return host.createDiagnosticCollection(extension.id, name)
        },
        setLanguageConfiguration() {
          return new Disposable(() => undefined)
        },
        setLanguageConfiguration2: () => new Disposable(() => undefined),
        getLanguages: async () => host.providerLanguages(),
        match: () => 0,
        onDidChangeDiagnostics: host.emitters.diagnosticsChanged.event,
      },
      extensions: {
        get all() {
          return host.extensionApiObjects(extension.id)
        },
        getExtension(id: string) {
          return host.extensionApiObjects(extension.id).find((item) => (item as { id?: string }).id === id)
        },
        onDidChange: () => new Disposable(() => undefined),
      },
      tasks: {
        registerTaskProvider: () => new Disposable(() => undefined),
        executeTask: async () => ({ terminate: () => undefined }),
        fetchTasks: async () => [],
      },
      tests: {
        createTestController(id: string, label: string) {
          return new TestController(id, label)
        },
        onDidChangeTestResults: () => new Disposable(() => undefined),
        testResults: [],
      },
      debug: {
        registerDebugAdapterDescriptorFactory: () => new Disposable(() => undefined),
        registerDebugConfigurationProvider: () => new Disposable(() => undefined),
        registerDebugAdapterTrackerFactory: () => new Disposable(() => undefined),
        startDebugging: async () => false,
      },
      notebooks: {
        registerNotebookSerializer: () => new Disposable(() => undefined),
        createNotebookDocument: () => undefined,
      },
      authentication: {
        getSession: async () => undefined,
        onDidChangeSessions: () => new Disposable(() => undefined),
        registerAuthenticationProvider: () => new Disposable(() => undefined),
      },
      l10n: {
        t: (...args: unknown[]) => String(args[0] ?? ''),
        bundle: undefined,
        uri: undefined,
      },
    }

    function showMessage(level: 'info' | 'warning' | 'error', message: string, rest: unknown[]) {
      const options = (typeof rest[0] === 'object' && rest[0] !== null ? rest[0] : {}) as {
        modal?: boolean
        detail?: string
      }
      const items = rest.filter((item): item is string => typeof item === 'string')
      return host
        .request(
          'showMessage',
          {
            level,
            message: options.detail ? `${message}\n\n${options.detail}` : message,
            items,
            modal: Boolean(options.modal),
          },
          extension.id,
        )
        .then((result) => (typeof result === 'number' && items[result] ? items[result] : undefined))
    }

    async function showDialog(kind: 'open' | 'save', options: Record<string, unknown>) {
      const filters = normalizeFilters(options.filters as Record<string, string[]> | undefined)
      const defaultPath =
        (typeof options.defaultUri === 'string' ? options.defaultUri : uriPath(options.defaultUri)) ?? undefined
      const paths = (await host.options.rpc('showDialog', {
        kind,
        title: typeof options.title === 'string' ? options.title : undefined,
        defaultPath,
        filters,
        canSelectFiles: options.canSelectFiles !== false,
        canSelectFolders: Boolean(options.canSelectFolders),
        canSelectMany: Boolean(options.canSelectMany),
      })) as string[] | null
      const filePaths = Array.isArray(paths) ? paths : []
      if (kind === 'open') {
        if (filePaths.length === 0) return undefined
        return filePaths.map((filePath) => Uri.file(filePath))
      }
      return filePaths.length === 0 ? undefined : Uri.file(filePaths[0])
    }

    if (isGeneric) {
      api.commands = {
        registerCommand: () => new Disposable(() => undefined),
        executeCommand: (command: string, ...args: unknown[]) => host.executeCommand(command, args),
        getCommands: async () => [...host.commands.keys()],
      }
      api.window = {}
      api.workspace = {}
      api.languages = {}
    }

    return api
  }

  private setConfigValue(section: string, value: unknown): void {    this.configStore[section] = value
    void this.persistConfig()
    const affected = typeof value === 'object' && value !== null ? Object.keys(value) : [section]
    this.emitters.changeConfiguration.fire({ affectsConfiguration: (query: string) => affected.some((item) => item === query || item.startsWith(`${query}.`)) })
  }

  providerLanguages(): string[] {
    const languages = new Set<string>()
    for (const provider of this.providers) {
      for (const language of provider.languages) if (language !== '*') languages.add(language)
    }
    return [...languages]
  }

  private registerProvider(
    kind: string,
    selector: unknown,
    provider: Record<string, unknown>,
    extensionId: string,
    triggers: string[] = [],
  ): { dispose(): void } {
    const id = `${extensionId}:${kind}:${crypto.randomUUID()}`
    const languages = selectorLanguages(selector)
    this.providers.push({ id, extensionId, kind, languages, provider })
    this.sendEvent({
      type: 'language-provider',
      kind: kind as 'completion' | 'hover' | 'definition' | 'documentSymbol',
      id,
      languages,
      extensionId,
    })
    if (triggers.length) this.log(`Registered ${kind} provider for ${languages.join(', ')} (triggers: ${triggers.join(' ')})`)
    return {
      dispose: () => {
        this.providers = this.providers.filter((entry) => entry.id !== id)
      },
    }
  }

  private createDiagnosticCollection(extensionId: string, name: string): Record<string, unknown> {
    const key = `${extensionId}:${name}`
    const collection = new Map<string, SerializedDiagnostic[]>()
    this.diagnostics.set(key, collection)
    const send = (target: string, diagnostics: SerializedDiagnostic[]) => {
      this.sendEvent({ type: 'diagnostics', path: target, extensionId, collection: name, diagnostics })
      this.emitters.diagnosticsChanged.fire([{ uri: uriObject(target), diagnostics }])
    }
    return {
      name,
      set: (uri: unknown, diagnostics?: unknown[] | unknown) => {
        const target = uriPath(uri)
        if (!target) return
        const list = Array.isArray(diagnostics) ? diagnostics : []
        const serialized = list.map((item) => serializeDiagnostic(item)).filter(Boolean) as SerializedDiagnostic[]
        if (serialized.length) collection.set(target, serialized)
        else collection.delete(target)
        send(target, serialized)
      },
      delete: (uri: unknown) => {
        const target = uriPath(uri)
        if (!target) return
        collection.delete(target)
        send(target, [])
      },
      clear: () => {
        for (const target of [...collection.keys()]) send(target, [])
        collection.clear()
      },
      forEach: (callback: (uri: unknown, diagnostics: unknown[]) => void) => {
        for (const [target, diagnostics] of collection) callback(UriFromPath(target), diagnostics)
      },
      entries: () => [...collection.entries()],
      dispose: () => {
        for (const target of [...collection.keys()]) send(target, [])
        collection.clear()
        this.diagnostics.delete(key)
      },
    }
  }

  private async findFiles(include: string, exclude?: string): Promise<unknown[]> {
    const root = this.root
    if (!root) return []
    const includeRe = globToRegExp(include)
    const excludeRe = exclude ? globToRegExp(exclude) : null
    const results: unknown[] = []
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (results.length > 5000 || depth > 16) return
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
      for (const entry of entries) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue
        const full = path.join(dir, entry.name)
        const relative = path.relative(root, full).split(path.sep).join('/')
        if (entry.isDirectory()) await walk(full, depth + 1)
        else if (entry.isFile() && includeRe.test(relative) && !(excludeRe?.test(relative) ?? false)) results.push(uriObject(full))
      }
    }
    await walk(root, 0)
    return results
  }

  private createWatcher(globPattern: unknown): Record<string, unknown> {
    const root = this.root
    const created = createEmitter<unknown>()
    const changed = createEmitter<unknown>()
    const deleted = createEmitter<unknown>()
    const watcher: Record<string, unknown> = {
      onDidCreate: created.event,
      onDidChange: changed.event,
      onDidDelete: deleted.event,
      dispose: () => {
        void this.fileSystemWatchers.delete(watcher as { close(): unknown })
      },
    }
    if (root) {
      const raw = typeof globPattern === 'string' ? globPattern : (globPattern as { pattern?: string }).pattern ?? '**/*'
      const base =
        typeof globPattern === 'object' && globPattern !== null && 'base' in globPattern
          ? String((globPattern as { base?: unknown }).base ?? root)
          : root
      const relative = path.isAbsolute(raw) ? path.relative(base, raw) : raw
      const handle = chokidar.watch(relative, { cwd: base, ignoreInitial: true, depth: 8 })
      handle.on('add', (file) => created.fire(uriObject(path.resolve(base, file))))
      handle.on('change', (file) => changed.fire(uriObject(path.resolve(base, file))))
      handle.on('unlink', (file) => deleted.fire(uriObject(path.resolve(base, file))))
      watcher.close = () => handle.close()
      this.fileSystemWatchers.add(watcher as { close(): unknown })
    }
    return watcher
  }

  extensionApiObjects(requesterId: string): unknown[] {
    void requesterId
    return this.extensions.map((extension) => {
      const state = this.activated.get(extension.id)
      return {
        id: extension.id,
        extensionUri: uriObject(extension.extensionPath),
        extensionPath: extension.extensionPath,
        isActive: Boolean(state?.active),
        packageJSON: extension.contributes,
        exports: state?.exports,
        activate: () => this.activate(extension.id),
      }
    })
  }

  private reportError(extension: HostedExtension, error: unknown): void {
    const message = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error)
    this.log(`Extension ${extension.id} failed: ${message}`, 'error')
    this.sendEvent({ type: 'error', extensionId: extension.id, message })
  }

  private log(message: string, level: 'info' | 'error' = 'info'): void {
    if (this.options.onLog) this.options.onLog(message, level)
    else console[level === 'error' ? 'error' : 'log'](`[extensions] ${message}`)
  }

  async dispose(): Promise<void> {
    await this.deactivateAll()
    for (const watcher of this.fileSystemWatchers) {
      try {
        watcher.close()
      } catch {
        /* ignore */
      }
    }
    this.fileSystemWatchers.clear()
    for (const disposable of this.disposables.splice(0)) {
      try {
        disposable.dispose()
      } catch {
        /* ignore */
      }
    }
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.resolve(undefined)
    }
    this.pending.clear()
    void this.emitters
  }
}

/* ------------------------------------------------------------------ */
/* Document / text model helpers                                       */
/* ------------------------------------------------------------------ */

export class TextDocumentShim {
  uri: unknown
  fileName: string
  languageId: string
  version = 1
  dirty = false
  isClosed = false
  isUntitled: boolean
  content: string
  eol = 1

  constructor(fileName: string, content: string, languageId: string, untitled = false) {
    this.fileName = fileName
    this.content = content
    this.languageId = languageId
    this.isUntitled = untitled || fileName.startsWith('untitled:')
    this.uri = uriObject(fileName)
  }

  get lineCount(): number {
    return this.content.split(/\r\n|\r|\n/).length
  }

  getText(range?: RangeLike): string {
    if (!range) return this.content
    const start = this.offsetAt(range.start)
    const end = this.offsetAt(range.end)
    return this.content.slice(start, end)
  }

  lineAt(lineOrPosition: number | PositionLike): TextLineLike {
    const line = typeof lineOrPosition === 'number' ? lineOrPosition : lineOrPosition.line
    const lines = this.content.split(/\r\n|\r|\n/)
    const text = lines[Math.max(0, Math.min(lines.length - 1, line - 1))] ?? ''
    const range = { start: { line, character: 0 }, end: { line, character: text.length } }
    return {
      lineNumber: line,
      text,
      range,
      rangeIncludingLineBreak: range,
      firstNonWhitespaceCharacterIndex: text.search(/\S/),
      isEmptyOrWhitespace: /^\s*$/.test(text),
    }
  }

  offsetAt(position: PositionLike): number {
    const lines = this.content.split(/\r\n|\r|\n/)
    let offset = 0
    for (let index = 0; index < Math.min(position.line - 1, lines.length); index += 1) {
      offset += lines[index].length + 1
    }
    return Math.min(this.content.length, offset + Math.max(0, position.character))
  }

  positionAt(offset: number): PositionLike {
    const clamped = Math.max(0, Math.min(this.content.length, offset))
    const before = this.content.slice(0, clamped)
    const lines = before.split(/\r\n|\r|\n/)
    return { line: lines.length, character: lines[lines.length - 1].length }
  }

  async save(): Promise<boolean> {
    if (this.isUntitled) return false
    await fs.writeFile(this.fileName, this.content, 'utf8')
    this.dirty = false
    return true
  }

  validateRange(range: RangeLike): RangeLike {
    return range
  }

  validatePosition(position: PositionLike): PositionLike {
    return position
  }
}

interface PositionLike {
  line: number
  character: number
}

interface RangeLike {
  start: PositionLike
  end: PositionLike
}

interface RangeLikeTextEdit {
  range: RangeLike
  newText: string
}

/* ------------------------------------------------------------------ */
/* Module loader patch                                                  */
/* ------------------------------------------------------------------ */

let loaderInstalled = false
let loaderLookup: ((filename: string | undefined) => Record<string, unknown>) | null = null

function installModuleLoader(lookup: (filename: string | undefined) => Record<string, unknown>): void {
  loaderLookup = lookup
  if (loaderInstalled) return
  loaderInstalled = true
  const moduleAny = Module as unknown as {
    _load(request: string, parent: { filename?: string } | undefined, isMain: boolean): unknown
  }
  const original = moduleAny._load
  moduleAny._load = function patched(request: string, parent: { filename?: string } | undefined, isMain: boolean) {
    if (request === 'vscode') return loaderLookup?.(parent?.filename) ?? {}
    return original.call(this, request, parent, isMain)
  }
}

const moduleRequire = createRequire(process.execPath)

function clearRequireCache(directory: string): void {
  for (const key of Object.keys(moduleRequire.cache)) {
    if (isInside(directory, key)) delete moduleRequire.cache[key]
  }
}

/* ------------------------------------------------------------------ */
/* Serialization helpers                                                */
/* ------------------------------------------------------------------ */

function serializeCompletion(item: unknown, providerId: string): unknown {
  if (!item) return null
  const value = item as Record<string, unknown> & {
    label?: string | { label?: string; detail?: string }
    insertText?: string | { value?: string }
    documentation?: unknown
    range?: RangeLike
    textEdit?: { range?: RangeLike; newText?: string }
    kind?: number
  }
  const label = typeof value.label === 'string' ? value.label : value.label?.label ?? ''
  const snippet = value.insertText && typeof value.insertText === 'object' ? value.insertText.value : undefined
  return {
    providerId,
    label,
    labelDetail: typeof value.label === 'object' ? value.label?.detail : undefined,
    kind: value.kind,
    detail: value.detail,
    documentation: stringifyDocumentation(value.documentation),
    sortText: value.sortText,
    filterText: value.filterText,
    insertText: snippet ?? (typeof value.insertText === 'string' ? value.insertText : undefined) ?? value.textEdit?.newText,
    isSnippet: Boolean(snippet),
    range: value.range ?? value.textEdit?.range ? serializeRange(value.range ?? value.textEdit?.range) : undefined,
    commitCharacters: value.commitCharacters,
    preselect: value.preselect,
  }
}

function serializeHover(value: unknown): unknown {
  const hover = value as { contents?: unknown; range?: RangeLike }
  const contents = Array.isArray(hover.contents) ? hover.contents : [hover.contents]
  return {
    contents: contents.map((content) => stringifyDocumentation(content)).filter(Boolean),
    range: hover.range ? serializeRange(hover.range) : undefined,
  }
}

function stringifyDocumentation(value: unknown): string {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && value !== null) {
    const record = value as { value?: string; language?: string }
    if (typeof record.value === 'string') {
      if (record.language) return `\`\`\`${record.language}\n${record.value}\n\`\`\``
      return record.value
    }
  }
  return String(value)
}

function serializeRange(range?: RangeLike): unknown {
  if (!range) return undefined
  return {
    startLine: range.start.line,
    startColumn: range.start.character,
    endLine: range.end.line,
    endColumn: range.end.character,
  }
}

function serializeTextEdit(value: unknown): unknown {
  if (!value) return null
  const edit = value as { range?: RangeLike; newText?: string; newText2?: string }
  if (!edit.range) return null
  return { range: serializeRange(edit.range), newText: edit.newText ?? '' }
}

function serializeWorkspaceEdit(value: unknown): unknown {
  const edit = value as { entries?: () => { uri: string; edits: RangeLikeTextEdit[] }[] } | null
  if (!edit || typeof edit.entries !== 'function') return { entries: [] }
  return {
    entries: edit.entries().map((entry) => ({
      path: entry.uri,
      edits: entry.edits.map((item) => ({ range: serializeRange(item.range), newText: item.newText })),
    })),
  }
}

function serializeCodeAction(value: unknown): unknown {
  if (!value) return null
  const action = value as {
    title?: string
    kind?: { value?: string } | string
    isPreferred?: boolean
    diagnostics?: unknown[]
    edit?: unknown
    command?: { command?: string; title?: string; arguments?: unknown[] }
  }
  const title = typeof action.title === 'string' ? action.title : ''
  if (!title) return null
  const kind =
    typeof action.kind === 'string' ? action.kind : action.kind && typeof action.kind.value === 'string' ? action.kind.value : ''
  return {
    title,
    kind,
    isPreferred: action.isPreferred,
    diagnostics: Array.isArray(action.diagnostics)
      ? action.diagnostics.map((item) => serializeDiagnostic(item)).filter(Boolean)
      : undefined,
    edit: action.edit ? serializeWorkspaceEdit(action.edit) : undefined,
    command: action.command?.command
      ? { command: action.command.command, title: action.command.title, arguments: action.command.arguments }
      : undefined,
  }
}

function serializeSignatureHelp(value: unknown): unknown {
  const help = value as {
    signatures?: unknown[]
    activeSignature?: number
    activeParameter?: number
  }
  const signatures = Array.isArray(help.signatures) ? help.signatures : []
  return {
    signatures: signatures.map((raw) => {
      const signature = raw as {
        label?: string
        documentation?: unknown
        parameters?: unknown[]
      }
      return {
        label: typeof signature.label === 'string' ? signature.label : '',
        documentation: stringifyDocumentation(signature.documentation),
        parameters: (Array.isArray(signature.parameters) ? signature.parameters : []).map((parameter) => {
          const record = parameter as { label?: string | [number, number]; documentation?: unknown }
          return {
            label: Array.isArray(record.label) ? record.label.join('-') : (record.label ?? ''),
            documentation: stringifyDocumentation(record.documentation),
          }
        }),
      }
    }),
    activeSignature: help.activeSignature ?? 0,
    activeParameter: help.activeParameter ?? 0,
  }
}

function stringifyHintLabel(label: unknown): string {
  if (typeof label === 'string') return label
  if (Array.isArray(label)) {
    return label
      .map((part) => (typeof part === 'string' ? part : String((part as { value?: string }).value ?? '')))
      .join('')
  }
  if (label && typeof label === 'object' && typeof (label as { value?: string }).value === 'string') {
    return (label as { value: string }).value
  }
  return ''
}

function serializeLocation(value: unknown): unknown {
  if (!value) return null
  const location = value as { uri?: unknown; range?: RangeLike }
  const target = uriPath(location.uri)
  if (!target) return null
  return { path: target, range: serializeRange(location.range) }
}

function serializeSymbol(value: unknown): unknown {
  if (!value) return null
  const symbol = value as {
    name?: string
    detail?: string
    kind?: number
    range?: RangeLike
    selectionRange?: RangeLike
    location?: { uri?: unknown; range?: RangeLike }
    children?: unknown[]
  }
  const target = symbol.location ? uriPath(symbol.location.uri) : undefined
  const range = symbol.range ?? symbol.location?.range
  return {
    name: symbol.name ?? '',
    detail: symbol.detail,
    kind: symbol.kind,
    path: target,
    range: serializeRange(range),
    selectionRange: serializeRange(symbol.selectionRange ?? range),
    children: (symbol.children ?? []).map((child) => serializeSymbol(child)).filter(Boolean),
  }
}

function serializeDiagnostic(value: unknown): SerializedDiagnostic | null {
  if (!value) return null
  const diagnostic = value as {
    message?: string
    severity?: number
    source?: string
    code?: unknown
    range?: RangeLike
  }
  if (!diagnostic.range) return null
  return {
    message: diagnostic.message ?? '',
    severity: diagnostic.severity ?? 0,
    source: diagnostic.source,
    code: diagnostic.code === undefined ? undefined : String(diagnostic.code),
    startLine: diagnostic.range.start.line,
    startColumn: diagnostic.range.start.character,
    endLine: diagnostic.range.end.line,
    endColumn: diagnostic.range.end.character,
  }
}

/* ------------------------------------------------------------------ */
/* Misc helpers                                                        */
/* ------------------------------------------------------------------ */

function createEmitter<T>() {
  const listeners = new Set<Listener<T>>()
  return {
    event: (listener: Listener<T>) => {
      listeners.add(listener)
      return { dispose: () => listeners.delete(listener) }
    },
    fire: (value: T) => {
      for (const listener of [...listeners]) listener(value)
    },
  }
}

function createCancellationToken() {
  return { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => undefined }) }
}

function selectorLanguages(selector: unknown): string[] {
  if (typeof selector === 'string') return [selector]
  if (Array.isArray(selector)) return selector.flatMap((item) => selectorLanguages(item))
  if (selector && typeof selector === 'object') {
    const value = selector as { language?: string; pattern?: string | { language?: string } }
    if (typeof value.language === 'string') return [value.language]
    if (typeof value.pattern === 'string') return [value.pattern === '**/*' ? '*' : languageForPath(value.pattern)]
    if (value.pattern && typeof value.pattern === 'object' && typeof value.pattern.language === 'string') return [value.pattern.language]
  }
  return ['*']
}

function uriPath(value: unknown): string | null {
  if (!value) return null
  if (typeof value === 'string') return value
  if (typeof value === 'object') {
    const record = value as { fsPath?: string; path?: string; scheme?: string }
    if (record.scheme && record.scheme !== 'file') return null
    if (typeof record.fsPath === 'string') return record.fsPath
    if (typeof record.path === 'string') return record.path
  }
  return null
}

function uriObject(filePath: string): unknown {
  return {
    scheme: 'file',
    authority: '',
    path: filePath,
    fsPath: filePath,
    query: '',
    fragment: '',
    with: () => uriObject(filePath),
    toString: () => pathToFileURL(filePath).toString(),
  }
}

function UriFromPath(filePath: string): unknown {
  return uriObject(filePath)
}

function machineId(userDataDir: string): string {
  return crypto.createHash('sha256').update(`${userDataDir}|veylora`).digest('hex')
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function mimeForPath(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case '.svg':
      return 'image/svg+xml'
    case '.png':
      return 'image/png'
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.gif':
      return 'image/gif'
    case '.webp':
      return 'image/webp'
    case '.ico':
      return 'image/x-icon'
    case '.woff':
      return 'font/woff'
    case '.woff2':
      return 'font/woff2'
    case '.ttf':
      return 'font/ttf'
    case '.otf':
      return 'font/otf'
    case '.css':
      return 'text/css'
    case '.js':
    case '.mjs':
      return 'text/javascript'
    case '.json':
      return 'application/json'
    case '.html':
    case '.htm':
      return 'text/html'
    case '.wasm':
      return 'application/wasm'
    default:
      return 'application/octet-stream'
  }
}

function readPath(object: Record<string, unknown>, key: string): unknown {
  let current: unknown = object
  for (const part of key.split('.')) {
    if (!current || typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

function manifestCommandIds(extension: HostedExtension): string[] {
  const commands = (extension.contributes.commands as { command?: string }[] | undefined) ?? []
  return commands.map((item) => item.command).filter((item): item is string => Boolean(item))
}

function viewIdsOf(extension: HostedExtension): string[] {
  const views = (extension.contributes.views as Record<string, unknown> | undefined) ?? {}
  const ids: string[] = []
  for (const value of Object.values(views)) {
    if (!Array.isArray(value)) continue
    for (const item of value) {
      const id = (item as { id?: string }).id
      if (id) ids.push(id)
    }
  }
  return ids
}

function isBuiltinCommand(id: string): boolean {
  return id.startsWith('vscode.') || id === 'setContext'
}

function normalizeFilters(filters?: Record<string, string[]>): { name: string; extensions: string[] }[] | undefined {
  if (!filters) return undefined
  return Object.entries(filters).map(([name, extensions]) => ({ name, extensions }))
}

function toEdit(range: RangeLike, text: string) {
  return {
    startLine: range.start.line,
    startColumn: range.start.character,
    endLine: range.end.line,
    endColumn: range.end.character,
    text,
  }
}

function applyEditsToText(content: string, edits: { startLine: number; startColumn: number; endLine: number; endColumn: number; text: string }[]): string {
  const document = new TextDocumentShim('', content, 'plaintext')
  const sorted = [...edits].sort((a, b) => a.startLine - b.startLine || a.startColumn - b.startColumn)
  let result = content
  for (let index = sorted.length - 1; index >= 0; index -= 1) {
    const edit = sorted[index]
    const start = document.offsetAt({ line: edit.startLine, character: edit.startColumn })
    const end = document.offsetAt({ line: edit.endLine, character: edit.endColumn })
    result = result.slice(0, start) + edit.text + result.slice(end)
  }
  return result
}

function globToRegExp(glob: string): RegExp {
  let source = ''
  let index = 0
  while (index < glob.length) {
    const char = glob[index]
    if (char === '*') {
      if (glob[index + 1] === '*') {
        source += '.*'
        index += 2
        if (glob[index] === '/') index += 1
      } else {
        source += '[^/]*'
        index += 1
      }
    } else if (char === '?') {
      source += '[^/]'
      index += 1
    } else if (char === '{') {
      const end = glob.indexOf('}', index)
      if (end > index) {
        source += `(?:${glob
          .slice(index + 1, end)
          .split(',')
          .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
          .join('|')})`
        index = end + 1
      } else {
        source += '\\{'
        index += 1
      }
    } else {
      source += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      index += 1
    }
  }
  return new RegExp(`^${source}$`, 'i')
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify(value, null, 2), 'utf8')
}
