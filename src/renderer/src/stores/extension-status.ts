import { create } from 'zustand'

export interface ExtensionStatusItem {
  id: string
  text: string
  tooltip?: string
  command?: string
  alignment: 'left' | 'right'
  priority: number
  extensionId: string
}

interface ExtensionStatusState {
  items: ExtensionStatusItem[]
  set(item: ExtensionStatusItem & { visible: boolean }): void
  remove(id: string): void
  clear(): void
}

export const useExtensionStatusStore = create<ExtensionStatusState>((set) => ({
  items: [],
  set(item) {
    set((state) => {
      const next = state.items.filter((entry) => entry.id !== item.id)
      if (item.visible && item.text.trim()) {
        next.push({
          id: item.id,
          text: item.text,
          tooltip: item.tooltip,
          command: item.command,
          alignment: item.alignment,
          priority: item.priority,
          extensionId: item.extensionId,
        })
      }
      next.sort((a, b) => a.priority - b.priority || a.text.localeCompare(b.text))
      return { items: next }
    })
  },
  remove(id) {
    set((state) => ({ items: state.items.filter((entry) => entry.id !== id) }))
  },
  clear() {
    set({ items: [] })
  },
}))
