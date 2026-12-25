import { create } from 'zustand'
import { monaco } from '../monaco/runtime'

export type ProblemSeverity = 'error' | 'warning' | 'info' | 'hint'

export interface Problem {
  id: string
  path: string
  message: string
  detail?: string
  line: number
  column: number
  severity: ProblemSeverity
  source?: string
}

interface ProblemsState {
  items: Problem[]
  taskProblems: Problem[]
  refresh(): void
  setTaskProblems(problems: Problem[]): void
}

function severityOf(value: number): ProblemSeverity {
  if (value === monaco.MarkerSeverity.Error) return 'error'
  if (value === monaco.MarkerSeverity.Warning) return 'warning'
  if (value === monaco.MarkerSeverity.Info) return 'info'
  return 'hint'
}

export const useProblemsStore = create<ProblemsState>((set, get) => ({
  items: [],
  taskProblems: [],
  setTaskProblems(problems) {
    set({ taskProblems: problems })
    get().refresh()
  },
  refresh() {
    const markers = monaco.editor.getModelMarkers({})
    const items: Problem[] = []
    for (const marker of markers) {
      const resource = marker.resource
      if (!resource) continue
      const path = resource.scheme === 'file' ? resource.fsPath : resource.toString()
      items.push({
        id: `${path}:${marker.startLineNumber}:${marker.startColumn}:${marker.message}`,
        path,
        message: marker.message,
        line: marker.startLineNumber,
        column: marker.startColumn,
        severity: severityOf(marker.severity),
        source: marker.source,
      })
    }
    const seen = new Set(items.map((item) => item.id))
    for (const problem of get().taskProblems) {
      if (seen.has(problem.id)) continue
      items.push(problem)
    }
    items.sort((a, b) => {
      if (a.path !== b.path) return a.path.localeCompare(b.path)
      if (a.line !== b.line) return a.line - b.line
      return a.column - b.column
    })
    set({ items })
  },
}))

let timer: ReturnType<typeof setTimeout> | null = null

function scheduleRefresh(): void {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    useProblemsStore.getState().refresh()
  }, 140)
}

let markersAttached = false

/** Subscribes to Monaco marker changes once the editor bundle is loaded. */
export function attachMarkerListener(): void {
  if (markersAttached) return
  markersAttached = true
  try {
    monaco.editor.onDidChangeMarkers(() => scheduleRefresh())
  } catch {
    markersAttached = false
  }
}
