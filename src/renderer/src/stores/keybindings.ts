import { create } from 'zustand'

/**
 * User keybinding overrides. Keys are command ids; values are normalized
 * key combinations, or an empty string when the command has been unbound.
 *
 * Stored in localStorage so overrides survive restarts without needing the
 * main process. The same structure maps cleanly onto `keybindings.json`.
 */
const STORAGE_KEY = 'veylora.keybindings'

function loadOverrides(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    const result: Record<string, string> = {}
    for (const [command, combo] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof combo === 'string') result[command] = combo
    }
    return result
  } catch {
    return {}
  }
}

function persist(overrides: Record<string, string>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides))
  } catch {
    /* Storage may be unavailable in restricted contexts. */
  }
}

interface KeybindingsStore {
  overrides: Record<string, string>
  recording: boolean
  setOverride(commandId: string, combo: string): void
  removeOverride(commandId: string): void
  clearOverrides(): void
  beginRecording(): void
  endRecording(): void
}

export const useKeybindingsStore = create<KeybindingsStore>((set, get) => ({
  overrides: loadOverrides(),
  recording: false,

  setOverride(commandId, combo) {
    const overrides = { ...get().overrides, [commandId]: combo }
    persist(overrides)
    set({ overrides })
  },

  removeOverride(commandId) {
    if (!(commandId in get().overrides)) return
    const overrides = { ...get().overrides }
    delete overrides[commandId]
    persist(overrides)
    set({ overrides })
  },

  clearOverrides() {
    persist({})
    set({ overrides: {} })
  },

  beginRecording() {
    set({ recording: true })
  },

  endRecording() {
    set({ recording: false })
  },
}))

export function isRecordingKeybinding(): boolean {
  return useKeybindingsStore.getState().recording
}
