import { useEffect, useState } from 'react'
import type { ExtensionView } from '@shared/types'
import { useExtensionViewsStore } from '../stores/extension-views'
import { useWebviewsStore } from '../stores/webviews'
import { ExtensionTreeView } from './ExtensionTreeView'
import { WebviewHost } from './WebviewHost'
import { Icon } from './Icon'

export function ExtensionViews({ containerId }: { containerId: string }) {
  const views = useExtensionViewsStore((state) => state.views).filter((view) => view.containerId === containerId)
  if (views.length === 0) {
    return (
      <div className="sidebar-empty faint">
        <Icon name="codicon-extensions" size={20} />
        <div>No views are contributed by installed extensions.</div>
      </div>
    )
  }
  return (
    <div className="ext-views">
      {views.map((view) => (
        <ExtensionViewSection key={view.id} view={view} />
      ))}
    </div>
  )
}

function ExtensionViewSection({ view }: { view: ExtensionView }) {
  const badge = useExtensionViewsStore((state) => state.badges[view.id])
  const [collapsed, setCollapsed] = useState(false)

  return (
    <section className={`ext-view ${collapsed ? 'collapsed' : ''}`}>
      <header className="ext-view-header" onClick={() => setCollapsed(!collapsed)}>
        <Icon name={collapsed ? 'codicon-chevron-right' : 'codicon-chevron-down'} size={12} />
        <span className="ext-view-title">{view.name}</span>
        {badge && badge.value > 0 ? <span className="ext-view-badge">{badge.value > 99 ? '99+' : badge.value}</span> : null}
        <div className="ext-view-actions">
          <button
            className="icon-btn"
            title="Refresh"
            onClick={(event) => {
              event.stopPropagation()
              useExtensionViewsStore.getState().bump(view.id)
            }}
          >
            <Icon name="codicon-refresh" size={13} />
          </button>
        </div>
      </header>
      {collapsed ? null : (
        <div className="ext-view-body">
          {view.type === 'webview' ? <ExtensionWebviewView view={view} /> : <ExtensionTreeView viewId={view.id} />}
        </div>
      )}
    </section>
  )
}

function ExtensionWebviewView({ view }: { view: ExtensionView }) {
  const entry = useWebviewsStore((state) => state.views[view.id])
  const [resolving, setResolving] = useState(true)

  useEffect(() => {
    let cancelled = false
    const store = useWebviewsStore.getState()
    store.ensureView(view.id)
    void window.veylora.extensions
      .activateView(view.id)
      .then(() => window.veylora.extensions.resolveWebviewView(view.id))
      .then((info) => {
        if (cancelled || !info) return
        useWebviewsStore.getState().ensureView(view.id)
        if (info.html) useWebviewsStore.getState().setViewHtml(view.id, info.html)
        if (info.title || info.description) {
          useWebviewsStore.getState().setViewMeta(view.id, { title: info.title, description: info.description })
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setResolving(false)
      })
    return () => {
      cancelled = true
      window.veylora.extensions.webviewDisposed(view.id)
    }
  }, [view.id])

  if (!entry?.html) {
    return (
      <div className="tree-empty faint">
        {resolving ? (
          <>
            <Icon name="codicon-loading codicon-modifier-spin" size={13} /> Loading view…
          </>
        ) : (
          'This view did not provide any content.'
        )}
      </div>
    )
  }
  return <WebviewHost id={view.id} html={entry.html} title={view.name} className="webview-view-frame" />
}
