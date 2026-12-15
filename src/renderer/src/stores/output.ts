import { create } from 'zustand'

export type OutputKind = 'info' | 'error' | 'success' | 'command' | 'system'

export interface OutputLine {
  id: number
  text: string
  kind: OutputKind
  time: number
}

interface OutputState {
  lines: OutputLine[]
  append(text: string, kind?: OutputKind): void
  clear(): void
}

const MAX_LINES = 4000
let counter = 0

export const useOutputStore = create<OutputState>((set, get) => ({
  lines: [],
  append(text, kind = 'info') {
    const entry: OutputLine = { id: ++counter, text, kind, time: Date.now() }
    const lines = [...get().lines, entry]
    set({ lines: lines.length > MAX_LINES ? lines.slice(lines.length - MAX_LINES) : lines })
  },
  clear() {
    set({ lines: [] })
  },
}))

export function logOutput(text: string, kind: OutputKind = 'info'): void {
  useOutputStore.getState().append(text, kind)
}
