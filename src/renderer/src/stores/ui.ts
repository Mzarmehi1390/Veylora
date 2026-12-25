import { create } from 'zustand'

export interface QuickPickItem {
  id: string
  label: string
  description?: string
  detail?: string
  icon?: string
  group?: string
  keybinding?: string
  disabled?: boolean
  run: () => unknown
}

export interface QuickPickConfig {
  placeholder: string
  items?: QuickPickItem[]
  getItems?: (query: string) => Promise<QuickPickItem[]> | QuickPickItem[]
  emptyText?: string
  footer?: string
  onResolve?: (item: QuickPickItem | null) => void
}

export interface ContextItem {
  label?: string
  icon?: string
  shortcut?: string
  action?: () => void | Promise<void>
  danger?: boolean
  disabled?: boolean
  separator?: boolean
}

export interface ModalConfig {
  kind: 'confirm' | 'prompt'
  title: string
  message?: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  inputValue?: string
  inputPlaceholder?: string
}

interface UiState {
  quickPick: QuickPickConfig | null
  contextMenu: { x: number; y: number; items: ContextItem[] } | null
  modal: ModalConfig | null
  aboutOpen: boolean
  shortcutsOpen: boolean
  diagnosticsOpen: boolean
  openQuickPick(config: QuickPickConfig): void
  closeQuickPick(): void
  resolveQuickPick(item: QuickPickItem | null): void
  openContextMenu(x: number, y: number, items: ContextItem[]): void
  closeContextMenu(): void
  openAbout(): void
  closeAbout(): void
  openShortcuts(): void
  closeShortcuts(): void
  openDiagnostics(): void
  closeDiagnostics(): void
  resolveModal(result: string | boolean | null): void
}

let modalResolver: ((value: string | boolean | null) => void) | null = null

export const useUiStore = create<UiState>((set, get) => ({
  quickPick: null,
  contextMenu: null,
  modal: null,
  aboutOpen: false,
  shortcutsOpen: false,
  diagnosticsOpen: false,
  openQuickPick(config) {
    set({ quickPick: config })
  },
  closeQuickPick() {
    const current = get().quickPick
    set({ quickPick: null })
    current?.onResolve?.(null)
  },
  resolveQuickPick(item) {
    const current = get().quickPick
    set({ quickPick: null })
    current?.onResolve?.(item)
  },
  openContextMenu(x, y, items) {
    set({ contextMenu: { x, y, items } })
  },
  closeContextMenu() {
    set({ contextMenu: null })
  },
  openAbout() {
    set({ aboutOpen: true })
  },
  closeAbout() {
    set({ aboutOpen: false })
  },
  openShortcuts() {
    set({ shortcutsOpen: true })
  },
  closeShortcuts() {
    set({ shortcutsOpen: false })
  },
  openDiagnostics() {
    set({ diagnosticsOpen: true })
  },
  closeDiagnostics() {
    set({ diagnosticsOpen: false })
  },
  resolveModal(result) {
    set({ modal: null })
    const resolver = modalResolver
    modalResolver = null
    resolver?.(result)
  },
}))

export function confirmDialog(options: {
  title: string
  message?: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
}): Promise<boolean> {
  return new Promise((resolve) => {
    modalResolver = (value) => resolve(value === true)
    useUiStore.setState({
      modal: {
        kind: 'confirm',
        title: options.title,
        message: options.message,
        confirmLabel: options.confirmLabel ?? 'OK',
        cancelLabel: options.cancelLabel ?? 'Cancel',
        danger: options.danger,
      },
    })
  })
}

export function promptDialog(options: {
  title: string
  message?: string
  value?: string
  placeholder?: string
  confirmLabel?: string
}): Promise<string | null> {
  return new Promise((resolve) => {
    modalResolver = (value) => resolve(typeof value === 'string' ? value : null)
    useUiStore.setState({
      modal: {
        kind: 'prompt',
        title: options.title,
        message: options.message,
        inputValue: options.value ?? '',
        inputPlaceholder: options.placeholder,
        confirmLabel: options.confirmLabel ?? 'OK',
        cancelLabel: 'Cancel',
      },
    })
  })
}
