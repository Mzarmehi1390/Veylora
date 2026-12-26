import { useRef } from 'react'
import { closeAllTabs, closeTab, savePath } from '../lib/actions'
import { runCommand } from '../lib/commands'
import { fileVisual } from '../lib/file-icons'
import { findRootForPath, workspaceRelativePath } from '../lib/workspace-roots'
import { useFilesStore } from '../stores/files'
import { useLayoutStore } from '../stores/layout'
import { useUiStore, type ContextItem } from '../stores/ui'
import { useWorkspaceStore } from '../stores/workspace'
import { Icon } from './Icon'

export function TabBar() {
  const tabs = useFilesStore((state) => state.tabs)
  const active = useFilesStore((state) => state.active)
  const roots = useWorkspaceStore((state) => state.roots)
  const scrollRef = useRef<HTMLDivElement>(null)

  const showTabMenu = (event: React.MouseEvent, path: string): void => {
    event.preventDefault()
    event.stopPropagation()
    const tab = useFilesStore.getState().tabs.find((item) => item.path === path)
    if (!tab) return
    const items: ContextItem[] = [
      { label: 'Close', icon: 'codicon-close', shortcut: 'Ctrl+W', action: () => closeTab(path) },
      {
        label: 'Close Others',
        icon: 'codicon-close-all',
        action: async () => {
          for (const other of useFilesStore.getState().tabs) {
            if (other.path !== path) await closeTab(other.path)
          }
        },
      },
      { label: 'Close All', icon: 'codicon-close-all', action: closeAllTabs },
      { separator: true },
      {
        label: 'Open to the Side',
        icon: 'codicon-split-horizontal',
        shortcut: 'Ctrl+\\',
        disabled: tab.kind !== 'text',
        action: () => useFilesStore.getState().openToSide(path),
      },
      {
        label: 'Reopen Closed Editor',
        icon: 'codicon-history',
        shortcut: 'Ctrl+Shift+T',
        action: () => void useFilesStore.getState().reopenClosed(),
      },
      { separator: true },
      {
        label: 'Save',
        icon: 'codicon-save',
        shortcut: 'Ctrl+S',
        disabled: !tab.dirty,
        action: () => {
          void savePath(path)
        },
      },
      { separator: true },
      { label: 'Copy Path', icon: 'codicon-copy', action: () => void navigator.clipboard.writeText(path) },
      ...(findRootForPath(roots, path)
        ? [
            {
              label: 'Copy Relative Path',
              icon: 'codicon-copy',
              action: () => void navigator.clipboard.writeText(workspaceRelativePath(roots, path)),
            },
          ]
        : []),
      ...(!path.startsWith('untitled:')
        ? [
            {
              label: 'Reveal in File Explorer',
              icon: 'codicon-go-to-file',
              action: () => void window.veylora.fs.reveal(path),
            },
          ]
        : []),
    ]
    useUiStore.getState().openContextMenu(event.clientX, event.clientY, items)
  }

  const showActionsMenu = (event: React.MouseEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    const items: ContextItem[] = [
      { label: 'New File', icon: 'codicon-new-file', action: () => import('../lib/actions').then((m) => m.newUntitledFile()) },
      { separator: true },
      {
        label: 'Save All',
        icon: 'codicon-save-all',
        action: () => {
          void import('../lib/actions').then((m) => m.saveAll())
        },
      },
      { label: 'Close All Editors', icon: 'codicon-close-all', action: closeAllTabs },
      { separator: true },
      {
        label: 'Split Editor',
        icon: 'codicon-split-horizontal',
        shortcut: 'Ctrl+\\',
        action: () => runCommand('view.splitEditor'),
      },
      {
        label: 'Split Editor Orthogonal',
        icon: 'codicon-split-vertical',
        shortcut: 'Ctrl+K Ctrl+\\',
        action: () => runCommand('view.splitEditorOrthogonal'),
      },
      {
        label: 'Join Editor Groups',
        icon: 'codicon-editor-layout',
        disabled: !useFilesStore.getState().splitPath,
        action: () => useFilesStore.getState().setSplit(null),
      },
      {
        label: useLayoutStore.getState().splitDirection === 'horizontal' ? 'Stack Editors Vertically' : 'Place Editors Side by Side',
        icon: 'codicon-editor-layout',
        disabled: !useFilesStore.getState().splitPath,
        action: () => useLayoutStore.getState().toggleSplitDirection(),
      },
      { separator: true },
      {
        label: 'Reopen Closed Editor',
        icon: 'codicon-history',
        shortcut: 'Ctrl+Shift+T',
        action: () => void useFilesStore.getState().reopenClosed(),
      },
    ]
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    useUiStore.getState().openContextMenu(rect.left, rect.bottom + 4, items)
  }

  const openTabMenu = (event: React.MouseEvent, path: string): void => {
    if (event.button === 1) {
      event.preventDefault()
      void closeTab(path)
      return
    }
    showTabMenu(event, path)
  }

  return (
    <div className="tabs-bar">
      <div
        className="tabs-scroll"
        ref={scrollRef}
        onWheel={(event) => {
          if (scrollRef.current && event.deltaY !== 0) {
            scrollRef.current.scrollLeft += event.deltaY
          }
        }}
      >
        {tabs.map((tab) => {
          const visual = fileVisual(tab.name)
          return (
            <div
              key={tab.path}
              className={`tab ${tab.path === active ? 'active' : ''} ${tab.dirty ? 'dirty' : ''} ${tab.preview ? 'preview' : ''}`}
              title={tab.path}
              onClick={() => useFilesStore.getState().setActive(tab.path)}
              onDoubleClick={() => useFilesStore.getState().pin(tab.path)}
              onAuxClick={(event) => {
                if (event.button === 1) {
                  event.preventDefault()
                  void closeTab(tab.path)
                }
              }}
              onContextMenu={(event) => openTabMenu(event, tab.path)}
            >
              <span className="tab-icon" style={{ color: visual.color }}>
                <Icon
                  name={
                    tab.kind === 'image'
                      ? 'codicon-file-media'
                      : tab.kind === 'webview'
                        ? 'codicon-browser'
                        : visual.icon
                  }
                />
              </span>
              <span className="tab-name">{tab.name}</span>
              <span className="tab-dirty" />
              <button
                className="tab-close"
                title="Close"
                onClick={(event) => {
                  event.stopPropagation()
                  void closeTab(tab.path)
                }}
              >
                <Icon name="codicon-close" />
              </button>
            </div>
          )
        })}
      </div>
      <div className="tabs-actions">
        <button
          className="icon-btn"
          title="New File"
          onClick={() => import('../lib/actions').then((m) => m.newUntitledFile())}
        >
          <Icon name="codicon-add" />
        </button>
        <button className="icon-btn" title="Editor Actions" onClick={showActionsMenu}>
          <Icon name="codicon-more" />
        </button>
      </div>
    </div>
  )
}
