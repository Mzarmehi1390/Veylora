export interface LanguageServerConfig {
  id: string
  language: string
  command: string
  args: string[]
  env?: Record<string, string>
  rootPatterns?: string[]
  initializationOptions?: unknown
  disabled?: boolean
}

export interface LspServerStatus {
  id: string
  language: string
  command: string
  root: string
  state: 'starting' | 'ready' | 'stopped' | 'error'
  message?: string
  features?: string[]
}

export interface LspDiagnosticEvent {
  path: string
  serverId: string
  diagnostics: SerializedDiagnostic[]
}

export interface LspRequestOptions {
  language: string
  method: string
  params?: unknown
  path?: string
}

export interface LspSettings {
  enabled: boolean
  servers: LanguageServerConfig[]
}

export interface TaskDefinition {
  id: string
  label: string
  type: 'shell' | 'process' | 'npm'
  command: string
  args: string[]
  cwd: string
  group?: 'build' | 'test' | 'none'
  isBackground?: boolean
  problemMatcher: string[]
  detail?: string
  source: 'tasks.json' | 'npm' | 'builtin'
  dependsOn?: string[]
}

export interface TaskRunInfo {
  id: string
  taskId: string
  label: string
  state: 'running' | 'exited' | 'failed'
  exitCode?: number
  startedAt: number
}

export type TaskEvent =
  | { type: 'started'; run: TaskRunInfo }
  | { type: 'output'; runId: string; taskId: string; text: string }
  | { type: 'problems'; taskId: string; problems: TaskProblem[] }
  | { type: 'exited'; runId: string; taskId: string; exitCode: number; failed: boolean }

export interface TaskProblem {
  path: string
  line: number
  column: number
  endLine?: number
  endColumn?: number
  severity: 'error' | 'warning' | 'info'
  message: string
  code?: string
  source?: string
}

export type ThemeId = 'veylora-dark' | 'veylora-midnight' | 'veylora-light' | 'veylora-contrast'

export type AutoSaveMode = 'off' | 'afterDelay' | 'onFocusChange'

export interface AiSettings {
  provider: 'none' | 'ollama' | 'openai'
  endpoint: string
  model: string
  apiKey: string
  temperature: number
  inlineCompletions: boolean
}

export interface Settings {
  theme: ThemeId
  extensionTheme: string
  fontSize: number
  fontFamily: string
  fontLigatures: boolean
  lineHeight: number
  tabSize: number
  insertSpaces: boolean
  wordWrap: boolean
  minimap: boolean
  smoothScrolling: boolean
  cursorBlinking: 'blink' | 'smooth' | 'phase' | 'expand' | 'solid'
  bracketPairColorization: boolean
  renderWhitespace: 'none' | 'boundary' | 'selection' | 'trailing' | 'all'
  autoSave: AutoSaveMode
  autoSaveDelay: number
  formatOnSave: boolean
  trimTrailingWhitespace: boolean
  insertFinalNewline: boolean
  terminalFontSize: number
  terminalFontFamily: string
  terminalCursorBlink: boolean
  terminalScrollback: number
  autoReveal: boolean
  confirmDelete: boolean
  explorerExclude: string[]
  searchExclude: string[]
  wordBasedSuggestions: boolean
  breadcrumbs: boolean
  stickyScroll: boolean
  ai: AiSettings
  lsp: LspSettings
  extensions?: ExtensionHostSettings
}

export interface ExtensionHostSettings {
  /**
   * Boots the vendored VS Code extension host (real `vscode` API) in addition
   * to the built-in host. Experimental: the same extension can be activated
   * twice, so only enable it to test API compatibility.
   */
  experimentalNativeHost?: boolean
}

export interface FileEntry {
  name: string
  path: string
  isDirectory: boolean
  isSymbolicLink: boolean
  size: number
  mtime: number
}

export interface FileStat {
  path: string
  isDirectory: boolean
  size: number
  mtime: number
  ctime: number
}

export interface ReadFileResult {
  path: string
  content: string
  eol: 'LF' | 'CRLF'
  bom: boolean
  size: number
  mtime: number
  binary: boolean
  tooLarge: boolean
  encoding: 'utf8'
}

export interface WriteResult {
  mtime: number
  size: number
}

export interface RecentFolder {
  path: string
  name: string
  lastOpened: number
}

export interface WorkspaceRoot {
  path: string
  name: string
}

export interface WorkspaceInfo {
  root: string
  name: string
  roots?: WorkspaceRoot[]
  activeRoot?: string | null
  workspaceFile?: string | null
}

export interface RemoteProfile {
  id: string
  name: string
  host: string
  user: string
  port: number
  identityFile?: string | null
  defaultPath?: string | null
  password?: string | null
}

export interface RemoteProfileInput {
  id?: string | null
  name: string
  host: string
  user: string
  port: number
  identityFile?: string | null
  defaultPath?: string | null
  password?: string | null
}

export type RemoteConnectionState = 'disconnected' | 'connected' | 'reconnecting'

export interface RemoteStatus {
  state: RemoteConnectionState
  profileId?: string
  profileName?: string
  host?: string
  root?: string
  error?: string
  reconnecting: boolean
  reconnected?: boolean
}

export interface Bootstrap {
  recentFolders: RecentFolder[]
  lastFolder: string | null
  lastWorkspace?: WorkspaceInfo | null
  settings: Settings
  version: string
  platform: string
  home: string
}

export interface SearchOptions {
  query: string
  replace?: string
  isRegex?: boolean
  caseSensitive?: boolean
  wholeWord?: boolean
  include?: string
  exclude?: string
  maxResults?: number
  preserveCase?: boolean
}

export interface SearchMatch {
  line: number
  column: number
  length: number
  preview: string
  matchStart: number
  matchEnd: number
}

export interface SearchFileResult {
  path: string
  matches: SearchMatch[]
}

export interface SearchResponse {
  files: SearchFileResult[]
  totalMatches: number
  totalFiles: number
  truncated: boolean
  tookMs: number
}

export interface ReplaceResponse {
  filesChanged: number
  replacements: number
}

export type GitChangeStatus = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflicted'

export interface GitChange {
  path: string
  oldPath?: string
  status: GitChangeStatus
  staged: boolean
  unstaged: boolean
}

export interface GitStatus {
  isRepo: boolean
  branch: string | null
  ahead: number
  behind: number
  changes: GitChange[]
}

export interface GitDiff {
  path: string
  original: string
  modified: string
  language: string
}

export interface LocalHistoryEntry {
  id: string
  path: string
  timestamp: number
  size: number
}

export interface GitLogEntry {
  hash: string
  shortHash: string
  author: string
  date: string
  message: string
  refs?: string
  parents?: string[]
}

export interface GitBranchListing {
  current: string | null
  local: string[]
  remote: string[]
}

export interface GitStashEntry {
  index: number
  message: string
  branch: string | null
  date: string
}

export interface GitCommitFile {
  path: string
  oldPath?: string
  status: GitChangeStatus
}

export interface GitCommitDetails {
  hash: string
  shortHash: string
  author: string
  authorEmail: string
  date: string
  message: string
  body: string
  parents: string[]
  files: GitCommitFile[]
}

export interface GitOperationResult {
  ok: boolean
  output: string
}

export interface TerminalInfo {
  id: string
  name: string
  shell: string
  cwd: string
  profileId?: string
}

export interface TerminalProfile {
  id: string
  label: string
  shell: string
  args?: string[]
  /** True for the shell Veylora picks automatically when no profile is chosen. */
  isDefault?: boolean
}

export interface TerminalCreateOptions {
  cwd: string
  cols: number
  rows: number
  shell?: string
  args?: string[]
  name?: string
  profileId?: string
}

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface AiRequest {
  id: string
  messages: AiChatMessage[]
}

export interface AiCommandResult {
  ok: boolean
  exitCode: number
  output: string
  truncated?: boolean
  timedOut?: boolean
}

export type ExtensionSource = 'builtin' | 'installed' | 'marketplace'

export interface ExtensionInfo {
  id: string
  name: string
  displayName?: string
  version: string
  description: string
  publisher?: string
  builtin: boolean
  enabled?: boolean
  icon?: string
  source?: ExtensionSource
  installed?: boolean
  installedVersion?: string
  installs?: number
  rating?: number
  repository?: string
  license?: string
  categories?: string[]
  activationEvents?: string[]
  main?: string
  extensionPath?: string
  lastUpdated?: number
  readme?: string
}

export interface ExtensionCommandContribution {
  command: string
  title: string
  category?: string
  icon?: string
}

export interface ExtensionLanguageContribution {
  id: string
  aliases?: string[]
  extensions?: string[]
  filenames?: string[]
  configuration?: Record<string, unknown>
}

export interface ExtensionThemeContribution {
  /** Fully-qualified theme id, e.g. "publisher.extension/theme-label". */
  id: string
  label: string
  uiTheme: string
  extensionId: string
  colors: Record<string, string>
  tokenColors: unknown[]
}

export interface ExtensionSnippetContribution {
  language: string
  name?: string
  extensionId: string
  snippets: Record<string, { prefix: string | string[]; body: string | string[]; description?: string; scope?: string }>
}

export interface ExtensionKeybindingContribution {
  command: string
  key: string
  mac?: string
  when?: string
  extensionId: string
}

export interface ExtensionConfigurationProperty {
  key: string
  type?: string | string[]
  default?: unknown
  description?: string
  enum?: unknown[]
  [key: string]: unknown
}

export interface ExtensionViewContainer {
  id: string
  title: string
  /** Codicon id (e.g. "codicon-files") or the label used when an image icon is supplied. */
  icon: string
  /** Absolute URL for image based container icons (custom SVG/PNG). */
  iconUrl?: string
  extensionId: string
}

export interface ExtensionView {
  id: string
  name: string
  containerId: string
  icon?: string
  iconUrl?: string
  when?: string
  type: 'tree' | 'webview'
  extensionId: string
}

export interface ExtensionMenuItem {
  location: string
  command: string
  group?: string
  when?: string
  extensionId: string
}

export interface SerializedTreeItem {
  /** Opaque token the renderer passes back when expanding this node. */
  navId?: string
  label: string
  description?: string
  tooltip?: string
  collapsibleState: number
  icon?: string
  iconColor?: string
  iconUrl?: string
  command?: { command: string; title?: string; arguments?: unknown[] }
  contextValue?: string
  resourceUri?: string
}

export interface TreeChildrenResult {
  items: SerializedTreeItem[]
  title?: string
  description?: string
  message?: string
}

export interface WebviewOptionsRecord {
  retainContextWhenHidden?: boolean
  enableScripts?: boolean
  enableFindWidget?: boolean
  localResourceRoots?: string[]
}

export interface WebviewViewInfo {
  viewId: string
  title?: string
  description?: string
  html: string
}

/** Events pushed from the extension host to the renderer's webview surface. */
export type WebviewHostEvent =
  | { kind: 'panel:create'; id: string; extensionId: string; viewType: string; title: string; html: string; options: WebviewOptionsRecord }
  | { kind: 'panel:html'; id: string; html: string }
  | { kind: 'panel:post'; id: string; message: unknown }
  | { kind: 'panel:dispose'; id: string }
  | { kind: 'panel:reveal'; id: string }
  | { kind: 'view:html'; id: string; html: string }
  | { kind: 'view:post'; id: string; message: unknown }
  | { kind: 'view:meta'; id: string; title?: string; description?: string; badge?: { value: number; tooltip?: string } }
  | { kind: 'view:dispose'; id: string }

export interface ExtensionGrammarContribution {
  /** Language id this grammar should be used for. */
  language?: string
  /** TextMate root scope, e.g. "source.ts". */
  scopeName: string
  /** Raw TextMate grammar document. */
  grammar: Record<string, unknown>
  embeddedLanguages?: Record<string, string>
  injectTo?: string[]
  extensionId: string
}

export interface ExtensionContributionBundle {
  commands: ExtensionCommandContribution[]
  languages: ExtensionLanguageContribution[]
  themes: ExtensionThemeContribution[]
  snippets: ExtensionSnippetContribution[]
  grammars: ExtensionGrammarContribution[]
  keybindings: ExtensionKeybindingContribution[]
  configuration: Record<string, ExtensionConfigurationProperty>
  views: ExtensionView[]
  viewContainers: ExtensionViewContainer[]
  menus: ExtensionMenuItem[]
}

export type ExtensionEvent =
  | { type: 'notification'; level: 'info' | 'warning' | 'error'; message: string; extensionId: string }
  | { type: 'output'; channel: string; text: string; extensionId: string }
  | { type: 'status'; id: string; text: string; tooltip?: string; command?: string; alignment: 'left' | 'right'; priority: number; visible: boolean; extensionId: string }
  | { type: 'command'; id: string; title: string; category?: string; extensionId: string }
  | { type: 'command-removed'; id: string; extensionId: string }
  | { type: 'activated'; extensionId: string }
  | { type: 'deactivated'; extensionId: string }
  | { type: 'error'; extensionId: string; message: string }
  | { type: 'language-provider'; kind: LanguageProviderKind; id: string; languages: string[]; extensionId: string }
  | { type: 'diagnostics'; path: string; extensionId: string; collection: string; diagnostics: SerializedDiagnostic[] }
  | { type: 'tree-refresh'; viewId: string; extensionId: string }
  | { type: 'view-badge'; viewId: string; badge?: { value: number; tooltip?: string }; description?: string; extensionId: string }

export type LanguageProviderKind =
  | 'completion'
  | 'hover'
  | 'definition'
  | 'documentSymbol'
  | 'reference'
  | 'documentHighlight'
  | 'signatureHelp'
  | 'foldingRange'
  | 'inlayHint'
  | 'codeAction'
  | 'codeLens'
  | 'documentFormatting'
  | 'documentRangeFormatting'
  | 'rename'
  | 'prepareRename'
  | 'workspaceSymbol'
  | 'documentLink'

export interface SerializedDiagnostic {
  message: string
  severity: number
  source?: string
  code?: string
  startLine: number
  startColumn: number
  endLine: number
  endColumn: number
}

export interface ExtensionLanguageRequest {
  kind: LanguageProviderKind
  languageId: string
  path: string
  text: string
  line: number
  column: number
  endLine?: number
  endColumn?: number
  triggerKind?: number
  triggerCharacter?: string
  newName?: string
  query?: string
}

export type ExtensionRequest =
  | { id: string; kind: 'showMessage'; extensionId: string; level: 'info' | 'warning' | 'error'; message: string; items: string[]; modal: boolean }
  | { id: string; kind: 'showInput'; extensionId: string; title?: string; prompt?: string; value?: string; password?: boolean }
  | { id: string; kind: 'showQuickPick'; extensionId: string; items: { label: string; description?: string; detail?: string; picked?: boolean }[]; placeholder?: string }
  | { id: string; kind: 'executeCommand'; extensionId: string; command: string; args?: unknown[] }
  | { id: string; kind: 'openPath'; extensionId: string; path: string; line?: number; column?: number }
  | { id: string; kind: 'applyEdits'; extensionId: string; path: string; edits: { startLine: number; startColumn: number; endLine: number; endColumn: number; text: string }[] }
  | { id: string; kind: 'getActiveDocument'; extensionId: string }
  | { id: string; kind: 'revealRange'; extensionId: string; path: string; startLine: number; startColumn: number; endLine: number; endColumn: number }
  | { id: string; kind: 'watchFiles'; extensionId: string; glob: string }
  | { id: string; kind: 'findFiles'; extensionId: string; include: string; exclude?: string }

export type DebugRequest = 'launch' | 'attach'

/**
 * A launch configuration compatible with VS Code's `.vscode/launch.json`
 * schema. Veylora currently executes `node`/`pwa-node` configurations through the
 * built-in inspector based debugger.
 */
export interface DebugLaunchConfig {
  name: string
  type: string
  request: DebugRequest
  program?: string
  args?: string[]
  cwd?: string
  env?: Record<string, string | null>
  port?: number
  host?: string
  runtimeExecutable?: string
  runtimeArgs?: string[]
  stopOnEntry?: boolean
  console?: string
  sourceMaps?: boolean
  preLaunchTask?: string
  postDebugTask?: string
  [key: string]: unknown
}

export interface DebugSessionInfo {
  id: string
  name: string
  type: string
  request: DebugRequest
  state: 'starting' | 'running' | 'paused'
  program?: string
  cwd?: string
  /** Whether the active adapter can break on function calls by name. */
  supportsFunctionBreakpoints?: boolean
  /** Whether the active adapter honours conditional expressions on breakpoints. */
  supportsConditionalBreakpoints?: boolean
}

export interface DebugBreakpoint {
  path: string
  line: number
  column?: number
  enabled?: boolean
  condition?: string
  hitCondition?: string
  /** When set, the breakpoint logs a message instead of pausing. */
  logMessage?: string
  verified?: boolean
  /** Adapter assigned breakpoint id (informational). */
  id?: string
}

export interface DebugStackFrame {
  id: number
  name: string
  path?: string
  line: number
  column: number
}

export interface DebugScope {
  name: string
  variablesReference: number
  expensive: boolean
}

export interface DebugVariable {
  name: string
  value: string
  type?: string
  variablesReference: number
  evaluateName?: string
}

export interface DebugEvaluateResult {
  ok: boolean
  value: string
  type?: string
  variablesReference?: number
}

export interface DebugExceptionFilter {
  filter: string
  label: string
  description?: string
  default?: boolean
}

export type TestItemStatus = 'unset' | 'queued' | 'running' | 'passed' | 'failed' | 'errored' | 'skipped'

export interface TestItemSnapshot {
  id: string
  label: string
  description?: string
  path?: string
  line?: number
  column?: number
  endLine?: number
  endColumn?: number
  canResolveChildren: boolean
  busy: boolean
  tags: string[]
  error?: string
  status: TestItemStatus
  duration?: number
  message?: string
  children: TestItemSnapshot[]
}

export interface TestRunProfileSnapshot {
  id: string
  label: string
  kind: 'run' | 'debug' | 'coverage'
  isDefault: boolean
  description?: string
}

export interface TestControllerSnapshot {
  id: string
  label: string
  extensionId: string
  canRefresh: boolean
  profiles: TestRunProfileSnapshot[]
  items: TestItemSnapshot[]
}

export type TestEvent =
  | { type: 'snapshot'; controllers: TestControllerSnapshot[] }
  | { type: 'run-started'; runId: string; controllerId: string; profileId: string }
  | { type: 'run-ended'; runId: string; passed: number; failed: number; skipped: number }
  | { type: 'output'; runId: string; text: string }
  | { type: 'error'; message: string }

export type DebugEvent =
  | { type: 'state'; session: DebugSessionInfo }
  | {
      type: 'paused'
      reason: string
      description?: string
      frames: DebugStackFrame[]
      hitBreakpointIds?: string[]
    }
  | { type: 'resumed' }
  | { type: 'output'; category: 'stdout' | 'stderr' | 'console'; text: string }
  | { type: 'breakpoints'; path: string; breakpoints: DebugBreakpoint[] }
  | { type: 'exceptionFilters'; filters: DebugExceptionFilter[]; active: string[] }
  | { type: 'stopped'; reason?: string }
  | { type: 'error'; message: string }

export interface MenuItem {
  label: string
  action?: string
  shortcut?: string
  separator?: boolean
  disabled?: boolean
  danger?: boolean
}

export interface AppInfo {
  version: string
  tauri: string
  webview: string
  platform: string
  home: string
}

export type Unsubscribe = () => void
