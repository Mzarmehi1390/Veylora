import { create } from 'zustand'
import type { LocalHistoryEntry } from '@shared/types'
import { markSaved, setModelContent } from '../monaco/model-registry'
import { useFilesStore } from './files'
import { notify } from './notifications'

interface HistoryState {
  path: string | null
  entries: LocalHistoryEntry[]
  loading: boolean
  load(path: string | null, silent?: boolean): Promise<void>
  remove(id: string): Promise<void>
  clear(): Promise<void>
  restore(id: string): Promise<boolean>
  showDiff(id: string): Promise<void>
}

export const useHistoryStore = create<HistoryState>((set, get) => ({
  path: null,
  entries: [],
  loading: false,

  async load(path, silent = false) {
    if (!path || path.startsWith('untitled:')) {
      set({ path: null, entries: [], loading: false })
      return
    }
    if (!silent) set({ loading: true })
    try {
      const entries = await window.veylora.history.list(path)
      set({ path, entries, loading: false })
    } catch (error) {
      if (!silent) {
        notify.error(
          `Unable to load local history: ${error instanceof Error ? error.message : String(error)}`,
          'Timeline',
        )
      }
      set({ path, entries: [], loading: false })
    }
  },

  async remove(id) {
    const path = get().path
    if (!path) return
    await window.veylora.history.delete(path, id).catch(() => undefined)
    set({ entries: get().entries.filter((entry) => entry.id !== id) })
  },

  async clear() {
    const path = get().path
    if (!path) return
    await window.veylora.history.clear(path).catch(() => undefined)
    set({ entries: [] })
  },

  async restore(id) {
    const path = get().path
    if (!path) return false
    try {
      const content = await window.veylora.history.restore(path, id)
      setModelContent(path, content, true)
      markSaved(path)
      useFilesStore.getState().markDirty(path, false)
      await get().load(path, true)
      notify.success('Restored the selected local history entry.', 'Timeline')
      return true
    } catch (error) {
      notify.error(
        `Unable to restore the local history entry: ${error instanceof Error ? error.message : String(error)}`,
        'Timeline',
      )
      return false
    }
  },

  async showDiff(id) {
    const path = get().path
    if (!path) return
    try {
      const original = await window.veylora.history.read(path, id)
      const entry = get().entries.find((item) => item.id === id)
      const label = entry ? `Local History — ${formatWhen(entry.timestamp)}` : 'Local History'
      await useFilesStore.getState().openTextDiff(path, original, label)
    } catch (error) {
      notify.error(
        `Unable to open the local history diff: ${error instanceof Error ? error.message : String(error)}`,
        'Timeline',
      )
    }
  },
}))

export function formatWhen(timestamp: number): string {
  const now = Date.now()
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000))
  if (seconds < 60) return 'just now'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days} day${days === 1 ? '' : 's'} ago`
  return new Date(timestamp).toLocaleString()
}

export function fullWhen(timestamp: number): string {
  return new Date(timestamp).toLocaleString()
}
