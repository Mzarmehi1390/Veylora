import type * as monaco from 'monaco-editor'

let activeEditor: monaco.editor.IStandaloneCodeEditor | null = null

export function setActiveEditor(editor: monaco.editor.IStandaloneCodeEditor | null): void {
  activeEditor = editor
}

export function getActiveEditor(): monaco.editor.IStandaloneCodeEditor | null {
  return activeEditor
}

export function getSelectedText(): string {
  const editor = activeEditor
  if (!editor) return ''
  const selection = editor.getSelection()
  if (!selection) return ''
  const model = editor.getModel()
  if (!model || selection.isEmpty()) return ''
  return model.getValueInRange(selection)
}

export function replaceSelection(text: string): void {
  const editor = activeEditor
  if (!editor) return
  const selection = editor.getSelection()
  if (!selection) return
  editor.executeEdits('veylora-ai', [{ range: selection, text, forceMoveMarkers: true }])
  editor.pushUndoStop()
  editor.focus()
}

export function revealLine(line: number, column = 1): void {
  const editor = activeEditor
  if (!editor) return
  const model = editor.getModel()
  const targetLine = Math.min(Math.max(1, line), model?.getLineCount() ?? line)
  editor.revealLineInCenter(targetLine)
  editor.setPosition({ lineNumber: targetLine, column: Math.max(1, column) })
  editor.focus()
}
