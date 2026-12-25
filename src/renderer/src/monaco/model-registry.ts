import type * as monaco from 'monaco-editor'
import { monaco as monacoApi } from './runtime'

interface ModelEntry {
  model: monaco.editor.ITextModel
  savedText: string
  viewState: monaco.editor.ICodeEditorViewState | null
}

const registry = new Map<string, ModelEntry>()

export function openModel(path: string, content: string, language: string): monaco.editor.ITextModel {
  const existing = registry.get(path)
  if (existing) {
    if (existing.model.isDisposed()) {
      registry.delete(path)
    } else {
      return existing.model
    }
  }
  const uri = isUntitled(path) ? monacoApi.Uri.parse(path) : monacoApi.Uri.file(path)
  const model = monacoApi.editor.createModel(content, language || 'plaintext', uri)
  registry.set(path, { model, savedText: content, viewState: null })
  return model
}

export function getEntry(path: string): ModelEntry | undefined {
  const entry = registry.get(path)
  if (entry?.model.isDisposed()) {
    registry.delete(path)
    return undefined
  }
  return entry
}

export function getModel(path: string): monaco.editor.ITextModel | undefined {
  return getEntry(path)?.model
}

export function isDirty(path: string): boolean {
  const entry = getEntry(path)
  if (!entry) return false
  return entry.model.getValue() !== entry.savedText
}

export function markSaved(path: string): void {
  const entry = getEntry(path)
  if (!entry) return
  entry.savedText = entry.model.getValue()
}

export function setModelContent(path: string, content: string, markAsSaved = false): void {
  const entry = getEntry(path)
  if (!entry) return
  const model = entry.model
  if (markAsSaved) entry.savedText = content
  if (model.getValue() === content) return
  model.pushEditOperations([], [{ range: model.getFullModelRange(), text: content }], () => null)
}

export function saveViewState(path: string, viewState: monaco.editor.ICodeEditorViewState | null): void {
  const entry = getEntry(path)
  if (entry) entry.viewState = viewState
}

export function getViewState(path: string): monaco.editor.ICodeEditorViewState | null {
  return getEntry(path)?.viewState ?? null
}

export function disposeModel(path: string): void {
  const entry = registry.get(path)
  if (!entry) return
  registry.delete(path)
  if (!entry.model.isDisposed()) entry.model.dispose()
}

export function disposeAll(): void {
  for (const path of [...registry.keys()]) disposeModel(path)
}

export function allModels(): { path: string; model: monaco.editor.ITextModel }[] {
  return [...registry.entries()]
    .filter(([, entry]) => !entry.model.isDisposed())
    .map(([path, entry]) => ({ path, model: entry.model }))
}

export function pathForModel(model: monaco.editor.ITextModel | null | undefined): string | null {
  if (!model) return null
  for (const [path, entry] of registry) {
    if (entry.model === model) return path
  }
  return null
}

export function isUntitled(path: string): boolean {
  return path.startsWith('untitled:')
}

export function rekeyModel(oldPath: string, newPath: string, language: string): void {
  const entry = getEntry(oldPath)
  if (!entry) return
  const content = entry.model.getValue()
  const savedText = entry.savedText
  const viewState = entry.viewState
  registry.delete(oldPath)
  entry.model.dispose()
  const uri = isUntitled(newPath) ? monacoApi.Uri.parse(newPath) : monacoApi.Uri.file(newPath)
  const model = monacoApi.editor.createModel(content, language || 'plaintext', uri)
  registry.set(newPath, { model, savedText, viewState })
}
