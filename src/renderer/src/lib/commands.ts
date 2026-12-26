import { LANGUAGE_NAMES } from '@shared/language'
import type { TestItemSnapshot, ThemeId } from '@shared/types'
import { getActiveEditor, revealLine } from '../monaco/editor-ref'
import { getModel, pathForModel } from '../monaco/model-registry'
import { monaco } from '../monaco/runtime'
import type * as Monaco from 'monaco-editor'
import {
  addFolderToWorkspace,
  closeAllTabs,
  closeTab,
  createEntry,
  createWorkspaceFile,
  openFileDialog,
  openFolderDialog,
  openFolder,
  openPath,
  openSettingsJson,
  openWorkspaceFile,
  runActiveFile,
  runNpmScript,
  saveActive,
  saveAll,
  saveAs,
} from './actions'
import { fileVisual } from './file-icons'
import { fuzzyFilter } from './fuzzy'
import { createLaunchFile } from './debug-config'
import {
  getOutlineSymbols,
  renameSymbol,
  showWorkspaceSymbols,
  type OutlineSymbol,
} from './language-features'
import { lspRangeToSerialized, uriToPath } from './lsp-edit'
import { dirname, joinPath, relativePath, samePath } from './path'
import { workspaceDisplayPath, workspaceRelativePath } from './workspace-roots'
import { ensureSnippetFile, getSnippetsForLanguage } from './user-snippets'
import { notify } from '../stores/notifications'
import { useDebugStore } from '../stores/debug'
import { useFilesStore } from '../stores/files'
import { useGitStore } from '../stores/git'
import { useKeybindingsStore } from '../stores/keybindings'
import { useLayoutStore } from '../stores/layout'
import { useSettingsStore } from '../stores/settings'
import { useExtensionsStore } from '../stores/extensions'
import { useTasksStore } from '../stores/tasks'
import { useTestsStore } from '../stores/tests'
import { useHistoryStore } from '../stores/history'
import { useHierarchyStore } from '../stores/hierarchy'
import { applyConflictAtCursor, goToAdjacentConflict } from './merge-conflicts'
import {
  editBreakpointCondition,
  editBreakpointHitCount,
  editBreakpointLogMessage,
} from './breakpoint-menu'
import { useTerminalStore } from '../stores/terminal'
import { confirmDialog, promptDialog, useUiStore, type QuickPickItem } from '../stores/ui'
import { useWorkspaceStore } from '../stores/workspace'
import { useAiStore } from '../stores/ai'

export interface Command {
  id: string
  title: string
  category: string
  icon?: string
  keybinding?: string
  run: () => unknown
}

const registry = new Map<string, Command>()

function register(command: Command): void {
  registry.set(command.id, command)
}

export function getCommands(): Command[] {
  return [...registry.values()]
}

export function getCommand(id: string): Command | undefined {
  return registry.get(id)
}

export function registerDynamicCommand(command: Command): void {
  registry.set(command.id, command)
  window.dispatchEvent(new Event('veylora:commands-changed'))
}

export function unregisterCommand(id: string): void {
  registry.delete(id)
  window.dispatchEvent(new Event('veylora:commands-changed'))
}

export async function runCommand(id: string): Promise<void> {
  const command = registry.get(id)
  if (!command) return
  try {
    await command.run()
  } catch (error) {
    notify.error(error instanceof Error ? error.message : String(error), command.title)
  }
}

function commandQuickItems(filter = ''): QuickPickItem[] {
  const overrides = useKeybindingsStore.getState().overrides
  const bindingOf = (command: Command): string | undefined =>
    command.id in overrides ? overrides[command.id] || undefined : command.keybinding
  const items: QuickPickItem[] = getCommands()
    .slice()
    .sort((a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title))
    .map((command) => ({
      id: command.id,
      label: command.title,
      description: command.category,
      icon: command.icon ?? 'codicon-symbol-method',
      keybinding: bindingOf(command),
      group: command.category,
      run: () => runCommand(command.id),
    }))
  if (!filter.trim()) return items
  return fuzzyFilter(items, filter, (item) => `${item.label} ${item.description ?? ''}`, 160)
}

export function showCommandPalette(): void {
  useUiStore.getState().openQuickPick({
    placeholder: 'Type a command or search…',
    items: commandQuickItems(),
    emptyText: 'No matching commands.',
    footer: 'Enter to run · Esc to close',
  })
}

let outlineCache: { key: string; symbols: OutlineSymbol[] } | null = null

async function outlineForModel(model: Monaco.editor.ITextModel): Promise<OutlineSymbol[]> {
  const key = `${model.uri.toString()}:${model.getVersionId()}`
  if (outlineCache?.key === key) return outlineCache.symbols
  const symbols = await getOutlineSymbols(model)
  outlineCache = { key, symbols }
  return symbols
}

function symbolIcon(kind: number | undefined): string {
  switch (kind) {
    case 4:
    case 5:
    case 10:
    case 22:
      return 'codicon-symbol-class'
    case 8:
    case 9:
      return 'codicon-symbol-enum'
    case 6:
    case 7:
      return 'codicon-symbol-property'
    case 11:
      return 'codicon-symbol-function'
    case 12:
    case 13:
      return 'codicon-symbol-variable'
    case 1:
      return 'codicon-symbol-module'
    default:
      return 'codicon-symbol-method'
  }
}

async function symbolQuickItems(query: string): Promise<QuickPickItem[]> {
  const editor = getActiveEditor()
  const model = editor?.getModel()
  if (!model) {
    return [{ id: 'no-symbols', label: 'Open a file to search its symbols', icon: 'codicon-info', run: () => undefined }]
  }
  const symbols = await outlineForModel(model)
  const matches = query.trim()
    ? fuzzyFilter(symbols, query, (symbol) => `${symbol.name} ${symbol.detail ?? ''}`, 120)
    : symbols.slice(0, 120)
  return matches.map((symbol, index) => ({
    id: `${model.uri.toString()}:${symbol.range.startLine}:${symbol.range.startColumn}:${symbol.name}:${index}`,
    label: symbol.name,
    description: symbol.detail,
    detail: `Line ${symbol.range.startLine + 1}`,
    icon: symbolIcon(symbol.kind),
    group: 'Symbols in Editor',
    run: () => revealLine(symbol.range.startLine + 1, symbol.range.startColumn + 1),
  }))
}

async function workspaceSymbolQuickItems(query: string): Promise<QuickPickItem[]> {
  const editor = getActiveEditor()
  const model = editor?.getModel()
  if (!model) {
    return [{ id: 'no-workspace-symbols', label: 'Open a file to search workspace symbols', icon: 'codicon-info', run: () => undefined }]
  }
  const position = editor?.getPosition() ?? new monaco.Position(1, 1)
  const collected: { name: string; detail?: string; path: string; line: number; column: number; kind?: number }[] = []

  try {
    const extensionResult = (await window.veylora.extensions.provideLanguage({
      kind: 'workspaceSymbol',
      languageId: model.getLanguageId(),
      path: pathForModel(model) ?? model.uri.fsPath,
      text: model.getValue(),
      line: position.lineNumber - 1,
      column: position.column - 1,
      query,
    })) as { name?: string; detail?: string; path?: string; range?: { startLine: number; startColumn: number }; kind?: number }[] | null
    if (Array.isArray(extensionResult)) {
      for (const symbol of extensionResult) {
        if (!symbol.name || !symbol.path || !symbol.range) continue
        collected.push({
          name: symbol.name,
          detail: symbol.detail,
          path: symbol.path,
          line: symbol.range.startLine + 1,
          column: symbol.range.startColumn + 1,
          kind: symbol.kind,
        })
      }
    }
  } catch {
    /* Provider failed; fall back to LSP. */
  }

  try {
    const lspResult = (await window.veylora.lsp.request({
      language: model.getLanguageId(),
      method: 'workspace/symbol',
      path: pathForModel(model) ?? model.uri.fsPath,
      params: { query },
    })) as { name?: string; kind?: number; containerName?: string; location?: { uri?: string; range?: unknown } }[] | null
    if (Array.isArray(lspResult)) {
      for (const symbol of lspResult) {
        const target = uriToPath(symbol.location?.uri)
        if (!symbol.name || !target || !symbol.location?.range) continue
        const range = lspRangeToSerialized(symbol.location.range as never)
        collected.push({
          name: symbol.name,
          detail: symbol.containerName,
          path: target,
          line: range.startLine + 1,
          column: range.startColumn + 1,
          kind: symbol.kind,
        })
      }
    }
  } catch {
    /* LSP not available for this file yet. */
  }

  const seen = new Set<string>()
  const unique = collected.filter((symbol) => {
    const key = `${symbol.path}:${symbol.line}:${symbol.column}:${symbol.name}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const root = useWorkspaceStore.getState().root ?? ''
  const matches = query.trim()
    ? fuzzyFilter(unique, query, (symbol) => `${symbol.name} ${relativePath(root, symbol.path)}`, 160)
    : unique.slice(0, 160)
  return matches.map((symbol, index) => ({
    id: `ws:${symbol.path}:${symbol.line}:${symbol.column}:${symbol.name}:${index}`,
    label: symbol.name,
    description: relativePath(root, symbol.path),
    detail: symbol.detail,
    icon: symbolIcon(symbol.kind),
    group: 'Workspace Symbols',
    run: () => openPath(symbol.path, symbol.line, symbol.column),
  }))
}

function lineQuickItems(query: string): QuickPickItem[] {
  const editor = getActiveEditor()
  const model = editor?.getModel()
  const lineCount = model?.getLineCount() ?? 0
  const value = Number.parseInt(query.trim(), 10)
  const line = Number.isFinite(value)
    ? Math.min(Math.max(1, value), lineCount || value)
    : editor?.getPosition()?.lineNumber ?? 1
  return [
    {
      id: `line:${line}`,
      label: `Go to Line ${line}`,
      description: lineCount ? `of ${lineCount}` : undefined,
      icon: 'codicon-go-to-search',
      group: 'Go to Line',
      run: () => revealLine(line),
    },
  ]
}

function fileQuickItems(query: string): QuickPickItem[] {
  const state = useWorkspaceStore.getState()
  const roots = state.roots
  if (roots.length === 0) {
    return [{ id: 'no-folder', label: 'Open a folder to search files by name', icon: 'codicon-folder-opened', run: () => undefined }]
  }
  const root = state.root
  const lineMatch = /^(.*?):(\d+)(?::(\d+))?$/.exec(query)
  const search = lineMatch ? lineMatch[1] : query
  const targetLine = lineMatch ? Number.parseInt(lineMatch[2], 10) : undefined
  const targetColumn = lineMatch?.[3] ? Number.parseInt(lineMatch[3], 10) : undefined
  const nameCounts = new Map<string, number>()
  for (const path of state.fileIndex) {
    const name = (path.split(/[\\/]/).pop() ?? path).toLowerCase()
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1)
  }
  const files = fuzzyFilter(
    state.fileIndex,
    search,
    (path) => (roots.length > 1 ? workspaceDisplayPath(roots, path) : root ? relativePath(root, path) : path),
    120,
  )
  return files.map((path) => {
    const ownerRoot = state.rootForPath(path) ?? roots[0]
    const relative = roots.length > 1 ? workspaceRelativePath(roots, path) : root ? relativePath(root, path) : path
    const name = relative.split(/[\\/]/).pop() ?? relative
    const visual = fileVisual(name)
    const duplicate = (nameCounts.get(name.toLowerCase()) ?? 0) > 1
    const dir = relative.replace(/[\\/][^\\/]+$/, '')
    const description =
      roots.length > 1 && ownerRoot
        ? `${ownerRoot.name}${dir && dir !== relative ? `/${dir}` : ''}`
        : dir === relative
          ? ''
          : dir
    return {
      id: path,
      label: duplicate && ownerRoot ? `${ownerRoot.name}/${name}` : name,
      description,
      icon: visual.icon,
      group: targetLine ? `Go to line ${targetLine}` : ownerRoot?.name ?? state.name,
      keybinding: targetLine ? `:${targetLine}` : undefined,
      run: () => openPath(path, targetLine, targetColumn),
    }
  })
}

async function quickOpenItems(query: string): Promise<QuickPickItem[]> {
  const value = query.trimStart()
  if (value.startsWith('>')) return commandQuickItems(value.slice(1).trim())
  if (value.startsWith('@')) return symbolQuickItems(value.slice(1).trim())
  if (value.startsWith('#')) return workspaceSymbolQuickItems(value.slice(1).trim())
  if (value.startsWith(':')) return lineQuickItems(value.slice(1).trim())
  return fileQuickItems(query)
}

export function showQuickOpen(): void {
  useUiStore.getState().openQuickPick({
    placeholder: 'Search files by name — type > commands, @ symbols, # workspace symbols, : line',
    emptyText: 'No matching files. The workspace index may still be loading.',
    footer: '> commands · @ symbols · # workspace symbols · : line · Enter to open · Esc to close',
    getItems: quickOpenItems,
  })
}

export function showGoToLine(): void {
  const editor = getActiveEditor()
  const current = editor?.getPosition()?.lineNumber ?? 1
  void promptDialog({
    title: 'Go to Line',
    message: 'Type a line number to jump to.',
    value: String(current),
    confirmLabel: 'Go',
  }).then((value) => {
    if (!value) return
    const line = Number.parseInt(value, 10)
    if (Number.isFinite(line)) revealLine(line)
  })
}

export async function pickTheme(): Promise<void> {
  const current = useSettingsStore.getState().settings.theme
  const extensionTheme = useSettingsStore.getState().settings.extensionTheme
  const themes: { id: string; label: string; description: string }[] = [
    { id: 'veylora-dark', label: 'Veylora Dark', description: 'Deep charcoal with violet accents' },
    { id: 'veylora-midnight', label: 'Veylora Midnight', description: 'Ocean blue on midnight navy' },
    { id: 'veylora-light', label: 'Veylora Light', description: 'Clean paper-like light theme' },
    { id: 'veylora-contrast', label: 'Veylora High Contrast', description: 'Maximum contrast black and gold' },
  ]
  const extensionThemes = useExtensionsStore.getState().contributions?.themes ?? []
  useUiStore.getState().openQuickPick({
    placeholder: 'Select a color theme',
    items: [
      ...themes.map((theme) => ({
        id: theme.id,
        label: theme.label,
        description: theme.description,
        icon: !extensionTheme && theme.id === current ? 'codicon-check' : 'codicon-color-mode',
        run: () => useSettingsStore.getState().setTheme(theme.id as ThemeId),
      })),
      ...extensionThemes.map((theme) => ({
        id: theme.id,
        label: theme.label,
        description: `${theme.extensionId} (extension)`,
        icon: extensionTheme === theme.id ? 'codicon-check' : 'codicon-extensions',
        run: () => useExtensionsStore.getState().applyTheme(theme.id),
      })),
    ],
  })
}

export async function pickLanguage(): Promise<void> {
  const active = useFilesStore.getState().active
  if (!active) return
  const current = useFilesStore.getState().tabs.find((tab) => tab.path === active)?.language
  const languageIds = Object.keys(LANGUAGE_NAMES).sort((a, b) => LANGUAGE_NAMES[a].localeCompare(LANGUAGE_NAMES[b]))
  useUiStore.getState().openQuickPick({
    placeholder: 'Select language mode',
    items: languageIds.map((id) => ({
      id,
      label: LANGUAGE_NAMES[id],
      description: id,
      icon: id === current ? 'codicon-check' : 'codicon-code',
      run: () => {
        useFilesStore.getState().setLanguage(active, id)
        const model = getModel(active)
        if (model) monaco.editor.setModelLanguage(model, id)
      },
    })),
  })
}

export async function pickIndentation(): Promise<void> {
  const settings = useSettingsStore.getState().settings
  useUiStore.getState().openQuickPick({
    placeholder: 'Select indentation',
    items: [
      { id: '2s', label: '2 Spaces', icon: settings.tabSize === 2 && settings.insertSpaces ? 'codicon-check' : '', run: () => useSettingsStore.getState().update({ tabSize: 2, insertSpaces: true }) },
      { id: '4s', label: '4 Spaces', icon: settings.tabSize === 4 && settings.insertSpaces ? 'codicon-check' : '', run: () => useSettingsStore.getState().update({ tabSize: 4, insertSpaces: true }) },
      { id: '8s', label: '8 Spaces', icon: settings.tabSize === 8 && settings.insertSpaces ? 'codicon-check' : '', run: () => useSettingsStore.getState().update({ tabSize: 8, insertSpaces: true }) },
      { id: 'tab', label: 'Tabs', icon: !settings.insertSpaces ? 'codicon-check' : '', run: () => useSettingsStore.getState().update({ insertSpaces: false }) },
    ],
  })
}

export async function pickEol(): Promise<void> {
  const active = useFilesStore.getState().active
  if (!active) return
  const tab = useFilesStore.getState().tabs.find((item) => item.path === active)
  if (!tab) return
  useUiStore.getState().openQuickPick({
    placeholder: 'Select end-of-line sequence',
    items: [
      { id: 'lf', label: 'LF', description: 'Unix', icon: tab.eol === 'LF' ? 'codicon-check' : '', run: () => useFilesStore.getState().setEol(active, 'LF') },
      { id: 'crlf', label: 'CRLF', description: 'Windows', icon: tab.eol === 'CRLF' ? 'codicon-check' : '', run: () => useFilesStore.getState().setEol(active, 'CRLF') },
    ],
  })
}

export async function pickBranch(): Promise<void> {
  const status = useGitStore.getState().status
  if (!status?.isRepo) {
    notify.info('This workspace is not a Git repository.', 'Source Control')
    return
  }
  try {
    const listing = await window.veylora.git.branchListing()
    useUiStore.getState().openQuickPick({
      placeholder: 'Select a branch to check out',
      items: [
        ...listing.local.map((branch) => ({
          id: `local:${branch}`,
          label: branch,
          description: branch === listing.current ? 'current branch' : 'local branch',
          group: 'Local Branches',
          icon: branch === listing.current ? 'codicon-check' : 'codicon-git-branch',
          run: () => useGitStore.getState().checkout(branch),
        })),
        ...listing.remote.map((branch) => ({
          id: `remote:${branch}`,
          label: branch,
          description: 'remote branch',
          group: 'Remote Branches',
          icon: 'codicon-cloud',
          run: () => useGitStore.getState().checkoutRemote(branch),
        })),
        {
          id: 'create-branch',
          label: 'Create new branch…',
          group: 'Commands',
          icon: 'codicon-add',
          run: () => createBranch(),
        },
      ],
    })
  } catch (error) {
    notify.error(error instanceof Error ? error.message : String(error), 'Source Control')
  }
}

export async function createBranch(): Promise<void> {
  const name = await promptDialog({
    title: 'Create Branch',
    message: 'Enter a name for the new branch. It will be created from the current HEAD and checked out.',
    placeholder: 'feature/my-branch',
    confirmLabel: 'Create Branch',
  })
  if (!name?.trim()) return
  await useGitStore.getState().createBranch(name.trim(), true)
}

export async function deleteBranch(): Promise<void> {
  const listing = await window.veylora.git.branchListing().catch(() => null)
  if (!listing) return
  const candidates = listing.local.filter((branch) => branch !== listing.current)
  if (candidates.length === 0) {
    notify.info('There are no other local branches to delete.', 'Source Control')
    return
  }
  useUiStore.getState().openQuickPick({
    placeholder: 'Select a branch to delete',
    items: candidates.map((branch) => ({
      id: branch,
      label: branch,
      icon: 'codicon-trash',
      run: async () => {
        const confirmed = await confirmDialog({
          title: 'Delete Branch',
          message: `Delete the local branch "${branch}"? Unmerged commits will be lost.`,
          confirmLabel: 'Delete Branch',
          danger: true,
        })
        if (confirmed) await useGitStore.getState().deleteBranch(branch, true)
      },
    })),
  })
}

export async function stashChanges(): Promise<void> {
  const message = await promptDialog({
    title: 'Stash Changes',
    message: 'Optionally describe this stash. Untracked files are included.',
    placeholder: 'WIP: describe your work',
    confirmLabel: 'Stash',
  })
  if (message === null) return
  await useGitStore.getState().stash(message)
}

export async function manageStashes(): Promise<void> {
  const stashes = await window.veylora.git.stashList().catch(() => [])
  if (stashes.length === 0) {
    notify.info('There are no stashed changes.', 'Source Control')
    return
  }
  useUiStore.getState().openQuickPick({
    placeholder: 'Select a stash to apply, pop or drop',
    items: stashes.map((stash) => ({
      id: `stash-${stash.index}`,
      label: stash.message || `stash@{${stash.index}}`,
      description: stash.branch ? `on ${stash.branch}` : undefined,
      detail: stash.date,
      icon: 'codicon-archive',
      run: () => openStashActions(stash.index, stash.message),
    })),
  })
}

function openStashActions(index: number, message: string): void {
  useUiStore.getState().openQuickPick({
    placeholder: `Actions for stash@{${index}}`,
    items: [
      {
        id: 'apply',
        label: 'Apply Stash',
        description: 'Restore the changes but keep the stash entry',
        icon: 'codicon-cloud-download',
        run: () => useGitStore.getState().applyStash(index),
      },
      {
        id: 'pop',
        label: 'Pop Stash',
        description: 'Restore the changes and remove the stash entry',
        icon: 'codicon-arrow-up',
        run: () => useGitStore.getState().popStash(index),
      },
      {
        id: 'drop',
        label: 'Drop Stash',
        description: 'Delete the stash entry without applying it',
        icon: 'codicon-trash',
        run: async () => {
          const confirmed = await confirmDialog({
            title: 'Drop Stash',
            message: `Drop "${message || `stash@{${index}}`}"? This cannot be undone.`,
            confirmLabel: 'Drop Stash',
            danger: true,
          })
          if (confirmed) await useGitStore.getState().dropStash(index)
        },
      },
    ],
  })
}

export async function showGitHistory(): Promise<void> {
  const status = useGitStore.getState().status
  if (!status?.isRepo) {
    notify.info('This workspace is not a Git repository.', 'Source Control')
    return
  }
  const log = await window.veylora.git.log(50).catch(() => [])
  if (log.length === 0) {
    notify.info('No commits have been made yet.', 'Source Control')
    return
  }
  useUiStore.getState().openQuickPick({
    placeholder: 'Select a commit to inspect',
    items: log.map((entry) => ({
      id: entry.hash,
      label: entry.message || entry.shortHash,
      description: `${entry.shortHash} · ${entry.author}`,
      detail: entry.refs ? `${entry.date} · ${entry.refs}` : entry.date,
      icon: 'codicon-git-commit',
      run: () => openCommit(entry.hash, entry.shortHash, entry.message),
    })),
  })
}

export async function openCommit(hash: string, shortHash: string, message: string): Promise<void> {
  const details = await window.veylora.git.commitDetails(hash).catch(() => null)
  if (!details) {
    notify.error(`Unable to load commit ${shortHash}.`, 'Source Control')
    return
  }
  const header = details.files.length === 0 ? 'No file changes' : `${details.files.length} changed files`
  useUiStore.getState().openQuickPick({
    placeholder: `${shortHash} · ${details.message || message}`,
    footer: header,
    items: [
      {
        id: 'copy-id',
        label: 'Copy Commit ID',
        description: details.hash,
        icon: 'codicon-copy',
        run: () => {
          void navigator.clipboard.writeText(details.hash).then(() => {
            notify.success('Copied commit ID to the clipboard.', 'Source Control')
          })
        },
      },
      {
        id: 'copy-message',
        label: 'Copy Commit Message',
        description: details.message || message,
        icon: 'codicon-copy',
        run: () => {
          const text = details.body ? `${details.message}\n\n${details.body}` : details.message
          void navigator.clipboard.writeText(text).then(() => {
            notify.success('Copied commit message to the clipboard.', 'Source Control')
          })
        },
      },
      ...details.files.map((file) => ({
        id: file.path,
        label: file.path.split(/[\\/]/).pop() ?? file.path,
        description: file.path,
        icon:
          file.status === 'added'
            ? 'codicon-diff-added'
            : file.status === 'deleted'
              ? 'codicon-diff-removed'
              : 'codicon-diff-modified',
        run: () =>
          useFilesStore.getState().openCommitDiff(hash, file.path, `${shortHash} · ${details.message || message}`),
      })),
    ],
  })
}

export async function mergeBranch(): Promise<void> {
  const listing = await window.veylora.git.branchListing().catch(() => null)
  if (!listing) return
  const candidates = listing.local.filter((branch) => branch !== listing.current)
  if (candidates.length === 0) {
    notify.info('There are no other local branches to merge.', 'Source Control')
    return
  }
  useUiStore.getState().openQuickPick({
    placeholder: `Merge a branch into ${listing.current ?? 'HEAD'}`,
    items: candidates.map((branch) => ({
      id: branch,
      label: branch,
      icon: 'codicon-git-merge',
      run: () => useGitStore.getState().merge(branch),
    })),
  })
}

export async function pickNpmScript(): Promise<void> {
  const workspace = useWorkspaceStore.getState()
  const root = workspace.activeRoot ?? workspace.root
  if (!root) return
  try {
    const raw = await window.veylora.fs.readFile(joinPath(root, 'package.json'))
    const parsed = JSON.parse(raw.content) as { scripts?: Record<string, string> }
    const scripts = Object.entries(parsed.scripts ?? {})
    if (scripts.length === 0) {
      notify.info('No scripts found in package.json.', 'Run')
      return
    }
    useUiStore.getState().openQuickPick({
      placeholder: 'Select an npm script to run',
      items: scripts.map(([name, command]) => ({
        id: name,
        label: name,
        description: command,
        icon: 'codicon-play',
        run: () => runNpmScript(name),
      })),
    })
  } catch {
    notify.warning('No package.json found in the workspace root.', 'Run')
  }
}

export async function pickTask(group?: 'build' | 'test'): Promise<void> {
  const root = useWorkspaceStore.getState().root
  if (!root) {
    notify.info('Open a folder to run tasks.', 'Tasks')
    return
  }
  await useTasksStore.getState().load(true)
  const tasks = useTasksStore.getState().tasks.filter((task) => (group ? task.group === group : true))
  if (tasks.length === 0) {
    notify.info('No tasks were found in this workspace.', 'Tasks')
    return
  }
  useUiStore.getState().openQuickPick({
    placeholder: group ? `Select a task to ${group}` : 'Select a task to run',
    footer: 'Tasks come from .vscode/tasks.json, package.json and detected project files',
    items: tasks.map((task) => ({
      id: task.id,
      label: task.label,
      description: `${task.source}${task.group ? ` · ${task.group}` : ''}`,
      detail: task.detail,
      icon: task.group === 'test' ? 'codicon-beaker' : 'codicon-play',
      group: task.source,
      run: () => {
        useLayoutStore.getState().setPanelTab('tasks')
        return useTasksStore.getState().run(task.id)
      },
    })),
  })
}

async function newFilePrompt(): Promise<void> {
  const state = useWorkspaceStore.getState()
  if (state.roots.length === 0) {
    notify.info('Open a folder first.')
    return
  }
  const active = useFilesStore.getState().active
  const activeRoot = active && !active.startsWith('untitled:') ? state.rootForPath(active) : null
  const targetRoot =
    activeRoot ?? state.rootForPath(state.activeRoot) ?? state.roots[0]
  if (!targetRoot) {
    notify.info('Open a folder first.')
    return
  }
  const parent = activeRoot && active ? dirname(active) : targetRoot.path
  const relativeParent = workspaceRelativePath(state.roots, parent)
  const name = await promptDialog({
    title: 'New File',
    message: `Create a file inside ${relativeParent || targetRoot.name}`,
    placeholder: 'file.ts',
    confirmLabel: 'Create',
  })
  if (name) {
    await state.setActiveRoot(targetRoot.path)
    await createEntry(parent, name, false)
  }
}

async function newFolderPrompt(): Promise<void> {
  const state = useWorkspaceStore.getState()
  if (state.roots.length === 0) {
    notify.info('Open a folder first.')
    return
  }
  const active = useFilesStore.getState().active
  const activeRoot = active && !active.startsWith('untitled:') ? state.rootForPath(active) : null
  const targetRoot =
    activeRoot ?? state.rootForPath(state.activeRoot) ?? state.roots[0]
  if (!targetRoot) {
    notify.info('Open a folder first.')
    return
  }
  const parent = activeRoot && active ? dirname(active) : targetRoot.path
  const relativeParent = workspaceRelativePath(state.roots, parent)
  const name = await promptDialog({
    title: 'New Folder',
    message: `Create a folder inside ${relativeParent || targetRoot.name}`,
    placeholder: 'folder-name',
    confirmLabel: 'Create',
  })
  if (name) {
    await state.setActiveRoot(targetRoot.path)
    await createEntry(parent, name, true)
  }
}

export function toggleTerminal(): void {
  const layout = useLayoutStore.getState()
  const willShow = !(layout.panelVisible && layout.panelTab === 'terminal')
  layout.togglePanel('terminal')
  if (willShow) {
    const cwd = terminalCwd()
    if (cwd) void useTerminalStore.getState().ensure(cwd)
  }
}

export async function newTerminal(): Promise<void> {
  const cwd = terminalCwd()
  if (!cwd) return
  useLayoutStore.getState().setPanelTab('terminal')
  await useTerminalStore.getState().create(cwd)
}

export async function splitTerminal(): Promise<void> {
  const cwd = terminalCwd()
  if (!cwd) return
  useLayoutStore.getState().setPanelTab('terminal')
  await useTerminalStore.getState().ensure(cwd)
  await useTerminalStore.getState().split(cwd)
}

export async function newTerminalWithProfile(): Promise<void> {
  const cwd = terminalCwd()
  if (!cwd) return
  useLayoutStore.getState().setPanelTab('terminal')
  const profiles = await useTerminalStore.getState().loadProfiles()
  if (profiles.length === 0) {
    await useTerminalStore.getState().create(cwd)
    return
  }
  useUiStore.getState().openQuickPick({
    placeholder: 'Select a terminal profile…',
    items: profiles.map((profile) => ({
      id: profile.id,
      label: profile.label,
      description: profile.isDefault ? 'Default' : profile.shell,
      icon: 'codicon-terminal',
      run: () => {
        void useTerminalStore.getState().create(cwd, profile)
      },
    })),
    footer: 'The selected profile opens in a new terminal for the current folder.',
  })
}

function terminalCwd(): string | null {
  const workspace = useWorkspaceStore.getState()
  return workspace.activeRoot ?? workspace.root
}

function clearTerminal(): void {
  const id = useTerminalStore.getState().activeId
  if (!id) return
  const session = useTerminalStore.getState().sessions.find((item) => item.id === id)
  const isPowerShell = /pwsh|powershell/i.test(session?.shell ?? '')
  window.veylora.terminal.write(id, isPowerShell ? 'Clear-Host\r' : 'clear\r')
}

function killTerminal(): void {
  const id = useTerminalStore.getState().activeId
  if (id) useTerminalStore.getState().close(id)
}

function cycleTab(direction: 1 | -1): void {
  const { tabs, active, setActive } = useFilesStore.getState()
  if (tabs.length === 0) return
  const index = tabs.findIndex((tab) => tab.path === active)
  const next = (index + direction + tabs.length) % tabs.length
  setActive(tabs[next].path)
}

function flattenTests(items: TestItemSnapshot[]): TestItemSnapshot[] {
  const collected: TestItemSnapshot[] = []
  const walk = (list: TestItemSnapshot[]): void => {
    for (const item of list) {
      collected.push(item)
      walk(item.children)
    }
  }
  walk(items)
  return collected
}

function editorAction(action: string): void {
  void getActiveEditor()?.getAction(action)?.run()
}

function insertSnippet(): void {
  const editor = getActiveEditor()
  const model = editor?.getModel()
  if (!editor || !model) {
    notify.info('Open a file to insert a snippet.', 'Snippets')
    return
  }
  const language = model.getLanguageId()
  const items: QuickPickItem[] = []
  for (const snippet of getSnippetsForLanguage(language)) {
    const label = snippet.prefixes[0] || snippet.name
    items.push({
      id: `workspace:${snippet.name}`,
      label,
      description: snippet.description ?? snippet.name,
      icon: 'codicon-symbol-snippet',
      group: 'Workspace Snippets',
      run: () => editor.trigger('veylora', 'editor.action.insertSnippet', { snippet: snippet.body }),
    })
  }
  const contributions = useExtensionsStore.getState().contributions?.snippets ?? []
  for (const contribution of contributions) {
    if (contribution.language && contribution.language !== '*' && contribution.language !== language) continue
    for (const [name, snippet] of Object.entries(contribution.snippets)) {
      const prefixes = Array.isArray(snippet.prefix) ? snippet.prefix : [snippet.prefix]
      const body = Array.isArray(snippet.body) ? snippet.body.join('\n') : snippet.body
      items.push({
        id: `extension:${contribution.extensionId}:${name}`,
        label: prefixes[0] || name,
        description: snippet.description ?? name,
        icon: 'codicon-symbol-snippet',
        group: 'Extension Snippets',
        run: () => editor.trigger('veylora', 'editor.action.insertSnippet', { snippet: body }),
      })
    }
  }
  if (items.length === 0) {
    notify.info('No snippets are defined for this language yet.', 'Snippets')
    return
  }
  useUiStore.getState().openQuickPick({
    placeholder: 'Select a snippet to insert…',
    items,
    emptyText: 'No matching snippets.',
  })
}

async function configureSnippets(): Promise<void> {
  const root = useWorkspaceStore.getState().root
  if (!root) {
    notify.info('Open a folder to create workspace snippets.', 'Snippets')
    return
  }
  const language = getActiveEditor()?.getModel()?.getLanguageId()
  const file = await ensureSnippetFile(root, language)
  await openPath(file)
}

function registerCore(): void {
  register({ id: 'file.newFile', title: 'New File', category: 'File', icon: 'codicon-new-file', keybinding: 'Ctrl+N', run: newFilePrompt })
  register({ id: 'file.newFolder', title: 'New Folder', category: 'File', icon: 'codicon-new-folder', run: newFolderPrompt })
  register({ id: 'file.openFile', title: 'Open File…', category: 'File', icon: 'codicon-go-to-file', keybinding: 'Ctrl+O', run: openFileDialog })
  register({ id: 'file.openFolder', title: 'Open Folder…', category: 'File', icon: 'codicon-folder-opened', keybinding: 'Ctrl+K Ctrl+O', run: openFolderDialog })
  register({ id: 'workspace.createFile', title: 'Workspaces: Create Workspace File…', category: 'Workspaces', icon: 'codicon-save-as', run: createWorkspaceFile })
  register({ id: 'workspace.openFile', title: 'Workspaces: Open Workspace File…', category: 'Workspaces', icon: 'codicon-folder-opened', run: openWorkspaceFile })
  register({ id: 'workspace.addFolder', title: 'Workspaces: Add Folder to Workspace…', category: 'Workspaces', icon: 'codicon-add', run: addFolderToWorkspace })
  register({
    id: 'workspace.removeActiveFolder',
    title: 'Workspaces: Remove Active Folder from Workspace',
    category: 'Workspaces',
    icon: 'codicon-close',
    run: async () => {
      const state = useWorkspaceStore.getState()
      if (state.roots.length <= 1) {
        notify.info('The workspace must keep at least one folder.', 'Workspace')
        return
      }
      const active = state.activeRoot ?? state.root
      if (!active) return
      const { removeFolderFromWorkspace } = await import('./actions')
      await removeFolderFromWorkspace(active)
    },
  })
  register({ id: 'file.openRecent', title: 'Open Recent…', category: 'File', icon: 'codicon-history', run: showRecent })
  register({ id: 'file.save', title: 'Save', category: 'File', icon: 'codicon-save', keybinding: 'Ctrl+S', run: saveActive })
  register({ id: 'file.saveAs', title: 'Save As…', category: 'File', icon: 'codicon-save-as', keybinding: 'Ctrl+Shift+S', run: saveAs })
  register({ id: 'file.saveAll', title: 'Save All', category: 'File', icon: 'codicon-save-all', keybinding: 'Ctrl+K S', run: saveAll })
  register({ id: 'file.closeEditor', title: 'Close Editor', category: 'File', icon: 'codicon-close', keybinding: 'Ctrl+W', run: async () => { const active = useFilesStore.getState().active; if (active) await closeTab(active) } })
  register({ id: 'file.closeAllEditors', title: 'Close All Editors', category: 'File', icon: 'codicon-close-all', run: closeAllTabs })
  register({
    id: 'file.reopenClosedEditor',
    title: 'Reopen Closed Editor',
    category: 'File',
    icon: 'codicon-history',
    keybinding: 'Ctrl+Shift+T',
    run: async () => {
      const reopened = await useFilesStore.getState().reopenClosed()
      if (!reopened) notify.info('There are no recently closed editors to reopen.', 'File')
    },
  })
  register({ id: 'file.openSettings', title: 'Open Settings', category: 'Preferences', icon: 'codicon-settings-gear', keybinding: 'Ctrl+,', run: () => useLayoutStore.getState().setSidebarView('settings') })
  register({ id: 'file.openSettingsJson', title: 'Open User Settings (JSON)', category: 'Preferences', icon: 'codicon-json', run: () => openSettingsJson('user') })
  register({ id: 'file.openWorkspaceSettingsJson', title: 'Open Workspace Settings (JSON)', category: 'Preferences', icon: 'codicon-json', run: () => openSettingsJson('workspace') })
  register({ id: 'preferences.snippets', title: 'Preferences: Configure User Snippets', category: 'Preferences', icon: 'codicon-symbol-snippet', run: configureSnippets })

  register({ id: 'edit.undo', title: 'Undo', category: 'Edit', icon: 'codicon-discard', keybinding: 'Ctrl+Z', run: () => editorAction('undo') })
  register({ id: 'edit.redo', title: 'Redo', category: 'Edit', icon: 'codicon-redo', keybinding: 'Ctrl+Y', run: () => editorAction('redo') })
  register({ id: 'edit.cut', title: 'Cut', category: 'Edit', icon: 'codicon-edit', keybinding: 'Ctrl+X', run: () => editorAction('editor.action.clipboardCutAction') })
  register({ id: 'edit.copy', title: 'Copy', category: 'Edit', icon: 'codicon-copy', keybinding: 'Ctrl+C', run: () => editorAction('editor.action.clipboardCopyAction') })
  register({ id: 'edit.paste', title: 'Paste', category: 'Edit', icon: 'codicon-clippy', keybinding: 'Ctrl+V', run: () => editorAction('editor.action.clipboardPasteAction') })
  register({ id: 'edit.find', title: 'Find', category: 'Edit', icon: 'codicon-search', keybinding: 'Ctrl+F', run: () => editorAction('actions.find') })
  register({ id: 'edit.replace', title: 'Replace', category: 'Edit', icon: 'codicon-replace', keybinding: 'Ctrl+H', run: () => editorAction('editor.action.startFindReplaceAction') })
  register({ id: 'edit.selectAll', title: 'Select All', category: 'Edit', keybinding: 'Ctrl+A', run: () => editorAction('editor.action.selectAll') })
  register({ id: 'edit.formatDocument', title: 'Format Document', category: 'Edit', icon: 'codicon-symbol-event', keybinding: 'Shift+Alt+F', run: () => editorAction('editor.action.formatDocument') })
  register({ id: 'edit.toggleComment', title: 'Toggle Line Comment', category: 'Edit', icon: 'codicon-comment', keybinding: 'Ctrl+/', run: () => editorAction('editor.action.commentLine') })
  register({ id: 'edit.duplicateLine', title: 'Duplicate Line', category: 'Edit', icon: 'codicon-copy', keybinding: 'Shift+Alt+Down', run: () => editorAction('editor.action.copyLinesDownAction') })
  register({ id: 'edit.deleteLine', title: 'Delete Line', category: 'Edit', icon: 'codicon-trash', keybinding: 'Ctrl+Shift+K', run: () => editorAction('editor.action.deleteLines') })
  register({ id: 'edit.moveLineUp', title: 'Move Line Up', category: 'Edit', icon: 'codicon-arrow-up', keybinding: 'Alt+Up', run: () => editorAction('editor.action.moveLinesUpAction') })
  register({ id: 'edit.moveLineDown', title: 'Move Line Down', category: 'Edit', icon: 'codicon-arrow-down', keybinding: 'Alt+Down', run: () => editorAction('editor.action.moveLinesDownAction') })
  register({ id: 'edit.formatSelection', title: 'Format Selection', category: 'Edit', icon: 'codicon-symbol-event', keybinding: 'Ctrl+K Ctrl+F', run: () => editorAction('editor.action.formatSelection') })
  register({ id: 'edit.trimWhitespace', title: 'Trim Trailing Whitespace', category: 'Edit', icon: 'codicon-clear-all', keybinding: 'Ctrl+K Ctrl+X', run: () => editorAction('editor.action.trimTrailingWhitespace') })
  register({ id: 'edit.addLineComment', title: 'Add Line Comment', category: 'Edit', icon: 'codicon-comment', run: () => editorAction('editor.action.addCommentLine') })
  register({ id: 'edit.removeLineComment', title: 'Remove Line Comment', category: 'Edit', icon: 'codicon-comment-discussion', run: () => editorAction('editor.action.removeCommentLine') })
  register({ id: 'edit.toggleBlockComment', title: 'Toggle Block Comment', category: 'Edit', icon: 'codicon-comment', run: () => editorAction('editor.action.blockComment') })
  register({ id: 'edit.insertSnippet', title: 'Insert Snippet', category: 'Edit', icon: 'codicon-symbol-snippet', run: insertSnippet })
  register({ id: 'edit.foldAll', title: 'Fold All', category: 'Edit', icon: 'codicon-fold', keybinding: 'Ctrl+K Ctrl+0', run: () => editorAction('editor.foldAll') })
  register({ id: 'edit.unfoldAll', title: 'Unfold All', category: 'Edit', icon: 'codicon-unfold', keybinding: 'Ctrl+K Ctrl+J', run: () => editorAction('editor.unfoldAll') })
  register({ id: 'edit.toggleFold', title: 'Toggle Fold', category: 'Edit', icon: 'codicon-fold', keybinding: 'Ctrl+K Ctrl+L', run: () => editorAction('editor.toggleFold') })

  register({ id: 'language.rename', title: 'Rename Symbol', category: 'Refactor', icon: 'codicon-symbol-rename', keybinding: 'F2', run: renameSymbol })
  register({ id: 'language.quickFix', title: 'Quick Fix…', category: 'Refactor', icon: 'codicon-lightbulb', keybinding: 'Ctrl+.', run: () => editorAction('editor.action.quickFix') })
  register({ id: 'language.findReferences', title: 'Find All References', category: 'Go', icon: 'codicon-references', keybinding: 'Shift+F12', run: () => editorAction('editor.action.referenceSearch.trigger') })
  register({ id: 'language.goToDefinition', title: 'Go to Definition', category: 'Go', icon: 'codicon-go-to-file', keybinding: 'F12', run: () => editorAction('editor.action.revealDefinition') })
  register({ id: 'language.peekDefinition', title: 'Peek Definition', category: 'Go', icon: 'codicon-eye', keybinding: 'Alt+F12', run: () => editorAction('editor.action.peekDefinition') })
  register({ id: 'language.goToSymbol', title: 'Go to Symbol in Editor…', category: 'Go', icon: 'codicon-symbol-structure', keybinding: 'Ctrl+Shift+O', run: () => editorAction('editor.action.quickOutline') })
  register({ id: 'language.workspaceSymbol', title: 'Go to Symbol in Workspace…', category: 'Go', icon: 'codicon-search', keybinding: 'Ctrl+T', run: showWorkspaceSymbols })
  register({
    id: 'editor.showCallHierarchy',
    title: 'Show Call Hierarchy',
    category: 'Go',
    icon: 'codicon-call-incoming',
    keybinding: 'Shift+Alt+H',
    run: async () => {
      useLayoutStore.getState().setPanelTab('hierarchy')
      await useHierarchyStore.getState().open('call')
    },
  })
  register({
    id: 'editor.showTypeHierarchy',
    title: 'Show Type Hierarchy',
    category: 'Go',
    icon: 'codicon-type-hierarchy-sub',
    run: async () => {
      useLayoutStore.getState().setPanelTab('hierarchy')
      await useHierarchyStore.getState().open('type')
    },
  })
  register({
    id: 'hierarchy.refresh',
    title: 'Refresh Hierarchy',
    category: 'Go',
    icon: 'codicon-refresh',
    run: () => useHierarchyStore.getState().refresh(),
  })
  register({
    id: 'merge.acceptCurrent',
    title: 'Accept Current Change',
    category: 'Merge Conflicts',
    icon: 'codicon-check',
    run: () => applyConflictAtCursor('current'),
  })
  register({
    id: 'merge.acceptIncoming',
    title: 'Accept Incoming Change',
    category: 'Merge Conflicts',
    icon: 'codicon-check',
    run: () => applyConflictAtCursor('incoming'),
  })
  register({
    id: 'merge.acceptBoth',
    title: 'Accept Both Changes',
    category: 'Merge Conflicts',
    icon: 'codicon-check-all',
    run: () => applyConflictAtCursor('both'),
  })
  register({
    id: 'merge.nextConflict',
    title: 'Go to Next Merge Conflict',
    category: 'Merge Conflicts',
    icon: 'codicon-arrow-down',
    run: () => goToAdjacentConflict(1),
  })
  register({
    id: 'merge.previousConflict',
    title: 'Go to Previous Merge Conflict',
    category: 'Merge Conflicts',
    icon: 'codicon-arrow-up',
    run: () => goToAdjacentConflict(-1),
  })

  register({ id: 'go.quickOpen', title: 'Go to File…', category: 'Go', icon: 'codicon-go-to-file', keybinding: 'Ctrl+P', run: showQuickOpen })
  register({ id: 'go.commandPalette', title: 'Show All Commands', category: 'Go', icon: 'codicon-command-palette', keybinding: 'Ctrl+Shift+P', run: showCommandPalette })
  register({ id: 'go.gotoLine', title: 'Go to Line/Column…', category: 'Go', icon: 'codicon-go-to-search', keybinding: 'Ctrl+G', run: showGoToLine })
  register({ id: 'go.nextTab', title: 'Next Editor', category: 'Go', icon: 'codicon-arrow-right', keybinding: 'Ctrl+Tab', run: () => cycleTab(1) })
  register({ id: 'go.previousTab', title: 'Previous Editor', category: 'Go', icon: 'codicon-arrow-left', keybinding: 'Ctrl+Shift+Tab', run: () => cycleTab(-1) })

  register({ id: 'view.explorer', title: 'Show Explorer', category: 'View', icon: 'codicon-files', keybinding: 'Ctrl+Shift+E', run: () => useLayoutStore.getState().toggleSidebar('explorer') })
  register({ id: 'view.search', title: 'Show Search', category: 'View', icon: 'codicon-search', keybinding: 'Ctrl+Shift+F', run: () => useLayoutStore.getState().toggleSidebar('search') })
  register({ id: 'view.scm', title: 'Show Source Control', category: 'View', icon: 'codicon-source-control', keybinding: 'Ctrl+Shift+G', run: () => useLayoutStore.getState().toggleSidebar('scm') })
  register({ id: 'view.run', title: 'Show Run and Scripts', category: 'View', icon: 'codicon-run', keybinding: 'Ctrl+Shift+D', run: () => useLayoutStore.getState().toggleSidebar('run') })
  register({ id: 'view.extensions', title: 'Show Extensions', category: 'View', icon: 'codicon-extensions', keybinding: 'Ctrl+Shift+X', run: () => useLayoutStore.getState().toggleSidebar('extensions') })
  register({ id: 'view.ai', title: 'Show Veylora AI', category: 'View', icon: 'codicon-sparkle', keybinding: 'Ctrl+Shift+A', run: () => useLayoutStore.getState().toggleSidebar('ai') })
  register({ id: 'view.settings', title: 'Show Settings', category: 'View', icon: 'codicon-settings-gear', keybinding: 'Ctrl+,', run: () => useLayoutStore.getState().toggleSidebar('settings') })
  register({ id: 'view.toggleSidebar', title: 'Toggle Primary Side Bar', category: 'View', icon: 'codicon-layout-sidebar-left', keybinding: 'Ctrl+B', run: () => useLayoutStore.getState().toggleSidebar() })
  register({ id: 'view.togglePanel', title: 'Toggle Panel', category: 'View', icon: 'codicon-layout-panel', keybinding: 'Ctrl+J', run: () => useLayoutStore.getState().togglePanel() })
  register({ id: 'view.toggleTerminal', title: 'Toggle Terminal', category: 'View', icon: 'codicon-terminal', keybinding: 'Ctrl+`', run: toggleTerminal })
  register({
    id: 'view.splitEditor',
    title: 'Split Editor',
    category: 'View',
    icon: 'codicon-split-horizontal',
    keybinding: 'Ctrl+\\',
    run: async () => {
      const state = useFilesStore.getState()
      const target = state.active
      if (!target) {
        notify.info('Open a file to split the editor.', 'View')
        return
      }
      const tab = state.tabs.find((item) => item.path === target)
      if (tab?.kind !== 'text') {
        notify.info('Only text editors can be split.', 'View')
        return
      }
      await state.openToSide(target)
    },
  })
  register({
    id: 'view.splitEditorOrthogonal',
    title: 'Split Editor Orthogonal',
    category: 'View',
    icon: 'codicon-split-vertical',
    keybinding: 'Ctrl+K Ctrl+\\',
    run: async () => {
      const state = useFilesStore.getState()
      if (!state.splitPath && state.active) await state.openToSide(state.active)
      useLayoutStore.getState().toggleSplitDirection()
    },
  })
  register({
    id: 'view.unsplitEditor',
    title: 'Join Editor Groups',
    category: 'View',
    icon: 'codicon-editor-layout',
    run: () => useFilesStore.getState().setSplit(null),
  })
  register({
    id: 'view.toggleSplitDirection',
    title: 'Toggle Editor Split Direction',
    category: 'View',
    icon: 'codicon-editor-layout',
    run: () => useLayoutStore.getState().toggleSplitDirection(),
  })
  register({
    id: 'view.focusMainGroup',
    title: 'Focus First Editor Group',
    category: 'View',
    icon: 'codicon-layout-sidebar-left',
    keybinding: 'Ctrl+1',
    run: () => useFilesStore.getState().setFocusedPane('main'),
  })
  register({
    id: 'view.focusSideGroup',
    title: 'Focus Second Editor Group',
    category: 'View',
    icon: 'codicon-layout-sidebar-right',
    keybinding: 'Ctrl+2',
    run: () => useFilesStore.getState().setFocusedPane('side'),
  })
  register({ id: 'view.problems', title: 'Show Problems', category: 'View', icon: 'codicon-warning', keybinding: 'Ctrl+Shift+M', run: () => useLayoutStore.getState().setPanelTab('problems') })
  register({ id: 'view.output', title: 'Show Output', category: 'View', icon: 'codicon-output', run: () => useLayoutStore.getState().setPanelTab('output') })
  register({ id: 'view.zenMode', title: 'Toggle Zen Mode', category: 'View', icon: 'codicon-screen-full', keybinding: 'Ctrl+K Z', run: () => useLayoutStore.getState().toggleZen() })
  register({ id: 'view.fullscreen', title: 'Toggle Full Screen', category: 'View', icon: 'codicon-screen-full', keybinding: 'F11', run: async () => { const current = await window.veylora.window.isFullScreen(); await window.veylora.window.setFullScreen(!current) } })
  register({ id: 'view.zoomIn', title: 'Zoom In', category: 'View', icon: 'codicon-zoom-in', keybinding: 'Ctrl+=', run: () => window.veylora.window.zoom(0.5) })
  register({ id: 'view.zoomOut', title: 'Zoom Out', category: 'View', icon: 'codicon-zoom-out', keybinding: 'Ctrl+-', run: () => window.veylora.window.zoom(-0.5) })
  register({ id: 'view.zoomReset', title: 'Reset Zoom', category: 'View', icon: 'codicon-zoom-out', keybinding: 'Ctrl+0', run: () => window.veylora.window.resetZoom() })
  register({ id: 'view.theme', title: 'Color Theme', category: 'Preferences', icon: 'codicon-color-mode', keybinding: 'Ctrl+K Ctrl+T', run: pickTheme })
  register({ id: 'view.toggleWordWrap', title: 'Toggle Word Wrap', category: 'View', icon: 'codicon-word-wrap', keybinding: 'Alt+Z', run: () => useSettingsStore.getState().update({ wordWrap: !useSettingsStore.getState().settings.wordWrap }) })

  register({ id: 'run.activeFile', title: 'Run Active File', category: 'Run', icon: 'codicon-play', keybinding: 'Ctrl+F5', run: runActiveFile })
  register({ id: 'run.npmScript', title: 'Run npm Script…', category: 'Run', icon: 'codicon-run-all', keybinding: 'Ctrl+Shift+R', run: pickNpmScript })
  register({ id: 'run.task', title: 'Run Task…', category: 'Run', icon: 'codicon-tasks', keybinding: 'Ctrl+Shift+B', run: () => pickTask() })
  register({ id: 'run.buildTask', title: 'Run Build Task…', category: 'Run', icon: 'codicon-tools', run: () => pickTask('build') })
  register({ id: 'run.testTask', title: 'Run Test Task…', category: 'Run', icon: 'codicon-beaker', run: () => pickTask('test') })
  register({ id: 'run.showTasks', title: 'Show Task Output', category: 'View', icon: 'codicon-tasks', run: () => useLayoutStore.getState().setPanelTab('tasks') })
  register({ id: 'run.terminateTask', title: 'Terminate Running Task', category: 'Run', icon: 'codicon-stop-circle', run: () => { const state = useTasksStore.getState(); const running = state.runs.find((run) => run.state === 'running'); if (running) state.terminate(running.id) } })

  register({
    id: 'debug.start',
    title: 'Start Debugging',
    category: 'Debug',
    icon: 'codicon-debug-alt',
    keybinding: 'F5',
    run: () => useDebugStore.getState().startOrContinue(),
  })
  register({
    id: 'debug.stop',
    title: 'Stop Debugging',
    category: 'Debug',
    icon: 'codicon-debug-stop',
    keybinding: 'Shift+F5',
    run: () => useDebugStore.getState().stop(),
  })
  register({
    id: 'debug.restart',
    title: 'Restart Debugging',
    category: 'Debug',
    icon: 'codicon-debug-restart',
    keybinding: 'Ctrl+Shift+F5',
    run: () => useDebugStore.getState().restart(),
  })
  register({
    id: 'debug.pause',
    title: 'Pause Debugger',
    category: 'Debug',
    icon: 'codicon-debug-pause',
    keybinding: 'F6',
    run: () => useDebugStore.getState().pause(),
  })
  register({
    id: 'debug.stepOver',
    title: 'Step Over',
    category: 'Debug',
    icon: 'codicon-debug-step-over',
    keybinding: 'F10',
    run: () => useDebugStore.getState().step('over'),
  })
  register({
    id: 'debug.stepInto',
    title: 'Step Into',
    category: 'Debug',
    icon: 'codicon-debug-step-into',
    keybinding: 'F11',
    run: () => useDebugStore.getState().step('into'),
  })
  register({
    id: 'debug.stepOut',
    title: 'Step Out',
    category: 'Debug',
    icon: 'codicon-debug-step-out',
    keybinding: 'Shift+F11',
    run: () => useDebugStore.getState().step('out'),
  })
  register({
    id: 'debug.toggleBreakpoint',
    title: 'Toggle Breakpoint',
    category: 'Debug',
    icon: 'codicon-debug-breakpoint',
    keybinding: 'F9',
    run: () => {
      const editor = getActiveEditor()
      const path = useFilesStore.getState().active
      const line = editor?.getPosition()?.lineNumber
      if (!path || !line) return
      useDebugStore.getState().toggleBreakpoint(path, line)
    },
  })
  register({
    id: 'debug.addConditionalBreakpoint',
    title: 'Add Conditional Breakpoint…',
    category: 'Debug',
    icon: 'codicon-debug-breakpoint-conditional',
    run: () => {
      const line = getActiveEditor()?.getPosition()?.lineNumber
      const path = useFilesStore.getState().active
      if (path && line) void editBreakpointCondition(path, line)
    },
  })
  register({
    id: 'debug.addLogpoint',
    title: 'Add Logpoint…',
    category: 'Debug',
    icon: 'codicon-debug-console',
    run: () => {
      const line = getActiveEditor()?.getPosition()?.lineNumber
      const path = useFilesStore.getState().active
      if (path && line) void editBreakpointLogMessage(path, line)
    },
  })
  register({
    id: 'debug.breakpointHitCount',
    title: 'Edit Breakpoint Hit Count…',
    category: 'Debug',
    icon: 'codicon-symbol-numeric',
    run: () => {
      const line = getActiveEditor()?.getPosition()?.lineNumber
      const path = useFilesStore.getState().active
      if (path && line) void editBreakpointHitCount(path, line)
    },
  })
  register({
    id: 'debug.addFunctionBreakpoint',
    title: 'Add Function Breakpoint…',
    category: 'Debug',
    icon: 'codicon-debug-breakpoint-function',
    run: async () => {
      const value = await promptDialog({
        title: 'Add Function Breakpoint',
        message: 'Pause whenever the named function is called.',
        placeholder: 'e.g. calculateTotal',
        confirmLabel: 'Add Breakpoint',
      })
      if (value === null) return
      await useDebugStore.getState().addFunctionBreakpoint(value)
    },
  })
  register({
    id: 'debug.clearBreakpoints',
    title: 'Remove All Breakpoints',
    category: 'Debug',
    icon: 'codicon-clear-all',
    run: () => {
      useDebugStore.getState().clearBreakpoints()
      void useDebugStore.getState().clearFunctionBreakpoints()
    },
  })
  register({
    id: 'debug.openLaunchJson',
    title: 'Open launch.json',
    category: 'Debug',
    icon: 'codicon-json',
    run: async () => {
      const root = useWorkspaceStore.getState().root
      if (!root) {
        notify.info('Open a folder to configure debugging.', 'Debug')
        return
      }
      const file = await createLaunchFile(root, useFilesStore.getState().active)
      await useFilesStore.getState().open(file)
      await useDebugStore.getState().loadConfigurations()
    },
  })
  register({
    id: 'debug.showConsole',
    title: 'Show Debug Console',
    category: 'Debug',
    icon: 'codicon-terminal',
    run: () => useLayoutStore.getState().setPanelTab('debug'),
  })

  register({
    id: 'test.openExplorer',
    title: 'Testing: Focus Test Explorer',
    category: 'Testing',
    icon: 'codicon-beaker',
    run: () => {
      useLayoutStore.getState().setPanelTab('tests')
      void useTestsStore.getState().load(true)
    },
  })
  register({
    id: 'test.runAll',
    title: 'Testing: Run All Tests',
    category: 'Testing',
    icon: 'codicon-play',
    run: () => {
      useLayoutStore.getState().setPanelTab('tests')
      void useTestsStore.getState().runAll()
    },
  })
  register({
    id: 'test.refresh',
    title: 'Testing: Refresh Tests',
    category: 'Testing',
    icon: 'codicon-refresh',
    run: () => useTestsStore.getState().refresh(),
  })
  register({
    id: 'test.runCurrentFile',
    title: 'Testing: Run Tests in Current File',
    category: 'Testing',
    icon: 'codicon-run',
    run: () => {
      const active = useFilesStore.getState().active
      if (!active) {
        notify.info('Open a file to run its tests.', 'Testing')
        return
      }
      useLayoutStore.getState().setPanelTab('tests')
      const controllers = useTestsStore.getState().controllers
      let started = false
      for (const controller of controllers) {
        const ids = flattenTests(controller.items)
          .filter((item) => item.path && samePath(item.path, active))
          .map((item) => item.id)
        if (ids.length === 0) continue
        const profile =
          controller.profiles.find((entry) => entry.isDefault && entry.kind === 'run') ??
          controller.profiles.find((entry) => entry.kind === 'run') ??
          controller.profiles[0]
        if (!profile) continue
        started = true
        void useTestsStore.getState().run(controller.id, profile.id, ids)
      }
      if (!started) notify.info('No tests were found for the current file.', 'Testing')
    },
  })

  register({
    id: 'timeline.focus',
    title: 'Timeline: Focus Timeline View',
    category: 'Timeline',
    icon: 'codicon-history',
    run: () => {
      useLayoutStore.getState().setPanelTab('timeline')
      void useHistoryStore.getState().load(useFilesStore.getState().active)
    },
  })
  register({
    id: 'timeline.compare',
    title: 'Timeline: Compare with Previous Version',
    category: 'Timeline',
    icon: 'codicon-diff',
    run: async () => {
      const path = useFilesStore.getState().active
      if (!path) {
        notify.info('Open a file to compare its history.', 'Timeline')
        return
      }
      await useHistoryStore.getState().load(path, true)
      const latest = useHistoryStore.getState().entries[0]
      if (!latest) {
        notify.info('No local history is available for this file yet.', 'Timeline')
        return
      }
      await useHistoryStore.getState().showDiff(latest.id)
    },
  })

  register({ id: 'terminal.new', title: 'Create New Terminal', category: 'Terminal', icon: 'codicon-add', keybinding: 'Ctrl+Shift+`', run: newTerminal })
  register({ id: 'terminal.profile', title: 'Create New Terminal with Profile', category: 'Terminal', icon: 'codicon-terminal', run: newTerminalWithProfile })
  register({ id: 'terminal.split', title: 'Split Terminal', category: 'Terminal', icon: 'codicon-split-horizontal', keybinding: 'Ctrl+Shift+5', run: splitTerminal })
  register({ id: 'terminal.clear', title: 'Clear Terminal', category: 'Terminal', icon: 'codicon-clear-all', run: clearTerminal })
  register({ id: 'terminal.kill', title: 'Kill Terminal', category: 'Terminal', icon: 'codicon-trash', run: killTerminal })

  register({ id: 'git.refresh', title: 'Refresh Source Control', category: 'Source Control', icon: 'codicon-refresh', run: () => useGitStore.getState().refresh() })
  register({ id: 'git.checkout', title: 'Checkout Branch…', category: 'Source Control', icon: 'codicon-git-branch', run: pickBranch })
  register({ id: 'git.createBranch', title: 'Create Branch…', category: 'Source Control', icon: 'codicon-add', run: createBranch })
  register({ id: 'git.deleteBranch', title: 'Delete Branch…', category: 'Source Control', icon: 'codicon-trash', run: deleteBranch })
  register({ id: 'git.merge', title: 'Merge Branch…', category: 'Source Control', icon: 'codicon-git-merge', run: mergeBranch })
  register({ id: 'git.stash', title: 'Stash Changes…', category: 'Source Control', icon: 'codicon-archive', run: stashChanges })
  register({ id: 'git.stashApply', title: 'Apply or Pop Stash…', category: 'Source Control', icon: 'codicon-cloud-download', run: manageStashes })
  register({ id: 'git.fetch', title: 'Fetch from Remote', category: 'Source Control', icon: 'codicon-cloud', run: () => useGitStore.getState().fetch() })
  register({ id: 'git.pull', title: 'Pull from Remote', category: 'Source Control', icon: 'codicon-cloud-download', run: () => useGitStore.getState().pull() })
  register({ id: 'git.push', title: 'Push to Remote', category: 'Source Control', icon: 'codicon-cloud-upload', run: () => useGitStore.getState().push() })
  register({ id: 'git.history', title: 'View Commit History…', category: 'Source Control', icon: 'codicon-history', run: showGitHistory })
  register({ id: 'git.init', title: 'Initialize Repository', category: 'Source Control', icon: 'codicon-repo', run: async () => { await useGitStore.getState().init() } })

  register({ id: 'ai.focus', title: 'Focus Veylora AI', category: 'Veylora AI', icon: 'codicon-sparkle', run: () => useLayoutStore.getState().setSidebarView('ai') })
  register({ id: 'ai.explain', title: 'Explain Selection with AI', category: 'Veylora AI', icon: 'codicon-comment-discussion', run: () => { useLayoutStore.getState().setSidebarView('ai'); useAiStore.getState().explainSelection() } })
  register({ id: 'ai.refactor', title: 'Refactor Selection with AI', category: 'Veylora AI', icon: 'codicon-wand', run: () => { useLayoutStore.getState().setSidebarView('ai'); useAiStore.getState().refactorSelection() } })
  register({ id: 'ai.tests', title: 'Generate Tests with AI', category: 'Veylora AI', icon: 'codicon-beaker', run: () => { useLayoutStore.getState().setSidebarView('ai'); useAiStore.getState().generateTests() } })
  register({ id: 'ai.clear', title: 'Clear AI Conversation', category: 'Veylora AI', icon: 'codicon-clear-all', run: () => useAiStore.getState().clear() })

  register({ id: 'language.change', title: 'Change Language Mode', category: 'Preferences', icon: 'codicon-code', run: pickLanguage })
  register({ id: 'language.indentation', title: 'Change Indentation', category: 'Preferences', icon: 'codicon-symbol-parameter', run: pickIndentation })
  register({ id: 'language.eol', title: 'Change End of Line Sequence', category: 'Preferences', icon: 'codicon-file', run: pickEol })

  register({ id: 'help.shortcuts', title: 'Keyboard Shortcuts Reference', category: 'Help', icon: 'codicon-keyboard', keybinding: 'Ctrl+K Ctrl+S', run: () => useUiStore.getState().openShortcuts() })
  register({
    id: 'preferences.keybindings',
    title: 'Preferences: Open Keyboard Shortcuts',
    category: 'Preferences',
    icon: 'codicon-keyboard',
    run: () => useLayoutStore.getState().setSidebarView('settings'),
  })
  register({ id: 'help.about', title: 'About Veylora', category: 'Help', icon: 'codicon-info', run: () => useUiStore.getState().openAbout() })
  register({ id: 'help.reload', title: 'Reload Window', category: 'Help', icon: 'codicon-refresh', run: () => window.location.reload() })
}

async function showRecent(): Promise<void> {
  const recent = useWorkspaceStore.getState().recent
  useUiStore.getState().openQuickPick({
    placeholder: 'Open a recent folder',
    emptyText: 'No recent folders yet.',
    items: recent.map((folder) => ({
      id: folder.path,
      label: folder.name,
      description: folder.path,
      icon: 'codicon-folder-opened',
      run: () => openFolder(folder.path),
    })),
  })
}

registerCore()
