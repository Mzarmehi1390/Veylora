import budgetsFile from './perf-budgets.json'

/**
 * Performance budgets measured by the app, the diagnostics panel, the CI
 * budget check and the benchmark script. The JSON file is the single source
 * of truth and is also embedded into the Rust core.
 */
export interface PerformanceWorkload {
  largeFileMb: number
  largeFileLines: number
  workspaceFiles: number
  workspaceFileLines: number
  searchQuery: string
}

export interface PerformanceBudgets {
  coldStartMs: number
  idleMemoryMb: number
  installerSizeMb: number
  rendererInitialJsKb: number
  largeFileOpenMs: number
  workspaceSearchMs: number
  workload: PerformanceWorkload
}

export const PERF_BUDGETS = budgetsFile as unknown as PerformanceBudgets

export interface PerfMark {
  name: string
  atMs: number
  rendererMs?: number
}

export type PerfProcessRole = 'core' | 'ui' | 'extensions' | 'language-servers' | 'terminals' | 'other'

export interface PerfProcess {
  pid: number
  name: string
  role: PerfProcessRole
  memoryMb: number
}

export interface PerfMemory {
  totalMb: number
  coreMb: number
  uiMb: number
  extensionsMb: number
  languageServersMb: number
  terminalsMb: number
  otherMb: number
  processCount: number
  processes: PerfProcess[]
}

export interface PerfServiceStatus {
  name: string
  running: boolean
  detail: string
}

export interface PerfMetrics {
  largeFileOpenMs?: number
  largeFileSizeMb?: number
  largeFilePath?: string
  workspaceSearchMs?: number
  workspaceSearchFiles?: number
  workspaceSearchMatches?: number
}

export interface PerfStartup {
  windowCreatedMs?: number
  pageLoadedMs?: number
  interactiveMs?: number
  marks: PerfMark[]
}

export interface PerfSnapshot {
  timestamp: number
  version: string
  platform: string
  startup: PerfStartup
  memory: PerfMemory
  services: PerfServiceStatus[]
  metrics: PerfMetrics
  budgets: PerformanceBudgets
  installerSizeMb: number | null
  workspaceRoot: string | null
}

export interface PerformanceReport extends PerfSnapshot {
  benchmark: boolean
  passed: Record<string, boolean>
  coldStartMs: number | null
  idleMemoryMb: number
  largeFileOpenMs: number | null
  workspaceSearchMs: number | null
}
