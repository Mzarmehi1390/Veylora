import { create } from 'zustand'
import type { PerfMark, PerfMetrics, PerfSnapshot } from '@shared/perf'

interface DiagnosticsState {
  snapshot: PerfSnapshot | null
  loading: boolean
  error: string | null
  marks: PerfMark[]
  metrics: PerfMetrics
  recordMark(name: string, rendererMs?: number): void
  recordMetrics(metrics: PerfMetrics): void
  refresh(): Promise<void>
}

export const useDiagnosticsStore = create<DiagnosticsState>((set, get) => ({
  snapshot: null,
  loading: false,
  error: null,
  marks: [],
  metrics: {},

  recordMark(name, rendererMs) {
    set({ marks: [...get().marks, { name, atMs: 0, rendererMs }].slice(-120) })
  },

  recordMetrics(metrics) {
    set({ metrics: { ...get().metrics, ...metrics } })
  },

  async refresh() {
    set({ loading: true, error: null })
    try {
      const snapshot = await window.veylora.performance.snapshot()
      set({ snapshot, loading: false })
    } catch (error) {
      set({
        loading: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  },
}))
