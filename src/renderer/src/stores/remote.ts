import { create } from 'zustand'
import type { RemoteProfile, RemoteProfileInput, RemoteStatus } from '@shared/types'
import { notify } from './notifications'
import { useWorkspaceStore } from './workspace'
import { useGitStore } from './git'
import { sameWorkspacePath } from '../lib/workspace-roots'

interface RemoteStore {
  profiles: RemoteProfile[]
  status: RemoteStatus
  loading: boolean
  busy: boolean
  error: string | null
  load(): Promise<void>
  saveProfile(input: RemoteProfileInput): Promise<RemoteProfile | null>
  deleteProfile(id: string): Promise<void>
  connect(profileId: string, path?: string): Promise<boolean>
  disconnect(): Promise<void>
  reconnect(): Promise<void>
  setStatus(status: RemoteStatus): void
}

const DISCONNECTED: RemoteStatus = { state: 'disconnected', reconnecting: false }

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function reloadRemoteWorkspace(status: RemoteStatus): Promise<void> {
  const root = status.root
  if (!root) return
  const workspace = useWorkspaceStore.getState()
  const knownRoot = workspace.roots.some((entry) => sameWorkspacePath(entry.path, root))
  if (workspace.root !== root && !knownRoot) {
    await workspace.open(root)
  } else {
    void workspace.refreshIndex()
  }
  void import('../lib/lsp-runtime')
    .then((module) => module.reconnectLspRuntime())
    .catch(() => undefined)
  void useGitStore.getState().refresh()
  notify.success('SSH connection restored. Remote workspace reloaded.', 'Remote SSH')
}

export const useRemoteStore = create<RemoteStore>((set, get) => ({
  profiles: [],
  status: DISCONNECTED,
  loading: false,
  busy: false,
  error: null,

  async load() {
    set({ loading: true })
    try {
      const [profiles, status] = await Promise.all([
        window.veylora.remote.profiles(),
        window.veylora.remote.status(),
      ])
      set({ profiles, status })
    } catch (error) {
      set({ error: messageOf(error) })
    } finally {
      set({ loading: false })
    }
  },

  async saveProfile(input) {
    set({ error: null })
    try {
      const profile = await window.veylora.remote.saveProfile(input)
      await get().load()
      return profile
    } catch (error) {
      const message = messageOf(error)
      set({ error: message })
      notify.error(message, 'Remote SSH')
      return null
    }
  },

  async deleteProfile(id) {
    set({ error: null })
    try {
      await window.veylora.remote.deleteProfile(id)
      await get().load()
    } catch (error) {
      const message = messageOf(error)
      set({ error: message })
      notify.error(message, 'Remote SSH')
    }
  },

  async connect(profileId, path) {
    set({ busy: true, error: null })
    try {
      const root = await window.veylora.remote.connect(profileId, path)
      const opened = await useWorkspaceStore.getState().open(root)
      await get().load()
      if (opened) {
        void useGitStore.getState().refresh()
        void import('../lib/lsp-runtime')
          .then((module) => module.reconnectLspRuntime())
          .catch(() => undefined)
      }
      return opened
    } catch (error) {
      const message = messageOf(error)
      set({ error: message })
      notify.error(message, 'Remote SSH')
      await get().load()
      return false
    } finally {
      set({ busy: false })
    }
  },

  async disconnect() {
    set({ busy: true })
    try {
      await window.veylora.remote.disconnect()
      await get().load()
    } catch (error) {
      set({ error: messageOf(error) })
    } finally {
      set({ busy: false })
    }
  },

  async reconnect() {
    set({ busy: true, error: null })
    try {
      const status = await window.veylora.remote.reconnect()
      set({ status })
      await reloadRemoteWorkspace(status)
    } catch (error) {
      const message = messageOf(error)
      set({ error: message })
      notify.error(message, 'Remote SSH')
      await get().load()
    } finally {
      set({ busy: false })
    }
  },

  setStatus(status) {
    const previous = get().status
    set({ status })
    if (status.reconnected && status.root) {
      void reloadRemoteWorkspace(status)
      return
    }
    if (
      status.state === 'reconnecting' &&
      previous.state === 'connected' &&
      previous.root === status.root
    ) {
      notify.warning('SSH connection lost. Reconnecting…', 'Remote SSH')
    }
  },
}))

let statusUnsubscribe: (() => void) | null = null

export function initRemoteRuntime(): () => void {
  if (!statusUnsubscribe) {
    statusUnsubscribe = window.veylora.remote.onStatus((status) => {
      useRemoteStore.getState().setStatus(status)
    })
  }
  void useRemoteStore.getState().load()
  return () => {
    statusUnsubscribe?.()
    statusUnsubscribe = null
  }
}
