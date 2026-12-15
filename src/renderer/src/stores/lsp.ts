import { create } from 'zustand'
import type { LspServerStatus } from '@shared/types'

interface LspState {
  servers: LspServerStatus[]
  setServers(servers: LspServerStatus[]): void
}

export const useLspStore = create<LspState>((set) => ({
  servers: [],
  setServers(servers) {
    set({ servers })
  },
}))

export function serverForLanguage(language: string): LspServerStatus | undefined {
  return useLspStore.getState().servers.find((server) => server.language === language)
}
