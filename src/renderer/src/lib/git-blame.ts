import { monaco } from '../monaco/runtime'
import type * as Monaco from 'monaco-editor'
import { getActiveEditor } from '../monaco/editor-ref'
import { pathForModel } from '../monaco/model-registry'
import { notify } from '../stores/notifications'

let active = false
let decorationIds: string[] = []
let styled = false

function ensureStyles(): void {
  if (styled) return
  styled = true
  const style = document.createElement('style')
  style.textContent = `
.git-blame-inline { color: var(--text-faint); font-style: italic; opacity: 0.6; margin-left: 1.5em; }
.git-blame-glyph { background: var(--accent-soft); border-radius: 2px; }
`
  document.head.appendChild(style)
}

export async function toggleBlame(): Promise<void> {
  const editor = getActiveEditor()
  const model = editor?.getModel()
  if (!editor || !model || model.uri.scheme !== 'file') {
    notify.info('Open a file in a Git repository to show blame.', 'Source Control')
    return
  }

  if (active) {
    editor.deltaDecorations(decorationIds, [])
    decorationIds = []
    active = false
    return
  }

  const entries = await window.veylora.git
    .blame(pathForModel(model) ?? model.uri.fsPath)
    .catch(() => [])
  if (entries.length === 0) {
    notify.info('No blame information available for this file.', 'Source Control')
    return
  }

  ensureStyles()
  const decorations: Monaco.editor.IModelDeltaDecoration[] = entries.map((entry) => ({
    range: new monaco.Range(entry.line, 1, entry.line, 1),
    options: {
      isWholeLine: true,
      hoverMessage: { value: `**${entry.shortHash}** ${entry.summary}\n\n${entry.author} · ${entry.date}` },
      glyphMarginClassName: 'git-blame-glyph',
      after: {
        content: `  ${entry.author}, ${entry.date}`,
        inlineClassName: 'git-blame-inline',
      },
    },
  }))

  decorationIds = editor.deltaDecorations([], decorations)
  active = true
}