import { create } from 'zustand'
import type { ExtensionView, ExtensionViewContainer } from '@shared/types'

interface BadgeInfo {
  value: number
  tooltip?: string
}

interface ExtensionViewsState {
  containers: ExtensionViewContainer[]
  views: ExtensionView[]
  /** Incremented whenever the extension host announces new tree data. */
  refreshTokens: Record<string, number>
  badges: Record<string, BadgeInfo | undefined>
  descriptions: Record<string, string | undefined>
  setContributions(containers: ExtensionViewContainer[], views: ExtensionView[]): void
  bump(viewId: string): void
  setBadge(viewId: string, badge?: BadgeInfo, description?: string): void
}

export const useExtensionViewsStore = create<ExtensionViewsState>((set, get) => ({
  containers: [],
  views: [],
  refreshTokens: {},
  badges: {},
  descriptions: {},

  setContributions(containers, views) {
    set({ containers, views })
  },

  bump(viewId) {
    set({ refreshTokens: { ...get().refreshTokens, [viewId]: (get().refreshTokens[viewId] ?? 0) + 1 } })
  },

  setBadge(viewId, badge, description) {
    set({
      badges: { ...get().badges, [viewId]: badge },
      descriptions: { ...get().descriptions, [viewId]: description },
    })
  },
}))

export function viewsForContainer(containerId: string): ExtensionView[] {
  return useExtensionViewsStore.getState().views.filter((view) => view.containerId === containerId)
}

export function findContainer(containerId: string): ExtensionViewContainer | undefined {
  return useExtensionViewsStore.getState().containers.find((container) => container.id === containerId)
}
