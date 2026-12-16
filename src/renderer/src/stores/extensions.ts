import { create } from 'zustand'
import type { ExtensionContributionBundle, ExtensionInfo } from '@shared/types'
import { notify } from './notifications'
import { useSettingsStore } from './settings'
import { applyExtensionTheme, registerExtensionTheme } from '../monaco/theme-registry'

interface ExtensionsState {
  items: ExtensionInfo[]
  contributions: ExtensionContributionBundle | null
  marketplace: ExtensionInfo[]
  query: string
  loading: boolean
  searching: boolean
  initialized: boolean
  error: string | null
  busy: Record<string, string>
  load(): Promise<void>
  refresh(): Promise<void>
  loadContributions(): Promise<ExtensionContributionBundle | null>
  search(query: string): Promise<void>
  setQuery(query: string): void
  install(id: string): Promise<ExtensionInfo | null>
  installVsix(): Promise<ExtensionInfo | null>
  uninstall(id: string): Promise<void>
  toggle(id: string, enabled: boolean): Promise<void>
  applyTheme(id: string): Promise<void>
  clearTheme(): Promise<void>
}

export const useExtensionsStore = create<ExtensionsState>((set, get) => ({
  items: [],
  contributions: null,
  marketplace: [],
  query: '',
  loading: false,
  searching: false,
  initialized: false,
  error: null,
  busy: {},

  async load() {
    set({ loading: true, error: null })
    try {
      const [items, contributions] = await Promise.all([
        window.veylora.extensions.list(),
        window.veylora.extensions.contributions(),
      ])
      set({ items, contributions, loading: false, initialized: true })
    } catch (error) {
      set({ loading: false, error: error instanceof Error ? error.message : String(error) })
    }
  },

  async refresh() {
    await get().load()
  },

  async loadContributions() {
    try {
      const contributions = await window.veylora.extensions.contributions()
      set({ contributions })
      return contributions
    } catch {
      return null
    }
  },

  async search(query) {
    set({ query, searching: true, error: null })
    try {
      const marketplace = await window.veylora.extensions.search(query)
      set({ marketplace, searching: false })
    } catch (error) {
      set({
        searching: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  },

  setQuery(query) {
    set({ query })
  },

  async install(id) {
    set((state) => ({ busy: { ...state.busy, [id]: 'Installing…' } }))
    try {
      const extension = await window.veylora.extensions.install(id)
      notify.success(`Installed ${extension.displayName ?? extension.name}.`, 'Extensions')
      await get().load()
      set((state) => {
        const busy = { ...state.busy }
        delete busy[id]
        return { busy, marketplace: state.marketplace.map((item) => (item.id === id ? { ...item, installed: true, installedVersion: extension.version } : item)) }
      })
      return extension
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      notify.error(message, 'Extensions')
      set((state) => {
        const busy = { ...state.busy }
        delete busy[id]
        return { busy }
      })
      return null
    }
  },

  async installVsix() {
    set((state) => ({ busy: { ...state.busy, vsix: 'Opening…' } }))
    try {
      const extension = await window.veylora.extensions.installVsix()
      if (extension) {
        notify.success(`Installed ${extension.displayName ?? extension.name}.`, 'Extensions')
        await get().load()
      }
      return extension
    } catch (error) {
      notify.error(error instanceof Error ? error.message : String(error), 'Extensions')
      return null
    } finally {
      set((state) => {
        const busy = { ...state.busy }
        delete busy.vsix
        return { busy }
      })
    }
  },

  async uninstall(id) {
    set((state) => ({ busy: { ...state.busy, [id]: 'Uninstalling…' } }))
    try {
      await window.veylora.extensions.uninstall(id)
      notify.info('Extension uninstalled.', 'Extensions')
      await get().load()
    } catch (error) {
      notify.error(error instanceof Error ? error.message : String(error), 'Extensions')
    } finally {
      set((state) => {
        const busy = { ...state.busy }
        delete busy[id]
        return { busy }
      })
    }
  },

  async toggle(id, enabled) {
    set((state) => ({ busy: { ...state.busy, [id]: enabled ? 'Enabling…' : 'Disabling…' } }))
    try {
      await window.veylora.extensions.setEnabled(id, enabled)
      await get().load()
    } catch (error) {
      notify.error(error instanceof Error ? error.message : String(error), 'Extensions')
    } finally {
      set((state) => {
        const busy = { ...state.busy }
        delete busy[id]
        return { busy }
      })
    }
  },

  async applyTheme(id) {
    const theme = get().contributions?.themes.find((item) => item.id === id)
    if (!theme) return
    registerExtensionTheme(theme)
    if (!applyExtensionTheme(id)) return
    await useSettingsStore.getState().update({ extensionTheme: id })
  },

  async clearTheme() {
    await useSettingsStore.getState().update({ extensionTheme: '' })
  },
}))

export function getExtensionName(id: string): string {
  const found = useExtensionsStore.getState().items.find((item) => item.id === id)
  return found?.displayName ?? found?.name ?? id
}
