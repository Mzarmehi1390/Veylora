import { useGitStore } from '../stores/git'
import { useExtensionViewsStore } from '../stores/extension-views'
import { useLayoutStore, type SidebarView } from '../stores/layout'
import { Icon } from './Icon'

const ITEMS: { view: SidebarView; icon: string; label: string }[] = [
  { view: 'explorer', icon: 'codicon-files', label: 'Explorer (Ctrl+Shift+E)' },
  { view: 'search', icon: 'codicon-search', label: 'Search (Ctrl+Shift+F)' },
  { view: 'scm', icon: 'codicon-source-control', label: 'Source Control (Ctrl+Shift+G)' },
  { view: 'run', icon: 'codicon-run', label: 'Run and Scripts (Ctrl+Shift+D)' },
  { view: 'remote', icon: 'codicon-remote', label: 'Remote Explorer (SSH)' },
  { view: 'ai', icon: 'codicon-sparkle', label: 'Veylora AI (Ctrl+Shift+A)' },
  { view: 'agent', icon: 'codicon-hubot', label: 'AI Agent' },
  { view: 'extensions', icon: 'codicon-extensions', label: 'Extensions (Ctrl+Shift+X)' },
]

export function ActivityBar() {
  const { sidebarVisible, sidebarView, toggleSidebar } = useLayoutStore()
  const changes = useGitStore((state) => state.status?.changes.length ?? 0)
  const containers = useExtensionViewsStore((state) => state.containers)

  return (
    <aside className="activitybar">
      {ITEMS.map((item) => {
        const active = sidebarVisible && sidebarView === item.view
        return (
          <button
            key={item.view}
            className={`activity-item ${active ? 'active' : ''}`}
            title={item.label}
            onClick={() => toggleSidebar(item.view)}
          >
            <Icon name={item.icon} />
            {item.view === 'scm' && changes > 0 ? <span className="activity-badge">{changes > 99 ? '99+' : changes}</span> : null}
          </button>
        )
      })}
      {containers.map((container) => {
        const view: SidebarView = `ext:${container.id}`
        const active = sidebarVisible && sidebarView === view
        return (
          <button
            key={container.id}
            className={`activity-item ${active ? 'active' : ''}`}
            title={container.title}
            onClick={() => toggleSidebar(view)}
          >
            {container.iconUrl ? (
              <img className="activity-icon-img" src={container.iconUrl} alt="" />
            ) : (
              <Icon name={container.icon} />
            )}
          </button>
        )
      })}
      <div className="spacer" />
      <button
        className={`activity-item ${sidebarVisible && sidebarView === 'settings' ? 'active' : ''}`}
        title="Settings (Ctrl+,)"
        onClick={() => toggleSidebar('settings')}
      >
        <Icon name="codicon-settings-gear" />
      </button>
    </aside>
  )
}
