import { useEffect, useRef } from 'react'
import { basename } from '../lib/path'
import { monaco } from '../monaco/runtime'
import type * as Monaco from 'monaco-editor'
import { useFilesStore } from '../stores/files'
import { useSettingsStore } from '../stores/settings'
import { Icon } from './Icon'

let diffCounter = 0

export function DiffView() {
  const diff = useFilesStore((state) => state.diff)
  const closeDiff = useFilesStore((state) => state.closeDiff)
  const settings = useSettingsStore((state) => state.settings)
  const hostRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<Monaco.editor.IStandaloneDiffEditor | null>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host || !diff) return
    const token = ++diffCounter
    const original = monaco.editor.createModel(
      diff.original,
      diff.language,
      monaco.Uri.parse(`veylora-diff://original/${token}/${encodeURIComponent(diff.path)}`),
    )
    const modified = monaco.editor.createModel(
      diff.modified,
      diff.language,
      monaco.Uri.parse(`veylora-diff://modified/${token}/${encodeURIComponent(diff.path)}`),
    )
    const editor = monaco.editor.createDiffEditor(host, {
      theme: useSettingsStore.getState().settings.theme,
      automaticLayout: true,
      readOnly: true,
      originalEditable: false,
      renderSideBySide: true,
      renderOverviewRuler: false,
      scrollBeyondLastLine: false,
      enableSplitViewResizing: true,
      fontSize: useSettingsStore.getState().settings.fontSize,
      fontFamily: useSettingsStore.getState().settings.fontFamily,
      lineHeight: Math.round(
        useSettingsStore.getState().settings.fontSize * useSettingsStore.getState().settings.lineHeight,
      ),
    })
    editor.setModel({ original, modified })
    editorRef.current = editor

    return () => {
      editor.dispose()
      original.dispose()
      modified.dispose()
      editorRef.current = null
    }
  }, [diff])

  useEffect(() => {
    editorRef.current?.updateOptions({
      fontSize: settings.fontSize,
      fontFamily: settings.fontFamily,
      lineHeight: Math.round(settings.fontSize * settings.lineHeight),
    })
  }, [settings.fontSize, settings.fontFamily, settings.lineHeight])

  if (!diff) return null

  return (
    <div className="diff-view">
      <div className="diff-header">
        <Icon name="codicon-diff" />
        <span className="file">{basename(diff.path)}</span>
        <span className="badge">{diff.label ?? (diff.staged ? 'Staged' : 'Working Tree')}</span>
        <span className="grow" />
        <button
          className="icon-btn"
          title="Open File"
          onClick={() => void useFilesStore.getState().open(diff.path)}
        >
          <Icon name="codicon-go-to-file" />
        </button>
        <button className="icon-btn" title="Close Diff" onClick={closeDiff}>
          <Icon name="codicon-close" />
        </button>
      </div>
      <div className="diff-host" ref={hostRef} />
    </div>
  )
}
