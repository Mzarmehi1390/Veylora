import { create } from 'zustand'
import type { TerminalInfo, TerminalProfile } from '@shared/types'

interface TerminalStore {
  sessions: TerminalInfo[]
  activeId: string | null
  splitId: string | null
  counter: number
  creating: boolean
  profiles: TerminalProfile[]
  profilesLoaded: boolean
  ensure(cwd: string): Promise<string | null>
  create(cwd: string, profile?: TerminalProfile): Promise<string | null>
  split(cwd: string): Promise<string | null>
  close(id: string): void
  setActive(id: string): void
  clearAll(): void
  loadProfiles(): Promise<TerminalProfile[]>
}

export const useTerminalStore = create<TerminalStore>((set, get) => ({
  sessions: [],
  activeId: null,
  splitId: null,
  counter: 0,
  creating: false,
  profiles: [],
  profilesLoaded: false,

  async loadProfiles() {
    if (get().profilesLoaded) return get().profiles
    try {
      const profiles = await window.veylora.terminal.profiles()
      set({ profiles, profilesLoaded: true })
      return profiles
    } catch {
      set({ profilesLoaded: true })
      return []
    }
  },

  async ensure(cwd) {
    const { sessions, activeId } = get()
    if (sessions.length > 0) {
      const active = sessions.find((session) => session.id === activeId) ?? sessions[0]
      set({ activeId: active.id })
      return active.id
    }
    return get().create(cwd)
  },

  async create(cwd, profile) {
    if (get().creating) return get().activeId
    set({ creating: true })
    try {
      const info = await window.veylora.terminal.create({
        cwd,
        cols: 100,
        rows: 30,
        shell: profile?.shell,
        args: profile?.args,
        name: profile?.label,
        profileId: profile?.id,
      })
      const counter = get().counter + 1
      set({
        sessions: [...get().sessions, info],
        activeId: info.id,
        counter,
      })
      return info.id
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const { notify } = await import('./notifications')
      notify.error(`Unable to start terminal: ${message}`, 'Terminal')
      return null
    } finally {
      set({ creating: false })
    }
  },

  close(id) {
    window.veylora.terminal.kill(id)
    terminalBuffers.delete(id)
    const next = get().sessions.filter((session) => session.id !== id)
    const activeId = get().activeId === id ? (next[next.length - 1]?.id ?? null) : get().activeId
    const splitId = get().splitId === id ? null : get().splitId
    set({ sessions: next, activeId, splitId })
  },

  async split(cwd) {
    const state = get()
    if (state.splitId) {
      set({ splitId: null })
      return state.activeId
    }
    if (state.sessions.length === 0) {
      const id = await get().create(cwd)
      if (id) set({ splitId: id })
      return id
    }
    const first = state.activeId ?? state.sessions[0].id
    let second = state.sessions.find((session) => session.id !== first)?.id ?? null
    if (!second) {
      const active = state.sessions.find((session) => session.id === first)
      const profile = active ? profileFromSession(state.profiles, active) : undefined
      second = await get().create(cwd, profile)
    }
    if (!second) return null
    set({ activeId: first, splitId: second })
    return second
  },

  setActive(id) {
    const { splitId, activeId } = get()
    if (splitId && id === splitId) {
      set({ activeId: splitId, splitId: activeId })
      return
    }
    set({ activeId: id })
  },

  clearAll() {
    for (const session of get().sessions) window.veylora.terminal.kill(session.id)
    terminalBuffers.clear()
    set({ sessions: [], activeId: null, splitId: null })
  },
}))

function profileFromSession(
  profiles: TerminalProfile[],
  session: TerminalInfo,
): TerminalProfile | undefined {
  if (session.profileId) {
    const match = profiles.find((profile) => profile.id === session.profileId)
    if (match) return match
  }
  // Fall back to reusing the same shell when its profile is unknown.
  return { id: session.shell, label: session.name, shell: session.shell }
}

/**
 * Replays the recent output of a terminal when its view is remounted (for
 * example after splitting or swapping panes), so scrollback is not lost.
 */
const terminalBuffers = new Map<string, string>()
const MAX_REPLAY = 400_000

export function terminalReplayBuffer(id: string): string {
  return terminalBuffers.get(id) ?? ''
}

window.veylora.terminal.onData((id, data) => {
  const next = (terminalBuffers.get(id) ?? '') + data
  terminalBuffers.set(id, next.length > MAX_REPLAY ? next.slice(-MAX_REPLAY) : next)
})

window.veylora.terminal.onExit((id) => {
  terminalBuffers.delete(id)
  const state = useTerminalStore.getState()
  if (!state.sessions.some((session) => session.id === id)) return
  const next = state.sessions.filter((session) => session.id !== id)
  useTerminalStore.setState({
    sessions: next,
    activeId: state.activeId === id ? (next[next.length - 1]?.id ?? null) : state.activeId,
    splitId: state.splitId === id ? null : state.splitId,
  })
})
