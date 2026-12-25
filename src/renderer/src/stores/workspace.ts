import { create } from 'zustand'
import type { RecentFolder } from '@shared/types'
import { useFilesStore } from './files'
import { useSettingsStore } from './settings'
import { notify } from './notifications'

interface WorkspaceState {
  root: string | null
  name: string
  recent: RecentFolder[]
  lastFolder: string | null
  ready: boolean
  loading: boolean
  fileIndex: string[]
  indexReady: boolean
  init(): Promise<void>
  open(path?: string): Promise<boolean>
  close(): Promise<void>
  refreshRecent(): Promise<void>
  removeRecent(path: string): Promise<void>
  refreshIndex(): Promise<void>
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  root: null,
  name: '',
  recent: [],
  lastFolder: null,
  ready: false,
  loading: false,
  fileIndex: [],
  indexReady: false,

  async init() {
    try {
      const boot = await window.veylora.workspace.bootstrap()
      useSettingsStore.getState().hydrate(boot.settings)
      set({ recent: boot.recentFolders, lastFolder: boot.lastFolder })
      if (
        boot.lastFolder &&
        (boot.lastFolder.startsWith('ssh://') ||
          (await window.veylora.fs.exists(boot.lastFolder).catch(() => false)))
      ) {
        await get().open(boot.lastFolder)
      }
    } catch (error) {
      notify.error(`Unable to restore workspace: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      set({ ready: true })
    }
  },

  async open(path) {
    set({ loading: true })
    try {
      const info = await window.veylora.workspace.open(path)
      if (!info) return false
      if (get().root !== info.root) {
        useFilesStore.getState().reset()
      }
      set({ root: info.root, name: info.name, lastFolder: info.root })
      await get().refreshRecent()
      void get().refreshIndex()
      await useFilesStore.getState().restoreSession(info.root)
      return true
    } catch (error) {
      notify.error(`Unable to open folder: ${error instanceof Error ? error.message : String(error)}`)
      return false
    } finally {
      set({ loading: false })
    }
  },

  async close() {
    await window.veylora.workspace.close()
    useFilesStore.getState().reset()
    set({ root: null, name: '', fileIndex: [], indexReady: false })
  },

  async refreshRecent() {
    const recent = await window.veylora.workspace.recent()
    set({ recent })
  },

  async removeRecent(path) {
    await window.veylora.workspace.removeRecent(path)
    await get().refreshRecent()
  },

  async refreshIndex() {
    if (!get().root) {
      set({ fileIndex: [], indexReady: false })
      return
    }
    try {
      const fileIndex = await window.veylora.workspace.listFiles()
      if (get().root) set({ fileIndex, indexReady: true })
    } catch {
      set({ indexReady: true })
    }
  },
}))
