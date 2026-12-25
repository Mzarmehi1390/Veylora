import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { samePath } from './lib/path'
import { openFolder } from './lib/actions'
import { installKeybindings } from './lib/keybindings'
import './lib/extra-commands'
import { loadMonaco } from './monaco/runtime'
import { markRenderer, scheduleIdle } from './lib/performance'
import { markSaved, setModelContent } from './monaco/model-registry'
import { AboutDialog, ShortcutsOverlay } from './components/Overlays'
import { ActivityBar } from './components/ActivityBar'
import { ContextMenu } from './components/ContextMenu'
import { Modal } from './components/Modal'
import { QuickPick } from './components/QuickPick'
import { SideBar } from './components/SideBar'
import { StatusBar } from './components/StatusBar'
import { TitleBar } from './components/TitleBar'
import { Toasts } from './components/Toasts'
import { logOutput } from './stores/output'
import { useFilesStore } from './stores/files'
import { useLayoutStore } from './stores/layout'
import { initRemoteRuntime } from './stores/remote'
import { useUiStore } from './stores/ui'
import { useWorkspaceStore } from './stores/workspace'

const EditorArea = lazy(() =>
  import('./components/EditorArea').then((module) => ({ default: module.EditorArea })),
)
const Panel = lazy(() => import('./components/Panel').then((module) => ({ default: module.Panel })))
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((module) => ({ default: module.SettingsView })),
)
const DiagnosticsPanel = lazy(() =>
  import('./components/DiagnosticsPanel').then((module) => ({ default: module.DiagnosticsPanel })),
)

type DragKind = 'sidebar' | 'panel'

interface DeferredService {
  name: string
  load: () => Promise<() => void>
}

export function App() {
  const layout = useLayoutStore()
  const diagnosticsOpen = useUiStore((state) => state.diagnosticsOpen)
  const settingsMode = layout.sidebarView === 'settings' && layout.sidebarVisible && !layout.zenMode
  const [dragging, setDragging] = useState<DragKind | null>(null)
  const dragRef = useRef({ startX: 0, startY: 0, width: 268, height: 240 })
  const indexTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Critical path: restore the workspace and bind input handlers. Everything
  // else (extension host, language servers, testing, snippets) starts later
  // when the renderer is idle and Monaco is loaded.
  useEffect(() => {
    markRenderer('renderer:shell-mounted', performance.now())
    void useWorkspaceStore
      .getState()
      .init()
      .then(() => markRenderer('workspace:ready', performance.now()))
    const disposeKeys = installKeybindings()
    const disposeRemote = initRemoteRuntime()
    logOutput('Veylora is ready. Open a folder to get started.')
    return () => {
      disposeKeys()
      disposeRemote()
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    const disposers: (() => void)[] = []
    const idleCancels: (() => void)[] = []

    const startService = (service: DeferredService): void => {
      if (cancelled) return
      void service
        .load()
        .then((dispose) => {
          if (cancelled) {
            dispose()
            return
          }
          disposers.push(dispose)
          markRenderer(`service:${service.name}`, performance.now())
        })
        .catch((error) => {
          logOutput(
            `Service ${service.name} failed to start: ${error instanceof Error ? error.message : String(error)}`,
            'error',
          )
        })
    }

    const extensionService: DeferredService = {
      name: 'extensions',
      load: () => import('./lib/extension-runtime').then((module) => module.initExtensionRuntime()),
    }
    const otherServices: DeferredService[] = [
      {
        name: 'webviews',
        load: () => import('./lib/webview-runtime').then((module) => module.initWebviewRuntime()),
      },
      {
        name: 'lsp',
        load: () => import('./lib/lsp-runtime').then((module) => module.initLspRuntime()),
      },
      {
        name: 'debug',
        load: () => import('./lib/debug-runtime').then((module) => module.initDebugRuntime()),
      },
      {
        name: 'tests',
        load: () => import('./stores/tests').then((module) => module.initTestsRuntime()),
      },
      {
        name: 'snippets',
        load: () => import('./lib/user-snippets').then((module) => module.initUserSnippets()),
      },
      {
        name: 'inline-completions',
        load: () =>
          import('./lib/ai-inline-completions').then((module) => {
            const disposable = module.registerAiInlineCompletions()
            return () => disposable.dispose()
          }),
      },
      {
        name: 'merge-conflicts',
        load: () =>
          import('./lib/merge-conflicts').then((module) => {
            module.registerMergeConflictSupport()
            return () => undefined
          }),
      },
    ]

    void loadMonaco()
      .then(() => {
        if (cancelled) return
        const cancel = scheduleIdle(() => {
          if (cancelled) return
          const startExtensions = (): void => {
            startService(extensionService)
            for (const service of otherServices) startService(service)
          }
          startExtensions()
        }, 1200)
        idleCancels.push(cancel)
      })
      .catch((error) => {
        logOutput(
          `Unable to load the editor: ${error instanceof Error ? error.message : String(error)}`,
          'error',
        )
      })

    return () => {
      cancelled = true
      for (const cancel of idleCancels) cancel()
      for (const dispose of disposers.splice(0)) {
        try {
          dispose()
        } catch {
          /* ignore */
        }
      }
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
          <Suspense fallback={null}>
            {settingsMode ? <SettingsView /> : <EditorArea />}
          </Suspense>
          {showPanel ? (
            <>
              {panelVisible ? (
                <div
                  className={`resizer-h ${dragging === 'panel' ? 'active' : ''}`}
                  onPointerDown={beginPanelDrag}
                />
              ) : null}
              <Suspense fallback={null}>
                <Panel visible={panelVisible} height={layout.panelHeight} />
              </Suspense>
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
      {diagnosticsOpen ? (
        <Suspense fallback={null}>
          <DiagnosticsPanel />
        </Suspense>
      ) : null}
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
