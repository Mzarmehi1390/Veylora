import type * as monaco from 'monaco-editor'
import { useWorkspaceStore } from '../stores/workspace'

/** Expands VS Code snippet variables such as TM_FILENAME in a snippet body. */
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
  return body.replace(
    /\$\{?(TM_FILENAME_BASE|TM_FILENAME|TM_DIRECTORY|TM_FILEPATH|TM_LINE_INDEX|TM_LINE_NUMBER|CURRENT_YEAR|CURRENT_MONTH|CURRENT_DATE|WORKSPACE_NAME)\}?/g,
    (match, name: string) => values[name] ?? match,
  )
}
