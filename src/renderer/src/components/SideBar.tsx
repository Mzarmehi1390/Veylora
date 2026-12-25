import { lazy, Suspense } from 'react'
import { useGitStore } from '../stores/git'
import { useExtensionViewsStore } from '../stores/extension-views'
import { useLayoutStore, type BuiltinSidebarView, type SidebarView } from '../stores/layout'
import { useAiStore } from '../stores/ai'
import { useRemoteStore } from '../stores/remote'
import { Icon } from './Icon'
import { ExplorerView } from './ExplorerView'

const SearchView = lazy(() => import('./SearchView').then((module) => ({ default: module.SearchView })))
const SourceControlView = lazy(() =>
  import('./SourceControlView').then((module) => ({ default: module.SourceControlView })),
)
const RunView = lazy(() => import('./RunView').then((module) => ({ default: module.RunView })))
const RemoteView = lazy(() =>
  import('./RemoteView').then((module) => ({ default: module.RemoteView })),
)
const ExtensionsView = lazy(() =>
  import('./ExtensionsView').then((module) => ({ default: module.ExtensionsView })),
)
const AiView = lazy(() => import('./AiView').then((module) => ({ default: module.AiView })))
const AgentView = lazy(() => import('./AgentView').then((module) => ({ default: module.AgentView })))
const SettingsView = lazy(() =>
  import('./SettingsView').then((module) => ({ default: module.SettingsView })),
)
const ExtensionViews = lazy(() =>
  import('./ExtensionViews').then((module) => ({ default: module.ExtensionViews })),
)

const TITLES: Partial<Record<BuiltinSidebarView, string>> = {
  explorer: 'Explorer',
  search: 'Search',
  scm: 'Source Control',
  run: 'Run and Scripts',
  remote: 'Remote — SSH',
  extensions: 'Extensions',
  ai: 'Veylora AI',
  agent: 'AI Agent',
  settings: 'Settings',
}

export function SideBar({ width }: { width: number }) {
  const view = useLayoutStore((state) => state.sidebarView)
  const setSidebarView = useLayoutStore((state) => state.setSidebarView)
  const containers = useExtensionViewsStore((state) => state.containers)
  const extensionContainer = view.startsWith('ext:')
    ? containers.find((container) => `ext:${container.id}` === view)
    : undefined
  const title = extensionContainer?.title ?? TITLES[view as BuiltinSidebarView] ?? 'Side Bar'

  return (
    <aside className="sidebar" style={{ width }}>
      <div className="sidebar-header">
        <span className="sidebar-title">{title}</span>
        <div className="sidebar-actions">
          {view === 'scm' ? (
            <button className="icon-btn" title="Refresh" onClick={() => void useGitStore.getState().refresh()}>
              <Icon name="codicon-refresh" size={14} />
            </button>
          ) : null}
          {view === 'remote' ? (
            <button
              className="icon-btn"
              title="Reload Connections"
              onClick={() => void useRemoteStore.getState().load()}
            >
              <Icon name="codicon-refresh" size={14} />
            </button>
          ) : null}
          {view === 'extensions' ? (
            <button
              className="icon-btn"
              title="Open Extensions Folder"
              onClick={() => void window.veylora.extensions.openFolder()}
            >
              <Icon name="codicon-folder-opened" size={14} />
            </button>
          ) : null}
          {view === 'ai' ? (
            <>
              <button className="icon-btn" title="Clear Conversation" onClick={() => useAiStore.getState().clear()}>
                <Icon name="codicon-clear-all" size={14} />
              </button>
              <button className="icon-btn" title="AI Settings" onClick={() => setSidebarView('settings')}>
                <Icon name="codicon-settings-gear" size={14} />
              </button>
            </>
          ) : null}
        </div>
      </div>
      <div className="sidebar-content">
        <Suspense fallback={null}>
          {view === 'explorer' ? <ExplorerView /> : null}
          {view === 'search' ? <SearchView /> : null}
          {view === 'scm' ? <SourceControlView /> : null}
          {view === 'run' ? <RunView /> : null}
          {view === 'remote' ? <RemoteView /> : null}
          {view === 'extensions' ? <ExtensionsView /> : null}
          {view === 'ai' ? <AiView /> : null}
          {view === 'agent' ? <AgentView /> : null}
          {view === 'settings' ? <SettingsView /> : null}
          {view.startsWith('ext:') ? <ExtensionViews containerId={view.slice('ext:'.length)} /> : null}
        </Suspense>
      </div>
    </aside>
  )
}
