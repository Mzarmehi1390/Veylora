import { create } from 'zustand'

export type ToastType = 'info' | 'success' | 'warning' | 'error'

export interface Toast {
  id: number
  type: ToastType
  title?: string
  message: string
  action?: { label: string; run: () => void }
}

interface NotificationsState {
  toasts: Toast[]
  push(toast: Omit<Toast, 'id'>, timeout?: number): number
  dismiss(id: number): void
  clear(): void
}

let counter = 0

export const useNotificationsStore = create<NotificationsState>((set, get) => ({
  toasts: [],
  push(toast, timeout = 4200) {
    const id = ++counter
    set({ toasts: [...get().toasts, { ...toast, id }] })
    if (timeout > 0) {
      setTimeout(() => get().dismiss(id), timeout)
    }
    return id
  },
  dismiss(id) {
    set({ toasts: get().toasts.filter((toast) => toast.id !== id) })
  },
  clear() {
    set({ toasts: [] })
  },
}))

export const notify = {
  info: (message: string, title?: string) => useNotificationsStore.getState().push({ type: 'info', message, title }),
  success: (message: string, title?: string) =>
    useNotificationsStore.getState().push({ type: 'success', message, title }),
  warning: (message: string, title?: string) =>
    useNotificationsStore.getState().push({ type: 'warning', message, title }),
  error: (message: string, title?: string) =>
    useNotificationsStore.getState().push({ type: 'error', message, title }, 7000),
}
