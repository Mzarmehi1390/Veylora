import { create } from 'zustand'
import type { RecentFolder, WorkspaceInfo, WorkspaceRoot } from '@shared/types'
import { useFilesStore } from './files'
import { useSettingsStore } from './settings'
import { notify } from './notifications'
import { findRootForPath, sameWorkspacePath } from '../lib/workspace-roots'

interface WorkspaceState {
  /** Primary (first) folder of the workspace. */
  root: string | null
  roots: WorkspaceRoot[]
  activeRoot: string | null
  workspaceFile: string | null
  name: string
  recent: RecentFolder[]
  lastFolder: string | null
  ready: boolean
  loading: boolean
  fileIndex: string[]
  indexReady: boolean
  init(): Promise<void>
  open(path?: string): Promise<boolean>
  restore(): Promise<boolean>
  createWorkspaceFile(filePath: string): Promise<boolean>
  addRoot(folderPath: string): Promise<boolean>
  removeRoot(folderPath: string): Promise<boolean>
  setActiveRoot(folderPath: string): Promise<void>
  activateRootForPath(path: string | null | undefined): Promise<void>
  rootForPath(path: string | null | undefined): WorkspaceRoot | null
  close(): Promise<void>
  refreshRecent(): Promise<void>
  removeRecent(path: string): Promise<void>
  refreshIndex(): Promise<void>
}

function infoRoots(info: WorkspaceInfo): WorkspaceRoot[] {
  if (info.roots && info.roots.length > 0) return info.roots
  if (!info.root) return []
  return [{ path: info.root, name: info.name || info.root }]
}

function resolvedActive(info: WorkspaceInfo, roots: WorkspaceRoot[], fallback: string | null): string | null {
  const candidates = [info.activeRoot, info.root, fallback].filter(
    (value): value is string => typeof value === 'string' && value.length > 0,
  )
  for (const candidate of candidates) {
    const match = roots.find((root) => sameWorkspacePath(root.path, candidate))
    if (match) return match.path
  }
  return roots[0]?.path ?? null
}

let activeRootRequest = 0

export const useWorkspaceStore = create<WorkspaceState>((set, get) => {
  const hydrate = async (
    info: WorkspaceInfo,
    options: { restoreSession?: boolean; resetFiles?: boolean } = {},
  ): Promise<void> => {
    const roots = infoRoots(info)
    const activeRoot = resolvedActive(info, roots, get().activeRoot)
    const workspaceFile = info.workspaceFile ?? null
    const primary = info.root || roots[0]?.path || null
    if (options.resetFiles && get().root !== primary) {
      useFilesStore.getState().reset()
    }
    activeRootRequest += 1
    set({
      root: primary,
      roots,
      activeRoot,
      workspaceFile,
      name: info.name || roots[0]?.name || '',
      lastFolder: workspaceFile ?? primary,
    })
    await get().refreshRecent()
    if (roots.length > 0) void get().refreshIndex()
    if (options.restoreSession) {
      await useFilesStore.getState().restoreSession(workspaceFile ?? primary)
    }
  }

  return {
    root: null,
    roots: [],
    activeRoot: null,
    workspaceFile: null,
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
        if (boot.lastWorkspace) {
          await get().restore()
        } else if (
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
        await hydrate(info, { restoreSession: true, resetFiles: true })
        return true
      } catch (error) {
        notify.error(`Unable to open folder: ${error instanceof Error ? error.message : String(error)}`)
        return false
      } finally {
        set({ loading: false })
      }
    },

    async restore() {
      set({ loading: true })
      try {
        const info = await window.veylora.workspace.restore()
        if (!info) return false
        await hydrate(info, { restoreSession: true, resetFiles: true })
        return true
      } catch (error) {
        notify.error(`Unable to restore workspace: ${error instanceof Error ? error.message : String(error)}`)
        return false
      } finally {
        set({ loading: false })
      }
    },

    async createWorkspaceFile(filePath) {
      try {
        const info = await window.veylora.workspace.createFile(filePath)
        await hydrate(info, { resetFiles: false })
        notify.success(`Workspace file saved to ${filePath}`, 'Workspace')
        return true
      } catch (error) {
        notify.error(`Unable to create workspace file: ${error instanceof Error ? error.message : String(error)}`, 'Workspace')
        return false
      }
    },

    async addRoot(folderPath) {
      try {
        const info = await window.veylora.workspace.addRoot(folderPath)
        await hydrate(info, { resetFiles: false })
        return true
      } catch (error) {
        notify.error(`Unable to add folder: ${error instanceof Error ? error.message : String(error)}`, 'Workspace')
        return false
      }
    },

    async removeRoot(folderPath) {
      try {
        const info = await window.veylora.workspace.removeRoot(folderPath)
        await hydrate(info, { resetFiles: true })
        return true
      } catch (error) {
        notify.error(`Unable to remove folder: ${error instanceof Error ? error.message : String(error)}`, 'Workspace')
        return false
      }
    },

    async setActiveRoot(folderPath) {
      const current = get().activeRoot
      if (current && sameWorkspacePath(current, folderPath)) return
      const exists = get().roots.some((root) => sameWorkspacePath(root.path, folderPath))
      if (!exists) return
      const sequence = ++activeRootRequest
      try {
        const info = await window.veylora.workspace.setActiveRoot(folderPath)
        if (sequence !== activeRootRequest) return
        const roots = infoRoots(info)
        set({ activeRoot: resolvedActive(info, roots, folderPath) })
      } catch (error) {
        notify.error(`Unable to switch active folder: ${error instanceof Error ? error.message : String(error)}`, 'Workspace')
      }
    },

    async activateRootForPath(path) {
      if (!path || path.startsWith('untitled:') || path.startsWith('webview:')) return
      const root = findRootForPath(get().roots, path)
      if (root) await get().setActiveRoot(root.path)
    },

    rootForPath(path) {
      return findRootForPath(get().roots, path)
    },

    async close() {
      await window.veylora.workspace.close()
      useFilesStore.getState().reset()
      activeRootRequest += 1
      set({
        root: null,
        roots: [],
        activeRoot: null,
        workspaceFile: null,
        name: '',
        fileIndex: [],
        indexReady: false,
      })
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
      if (get().roots.length === 0) {
        set({ fileIndex: [], indexReady: false })
        return
      }
      try {
        const fileIndex = await window.veylora.workspace.listFiles()
        if (get().roots.length > 0) set({ fileIndex, indexReady: true })
      } catch {
        set({ indexReady: true })
      }
    },
  }
})
