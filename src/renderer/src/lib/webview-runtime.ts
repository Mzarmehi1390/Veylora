import type { WebviewHostEvent } from '@shared/types'
import { useFilesStore } from '../stores/files'
import { useWebviewsStore } from '../stores/webviews'
import { publishWebviewMessage } from './webview-bus'

let initialized = false

/**
 * Bridges webview lifecycle events coming from the extension host into the
 * renderer state: panels become editor tabs, views become sidebar widgets and
 * posted messages are forwarded to the iframe hosting each webview.
 */
export function initWebviewRuntime(): () => void {
  if (initialized) return () => undefined
  initialized = true
  const unsubscribe = window.veylora.extensions.onWebview((event) => handleEvent(event))
  return () => {
    unsubscribe()
    initialized = false
  }
}

function handleEvent(event: WebviewHostEvent): void {
  const webviews = useWebviewsStore.getState()
  const files = useFilesStore.getState()
  switch (event.kind) {
    case 'panel:create': {
      webviews.createPanel({
        id: event.id,
        title: event.title,
        html: event.html,
        extensionId: event.extensionId,
        viewType: event.viewType,
      })
      files.openWebviewTab(event.id, event.title)
      break
    }
    case 'panel:html': {
      webviews.setPanelHtml(event.id, event.html)
      const path = `webview:${event.id}`
      if (!useFilesStore.getState().tabs.some((tab) => tab.path === path)) {
        const entry = useWebviewsStore.getState().panels[event.id]
        if (entry) useFilesStore.getState().openWebviewTab(event.id, entry.title)
      }
      break
    }
    case 'panel:post': {
      publishWebviewMessage(event.id, event.message)
      break
    }
    case 'panel:dispose': {
      const path = `webview:${event.id}`
      if (useFilesStore.getState().tabs.some((tab) => tab.path === path)) useFilesStore.getState().close(path)
      webviews.removePanel(event.id)
      break
    }
    case 'panel:reveal': {
      const path = `webview:${event.id}`
      if (useFilesStore.getState().tabs.some((tab) => tab.path === path)) useFilesStore.getState().setActive(path)
      break
    }
    case 'view:html': {
      webviews.ensureView(event.id)
      webviews.setViewHtml(event.id, event.html)
      break
    }
    case 'view:post': {
      publishWebviewMessage(event.id, event.message)
      break
    }
    case 'view:meta': {
      webviews.ensureView(event.id)
      webviews.setViewMeta(event.id, {
        title: event.title,
        description: event.description,
        badge: event.badge,
      })
      break
    }
    case 'view:dispose': {
      webviews.removeView(event.id)
      break
    }
    default:
      break
  }
}
