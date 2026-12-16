import type {
  ExtensionContributionBundle,
  ExtensionEvent,
  ExtensionRequest,
  ExtensionSnippetContribution,
  LanguageProviderKind,
  SerializedDiagnostic,
} from '@shared/types'
import { registerExtensionLanguages } from '@shared/language'
import { monaco } from '../monaco/setup'
import { registerExtensionTheme } from '../monaco/theme-registry'
import { applyExtensionGrammars, disposeGrammarProviders } from '../monaco/textmate'
import { getModel } from '../monaco/model-registry'
import { useExtensionStatusStore } from '../stores/extension-status'
import { useExtensionViewsStore } from '../stores/extension-views'
import { useExtensionsStore } from '../stores/extensions'
import { useFilesStore } from '../stores/files'
import { notify } from '../stores/notifications'
import { logOutput } from '../stores/output'
import { confirmDialog, promptDialog, useUiStore } from '../stores/ui'
import { useWorkspaceStore } from '../stores/workspace'
import { openPath } from './actions'
import { getCommand, registerDynamicCommand, runCommand, unregisterCommand } from './commands'
import { setExtensionKeybindings } from './keybindings'
import {
  disposeAllLanguageProviders,
  registerExtensionLanguageProvider,
  registerLanguageCommands,
} from './language-features'

let initialized = false
let contributionDisposables: monaco.IDisposable[] = []
let ownedCommands = new Set<string>()
let diagnostics = new Map<string, Map<string, SerializedDiagnostic[]>>()

export function initExtensionRuntime(): () => void {
  if (initialized) return () => undefined
  initialized = true
  registerLanguageCommands()

  const unsubscribeEvent = window.veylora.extensions.onEvent(handleEvent)
  const unsubscribeRequest = window.veylora.extensions.onRequest(handleRequest)
  const modelListener = monaco.editor.onDidCreateModel((model) => applyDiagnosticsForModel(model))

  const unsubscribeStore = useExtensionsStore.subscribe((state, previous) => {
    if (state.contributions && state.contributions !== previous.contributions) {
      applyContributions(state.contributions)
    }
  })

  void useExtensionsStore
    .getState()
    .load()
    .then(() => {
      const bundle = useExtensionsStore.getState().contributions
      if (bundle) applyContributions(bundle)
      return window.veylora.extensions.activateAll()
    })
    .catch((error) => {
      logOutput(`Extension host failed to start: ${error instanceof Error ? error.message : String(error)}`, 'error')
    })

  return () => {
    unsubscribeEvent()
    unsubscribeRequest()
    unsubscribeStore()
    modelListener.dispose()
    disposeContributions()
    initialized = false
  }
}

export function applyContributions(bundle: ExtensionContributionBundle): void {
  disposeContributions()

  useExtensionViewsStore.getState().setContributions(bundle.viewContainers ?? [], bundle.views ?? [])

  for (const theme of bundle.themes) registerExtensionTheme(theme)
  registerExtensionLanguages(bundle.languages)

  const existingLanguages = new Set(monaco.languages.getLanguages().map((language) => language.id))
  for (const language of bundle.languages) {
    if (existingLanguages.has(language.id)) {
      if (language.configuration) {
        try {
          monaco.languages.setLanguageConfiguration(
            language.id,
            language.configuration as monaco.languages.LanguageConfiguration,
          )
        } catch {
          /* Ignore malformed language configuration. */
        }
      }
      continue
    }
    monaco.languages.register({
      id: language.id,
      aliases: language.aliases,
      extensions: language.extensions,
      filenames: language.filenames,
    })
    existingLanguages.add(language.id)
    if (language.configuration) {
      try {
        monaco.languages.setLanguageConfiguration(
          language.id,
          language.configuration as monaco.languages.LanguageConfiguration,
        )
      } catch {
        /* Ignore. */
      }
    }
  }

  for (const snippet of bundle.snippets) registerSnippetProvider(snippet)

  void applyExtensionGrammars(bundle.grammars ?? []).catch((error) => {
    logOutput(
      `Unable to register TextMate grammars: ${error instanceof Error ? error.message : String(error)}`,
      'error',
    )
  })

  for (const command of bundle.commands) {
    if (getCommand(command.command)) continue
    registerDynamicCommand({
      id: command.command,
      title: command.title,
      category: command.category ?? 'Extensions',
      icon: command.icon ?? 'codicon-symbol-method',
      run: () => window.veylora.extensions.executeCommand(command.command),
    })
    ownedCommands.add(command.command)
  }

  setExtensionKeybindings(bundle.keybindings)
}

function disposeContributions(): void {
  for (const disposable of contributionDisposables.splice(0)) {
    try {
      disposable.dispose()
    } catch {
      /* ignore */
    }
  }
  disposeAllLanguageProviders()
  disposeGrammarProviders()
  for (const id of ownedCommands) unregisterCommand(id)
  ownedCommands = new Set()
}

function registerSnippetProvider(contribution: ExtensionSnippetContribution): void {
  const entries = Object.entries(contribution.snippets)
  if (entries.length === 0) return
  const languages = contribution.language
    ? [contribution.language]
    : monaco.languages.getLanguages().map((language) => language.id)
  for (const language of languages) {
    const disposable = monaco.languages.registerCompletionItemProvider(language, {
      provideCompletionItems(model, position) {
        const word = model.getWordUntilPosition(position)
        const range = {
          startLineNumber: position.lineNumber,
          startColumn: word.startColumn,
          endLineNumber: position.lineNumber,
          endColumn: word.endColumn,
        }
        const suggestions = entries.map(([name, snippet]) => {
          const prefixes = Array.isArray(snippet.prefix) ? snippet.prefix : [snippet.prefix]
          const body = Array.isArray(snippet.body) ? snippet.body.join('\n') : snippet.body
          return {
            label: prefixes[0] || name,
            kind: monaco.languages.CompletionItemKind.Snippet,
            detail: snippet.description ?? name,
            documentation: snippet.description ?? name,
            insertText: resolveSnippetVariables(body, model),
            insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            sortText: `9${prefixes[0] || name}`,
            filterText: prefixes.join(' '),
            range,
          } satisfies monaco.languages.CompletionItem
        })
        return { suggestions }
      },
    })
    contributionDisposables.push(disposable)
  }
}

export function resolveSnippetVariables(body: string, model: monaco.editor.ITextModel): string {
  const uri = model.uri
  const filePath = uri.scheme === 'file' ? uri.fsPath : uri.toString()
  const normalized = filePath.replace(/\\/g, '/')
  const fileName = normalized.split('/').pop() ?? ''
  const base = fileName.replace(/\.[^.]+$/, '')
  const directory = normalized.slice(0, Math.max(0, normalized.lastIndexOf('/')))
  const position = model.getPositionAt(Math.min(model.getValueLength(), 0))
  const now = new Date()
  const values: Record<string, string> = {
    TM_FILENAME: fileName,
    TM_FILENAME_BASE: base,
    TM_DIRECTORY: directory,
    TM_FILEPATH: filePath,
    TM_LINE_INDEX: String(position.lineNumber - 1),
    TM_LINE_NUMBER: String(position.lineNumber),
    CURRENT_YEAR: String(now.getFullYear()),
    CURRENT_MONTH: String(now.getMonth() + 1).padStart(2, '0'),
    CURRENT_DATE: String(now.getDate()).padStart(2, '0'),
    WORKSPACE_NAME: useWorkspaceStore.getState().name,
  }
  return body.replace(/\$\{?(TM_FILENAME_BASE|TM_FILENAME|TM_DIRECTORY|TM_FILEPATH|TM_LINE_INDEX|TM_LINE_NUMBER|CURRENT_YEAR|CURRENT_MONTH|CURRENT_DATE|WORKSPACE_NAME)\}?/g, (match, name: string) => {
    return values[name] ?? match
  })
}

/* ------------------------------------------------------------------ */
/* Events from the extension host                                      */
/* ------------------------------------------------------------------ */

function handleEvent(event: ExtensionEvent): void {
  switch (event.type) {
    case 'notification': {
      const level = event.level === 'error' ? 'error' : event.level === 'warning' ? 'warning' : 'info'
      notify[level](event.message, 'Extension')
      break
    }
    case 'output': {
      if (event.text === '\x1b[clear]') return
      logOutput(`[${event.channel}] ${event.text.replace(/\n$/, '')}`, 'system')
      break
    }
    case 'status': {
      useExtensionStatusStore.getState().set(event)
      break
    }
    case 'command': {
      if (getCommand(event.id)) break
      registerDynamicCommand({
        id: event.id,
        title: event.title || event.id,
        category: event.category ?? 'Extensions',
        icon: 'codicon-symbol-method',
        run: () => window.veylora.extensions.executeCommand(event.id),
      })
      ownedCommands.add(event.id)
      break
    }
    case 'command-removed': {
      if (ownedCommands.delete(event.id)) unregisterCommand(event.id)
      break
    }
    case 'error': {
      logOutput(`Extension error (${event.extensionId}): ${event.message}`, 'error')
      break
    }
    case 'diagnostics': {
      setDiagnostics(event.path, event.collection, event.diagnostics)
      break
    }
    case 'language-provider': {
      registerLanguageProvider(event.kind, event.id, event.languages)
      break
    }
    case 'tree-refresh': {
      useExtensionViewsStore.getState().bump(event.viewId)
      break
    }
    case 'view-badge': {
      useExtensionViewsStore.getState().setBadge(event.viewId, event.badge, event.description)
      break
    }
    default:
      break
  }
}

/* ------------------------------------------------------------------ */
/* Requests coming from extension code                                 */
/* ------------------------------------------------------------------ */

async function handleRequest(request: ExtensionRequest): Promise<void> {
  const respond = (result?: unknown): void => window.veylora.extensions.respond(request.id, result)
  try {
    switch (request.kind) {
      case 'showMessage': {
        if (request.items.length === 0) {
          const level = request.level === 'error' ? 'error' : request.level === 'warning' ? 'warning' : 'info'
          notify[level](request.message, 'Extension')
          respond(undefined)
          return
        }
        if (request.modal) {
          const accepted = await confirmDialog({
            title: 'Extension',
            message: request.message,
            confirmLabel: request.items[0],
            cancelLabel: 'Dismiss',
          })
          respond(accepted ? 0 : undefined)
          return
        }
        useUiStore.getState().openQuickPick({
          placeholder: request.message,
          items: request.items.map((label, index) => ({
            id: String(index),
            label,
            run: () => undefined,
          })),
          onResolve: (item) => respond(item ? Number(item.id) : undefined),
        })
        return
      }
      case 'showInput': {
        const value = await promptDialog({
          title: request.title ?? 'Extension',
          message: request.prompt,
          value: request.value,
          placeholder: request.prompt,
          confirmLabel: 'OK',
        })
        respond(value ?? undefined)
        return
      }
      case 'showQuickPick': {
        useUiStore.getState().openQuickPick({
          placeholder: request.placeholder ?? 'Select an item',
          items: request.items.map((item, index) => ({
            id: String(index),
            label: item.label,
            description: item.description,
            detail: item.detail,
            icon: item.picked ? 'codicon-check' : undefined,
            run: () => undefined,
          })),
          onResolve: (item) => respond(item ? Number(item.id) : undefined),
        })
        return
      }
      case 'executeCommand': {
        const command = getCommand(request.command)
        if (command) {
          await runCommand(request.command)
          respond(undefined)
        } else {
          respond(undefined)
        }
        return
      }
      case 'openPath': {
        await openPath(request.path, request.line, request.column)
        respond(true)
        return
      }
      case 'applyEdits': {
        const model = getModel(request.path)
        if (!model) {
          respond(false)
          return
        }
        const edits = request.edits.map((edit) => ({
          range: {
            startLineNumber: edit.startLine + 1,
            startColumn: edit.startColumn + 1,
            endLineNumber: edit.endLine + 1,
            endColumn: edit.endColumn + 1,
          },
          text: edit.text,
        }))
        model.pushEditOperations([], edits, () => null)
        respond(true)
        return
      }
      case 'getActiveDocument': {
        const active = useFilesStore.getState().active
        const tab = useFilesStore.getState().tabs.find((item) => item.path === active)
        const model = active ? getModel(active) : undefined
        respond(model ? { path: active, text: model.getValue(), languageId: tab?.language ?? 'plaintext' } : undefined)
        return
      }
      case 'revealRange': {
        useFilesStore.getState().setReveal({
          path: request.path,
          line: request.startLine + 1,
          column: request.startColumn + 1,
          nonce: Date.now(),
        })
        respond(true)
        return
      }
      case 'watchFiles': {
        respond(true)
        return
      }
      case 'findFiles': {
        const root = useWorkspaceStore.getState().root
        const include = request.include.replace(/\\/g, '/')
        const matcher = globToRegExp(include)
        const files = useWorkspaceStore
          .getState()
          .fileIndex.filter((path) => {
            if (!root) return false
            const relative = path.replace(/\\/g, '/').slice(root.replace(/\\/g, '/').length + 1)
            return matcher.test(relative)
          })
          .slice(0, 2000)
        respond(files)
        return
      }
      default:
        respond(undefined)
    }
  } catch (error) {
    window.veylora.extensions.respond(request.id, undefined, error instanceof Error ? error.message : String(error))
  }
}

/* ------------------------------------------------------------------ */
/* Diagnostics                                                         */
/* ------------------------------------------------------------------ */

const SEVERITY: Record<number, monaco.MarkerSeverity> = {
  0: monaco.MarkerSeverity.Error,
  1: monaco.MarkerSeverity.Warning,
  2: monaco.MarkerSeverity.Info,
  3: monaco.MarkerSeverity.Hint,
}

function setDiagnostics(path: string, collection: string, items: SerializedDiagnostic[]): void {
  let collections = diagnostics.get(path)
  if (!collections) {
    collections = new Map()
    diagnostics.set(path, collections)
  }
  if (items.length === 0) collections.delete(collection)
  else collections.set(collection, items)

  const model = getModel(path)
  if (!model) return
  const markers: monaco.editor.IMarkerData[] = items.map((item) => ({
    severity: SEVERITY[item.severity] ?? monaco.MarkerSeverity.Error,
    message: item.message,
    source: item.source ?? 'Extension',
    code: item.code,
    startLineNumber: item.startLine + 1,
    startColumn: item.startColumn + 1,
    endLineNumber: item.endLine + 1,
    endColumn: item.endColumn + 1,
  }))
  monaco.editor.setModelMarkers(model, collection, markers)
}

function applyDiagnosticsForModel(model: monaco.editor.ITextModel): void {
  const uri = model.uri
  const path = uri.scheme === 'file' ? uri.fsPath : uri.toString()
  const collections = diagnostics.get(path)
  if (!collections) return
  for (const [collection, items] of collections) {
    const markers = items.map((item) => ({
      severity: SEVERITY[item.severity] ?? monaco.MarkerSeverity.Error,
      message: item.message,
      source: item.source ?? 'Extension',
      code: item.code,
      startLineNumber: item.startLine + 1,
      startColumn: item.startColumn + 1,
      endLineNumber: item.endLine + 1,
      endColumn: item.endColumn + 1,
    }))
    monaco.editor.setModelMarkers(model, collection, markers)
  }
}

/* ------------------------------------------------------------------ */
/* Language providers                                                  */
/* ------------------------------------------------------------------ */

function registerLanguageProvider(
  kind: LanguageProviderKind,
  id: string,
  languages: string[],
): void {
  registerExtensionLanguageProvider(kind, id, languages)
}

/* ------------------------------------------------------------------ */
/* Document notifications                                              */
/* ------------------------------------------------------------------ */

export function notifyDocument(
  type: 'save' | 'change' | 'active' | 'close',
  path: string | null | undefined,
  languageId?: string,
  text?: string,
): void {
  if (!path) return
  if (text !== undefined && text.length > 600_000) {
    window.veylora.extensions.notify({ type, path, languageId })
    return
  }
  window.veylora.extensions.notify({ type, path, languageId, text })
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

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
    } else {
      source += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      index += 1
    }
  }
  return new RegExp(`^${source}$`, 'i')
}
