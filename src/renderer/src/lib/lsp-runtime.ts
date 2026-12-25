import type { LspDiagnosticEvent } from '@shared/types'
import { allModels, getModel, pathForModel } from '../monaco/model-registry'
import { monaco } from '../monaco/runtime'
import type * as Monaco from 'monaco-editor'
import { logOutput } from '../stores/output'
import { useLspStore } from '../stores/lsp'
import { applyWorkspaceEntries, mapCompletionKind } from './language-features'
import { entriesFromWorkspaceEdit, lspRangeToSerialized, uriToPath, type LspSerializedRange } from './lsp-edit'

/* ------------------------------------------------------------------ */
/* Minimal LSP response shapes                                        */
/* ------------------------------------------------------------------ */

interface LspPosition {
  line: number
  character: number
}

interface LspRange {
  start: LspPosition
  end: LspPosition
}

interface LspCompletionItem {
  label: string | { label: string; detail?: string }
  kind?: number
  detail?: string
  documentation?: unknown
  sortText?: string
  filterText?: string
  insertText?: string
  insertTextFormat?: number
  textEdit?: { newText: string; range?: LspRange; insert?: LspRange; replace?: LspRange }
  additionalTextEdits?: { range: LspRange; newText: string }[]
  commitCharacters?: string[]
  preselect?: boolean
}

interface LspCompletionList {
  items: LspCompletionItem[]
  isIncomplete?: boolean
}

interface LspLocation {
  uri?: string
  targetUri?: string
  range?: LspRange
  targetRange?: LspRange
  targetSelectionRange?: LspRange
}

/* ------------------------------------------------------------------ */
/* State                                                              */
/* ------------------------------------------------------------------ */

let initialized = false
const enabledLanguages = new Set<string>()
const openedModels = new Set<string>()
const contentSubscriptions = new Map<string, Monaco.IDisposable>()
const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>()
const providerDisposables: Monaco.IDisposable[] = []
const loggedStatus = new Map<string, string>()

/* ------------------------------------------------------------------ */
/* Init                                                               */
/* ------------------------------------------------------------------ */

export function initLspRuntime(): () => void {
  if (initialized) return () => undefined
  initialized = true

  const unsubscribeDiagnostics = window.veylora.lsp.onDiagnostics((event) => applyDiagnostics(event))
  const unsubscribeStatus = window.veylora.lsp.onStatus((servers) => {
    useLspStore.getState().setServers(servers)
    for (const server of servers) {
      const key = `${server.language}:${server.id}`
      const previous = loggedStatus.get(key)
      if (previous === server.state) continue
      loggedStatus.set(key, server.state)
      if (server.state === 'ready') {
        logOutput(`Language server ${server.id} is ready for ${server.language}.`, 'system')
      } else if (server.state === 'error') {
        logOutput(`Language server ${server.id} failed: ${server.message ?? 'unknown error'}`, 'error')
      }
    }
  })

  const modelSubscription = monaco.editor.onDidCreateModel((model) => trackModel(model))
  registerLspCommands()

  void refreshLanguages()

  return () => {
    unsubscribeDiagnostics()
    unsubscribeStatus()
    modelSubscription.dispose()
    for (const disposable of providerDisposables.splice(0)) {
      try {
        disposable.dispose()
      } catch {
        /* ignore */
      }
    }
    for (const timer of debounceTimers.values()) clearTimeout(timer)
    debounceTimers.clear()
    for (const subscription of contentSubscriptions.values()) subscription.dispose()
    contentSubscriptions.clear()
    openedModels.clear()
    enabledLanguages.clear()
    initialized = false
  }
}

async function refreshLanguages(): Promise<void> {
  let languages: string[] = []
  try {
    languages = await window.veylora.lsp.languages()
  } catch {
    return
  }
  for (const language of languages) {
    if (enabledLanguages.has(language)) continue
    enabledLanguages.add(language)
    registerProviders(language)
  }
  for (const { model } of allModels()) trackModel(model)
}

/* ------------------------------------------------------------------ */
/* Document synchronisation                                           */
/* ------------------------------------------------------------------ */

function trackModel(model: Monaco.editor.ITextModel): void {
  const filePath = pathForModel(model) ?? (model.uri.scheme === 'file' ? model.uri.fsPath : null)
  if (!filePath) return
  const language = model.getLanguageId()
  if (!enabledLanguages.has(language)) return
  const uri = model.uri.toString()
  if (openedModels.has(filePath)) return
  openedModels.add(filePath)
  void window.veylora.lsp.notify({
    language,
    method: 'textDocument/didOpen',
    path: filePath,
    params: {
      textDocument: { uri, languageId: language, version: model.getVersionId(), text: model.getValue() },
    },
  })
  const contentSubscription = model.onDidChangeContent(() => {
    const existing = debounceTimers.get(filePath)
    if (existing) clearTimeout(existing)
    debounceTimers.set(
      filePath,
      setTimeout(() => {
        debounceTimers.delete(filePath)
        if (model.isDisposed()) return
        void window.veylora.lsp.notify({
          language,
          method: 'textDocument/didChange',
          path: filePath,
          params: {
            textDocument: { uri, version: model.getVersionId() },
            text: model.getValue(),
          },
        })
      }, 220),
    )
  })
  contentSubscriptions.set(filePath, contentSubscription)
  model.onWillDispose(() => {
    contentSubscription.dispose()
    contentSubscriptions.delete(filePath)
    const timer = debounceTimers.get(filePath)
    if (timer) {
      clearTimeout(timer)
      debounceTimers.delete(filePath)
    }
    openedModels.delete(filePath)
    void window.veylora.lsp.notify({ language, method: 'textDocument/didClose', path: filePath, params: { textDocument: { uri } } })
  })
}

/** Re-opens every tracked document after an SSH connection is restored. */
export function reconnectLspRuntime(): void {
  for (const subscription of contentSubscriptions.values()) subscription.dispose()
  contentSubscriptions.clear()
  for (const timer of debounceTimers.values()) clearTimeout(timer)
  debounceTimers.clear()
  openedModels.clear()
  for (const { model } of allModels()) trackModel(model)
}

/** Called after a document is written to disk so servers can revalidate. */
export function notifyLspSaved(path: string, text: string): void {
  const model = getModel(path)
  if (!model) return
  const language = model.getLanguageId()
  if (!enabledLanguages.has(language)) return
  void window.veylora.lsp.notify({
    language,
    method: 'textDocument/didSave',
    path,
    params: { textDocument: { uri: model.uri.toString() }, text },
  })
}

/* ------------------------------------------------------------------ */
/* Diagnostics                                                        */
/* ------------------------------------------------------------------ */

function applyDiagnostics(event: LspDiagnosticEvent): void {
  const model = getModel(event.path)
  if (!model || model.isDisposed()) return
  const markers: Monaco.editor.IMarkerData[] = event.diagnostics.map((item) => ({
    severity:
      item.severity === 1
        ? monaco.MarkerSeverity.Warning
        : item.severity === 2
          ? monaco.MarkerSeverity.Info
          : item.severity === 3
            ? monaco.MarkerSeverity.Hint
            : monaco.MarkerSeverity.Error,
    message: item.message,
    source: item.source ?? event.serverId,
    code: item.code,
    startLineNumber: item.startLine + 1,
    startColumn: item.startColumn + 1,
    endLineNumber: item.endLine + 1,
    endColumn: item.endColumn + 1,
  }))
  monaco.editor.setModelMarkers(model, 'lsp', markers)
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function toPosition(position: Monaco.Position): LspPosition {
  return { line: position.lineNumber - 1, character: position.column - 1 }
}

function toRange(range: LspSerializedRange): Monaco.Range {
  return new monaco.Range(range.startLine + 1, range.startColumn + 1, range.endLine + 1, range.endColumn + 1)
}

function documentationOf(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const parts = value.map((item) => documentationOf(item)).filter(Boolean)
    return parts.length ? parts.join('\n\n') : undefined
  }
  if (typeof value === 'object') {
    const record = value as { value?: string; language?: string }
    if (typeof record.value === 'string') {
      return record.language ? `\`\`\`${record.language}\n${record.value}\n\`\`\`` : record.value
    }
  }
  return undefined
}

function request(model: Monaco.editor.ITextModel, method: string, params: Record<string, unknown>): Promise<unknown> {
  if (model.getValueLength() > 800_000) return Promise.resolve(null)
  const filePath = pathForModel(model) ?? model.uri.fsPath
  return window.veylora.lsp.request({
    language: model.getLanguageId(),
    method,
    path: filePath,
    params: { textDocument: { uri: model.uri.toString() }, ...params },
  })
}

/* ------------------------------------------------------------------ */
/* Providers                                                          */
/* ------------------------------------------------------------------ */

function registerProviders(language: string): void {
  providerDisposables.push(
    monaco.languages.registerCompletionItemProvider(language, {
      triggerCharacters: ['.', ':', '<', '"', "'", '/', '@', '#', '(', '[', '$'],
      provideCompletionItems: async (model, position, context) => {
        const result = (await request(model, 'textDocument/completion', {
          position: toPosition(position),
          context: {
            triggerKind: (context.triggerKind ?? 0) + 1,
            triggerCharacter: context.triggerCharacter,
          },
        })) as LspCompletionList | LspCompletionItem[] | null
        if (!result) return { suggestions: [] }
        const items = Array.isArray(result) ? result : (result.items ?? [])
        const word = model.getWordUntilPosition(position)
        const fallback = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn)
        return {
          suggestions: items.map((item) => {
            const label = typeof item.label === 'string' ? item.label : item.label.label
            const editRange = item.textEdit?.replace ?? item.textEdit?.range ?? item.textEdit?.insert
            return {
              label: typeof item.label === 'string' ? item.label : { label: item.label.label, detail: item.label.detail },
              kind: mapCompletionKind(typeof item.kind === 'number' ? item.kind - 1 : undefined),
              detail: item.detail,
              documentation: documentationOf(item.documentation)
                ? { value: documentationOf(item.documentation)! }
                : undefined,
              sortText: item.sortText,
              filterText: item.filterText,
              insertText: item.textEdit?.newText ?? item.insertText ?? label,
              insertTextRules:
                item.insertTextFormat === 2
                  ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
                  : undefined,
              range: editRange ? toRange(lspRangeToSerialized(editRange)) : fallback,
              additionalTextEdits: item.additionalTextEdits?.map((edit) => ({
                range: toRange(lspRangeToSerialized(edit.range)),
                text: edit.newText,
              })),
              commitCharacters: item.commitCharacters,
              preselect: item.preselect,
            } satisfies Monaco.languages.CompletionItem
          }),
        }
      },
    }),
  )

  providerDisposables.push(
    monaco.languages.registerHoverProvider(language, {
      provideHover: async (model, position) => {
        const result = (await request(model, 'textDocument/hover', { position: toPosition(position) })) as {
          contents?: unknown
          range?: LspRange
        } | null
        if (!result?.contents) return null
        const contents = Array.isArray(result.contents)
          ? result.contents.map((item) => documentationOf(item)).filter(Boolean)
          : [documentationOf(result.contents)].filter(Boolean)
        if (contents.length === 0) return null
        return {
          contents: (contents as string[]).map((value) => ({ value })),
          range: result.range ? toRange(lspRangeToSerialized(result.range)) : undefined,
        }
      },
    }),
  )

  providerDisposables.push(
    monaco.languages.registerDefinitionProvider(language, {
      provideDefinition: async (model, position) => {
        const result = (await request(model, 'textDocument/definition', { position: toPosition(position) })) as
          | LspLocation
          | LspLocation[]
          | null
        if (!result) return []
        const list = Array.isArray(result) ? result : [result]
        return list
          .map((location) => {
            const target = location.targetUri ?? location.uri
            const range = location.targetSelectionRange ?? location.targetRange ?? location.range
            if (!target || !range) return null
            const mapped = uriToPath(target)
            return { uri: mapped ? monaco.Uri.file(mapped) : monaco.Uri.parse(target), range: toRange(lspRangeToSerialized(range)) }
          })
          .filter(Boolean) as Monaco.languages.Location[]
      },
    }),
  )

  providerDisposables.push(
    monaco.languages.registerReferenceProvider(language, {
      provideReferences: async (model, position) => {
        const result = (await request(model, 'textDocument/references', {
          position: toPosition(position),
          context: { includeDeclaration: true },
        })) as LspLocation[] | null
        if (!Array.isArray(result)) return []
        return result
          .map((location) => {
            const target = location.uri ?? location.targetUri
            const range = location.range ?? location.targetSelectionRange
            if (!target || !range) return null
            const mapped = uriToPath(target)
            return { uri: mapped ? monaco.Uri.file(mapped) : monaco.Uri.parse(target), range: toRange(lspRangeToSerialized(range)) }
          })
          .filter(Boolean) as Monaco.languages.Location[]
      },
    }),
  )

  providerDisposables.push(
    monaco.languages.registerDocumentSymbolProvider(language, {
      provideDocumentSymbols: async (model) => {
        const result = (await request(model, 'textDocument/documentSymbol', {})) as unknown[] | null
        if (!Array.isArray(result)) return []
        const convert = (raw: unknown): Monaco.languages.DocumentSymbol[] => {
          const symbol = raw as {
            name?: string
            detail?: string
            kind?: number
            range?: LspRange
            selectionRange?: LspRange
            location?: { uri?: string; range?: LspRange }
            children?: unknown[]
          }
          if (!symbol.name) return []
          const range = symbol.range ?? symbol.location?.range
          if (!range) return []
          return [
            {
              name: symbol.name,
              detail: symbol.detail ?? '',
              kind: Math.max(0, (symbol.kind ?? 13) - 1) as Monaco.languages.SymbolKind,
              range: toRange(lspRangeToSerialized(range)),
              selectionRange: toRange(lspRangeToSerialized(symbol.selectionRange ?? range)),
              tags: [],
              children: (symbol.children ?? []).flatMap((child) => convert(child)),
            },
          ]
        }
        return result.flatMap((item) => convert(item))
      },
    }),
  )

  providerDisposables.push(
    monaco.languages.registerSignatureHelpProvider(language, {
      signatureHelpTriggerCharacters: ['(', ',', '<'],
      signatureHelpRetriggerCharacters: [','],
      provideSignatureHelp: async (model, position) => {
        const result = (await request(model, 'textDocument/signatureHelp', {
          position: toPosition(position),
          context: { triggerKind: 1, isRetrigger: false },
        })) as {
          signatures?: {
            label?: string
            documentation?: unknown
            parameters?: { label?: string | [number, number]; documentation?: unknown }[]
          }[]
          activeSignature?: number
          activeParameter?: number
        } | null
        if (!result?.signatures || result.signatures.length === 0) return null
        return {
          value: {
            signatures: result.signatures.map((signature) => {
              const label = typeof signature.label === 'string' ? signature.label : ''
              return {
                label,
                documentation: documentationOf(signature.documentation)
                  ? { value: documentationOf(signature.documentation)! }
                  : undefined,
                parameters: (signature.parameters ?? []).map((parameter) => {
                  const parameterLabel = Array.isArray(parameter.label)
                    ? label.slice(parameter.label[0], parameter.label[1])
                    : (parameter.label ?? '')
                  return {
                    label: parameterLabel,
                    documentation: documentationOf(parameter.documentation)
                      ? { value: documentationOf(parameter.documentation)! }
                      : undefined,
                  }
                }),
              }
            }),
            activeSignature: result.activeSignature ?? 0,
            activeParameter: result.activeParameter ?? 0,
          },
          dispose: () => undefined,
        }
      },
    }),
  )

  providerDisposables.push(
    monaco.languages.registerCodeActionProvider(language, {
      provideCodeActions: async (model, range, context) => {
        const result = (await request(model, 'textDocument/codeAction', {
          range: {
            start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
            end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
          },
          context: {
            diagnostics: context.markers.map((marker) => ({
              range: {
                start: { line: marker.startLineNumber - 1, character: marker.startColumn - 1 },
                end: { line: marker.endLineNumber - 1, character: marker.endColumn - 1 },
              },
              message: marker.message,
              severity: markerSeverityToLsp(marker.severity),
              code: marker.code,
              source: marker.source,
            })),
          },
        })) as unknown[] | null
        if (!Array.isArray(result)) return { actions: [], dispose: () => undefined }
        const actions: Monaco.languages.CodeAction[] = []
        for (const raw of result) {
          const item = raw as {
            title?: string
            kind?: string
            edit?: unknown
            diagnostics?: unknown[]
            command?: { title?: string; command?: string; arguments?: unknown[] }
            isPreferred?: boolean
          }
          if (!item.title) continue
          const isLiteral = item.kind !== undefined || item.edit !== undefined || item.diagnostics !== undefined
          if (isLiteral) {
            actions.push({
              title: item.title,
              kind: item.kind,
              isPreferred: item.isPreferred,
              command: {
                id: 'veylora.applyLspCodeAction',
                title: item.title,
                arguments: [
                  {
                    language,
                    edit: entriesFromWorkspaceEdit(item.edit),
                    command: item.command
                      ? {
                          command: item.command.command,
                          arguments: item.command.arguments,
                          title: item.command.title,
                        }
                      : undefined,
                  },
                ],
              },
            })
          } else if (item.command?.command) {
            actions.push({
              title: item.title,
              command: {
                id: 'veylora.runLspCommand',
                title: item.title,
                arguments: [language, item.command.command, item.command.arguments],
              },
            })
          }
        }
        return { actions, dispose: () => undefined }
      },
    }),
  )

  providerDisposables.push(
    monaco.languages.registerDocumentFormattingEditProvider(language, {
      displayName: 'Language server',
      provideDocumentFormattingEdits: async (model) => {
        const result = (await request(model, 'textDocument/formatting', {
          options: { tabSize: model.getOptions().tabSize, insertSpaces: model.getOptions().insertSpaces },
        })) as { range: LspRange; newText: string }[] | null
        return mapTextEdits(result)
      },
    }),
  )

  providerDisposables.push(
    monaco.languages.registerDocumentRangeFormattingEditProvider(language, {
      displayName: 'Language server',
      provideDocumentRangeFormattingEdits: async (model, range) => {
        const result = (await request(model, 'textDocument/rangeFormatting', {
          range: {
            start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
            end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
          },
          options: { tabSize: model.getOptions().tabSize, insertSpaces: model.getOptions().insertSpaces },
        })) as { range: LspRange; newText: string }[] | null
        return mapTextEdits(result)
      },
    }),
  )

  providerDisposables.push(
    monaco.languages.registerFoldingRangeProvider(language, {
      provideFoldingRanges: async (model) => {
        const result = (await request(model, 'textDocument/foldingRange', {})) as
          | { startLine: number; endLine: number; kind?: string }[]
          | null
        if (!Array.isArray(result)) return []
        return result
          .filter((item) => item.endLine > item.startLine)
          .map((item) => ({
            start: item.startLine + 1,
            end: item.endLine + 1,
            kind:
              item.kind === 'comment'
                ? monaco.languages.FoldingRangeKind.Comment
                : item.kind === 'imports'
                  ? monaco.languages.FoldingRangeKind.Imports
                  : item.kind === 'region'
                    ? monaco.languages.FoldingRangeKind.Region
                    : undefined,
          }))
      },
    }),
  )

  providerDisposables.push(
    monaco.languages.registerDocumentHighlightProvider(language, {
      provideDocumentHighlights: async (model, position) => {
        const result = (await request(model, 'textDocument/documentHighlight', {
          position: toPosition(position),
        })) as { range: LspRange; kind?: number }[] | null
        if (!Array.isArray(result)) return []
        return result.map((item) => ({
          range: toRange(lspRangeToSerialized(item.range)),
          kind:
            item.kind === 2
              ? monaco.languages.DocumentHighlightKind.Read
              : item.kind === 3
                ? monaco.languages.DocumentHighlightKind.Write
                : monaco.languages.DocumentHighlightKind.Text,
        }))
      },
    }),
  )

  providerDisposables.push(
    monaco.languages.registerInlayHintsProvider(language, {
      provideInlayHints: async (model, range) => {
        const result = (await request(model, 'textDocument/inlayHint', {
          range: {
            start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
            end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
          },
        })) as
          | {
              position: LspPosition
              label: string | { value?: string }[]
              kind?: number
              tooltip?: unknown
            }[]
          | null
        if (!Array.isArray(result)) return { hints: [], dispose: () => undefined }
        return {
          hints: result.map((item) => ({
            position: { lineNumber: item.position.line + 1, column: item.position.character + 1 },
            label:
              typeof item.label === 'string'
                ? item.label
                : Array.isArray(item.label)
                  ? item.label.map((part) => part.value ?? '').join('')
                  : '',
            kind:
              item.kind === 2 ? monaco.languages.InlayHintKind.Parameter : monaco.languages.InlayHintKind.Type,
            tooltip: typeof item.tooltip === 'string' ? item.tooltip : undefined,
          })),
          dispose: () => undefined,
        }
      },
    }),
  )

  providerDisposables.push(
    monaco.languages.registerLinkProvider(language, {
      provideLinks: async (model) => {
        const result = (await request(model, 'textDocument/documentLink', {})) as
          | { range: LspRange; target?: string; tooltip?: string }[]
          | null
        if (!Array.isArray(result)) return { links: [], dispose: () => undefined }
        return {
          links: result.map((item) => {
            const mapped = item.target ? uriToPath(item.target) : null
            return {
              range: toRange(lspRangeToSerialized(item.range)),
              url: item.target ? (mapped ? monaco.Uri.file(mapped) : monaco.Uri.parse(item.target)) : undefined,
              tooltip: item.tooltip,
            }
          }),
          dispose: () => undefined,
        }
      },
    }),
  )
}

function mapTextEdits(result: { range: LspRange; newText: string }[] | null): Monaco.languages.TextEdit[] {
  if (!Array.isArray(result)) return []
  return result.map((item) => ({
    range: toRange(lspRangeToSerialized(item.range)),
    text: item.newText ?? '',
  }))
}

function markerSeverityToLsp(severity: Monaco.MarkerSeverity): number {
  switch (severity) {
    case monaco.MarkerSeverity.Error:
      return 1
    case monaco.MarkerSeverity.Warning:
      return 2
    case monaco.MarkerSeverity.Info:
      return 3
    default:
      return 4
  }
}

/* ------------------------------------------------------------------ */
/* Global commands                                                    */
/* ------------------------------------------------------------------ */

let commandsRegistered = false

function registerLspCommands(): void {
  if (commandsRegistered) return
  commandsRegistered = true
  monaco.editor.registerCommand(
    'veylora.applyLspCodeAction',
    (
      _accessor,
      payload: {
        language: string
        edit?: { path: string; edits: { range: LspSerializedRange; newText: string }[] }[]
        command?: { command?: string; arguments?: unknown[] }
      },
    ) => {
      void (async () => {
        try {
          if (payload?.edit?.length) await applyWorkspaceEntries(payload.edit)
          if (payload?.command?.command) {
            await window.veylora.lsp.request({
              language: payload.language,
              method: 'workspace/executeCommand',
              params: { command: payload.command.command, arguments: payload.command.arguments ?? [] },
            })
          }
        } catch (error) {
          logOutput(`Code action failed: ${error instanceof Error ? error.message : String(error)}`, 'error')
        }
      })()
    },
  )
  monaco.editor.registerCommand(
    'veylora.runLspCommand',
    (_accessor, language: string, command: string, args?: unknown[]) => {
      void window.veylora.lsp
        .request({
          language,
          method: 'workspace/executeCommand',
          params: { command, arguments: args ?? [] },
        })
        .catch(() => undefined)
    },
  )
}

/** Queries the language server for workspace-wide symbols. */
export async function lspWorkspaceSymbols(language: string, query: string): Promise<
  { name: string; detail?: string; path?: string; range?: LspSerializedRange }[]
> {
  try {
    const result = (await window.veylora.lsp.request({
      language,
      method: 'workspace/symbol',
      params: { query },
    })) as
      | { name?: string; kind?: number; location?: { uri?: string; range?: LspRange }; containerName?: string }[]
      | null
    if (!Array.isArray(result)) return []
    return result
      .map((item) => {
        const target = uriToPath(item.location?.uri)
        if (!item.name || !target || !item.location?.range) return null
        return {
          name: item.name,
          detail: item.containerName,
          path: target,
          range: lspRangeToSerialized(item.location.range),
        }
      })
      .filter(Boolean) as { name: string; detail?: string; path?: string; range?: LspSerializedRange }[]
  } catch {
    return []
  }
}
