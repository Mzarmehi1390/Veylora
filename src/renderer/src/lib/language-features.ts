import type { ExtensionLanguageRequest, LanguageProviderKind } from '@shared/types'
import { getActiveEditor } from '../monaco/editor-ref'
import { getModel, pathForModel } from '../monaco/model-registry'
import { monaco } from '../monaco/runtime'
import type * as Monaco from 'monaco-editor'
import { notify } from '../stores/notifications'
import { promptDialog, useUiStore } from '../stores/ui'
import { useFilesStore } from '../stores/files'
import { useWorkspaceStore } from '../stores/workspace'
import { entriesFromWorkspaceEdit, lspRangeToSerialized, uriToPath } from './lsp-edit'

export interface SerializedRange {
  startLine: number
  startColumn: number
  endLine: number
  endColumn: number
}

export interface OutlineSymbol {
  name: string
  detail?: string
  kind?: number
  range: SerializedRange
  children?: OutlineSymbol[]
}

interface SerializedEdit {
  range: SerializedRange
  newText: string
}

interface WorkspaceEntry {
  path: string
  edits: SerializedEdit[]
}

interface SerializedAction {
  title: string
  kind?: string
  isPreferred?: boolean
  diagnostics?: {
    message: string
    severity?: number
    source?: string
    code?: string
    startLine: number
    startColumn: number
    endLine: number
    endColumn: number
  }[]
  edit?: { entries: WorkspaceEntry[] }
  command?: { command: string; title?: string; arguments?: unknown[] }
}

/* ------------------------------------------------------------------ */
/* Kind mappings                                                       */
/* ------------------------------------------------------------------ */

const COMPLETION_KIND = [
  monaco.languages.CompletionItemKind.Text,
  monaco.languages.CompletionItemKind.Method,
  monaco.languages.CompletionItemKind.Function,
  monaco.languages.CompletionItemKind.Constructor,
  monaco.languages.CompletionItemKind.Field,
  monaco.languages.CompletionItemKind.Variable,
  monaco.languages.CompletionItemKind.Class,
  monaco.languages.CompletionItemKind.Interface,
  monaco.languages.CompletionItemKind.Module,
  monaco.languages.CompletionItemKind.Property,
  monaco.languages.CompletionItemKind.Unit,
  monaco.languages.CompletionItemKind.Value,
  monaco.languages.CompletionItemKind.Enum,
  monaco.languages.CompletionItemKind.Keyword,
  monaco.languages.CompletionItemKind.Snippet,
  monaco.languages.CompletionItemKind.Color,
  monaco.languages.CompletionItemKind.File,
  monaco.languages.CompletionItemKind.Reference,
  monaco.languages.CompletionItemKind.Folder,
  monaco.languages.CompletionItemKind.EnumMember,
  monaco.languages.CompletionItemKind.Constant,
  monaco.languages.CompletionItemKind.Struct,
  monaco.languages.CompletionItemKind.Event,
  monaco.languages.CompletionItemKind.Operator,
  monaco.languages.CompletionItemKind.TypeParameter,
]

export function mapCompletionKind(kind: number | undefined): Monaco.languages.CompletionItemKind {
  if (typeof kind !== 'number') return monaco.languages.CompletionItemKind.Text
  return COMPLETION_KIND[kind] ?? monaco.languages.CompletionItemKind.Text
}

const SEVERITY: Record<number, Monaco.MarkerSeverity> = {
  0: monaco.MarkerSeverity.Error,
  1: monaco.MarkerSeverity.Warning,
  2: monaco.MarkerSeverity.Info,
  3: monaco.MarkerSeverity.Hint,
}

function toRange(range: SerializedRange): Monaco.Range {
  return new monaco.Range(range.startLine + 1, range.startColumn + 1, range.endLine + 1, range.endColumn + 1)
}

/* ------------------------------------------------------------------ */
/* Provider registration                                               */
/* ------------------------------------------------------------------ */

const providerDisposables = new Map<string, Monaco.IDisposable[]>()

function languagesToRegister(languages: string[]): string[] {
  if (languages.includes('*')) return monaco.languages.getLanguages().map((language) => language.id)
  return languages
}

export function registerExtensionLanguageProvider(
  kind: LanguageProviderKind,
  id: string,
  languages: string[],
): void {
  if (providerDisposables.has(id)) return
  const disposables: Monaco.IDisposable[] = []
  for (const language of languagesToRegister(languages)) {
    const registered = registerForLanguage(kind, language)
    if (registered) disposables.push(registered)
  }
  providerDisposables.set(id, disposables)
}

export function disposeAllLanguageProviders(): void {
  for (const disposables of providerDisposables.values()) {
    for (const disposable of disposables) {
      try {
        disposable.dispose()
      } catch {
        /* ignore */
      }
    }
  }
  providerDisposables.clear()
}

function registerForLanguage(kind: LanguageProviderKind, language: string): Monaco.IDisposable | null {
  switch (kind) {
    case 'completion':
      return monaco.languages.registerCompletionItemProvider(language, {
        triggerCharacters: ['.', ':', '<', '"', "'", '/', '@', '#', '(', '['],
        provideCompletionItems: async (model, position, context) => {
          const result = await requestFeature(model, position, 'completion', {
            triggerKind: context.triggerKind,
            triggerCharacter: context.triggerCharacter,
          })
          const list = Array.isArray(result) ? result : []
          const word = model.getWordUntilPosition(position)
          const wordRange = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn)
          const suggestions = list
            .map((item) => completionToMonaco(item, wordRange))
            .filter(Boolean) as Monaco.languages.CompletionItem[]
          return { suggestions }
        },
      })

    case 'hover':
      return monaco.languages.registerHoverProvider(language, {
        provideHover: async (model, position) => {
          const result = (await requestFeature(model, position, 'hover')) as {
            contents?: string[]
            range?: SerializedRange
          } | null
          if (!result || !Array.isArray(result.contents) || result.contents.length === 0) return null
          return {
            contents: result.contents.map((value) => ({ value })),
            range: result.range ? toRange(result.range) : undefined,
          }
        },
      })

    case 'definition':
      return monaco.languages.registerDefinitionProvider(language, {
        provideDefinition: async (model, position) => {
          const result = await requestFeature(model, position, 'definition')
          return locationsFrom(result)
        },
      })

    case 'documentSymbol':
      return monaco.languages.registerDocumentSymbolProvider(language, {
        provideDocumentSymbols: async (model) => {
          const result = await requestFeature(model, model.getPositionAt(0), 'documentSymbol')
          return documentSymbolsFrom(result)
        },
      })

    case 'reference':
      return monaco.languages.registerReferenceProvider(language, {
        provideReferences: async (model, position) => {
          const result = await requestFeature(model, position, 'reference')
          return locationsFrom(result)
        },
      })

    case 'documentHighlight':
      return monaco.languages.registerDocumentHighlightProvider(language, {
        provideDocumentHighlights: async (model, position) => {
          const result = await requestFeature(model, position, 'documentHighlight')
          const list = Array.isArray(result) ? result : []
          return list.map((item) => {
            const value = item as { range: SerializedRange; kind?: number }
            const kind =
              value.kind === 2
                ? monaco.languages.DocumentHighlightKind.Read
                : value.kind === 3
                  ? monaco.languages.DocumentHighlightKind.Write
                  : monaco.languages.DocumentHighlightKind.Text
            return { range: toRange(value.range), kind }
          })
        },
      })

    case 'signatureHelp':
      return monaco.languages.registerSignatureHelpProvider(language, {
        signatureHelpTriggerCharacters: ['(', ',', '<'],
        signatureHelpRetriggerCharacters: [','],
        provideSignatureHelp: async (model, position) => {
          const result = (await requestFeature(model, position, 'signatureHelp')) as SignatureHelpPayload | null
          if (!result || result.signatures.length === 0) return null
          return {
            value: {
              signatures: result.signatures.map((signature) => ({
                label: signature.label,
                documentation: signature.documentation
                  ? { value: signature.documentation }
                  : undefined,
                parameters: signature.parameters.map((parameter) => ({
                  label: parameter.label,
                  documentation: parameter.documentation
                    ? { value: parameter.documentation }
                    : undefined,
                })),
              })),
              activeSignature: result.activeSignature,
              activeParameter: result.activeParameter,
            },
            dispose: () => undefined,
          }
        },
      })

    case 'foldingRange':
      return monaco.languages.registerFoldingRangeProvider(language, {
        provideFoldingRanges: async (model) => {
          const result = await requestFeature(model, model.getPositionAt(0), 'foldingRange')
          const list = Array.isArray(result) ? result : []
          return list
            .map((item) => {
              const value = item as { startLine: number; endLine: number; kind?: string }
              return {
                start: value.startLine + 1,
                end: value.endLine + 1,
                kind:
                  value.kind === 'comment'
                    ? monaco.languages.FoldingRangeKind.Comment
                    : value.kind === 'imports'
                      ? monaco.languages.FoldingRangeKind.Imports
                      : value.kind === 'region'
                        ? monaco.languages.FoldingRangeKind.Region
                        : undefined,
              }
            })
            .filter((range) => range.end > range.start)
        },
      })

    case 'inlayHint':
      return monaco.languages.registerInlayHintsProvider(language, {
        provideInlayHints: async (model, range) => {
          const start = range.getStartPosition()
          const result = await requestFeature(model, start, 'inlayHint', {
            endLine: range.endLineNumber - 1,
            endColumn: range.endColumn - 1,
          })
          const list = Array.isArray(result) ? result : []
          return {
            hints: list.map((item) => {
              const value = item as {
                position: { line: number; character: number }
                label: string
                kind?: number
                tooltip?: string
                paddingLeft?: boolean
                paddingRight?: boolean
              }
              return {
                position: { lineNumber: value.position.line + 1, column: value.position.character + 1 },
                label: value.label,
                kind:
                  value.kind === 2
                    ? monaco.languages.InlayHintKind.Parameter
                    : monaco.languages.InlayHintKind.Type,
                tooltip: value.tooltip,
                paddingLeft: value.paddingLeft,
                paddingRight: value.paddingRight,
              }
            }),
            dispose: () => undefined,
          }
        },
      })

    case 'codeAction':
      return monaco.languages.registerCodeActionProvider(language, {
        provideCodeActions: async (model, range) => {
          const start = range.getStartPosition()
          const result = await requestFeature(model, start, 'codeAction', {
            endLine: range.endLineNumber - 1,
            endColumn: range.endColumn - 1,
          })
          const list = Array.isArray(result) ? result : []
          return {
            actions: list.map((item) => codeActionToMonaco(item as SerializedAction)),
            dispose: () => undefined,
          }
        },
      })

    case 'codeLens':
      return monaco.languages.registerCodeLensProvider(language, {
        provideCodeLenses: async (model) => {
          const result = await requestFeature(model, model.getPositionAt(0), 'codeLens')
          const list = Array.isArray(result) ? result : []
          return {
            lenses: list.map((item) => {
              const value = item as {
                range: SerializedRange
                command: { command: string; title: string; arguments?: unknown[] }
              }
              return {
                range: toRange(value.range),
                command: {
                  id: 'veylora.runExtensionCommand',
                  title: value.command.title,
                  arguments: [value.command.command, value.command.arguments],
                },
              }
            }),
            dispose: () => undefined,
          }
        },
      })

    case 'documentFormatting':
      return monaco.languages.registerDocumentFormattingEditProvider(language, {
        displayName: 'Extension formatter',
        provideDocumentFormattingEdits: async (model) =>
          textEditsFrom(await requestFeature(model, model.getPositionAt(0), 'documentFormatting')),
      })

    case 'documentRangeFormatting':
      return monaco.languages.registerDocumentRangeFormattingEditProvider(language, {
        displayName: 'Extension formatter',
        provideDocumentRangeFormattingEdits: async (model, range) => {
          const start = range.getStartPosition()
          const result = await requestFeature(model, start, 'documentRangeFormatting', {
            endLine: range.endLineNumber - 1,
            endColumn: range.endColumn - 1,
          })
          return textEditsFrom(result)
        },
      })

    case 'documentLink':
      return monaco.languages.registerLinkProvider(language, {
        provideLinks: async (model) => {
          const result = await requestFeature(model, model.getPositionAt(0), 'documentLink')
          const list = Array.isArray(result) ? result : []
          return {
            links: list.map((item) => {
              const value = item as { range: SerializedRange; target?: string; tooltip?: string }
              return {
                range: toRange(value.range),
                url: value.target
                  ? /^[a-z][a-z0-9+.-]*:/i.test(value.target)
                    ? monaco.Uri.parse(value.target)
                    : monaco.Uri.file(value.target)
                  : undefined,
                tooltip: value.tooltip,
              }
            }),
            dispose: () => undefined,
          }
        },
      })

    default:
      return null
  }
}

/* ------------------------------------------------------------------ */
/* Serialized -> Monaco converters                                     */
/* ------------------------------------------------------------------ */

function completionToMonaco(item: unknown, fallbackRange: Monaco.Range): Monaco.languages.CompletionItem | null {
  const value = item as {
    label?: string
    labelDetail?: string
    kind?: number
    detail?: string
    documentation?: string
    sortText?: string
    filterText?: string
    insertText?: string
    isSnippet?: boolean
    range?: SerializedRange
    commitCharacters?: string[]
    preselect?: boolean
  }
  if (!value || typeof value.label !== 'string') return null
  return {
    label: value.labelDetail ? { label: value.label, detail: value.labelDetail } : value.label,
    kind: mapCompletionKind(value.kind),
    detail: value.detail,
    documentation: value.documentation ? { value: value.documentation } : undefined,
    sortText: value.sortText,
    filterText: value.filterText,
    insertText: value.insertText ?? value.label,
    insertTextRules: value.isSnippet ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
    range: value.range ? toRange(value.range) : fallbackRange,
    commitCharacters: value.commitCharacters,
    preselect: value.preselect,
  }
}

function locationsFrom(result: unknown): Monaco.languages.Location[] {
  const list = Array.isArray(result) ? result : []
  return list
    .map((item) => {
      const location = item as { path?: string; range?: SerializedRange }
      if (!location.path || !location.range) return null
      return { uri: monaco.Uri.file(location.path), range: toRange(location.range) }
    })
    .filter(Boolean) as Monaco.languages.Location[]
}

function documentSymbolsFrom(result: unknown): Monaco.languages.DocumentSymbol[] {
  const list = Array.isArray(result) ? result : []
  const convert = (raw: unknown): Monaco.languages.DocumentSymbol[] => {
    const symbol = raw as {
      name?: string
      detail?: string
      kind?: number
      range?: SerializedRange
      selectionRange?: SerializedRange
      children?: unknown[]
    }
    if (!symbol.name || !symbol.range) return []
    const range = toRange(symbol.range)
    const selectionRange = symbol.selectionRange ? toRange(symbol.selectionRange) : range
    return [
      {
        name: symbol.name,
        detail: symbol.detail ?? '',
        kind: (symbol.kind ?? 13) as Monaco.languages.SymbolKind,
        range,
        selectionRange,
        tags: [],
        children: (symbol.children ?? []).flatMap((child) => convert(child)),
      },
    ]
  }
  return list.flatMap((item) => convert(item))
}

interface SignatureHelpPayload {
  signatures: { label: string; documentation?: string; parameters: { label: string; documentation?: string }[] }[]
  activeSignature: number
  activeParameter: number
}

function textEditsFrom(result: unknown): Monaco.languages.TextEdit[] {
  const list = Array.isArray(result) ? result : []
  return list
    .map((item) => {
      const edit = item as SerializedEdit
      if (!edit?.range) return null
      return { range: toRange(edit.range), text: edit.newText ?? '' }
    })
    .filter(Boolean) as Monaco.languages.TextEdit[]
}

function codeActionToMonaco(action: SerializedAction): Monaco.languages.CodeAction {
  return {
    title: action.title,
    kind: action.kind,
    isPreferred: action.isPreferred,
    diagnostics: action.diagnostics?.map((item) => ({
      message: item.message,
      severity: SEVERITY[item.severity ?? 0] ?? monaco.MarkerSeverity.Error,
      source: item.source,
      code: item.code,
      startLineNumber: item.startLine + 1,
      startColumn: item.startColumn + 1,
      endLineNumber: item.endLine + 1,
      endColumn: item.endColumn + 1,
    })),
    command: {
      id: 'veylora.applyCodeAction',
      title: action.title,
      arguments: [action],
    },
  }
}

/* ------------------------------------------------------------------ */
/* Requests                                                            */
/* ------------------------------------------------------------------ */

function requestPayload(
  model: Monaco.editor.ITextModel,
  position: Monaco.Position,
  kind: LanguageProviderKind,
  extra: Partial<ExtensionLanguageRequest> = {},
): ExtensionLanguageRequest {
  const uri = model.uri
  return {
    kind,
    languageId: model.getLanguageId(),
    path: pathForModel(model) ?? (uri.scheme === 'file' ? uri.fsPath : uri.toString()),
    text: model.getValue(),
    line: position.lineNumber - 1,
    column: position.column - 1,
    ...extra,
  }
}

async function requestFeature(
  model: Monaco.editor.ITextModel,
  position: Monaco.Position,
  kind: LanguageProviderKind,
  extra: Partial<ExtensionLanguageRequest> = {},
): Promise<unknown> {
  if (model.getValueLength() > 500_000) return null
  try {
    return await window.veylora.extensions.provideLanguage(requestPayload(model, position, kind, extra))
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ */
/* Workspace edit application                                          */
/* ------------------------------------------------------------------ */

function applyTextEdits(content: string, edits: SerializedEdit[]): string {
  const lineStarts = [0]
  for (let index = 0; index < content.length; index += 1) {
    if (content[index] === '\n') lineStarts.push(index + 1)
  }
  const offsetAt = (line: number, character: number): number => {
    const base = lineStarts[Math.min(line, lineStarts.length - 1)] ?? content.length
    return Math.min(content.length, base + character)
  }
  const sorted = [...edits].sort(
    (a, b) =>
      b.range.startLine - a.range.startLine ||
      b.range.startColumn - a.range.startColumn,
  )
  let result = content
  for (const edit of sorted) {
    const start = offsetAt(edit.range.startLine, edit.range.startColumn)
    const end = offsetAt(edit.range.endLine, edit.range.endColumn)
    result = result.slice(0, start) + edit.newText + result.slice(end)
  }
  return result
}

export async function applyWorkspaceEntries(entries: WorkspaceEntry[]): Promise<boolean> {
  let changed = false
  for (const entry of entries) {
    if (!entry?.path || !Array.isArray(entry.edits)) continue
    const model = getModel(entry.path)
    if (model) {
      const operations = entry.edits
        .map((edit) => ({ range: toRange(edit.range), text: edit.newText, forceMoveMarkers: true }))
        .sort((a, b) => b.range.startLineNumber - a.range.startLineNumber || b.range.startColumn - a.range.startColumn)
      model.pushEditOperations([], operations, () => null)
      changed = true
      continue
    }
    try {
      const file = await window.veylora.fs.readFile(entry.path)
      if (file.binary || file.tooLarge) continue
      const next = applyTextEdits(file.content, entry.edits)
      if (next === file.content) continue
      await window.veylora.fs.writeFile(entry.path, next, { eol: file.eol, bom: file.bom })
      changed = true
    } catch {
      /* Skip unreadable files. */
    }
  }
  if (changed) void useWorkspaceStore.getState().refreshIndex()
  return changed
}

async function applyCodeAction(action: SerializedAction): Promise<void> {
  try {
    if (action.edit?.entries?.length) await applyWorkspaceEntries(action.edit.entries)
    if (action.command?.command) {
      await window.veylora.extensions.executeCommand(action.command.command, action.command.arguments)
    }
  } catch (error) {
    notify.error(error instanceof Error ? error.message : String(error), 'Code Action')
  }
}

/* ------------------------------------------------------------------ */
/* Commands                                                            */
/* ------------------------------------------------------------------ */

export function runEditorAction(action: string): void {
  const editor = getActiveEditor()
  if (!editor) return
  void editor.getAction(action)?.run()
}

export async function renameSymbol(): Promise<void> {
  const editor = getActiveEditor()
  const model = editor?.getModel()
  const position = editor?.getPosition()
  if (!editor || !model || !position) {
    notify.info('Open a file to rename a symbol.', 'Rename')
    return
  }
  let prepared = (await requestFeature(model, position, 'prepareRename')) as
    | { range?: SerializedRange; placeholder?: string }
    | null
  let fromLanguageServer = false
  if (!prepared) {
    const lspPrepared = (await lspRequest(model, 'textDocument/prepareRename', {
      position: { line: position.lineNumber - 1, character: position.column - 1 },
    })) as { range?: { start: { line: number; character: number }; end: { line: number; character: number } }; placeholder?: string } | { start: { line: number; character: number }; end: { line: number; character: number } } | null
    if (lspPrepared) {
      fromLanguageServer = true
      const record = lspPrepared as { range?: unknown; placeholder?: string }
      if (record.range) {
        prepared = { range: lspRangeToSerialized(record.range as never), placeholder: record.placeholder }
      } else {
        prepared = { range: lspRangeToSerialized(lspPrepared as never) }
      }
    }
  }
  if (!prepared) {
    notify.info('No rename support is available for this symbol.', 'Rename')
    return
  }
  const current = prepared.placeholder ?? model.getWordAtPosition(position)?.word ?? ''
  if (!current) return
  const next = await promptDialog({
    title: 'Rename Symbol',
    message: `Rename '${current}' and every reference to it`,
    value: current,
    placeholder: 'New name',
    confirmLabel: 'Rename',
  })
  if (!next || next === current) return
  let entries: WorkspaceEntry[] = []
  if (fromLanguageServer) {
    const result = await lspRequest(model, 'textDocument/rename', {
      position: { line: position.lineNumber - 1, character: position.column - 1 },
      newName: next,
    })
    entries = entriesFromWorkspaceEdit(result)
  } else {
    const result = (await requestFeature(model, position, 'rename', { newName: next })) as
      | { entries?: WorkspaceEntry[] }
      | null
    entries = result?.entries ?? []
  }
  if (entries.length === 0) {
    notify.warning('The language provider did not return any rename edits.', 'Rename')
    return
  }
  await applyWorkspaceEntries(entries)
}

async function lspRequest(
  model: Monaco.editor.ITextModel,
  method: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  try {
    return await window.veylora.lsp.request({
      language: model.getLanguageId(),
      method,
      path: pathForModel(model) ?? model.uri.fsPath,
      params: { textDocument: { uri: model.uri.toString() }, ...params },
    })
  } catch {
    return null
  }
}

/**
 * Returns a flat outline for the active document, preferring extension providers
 * and falling back to the LSP document-symbol request. Used by the `@` quick-open mode.
 */
export async function getOutlineSymbols(model: Monaco.editor.ITextModel): Promise<OutlineSymbol[]> {
  if (model.isDisposed()) return []
  const extensionResult = await requestFeature(model, new monaco.Position(1, 1), 'documentSymbol')
  const fromProviders = serializedOutline(extensionResult)
  if (fromProviders.length > 0) return flattenOutline(fromProviders)
  const lspResult = await lspRequest(model, 'textDocument/documentSymbol', {})
  return flattenOutline(lspOutline(lspResult))
}

function serializedOutline(result: unknown): OutlineSymbol[] {
  const list = Array.isArray(result) ? result : []
  const convert = (raw: unknown): OutlineSymbol | null => {
    const symbol = raw as {
      name?: string
      detail?: string
      kind?: number
      range?: SerializedRange
      selectionRange?: SerializedRange
      children?: unknown[]
      location?: { range?: SerializedRange }
    }
    const range = symbol.range ?? symbol.selectionRange ?? symbol.location?.range
    if (!symbol.name || !range) return null
    return {
      name: symbol.name,
      detail: symbol.detail,
      kind: symbol.kind,
      range,
      children: (symbol.children ?? [])
        .map((child) => convert(child))
        .filter((child): child is OutlineSymbol => Boolean(child)),
    }
  }
  return list.map((item) => convert(item)).filter((item): item is OutlineSymbol => Boolean(item))
}

function lspOutline(result: unknown): OutlineSymbol[] {
  const list = Array.isArray(result) ? result : []
  const convert = (raw: unknown): OutlineSymbol | null => {
    const symbol = raw as {
      name?: string
      detail?: string
      kind?: number
      containerName?: string
      range?: unknown
      location?: { range?: unknown }
      children?: unknown[]
    }
    const range = symbol.range ?? symbol.location?.range
    if (!symbol.name || !range) return null
    return {
      name: symbol.name,
      detail: symbol.detail ?? symbol.containerName,
      kind: symbol.kind,
      range: lspRangeToSerialized(range as never),
      children: (symbol.children ?? [])
        .map((child) => convert(child))
        .filter((child): child is OutlineSymbol => Boolean(child)),
    }
  }
  return list.map((item) => convert(item)).filter((item): item is OutlineSymbol => Boolean(item))
}

function flattenOutline(symbols: OutlineSymbol[], depth = 0): OutlineSymbol[] {
  const result: OutlineSymbol[] = []
  for (const symbol of symbols) {
    result.push({ ...symbol, detail: symbol.detail ?? (depth > 0 ? 'member' : undefined) })
    if (symbol.children?.length) result.push(...flattenOutline(symbol.children, depth + 1))
  }
  return result
}

export async function showWorkspaceSymbols(): Promise<void> {
  const editor = getActiveEditor()
  const model = editor?.getModel()
  if (!model) {
    notify.info('Open a file to search workspace symbols.', 'Go')
    return
  }
  const position = editor?.getPosition() ?? new monaco.Position(1, 1)
  useUiStore.getState().openQuickPick({
    placeholder: 'Search workspace symbols',
    emptyText: 'No symbols matched.',
    footer: 'Enter to navigate · Esc to close',
    getItems: async (query) => {
      const extensionResult = (await requestFeature(model, position, 'workspaceSymbol', { query })) as {
        name?: string
        detail?: string
        path?: string
        range?: SerializedRange
      }[]
      const list = Array.isArray(extensionResult) ? [...extensionResult] : []
      if (query.trim().length > 0) {
        const lspResult = (await lspRequest(model, 'workspace/symbol', { query })) as
          | { name?: string; kind?: number; location?: { uri?: string; range?: unknown }; containerName?: string }[]
          | null
        if (Array.isArray(lspResult)) {
          for (const item of lspResult) {
            const target = uriToPath(item.location?.uri)
            if (!item.name || !target || !item.location?.range) continue
            list.push({
              name: item.name,
              detail: item.containerName,
              path: target,
              range: lspRangeToSerialized(item.location.range as never),
            })
          }
        }
      }
      return list.slice(0, 200).map((symbol) => ({
        id: `${symbol.path}:${symbol.range?.startLine}:${symbol.range?.startColumn}:${symbol.name}`,
        label: symbol.name ?? '',
        description: symbol.path ? symbol.path.split(/[\\/]/).pop() : undefined,
        detail: symbol.detail,
        icon: 'codicon-symbol-method',
        group: symbol.path,
        run: () => {
          if (!symbol.path) return
          void useFilesStore.getState().open(symbol.path, {
            line: (symbol.range?.startLine ?? 0) + 1,
            column: (symbol.range?.startColumn ?? 0) + 1,
          })
        },
      }))
    },
  })
}

/* ------------------------------------------------------------------ */
/* Global Monaco commands                                              */
/* ------------------------------------------------------------------ */

let commandsRegistered = false

export function registerLanguageCommands(): void {
  if (commandsRegistered) return
  commandsRegistered = true
  monaco.editor.registerCommand('veylora.applyCodeAction', (_accessor, action: SerializedAction) => {
    void applyCodeAction(action)
  })
  monaco.editor.registerCommand('veylora.runExtensionCommand', (_accessor, command: string, args?: unknown[]) => {
    void window.veylora.extensions.executeCommand(command, args).catch(() => undefined)
  })
}
