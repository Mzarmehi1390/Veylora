import { useEffect, useRef } from 'react'
import { LANGUAGE_NAMES } from '@shared/language'
import { savePath } from '../lib/actions'
import { notifyDocument } from '../lib/extension-notify'
import { getActiveEditor, setActiveEditor, revealLine } from '../monaco/editor-ref'
import { getModel, getViewState, isDirty, pathForModel, saveViewState } from '../monaco/model-registry'
import { monaco } from '../monaco/runtime'
import type * as Monaco from 'monaco-editor'
import { useDebugStore } from '../stores/debug'
import { useEditorStatusStore } from '../stores/editor-status'
import { useFilesStore } from '../stores/files'
import { useSettingsStore } from '../stores/settings'
import { samePath } from '../lib/path'
import { openBreakpointMenu } from '../lib/breakpoint-menu'
import { mergeConflictDecorations } from '../lib/merge-conflicts'

function pathOfModel(model: Monaco.editor.ITextModel | null): string | null {
  if (!model) return null
  const registered = pathForModel(model)
  if (registered) return registered
  const uri = model.uri
  return uri.scheme === 'file' ? uri.fsPath : uri.toString()
}

function refreshMergeDecorations(
  editor: Monaco.editor.IStandaloneCodeEditor,
  collection: Monaco.editor.IEditorDecorationsCollection | null,
): void {
  if (!collection) return
  const model = editor.getModel()
  collection.set(model && !model.isDisposed() ? mergeConflictDecorations(model) : [])
}

export function MonacoEditor({ path, pane = 'main' }: { path: string | null; pane?: 'main' | 'side' }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null)
  const autosaveRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const breakpointDecorations = useRef<Monaco.editor.IEditorDecorationsCollection | null>(null)
  const executionDecorations = useRef<Monaco.editor.IEditorDecorationsCollection | null>(null)
  const mergeDecorations = useRef<Monaco.editor.IEditorDecorationsCollection | null>(null)

  const tabs = useFilesStore((state) => state.tabs)
  const reveal = useFilesStore((state) => state.reveal)
  const settings = useSettingsStore((state) => state.settings)
  const debugBreakpoints = useDebugStore((state) => (path ? state.breakpoints[path] : undefined))
  const debugStatus = useDebugStore((state) => state.status)
  const debugFrame = useDebugStore((state) => state.frames[0])

  const activeTab = path ? tabs.find((tab) => tab.path === path) : undefined

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const editor = monaco.editor.create(host, {
      ...editorOptions(useSettingsStore.getState().settings),
      model: null,
      automaticLayout: true,
      theme: useSettingsStore.getState().settings.theme,
    })
    editorRef.current = editor
    breakpointDecorations.current = editor.createDecorationsCollection()
    executionDecorations.current = editor.createDecorationsCollection()
    mergeDecorations.current = editor.createDecorationsCollection()
    if (useFilesStore.getState().active === path) setActiveEditor(editor)

    const updateCursor = (): void => {
      const model = editor.getModel()
      const documentPath = pathOfModel(model)
      if (!documentPath || useFilesStore.getState().active !== documentPath) return
      const position = editor.getPosition()
      const selection = editor.getSelection()
      const selected = model && selection && !selection.isEmpty() ? model.getValueInRange(selection).length : 0
      useEditorStatusStore
        .getState()
        .setCursor(position?.lineNumber ?? 1, position?.column ?? 1, selected)
    }

    const syncStatus = (): void => {
      const documentPath = pathOfModel(editor.getModel())
      const state = useFilesStore.getState()
      if (!documentPath || state.active !== documentPath) return
      updateDocumentStatus(state.tabs.find((tab) => tab.path === documentPath))
    }

    const contentSub = editor.onDidChangeModelContent(() => {
      const documentPath = pathOfModel(editor.getModel())
      if (!documentPath) return
      useFilesStore.getState().markDirty(documentPath, isDirty(documentPath))
      scheduleAutosave(documentPath)
      const model = editor.getModel()
      if (model) notifyDocument('change', documentPath, model.getLanguageId(), model.getValue())
      refreshMergeDecorations(editor, mergeDecorations.current)
    })
    const cursorSub = editor.onDidChangeCursorSelection(() => updateCursor())
    const focusSub = editor.onDidFocusEditorText(() => {
      setActiveEditor(editor)
      useFilesStore.getState().setFocusedPane(pane)
      updateCursor()
      syncStatus()
      editor.layout()
    })
    const blurSub = editor.onDidBlurEditorText(() => {
      const documentPath = pathOfModel(editor.getModel())
      if (!documentPath) return
      if (useSettingsStore.getState().settings.autoSave !== 'onFocusChange') return
      const tab = useFilesStore.getState().tabs.find((item) => item.path === documentPath)
      if (tab?.dirty) void savePath(documentPath)
    })
    const glyphSub = editor.onMouseDown((event) => {
      if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return
      const line = event.target.position?.lineNumber
      const documentPath = pathOfModel(editor.getModel())
      if (!line || !documentPath) return
      event.event.preventDefault()
      useDebugStore.getState().toggleBreakpoint(documentPath, line)
    })
    const contextSub = editor.onContextMenu((event) => {
      const line = event.target.position?.lineNumber
      const documentPath = pathOfModel(editor.getModel())
      if (!line || !documentPath) return
      const type = event.target.type
      const inGutter =
        type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN ||
        type === monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS
      if (!inGutter) return
      event.event.preventDefault()
      openBreakpointMenu(documentPath, line, event.event.posx, event.event.posy)
    })

    return () => {
      if (autosaveRef.current) clearTimeout(autosaveRef.current)
      contentSub.dispose()
      cursorSub.dispose()
      focusSub.dispose()
      blurSub.dispose()
      glyphSub.dispose()
      contextSub.dispose()
      breakpointDecorations.current?.clear()
      breakpointDecorations.current = null
      executionDecorations.current?.clear()
      executionDecorations.current = null
      mergeDecorations.current?.clear()
      mergeDecorations.current = null
      const documentPath = pathOfModel(editor.getModel())
      if (documentPath) saveViewState(documentPath, editor.saveViewState())
      if (getActiveEditor() === editor) setActiveEditor(null)
      editor.dispose()
      editorRef.current = null
    }
    // The editor is created exactly once. Options and models are synced by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Swap the model while remembering scroll position per file.
  useEffect(() => {
    const editor = editorRef.current
    if (!editor) return
    const tab = path ? tabs.find((item) => item.path === path) : undefined
    const model = tab && tab.kind === 'text' ? getModel(tab.path) ?? null : null
    if (editor.getModel() === model) return

    const previousPath = pathOfModel(editor.getModel())
    if (previousPath) saveViewState(previousPath, editor.saveViewState())

    editor.setModel(model)
    refreshMergeDecorations(editor, mergeDecorations.current)
    if (model && tab) {
      const state = getViewState(tab.path)
      if (state) editor.restoreViewState(state)
      else editor.setPosition({ lineNumber: 1, column: 1 })
      const focused = useFilesStore.getState().active === tab.path
      if (focused) {
        notifyDocument('active', tab.path, tab.language, model.getValue())
        updateDocumentStatus(tab)
      }
      void window.veylora.extensions.activateForLanguage(tab.language)
      void window.veylora.lsp.ensure(tab.language, tab.path).catch(() => undefined)
      requestAnimationFrame(() => {
        if (useFilesStore.getState().active === tab.path) editor.focus()
        editor.layout()
      })
    } else if (useFilesStore.getState().active === path) {
      notifyDocument('active', null)
    }
    if (useFilesStore.getState().active === path) updateDocumentStatus(tab)
  }, [path, tabs])

  // Keep status bar metadata in sync when language, EOL or indentation changes.
  useEffect(() => {
    if (useFilesStore.getState().active === path) updateDocumentStatus(activeTab)
  }, [path, activeTab?.language, activeTab?.eol, settings.tabSize, settings.insertSpaces])

  // Reveal requests coming from search, problems and shortcut actions.
  useEffect(() => {
    if (!reveal) return
    if (reveal.path !== path) return
    if (useFilesStore.getState().active !== path) return
    const id = requestAnimationFrame(() => {
      revealLine(reveal.line, reveal.column)
      useFilesStore.getState().setReveal(null)
    })
    return () => cancelAnimationFrame(id)
  }, [reveal, path])

  // Apply editor configuration changes live.
  useEffect(() => {
    editorRef.current?.updateOptions(editorOptions(settings))
  }, [settings])

  // Render line breakpoints in the glyph margin.
  useEffect(() => {
    const editor = editorRef.current
    const collection = breakpointDecorations.current
    if (!editor || !collection) return
    const decorations = (debugBreakpoints ?? []).map((breakpoint) => {
      const kind = breakpoint.logMessage
        ? 'logpoint'
        : breakpoint.condition || breakpoint.hitCondition
          ? 'conditional'
          : ''
      const disabled = breakpoint.enabled === false
      const glyphMarginClassName = ['debug-breakpoint-glyph', kind, disabled ? 'disabled' : '']
        .filter(Boolean)
        .join(' ')
      const details = [`Breakpoint, line ${breakpoint.line}`]
      if (disabled) details.push('Disabled')
      if (breakpoint.condition) details.push(`Condition: ${breakpoint.condition}`)
      if (breakpoint.hitCondition) details.push(`Hit count: ${breakpoint.hitCondition}`)
      if (breakpoint.logMessage) details.push(`Log: ${breakpoint.logMessage}`)
      return {
        range: new monaco.Range(breakpoint.line, 1, breakpoint.line, 1),
        options: {
          isWholeLine: false,
          glyphMarginClassName,
          glyphMarginHoverMessage: {
            value: `${details.join(' • ')}. Right-click for options.`,
          },
          stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        },
      }
    })
    collection.set(decorations)
  }, [debugBreakpoints, path])

  // Highlight the paused execution line in the active editor.
  useEffect(() => {
    const editor = editorRef.current
    const collection = executionDecorations.current
    if (!editor || !collection) return
    const documentPath = pathOfModel(editor.getModel())
    if (debugStatus !== 'paused' || !debugFrame?.path || !documentPath || !samePath(debugFrame.path, documentPath)) {
      collection.set([])
      return
    }
    collection.set([
      {
        range: new monaco.Range(debugFrame.line, 1, debugFrame.line, 1),
        options: {
          isWholeLine: true,
          className: 'debug-execution-line',
          linesDecorationsClassName: 'debug-execution-line-number',
          glyphMarginClassName: 'debug-execution-arrow',
          overviewRuler: {
            color: '#ffcc00',
            position: monaco.editor.OverviewRulerLane.Left,
          },
        },
      },
    ])
  }, [debugStatus, debugFrame, path])

  function scheduleAutosave(path: string): void {
    if (autosaveRef.current) clearTimeout(autosaveRef.current)
    const current = useSettingsStore.getState().settings
    if (current.autoSave !== 'afterDelay') return
    autosaveRef.current = setTimeout(() => {
      const tab = useFilesStore.getState().tabs.find((item) => item.path === path)
      if (tab?.dirty) void savePath(path)
    }, Math.max(300, current.autoSaveDelay))
  }

  return <div className="editor-host" ref={hostRef} />
}

function updateDocumentStatus(tab: { language: string; eol: 'LF' | 'CRLF' } | undefined): void {
  const settings = useSettingsStore.getState().settings
  useEditorStatusStore.getState().setDocument(
    tab ? LANGUAGE_NAMES[tab.language] ?? tab.language : 'Plain Text',
    tab?.eol ?? 'LF',
    settings.insertSpaces ? `Spaces: ${settings.tabSize}` : 'Tabs',
  )
}

function editorOptions(settings: ReturnType<typeof useSettingsStore.getState>['settings']) {
  return {
    fontSize: settings.fontSize,
    fontFamily: settings.fontFamily,
    fontLigatures: settings.fontLigatures,
    lineHeight: Math.round(settings.fontSize * settings.lineHeight),
    tabSize: settings.tabSize,
    insertSpaces: settings.insertSpaces,
    wordWrap: settings.wordWrap ? ('on' as const) : ('off' as const),
    minimap: { enabled: settings.minimap, renderCharacters: false, maxColumn: 100 },
    glyphMargin: true,
    smoothScrolling: settings.smoothScrolling,
    cursorBlinking: settings.cursorBlinking,
    cursorSmoothCaretAnimation: 'on' as const,
    bracketPairColorization: { enabled: settings.bracketPairColorization },
    renderWhitespace: settings.renderWhitespace,
    wordBasedSuggestions: settings.wordBasedSuggestions ? ('currentDocument' as const) : ('off' as const),
    stickyScroll: { enabled: settings.stickyScroll },
    scrollBeyondLastLine: false,
    renderLineHighlight: 'all' as const,
    padding: { top: 10, bottom: 12 },
    fixedOverflowWidgets: true,
    suggestOnTriggerCharacters: true,
    quickSuggestions: { other: true, comments: false, strings: false },
    formatOnPaste: true,
    formatOnType: true,
    multiCursorModifier: 'alt' as const,
    linkedEditing: true,
    guides: { bracketPairs: true, indentation: true, highlightActiveIndentation: true },
    mouseWheelZoom: true,
  }
}
