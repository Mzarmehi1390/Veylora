import { useEffect, useRef, useState } from 'react'
import { samePath } from './lib/path'
import { openFolder } from './lib/actions'
import { installKeybindings } from './lib/keybindings'
import { initExtensionRuntime } from './lib/extension-runtime'
import { initLspRuntime } from './lib/lsp-runtime'
import { initDebugRuntime } from './lib/debug-runtime'
import { initUserSnippets } from './lib/user-snippets'
import { registerAiInlineCompletions } from './lib/ai-inline-completions'
import './lib/extra-commands'
import { initTestsRuntime } from './stores/tests'
import { initWebviewRuntime } from './lib/webview-runtime'
import { registerMergeConflictSupport } from './lib/merge-conflicts'
import { markSaved, setModelContent } from './monaco/model-registry'
import { AboutDialog, ShortcutsOverlay } from './components/Overlays'
import { ActivityBar } from './components/ActivityBar'
import { ContextMenu } from './components/ContextMenu'
import { EditorArea } from './components/EditorArea'
import { Modal } from './components/Modal'
import { Panel } from './components/Panel'
import { QuickPick } from './components/QuickPick'
import { SettingsView } from './components/SettingsView'
import { SideBar } from './components/SideBar'
import { StatusBar } from './components/StatusBar'
import { TitleBar } from './components/TitleBar'
import { Toasts } from './components/Toasts'
import { logOutput } from './stores/output'
import { useFilesStore } from './stores/files'
import { useLayoutStore } from './stores/layout'
import { useWorkspaceStore } from './stores/workspace'

type DragKind = 'sidebar' | 'panel'

export function App() {
  const layout = useLayoutStore()
  const settingsMode = layout.sidebarView === 'settings' && layout.sidebarVisible && !layout.zenMode
  const [dragging, setDragging] = useState<DragKind | null>(null)
  const dragRef = useRef({ startX: 0, startY: 0, width: 268, height: 240 })
  const indexTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    void useWorkspaceStore.getState().init()
    const disposeKeys = installKeybindings()
    const disposeExtensions = initExtensionRuntime()
    const disposeWebviews = initWebviewRuntime()
    const disposeLsp = initLspRuntime()
    const disposeDebug = initDebugRuntime()
    const disposeSnippets = initUserSnippets()
    const disposeInline = registerAiInlineCompletions()
    const disposeTests = initTestsRuntime()
    registerMergeConflictSupport()
    logOutput('Veylora is ready. Open a folder to get started.')
    return () => {
      disposeTests()
      disposeSnippets()
      disposeInline.dispose()
      disposeDebug()
      disposeLsp()
      disposeWebviews()
      disposeExtensions()
      disposeKeys()
    }
  }, [])

  useEffect(() => {
    // A folder given on the command line (`veylora .`) opens on startup. It is
    // pulled instead of pushed so the message cannot arrive before React mounts.
    void window.veylora.app
      .takeLaunchFolder()
      .then((folder) => {
        if (folder) void openFolder(folder)
      })
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    return window.veylora.app.onMenuCommand((action) => {
      if (action.startsWith('open-folder:')) {
        void openFolder(action.slice('open-folder:'.length))
      }
    })
  }, [])

  useEffect(() => {
    const unsubscribe = window.veylora.fs.onChanged((paths) => {
      void applyExternalChanges(paths)
      if (indexTimer.current) clearTimeout(indexTimer.current)
      indexTimer.current = setTimeout(() => {
        if (useWorkspaceStore.getState().root) void useWorkspaceStore.getState().refreshIndex()
      }, 900)
    })
    return () => {
      unsubscribe()
      if (indexTimer.current) clearTimeout(indexTimer.current)
    }
  }, [])

  useEffect(() => {
    if (!dragging) return
    const onMove = (event: PointerEvent): void => {
      if (dragging === 'sidebar') {
        useLayoutStore.getState().setSidebarWidth(dragRef.current.width + (event.clientX - dragRef.current.startX))
      } else {
        useLayoutStore.getState().setPanelHeight(dragRef.current.height - (event.clientY - dragRef.current.startY))
      }
    }
    const onUp = (): void => setDragging(null)
    const onLeave = (): void => setDragging(null)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onLeave)
    const cursor = dragging === 'sidebar' ? 'col-resize' : 'row-resize'
    document.body.style.cursor = cursor
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onLeave)
      document.body.style.cursor = ''
    }
  }, [dragging])

  const beginSidebarDrag = (event: React.PointerEvent): void => {
    event.preventDefault()
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      width: layout.sidebarWidth,
      height: layout.panelHeight,
    }
    setDragging('sidebar')
  }

  const beginPanelDrag = (event: React.PointerEvent): void => {
    event.preventDefault()
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      width: layout.sidebarWidth,
      height: layout.panelHeight,
    }
    setDragging('panel')
  }

  const zen = layout.zenMode
  const showActivity = !zen && layout.showActivity
  const showSidebar = !zen && !settingsMode && layout.sidebarVisible
  const showPanel = !zen
  const panelVisible = !settingsMode && layout.panelVisible

  return (
    <div
      className="app-shell"
      style={{ gridTemplateRows: `var(--titlebar-h) minmax(0, 1fr) ${zen ? '0px' : 'var(--status-h)'}` }}
    >
      <TitleBar />
      <div className="workbench">
        {showActivity ? <ActivityBar /> : null}
        {showSidebar ? (
          <>
            <SideBar width={layout.sidebarWidth} />
            <div
              className={`resizer-v ${dragging === 'sidebar' ? 'active' : ''}`}
              onPointerDown={beginSidebarDrag}
            />
          </>
        ) : null}
        <div className="main-area">
          {settingsMode ? <SettingsView /> : <EditorArea />}
          {showPanel ? (
            <>
              {panelVisible ? (
                <div
                  className={`resizer-h ${dragging === 'panel' ? 'active' : ''}`}
                  onPointerDown={beginPanelDrag}
                />
              ) : null}
              <Panel visible={panelVisible} height={layout.panelHeight} />
            </>
          ) : null}
        </div>
      </div>
      {!zen ? <StatusBar /> : null}

      <QuickPick />
      <ContextMenu />
      <Modal />
      <Toasts />
      <ShortcutsOverlay />
      <AboutDialog />
    </div>
  )
}

async function applyExternalChanges(paths: string[]): Promise<void> {
  const files = useFilesStore.getState()
  for (const tab of files.tabs) {
    if (tab.kind !== 'text' || tab.dirty || tab.path.startsWith('untitled:')) continue
    if (!paths.some((path) => samePath(path, tab.path))) continue
    const file = await window.veylora.fs.readFile(tab.path).catch(() => null)
    if (!file || file.binary || file.tooLarge) continue
    setModelContent(tab.path, file.content, true)
    markSaved(tab.path)
  }
}
