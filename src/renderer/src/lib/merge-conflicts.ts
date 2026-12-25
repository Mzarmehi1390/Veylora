import { getActiveEditor } from '../monaco/editor-ref'
import { monaco } from '../monaco/runtime'
import type * as Monaco from 'monaco-editor'
import { notify } from '../stores/notifications'
import {
  conflictAtLine,
  findMergeConflicts,
  resolvedConflictLines,
  type MergeConflictBlock,
} from './merge-conflict-parser'

export type MergeChoice = 'current' | 'incoming' | 'both'

const MERGE_COMMAND = 'veylora.merge.acceptConflict'
let registered = false

/** Eliminates one conflict block using the selected side. */
export function applyMergeChoice(
  model: Monaco.editor.ITextModel,
  conflict: MergeConflictBlock,
  choice: MergeChoice,
): void {
  const lines = model.getLinesContent()
  const replacement = resolvedConflictLines(lines, conflict, choice)

  const eol = model.getEOL()
  const lastLine = model.getLineCount()
  const endsDocument = conflict.endLine >= lastLine
  const range = endsDocument
    ? new monaco.Range(conflict.startLine, 1, conflict.endLine, model.getLineMaxColumn(conflict.endLine))
    : new monaco.Range(conflict.startLine, 1, conflict.endLine + 1, 1)
  const text = replacement.join(eol) + (endsDocument ? '' : eol)
  model.pushEditOperations([], [{ range, text }], () => null)
  model.pushStackElement()
}

/** Applies a choice to the conflict block containing the cursor. */
export function applyConflictAtCursor(choice: MergeChoice): void {
  const editor = getActiveEditor()
  const model = editor?.getModel()
  const line = editor?.getPosition()?.lineNumber
  if (!model || !line) {
    notify.info('Open a file with merge conflicts first.', 'Merge Conflicts')
    return
  }
  const conflict = conflictAtLine(findMergeConflicts(model.getLinesContent()), line)
  if (!conflict) {
    notify.info('The cursor is not inside a merge conflict.', 'Merge Conflicts')
    return
  }
  applyMergeChoice(model, conflict, choice)
}

/** Moves to the next or previous conflict, wrapping around the document. */
export function goToAdjacentConflict(direction: 1 | -1): void {
  const editor = getActiveEditor()
  const model = editor?.getModel()
  if (!editor || !model) {
    notify.info('Open a file with merge conflicts first.', 'Merge Conflicts')
    return
  }
  const conflicts = findMergeConflicts(model.getLinesContent())
  if (conflicts.length === 0) {
    notify.info('No merge conflicts were found in this file.', 'Merge Conflicts')
    return
  }
  const line = editor.getPosition()?.lineNumber ?? 1
  const target =
    direction > 0
      ? conflicts.find((conflict) => conflict.startLine > line) ?? conflicts[0]
      : [...conflicts].reverse().find((conflict) => conflict.endLine < line) ??
        conflicts[conflicts.length - 1]
  editor.setPosition({ lineNumber: target.startLine, column: 1 })
  editor.revealLineInCenterIfOutsideViewport(target.startLine, monaco.editor.ScrollType.Smooth)
  editor.focus()
}

/** Line decorations that tint current and incoming conflict sections. */
export function mergeConflictDecorations(
  model: Monaco.editor.ITextModel,
): Monaco.editor.IModelDeltaDecoration[] {
  const conflicts = findMergeConflicts(model.getLinesContent())
  const decorations: Monaco.editor.IModelDeltaDecoration[] = []
  for (const conflict of conflicts) {
    decorations.push(
      {
        range: new monaco.Range(conflict.startLine, 1, conflict.startLine, 1),
        options: { isWholeLine: true, className: 'merge-conflict-marker' },
      },
      {
        range: new monaco.Range(conflict.separatorLine, 1, conflict.separatorLine, 1),
        options: { isWholeLine: true, className: 'merge-conflict-marker' },
      },
      {
        range: new monaco.Range(conflict.endLine, 1, conflict.endLine, 1),
        options: { isWholeLine: true, className: 'merge-conflict-marker' },
      },
    )
    const currentEnd = conflict.baseLine ?? conflict.separatorLine
    if (currentEnd > conflict.startLine + 1) {
      decorations.push({
        range: new monaco.Range(conflict.startLine + 1, 1, currentEnd, 1),
        options: { isWholeLine: true, className: 'merge-conflict-current' },
      })
    }
    if (conflict.baseLine !== undefined && conflict.separatorLine > conflict.baseLine + 1) {
      decorations.push({
        range: new monaco.Range(conflict.baseLine + 1, 1, conflict.separatorLine, 1),
        options: { isWholeLine: true, className: 'merge-conflict-base' },
      })
    }
    if (conflict.endLine > conflict.separatorLine + 1) {
      decorations.push({
        range: new monaco.Range(conflict.separatorLine + 1, 1, conflict.endLine, 1),
        options: { isWholeLine: true, className: 'merge-conflict-incoming' },
      })
    }
  }
  return decorations
}

/**
 * Registers the merge-conflict code lenses and their Monaco commands. Called
 * once during renderer start-up.
 */
export function registerMergeConflictSupport(): void {
  if (registered) return
  registered = true

  monaco.editor.registerCommand(
    MERGE_COMMAND,
    (_accessor: unknown, uri: string, line: number, choice: MergeChoice) => {
      const model = monaco.editor.getModel(monaco.Uri.parse(uri))
      if (!model || model.isDisposed()) return
      const conflict = findMergeConflicts(model.getLinesContent()).find(
        (candidate) => candidate.startLine === line,
      )
      if (!conflict) return
      applyMergeChoice(model, conflict, choice)
    },
  )

  monaco.languages.registerCodeLensProvider('*', {
    provideCodeLenses(model) {
      const conflicts = findMergeConflicts(model.getLinesContent())
      if (conflicts.length === 0) return { lenses: [] }
      const lenses: Monaco.languages.CodeLens[] = []
      for (const conflict of conflicts) {
        const range = new monaco.Range(conflict.startLine, 1, conflict.startLine, 1)
        const uri = model.uri.toString()
        const current = conflict.currentLabel
          ? `Accept Current Change (${conflict.currentLabel})`
          : 'Accept Current Change'
        const incoming = conflict.incomingLabel
          ? `Accept Incoming Change (${conflict.incomingLabel})`
          : 'Accept Incoming Change'
        lenses.push(
          {
            range,
            command: {
              id: MERGE_COMMAND,
              title: current,
              arguments: [uri, conflict.startLine, 'current'],
            },
          },
          {
            range,
            command: {
              id: MERGE_COMMAND,
              title: incoming,
              arguments: [uri, conflict.startLine, 'incoming'],
            },
          },
          {
            range,
            command: {
              id: MERGE_COMMAND,
              title: 'Accept Both Changes',
              arguments: [uri, conflict.startLine, 'both'],
            },
          },
        )
      }
      return { lenses }
    },
  })
}
