import { create } from 'zustand'

export interface WebviewPanelEntry {
  id: string
  title: string
  html: string
  extensionId: string
  viewType: string
}

export interface WebviewViewEntry {
  viewId: string
  html: string
  title?: string
  description?: string
  badge?: { value: number; tooltip?: string }
}

interface WebviewsState {
  panels: Record<string, WebviewPanelEntry>
  views: Record<string, WebviewViewEntry>
  createPanel(entry: WebviewPanelEntry): void
  setPanelHtml(id: string, html: string, title?: string): void
  removePanel(id: string): void
  ensureView(viewId: string, entry?: Partial<WebviewViewEntry>): void
  setViewHtml(viewId: string, html: string): void
  setViewMeta(viewId: string, meta: { title?: string; description?: string; badge?: { value: number; tooltip?: string } }): void
  removeView(viewId: string): void
}

export const useWebviewsStore = create<WebviewsState>((set, get) => ({
  panels: {},
  views: {},

  createPanel(entry) {
    set({ panels: { ...get().panels, [entry.id]: entry } })
  },

  setPanelHtml(id, html, title) {
    const current = get().panels[id]
    if (!current) {
      set({ panels: { ...get().panels, [id]: { id, title: title ?? 'Webview', html, extensionId: '', viewType: '' } } })
      return
    }
    if (current.html === html && (title === undefined || title === current.title)) return
    set({ panels: { ...get().panels, [id]: { ...current, html, title: title ?? current.title } } })
  },

  removePanel(id) {
    if (!get().panels[id]) return
    const next = { ...get().panels }
    delete next[id]
    set({ panels: next })
  },

  ensureView(viewId, entry = {}) {
    if (get().views[viewId]) return
    set({ views: { ...get().views, [viewId]: { viewId, html: '', ...entry } } })
  },

  setViewHtml(viewId, html) {
    const current = get().views[viewId]
    if (!current) {
      set({ views: { ...get().views, [viewId]: { viewId, html } } })
      return
    }
    if (current.html === html) return
    set({ views: { ...get().views, [viewId]: { ...current, html } } })
  },

  setViewMeta(viewId, meta) {
    const current = get().views[viewId] ?? { viewId, html: '' }
    set({ views: { ...get().views, [viewId]: { ...current, ...meta } } })
  },

  removeView(viewId) {
    if (!get().views[viewId]) return
    const next = { ...get().views }
    delete next[viewId]
    set({ views: next })
  },
}))
