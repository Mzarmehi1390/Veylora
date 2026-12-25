import { lazy, Suspense, useRef, useState } from 'react'
import { closeTab } from '../lib/actions'
import { fileVisual } from '../lib/file-icons'
import type { FileTab } from '../stores/files'
import { useDebugStore } from '../stores/debug'
import { useFilesStore } from '../stores/files'
import { useLayoutStore } from '../stores/layout'
import { useSettingsStore } from '../stores/settings'
import { useWebviewsStore } from '../stores/webviews'
import { Breadcrumbs } from './Breadcrumbs'
import { Icon } from './Icon'
import { MonacoEditor } from './MonacoEditor'
import { TabBar } from './TabBar'
import { Welcome } from './Welcome'

const DiffView = lazy(() => import('./DiffView').then((module) => ({ default: module.DiffView })))
const MarkdownPreview = lazy(() =>
  import('./MarkdownPreview').then((module) => ({ default: module.MarkdownPreview })),
)
const WebviewHost = lazy(() =>
  import('./WebviewHost').then((module) => ({ default: module.WebviewHost })),
)

export function EditorArea() {
  const active = useFilesStore((state) => state.active)
  const tabs = useFilesStore((state) => state.tabs)
  const mainPath = useFilesStore((state) => state.mainPath)
  const splitPath = useFilesStore((state) => state.splitPath)
  const tab = tabs.find((item) => item.path === active)
  const mainTab = tabs.find((item) => item.path === mainPath)
  const sideTab = tabs.find((item) => item.path === splitPath)
  const diff = useFilesStore((state) => state.diff)
  const breadcrumbs = useSettingsStore((state) => state.settings.breadcrumbs)
  const markdownPreview = useLayoutStore((state) => state.markdownPreview)
  const splitDirection = useLayoutStore((state) => state.splitDirection)
  const splitRatio = useLayoutStore((state) => state.splitRatio)
  const setSplitRatio = useLayoutStore((state) => state.setSplitRatio)
  const webviewTabs = tabs.filter((item) => item.kind === 'webview')
  const groupsRef = useRef<HTMLDivElement>(null)

  const isText = tab?.kind === 'text'
  const showPreview = tab !== undefined && (tab.kind === 'image' || tab.kind === 'binary')
  const showSplit = Boolean(splitPath && sideTab && isText)

  const beginSplitDrag = (event: React.PointerEvent): void => {
    event.preventDefault()
    const host = groupsRef.current
    if (!host) return
    const rect = host.getBoundingClientRect()
    const onMove = (moveEvent: PointerEvent): void => {
      if (splitDirection === 'horizontal') {
        if (rect.width <= 0) return
        setSplitRatio((moveEvent.clientX - rect.left) / rect.width)
      } else {
        if (rect.height <= 0) return
        setSplitRatio((moveEvent.clientY - rect.top) / rect.height)
      }
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      document.body.style.cursor = ''
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    document.body.style.cursor = splitDirection === 'horizontal' ? 'col-resize' : 'row-resize'
  }

  return (
    <div className="editor-area">
      <TabBar />
      <FloatingDebugToolbar />
      {breadcrumbs && tab && !diff && tab.kind !== 'webview' ? <Breadcrumbs /> : null}
      <div className="editor-body">
        {diff ? (
          <Suspense fallback={null}>
            <DiffView />
          </Suspense>
        ) : null}
        {!diff && !tab ? <Welcome /> : null}
        {!diff && isText ? (
          <div ref={groupsRef} className={`editor-groups ${splitDirection}`}>
            <div
              className="editor-group primary"
              style={{ flex: showSplit ? `0 0 ${(splitRatio * 100).toFixed(2)}%` : '1 1 0%' }}
            >
              {mainTab?.kind === 'text' && !(markdownPreview && /\.md$/i.test(mainPath ?? '')) ? (
                <MonacoEditor path={mainPath} pane="main" />
              ) : markdownPreview && /\.md$/i.test(mainPath ?? '') ? (
                <Suspense fallback={null}>
                  <MarkdownPreview />
                </Suspense>
              ) : (
                <div className="editor-group-empty">
                  <Icon name="codicon-layout" size={22} />
                  <span>Open a file in this editor group.</span>
                </div>
              )}
            </div>
            {showSplit && splitPath ? (
              <>
                <div
                  className={`split-resizer ${splitDirection}`}
                  onPointerDown={beginSplitDrag}
                  title="Drag to resize editor groups"
                />
                <div className="editor-group secondary">
                  <SideEditorHeader path={splitPath} />
                  <MonacoEditor path={splitPath} pane="side" />
                </div>
              </>
            ) : null}
          </div>
        ) : null}
        {!diff && showPreview && tab ? <FilePreview tab={tab} /> : null}
        {webviewTabs.map((entry) => (
          <div
            key={entry.path}
            className="webview-tab-host"
            style={{
              position: 'absolute',
              inset: 0,
              display: !diff && entry.path === active ? 'flex' : 'none',
            }}
          >
            <WebviewPanelView path={entry.path} />
          </div>
        ))}
      </div>
    </div>
  )
}

function FloatingDebugToolbar() {
  const status = useDebugStore((state) => state.status)
  const session = useDebugStore((state) => state.session)
  const reason = useDebugStore((state) => state.reason)
  if (status === 'idle') return null

  return (
    <div className="debug-float">
      <span className={`debug-status ${status}`} />
      <span className="debug-float-label" title={reason ?? session?.name}>
        {reason ?? session?.name ?? 'Debugging'}
      </span>
      {status === 'paused' ? (
        <button
          className="icon-btn"
          title="Continue (F5)"
          onClick={() => void useDebugStore.getState().continue()}
        >
          <Icon name="codicon-debug-continue" style={{ color: 'var(--success)' }} />
        </button>
      ) : (
        <button className="icon-btn" title="Pause (F6)" onClick={() => void useDebugStore.getState().pause()}>
          <Icon name="codicon-debug-pause" />
        </button>
      )}
      <button
        className="icon-btn"
        title="Step Over (F10)"
        disabled={status !== 'paused'}
        onClick={() => void useDebugStore.getState().step('over')}
      >
        <Icon name="codicon-debug-step-over" />
      </button>
      <button
        className="icon-btn"
        title="Step Into (F11)"
        disabled={status !== 'paused'}
        onClick={() => void useDebugStore.getState().step('into')}
      >
        <Icon name="codicon-debug-step-into" />
      </button>
      <button
        className="icon-btn"
        title="Step Out (Shift+F11)"
        disabled={status !== 'paused'}
        onClick={() => void useDebugStore.getState().step('out')}
      >
        <Icon name="codicon-debug-step-out" />
      </button>
      <button className="icon-btn" title="Restart" onClick={() => void useDebugStore.getState().restart()}>
        <Icon name="codicon-debug-restart" />
      </button>
      <button className="icon-btn" title="Stop (Shift+F5)" onClick={() => void useDebugStore.getState().stop()}>
        <Icon name="codicon-debug-stop" />
      </button>
    </div>
  )
}

function SideEditorHeader({ path }: { path: string }) {
  const tab = useFilesStore((state) => state.tabs.find((item) => item.path === path))
  const splitDirection = useLayoutStore((state) => state.splitDirection)
  const toggleSplitDirection = useLayoutStore((state) => state.toggleSplitDirection)
  const visual = fileVisual(tab?.name ?? path)

  return (
    <div className="editor-side-header">
      <span className="tab-icon" style={{ color: visual.color }}>
        <Icon name={visual.icon} size={13} />
      </span>
      <span className={`side-title ${tab?.dirty ? 'dirty' : ''}`} title={path}>
        {tab?.name ?? path.split(/[\\/]/).pop()}
      </span>
      {tab?.dirty ? <span className="side-dirty-dot" title="Unsaved changes" /> : null}
      <span className="grow" />
      <button
        className="icon-btn"
        title={splitDirection === 'horizontal' ? 'Split Editor Down' : 'Split Editor Right'}
        onClick={toggleSplitDirection}
      >
        <Icon name={splitDirection === 'horizontal' ? 'codicon-split-vertical' : 'codicon-split-horizontal'} />
      </button>
      <button
        className="icon-btn"
        title="Join Editor Groups"
        onClick={() => useFilesStore.getState().setSplit(null)}
      >
        <Icon name="codicon-editor-layout" />
      </button>
      <button
        className="icon-btn"
        title="Close Editor Group"
        onClick={() => void closeTab(path)}
      >
        <Icon name="codicon-close" />
      </button>
    </div>
  )
}

function WebviewPanelView({ path }: { path: string }) {
  const id = path.slice('webview:'.length)
  const panel = useWebviewsStore((state) => state.panels[id])
  if (!panel) {
    return (
      <div className="empty-editor">
        <div className="logo">
          <Icon name="codicon-browser" />
        </div>
        <div>Webview closed</div>
        <div className="hint">
          <span>This webview is no longer available. It may have been disposed by its extension.</span>
        </div>
      </div>
    )
  }
  return (
    <Suspense fallback={null}>
      <WebviewHost id={id} html={panel.html} title={panel.title} />
    </Suspense>
  )
}

function FilePreview({ tab }: { tab: FileTab }) {
  const [dimensions, setDimensions] = useState<string | null>(null)

  if (tab.kind === 'image') {
    return (
      <div className="image-preview">
        {tab.imageDataUrl ? (
          <img
            src={tab.imageDataUrl}
            alt={tab.name}
            onLoad={(event) => {
              const image = event.currentTarget
              setDimensions(`${image.naturalWidth} × ${image.naturalHeight}`)
            }}
          />
        ) : (
          <div className="faint">Unable to decode this image.</div>
        )}
        <div className="faint" style={{ fontSize: 11.5 }}>
          {tab.name}
          {dimensions ? ` — ${dimensions}` : ''} — {formatBytes(tab.size)}
        </div>
      </div>
    )
  }

  return (
    <div className="empty-editor">
      <div className="logo">
        <Icon name="codicon-file-binary" />
      </div>
      <div>{tab.name}</div>
      <div className="hint">
        <span>This file is binary and cannot be edited as text.</span>
      </div>
      <div className="faint" style={{ fontSize: 11.5 }}>
        {formatBytes(tab.size)}
      </div>
      <button className="btn small" onClick={() => void window.veylora.fs.reveal(tab.path)}>
        <Icon name="codicon-go-to-file" /> Reveal in File Explorer
      </button>
    </div>
  )
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}
