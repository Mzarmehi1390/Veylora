import { create } from 'zustand'
import type { TaskDefinition, TaskEvent, TaskProblem, TaskRunInfo } from '@shared/types'
import { useProblemsStore } from './problems'

export interface TaskOutputLine {
  id: number
  text: string
  kind: 'info' | 'error'
}

interface TasksState {
  tasks: TaskDefinition[]
  loading: boolean
  runs: TaskRunInfo[]
  activeRunId: string | null
  output: Record<string, TaskOutputLine[]>
  problems: TaskProblem[]
  load(force?: boolean): Promise<void>
  run(taskId: string): Promise<void>
  runLabel(label: string): Promise<void>
  terminate(runId: string): void
  setActiveRun(runId: string | null): void
  clearOutput(): void
  applyEvent(event: TaskEvent): void
}

const MAX_OUTPUT = 6000
let lineCounter = 0

const ANSI = /\u001b\[[0-9;]*m/g

export const useTasksStore = create<TasksState>((set, get) => ({
  tasks: [],
  loading: false,
  runs: [],
  activeRunId: null,
  output: {},
  problems: [],

  async load(force = false) {
    set({ loading: true })
    try {
      const tasks = await window.veylora.tasks.list(force)
      set({ tasks, loading: false })
    } catch {
      set({ loading: false })
    }
  },

  async run(taskId) {
    const info = await window.veylora.tasks.run(taskId).catch(() => null)
    if (info) set({ activeRunId: info.id })
  },

  async runLabel(label) {
    const info = await window.veylora.tasks.runLabel(label).catch(() => null)
    if (info) set({ activeRunId: info.id })
  },

  terminate(runId) {
    void window.veylora.tasks.terminate(runId)
  },

  setActiveRun(runId) {
    set({ activeRunId: runId })
  },

  clearOutput() {
    set({ output: {}, problems: [] })
    useProblemsStore.getState().setTaskProblems([])
  },

  applyEvent(event) {
    const state = get()
    switch (event.type) {
      case 'started': {
        set({ runs: [...state.runs.filter((run) => run.id !== event.run.id), event.run], activeRunId: event.run.id })
        break
      }
      case 'output': {
        const existing = state.output[event.runId] ?? []
        const lines: TaskOutputLine[] = []
        for (const raw of event.text.split(/\r?\n/)) {
          const text = raw.replace(ANSI, '')
          if (text === '' && lines.length === 0) continue
          lines.push({
            id: ++lineCounter,
            text,
            kind: /\b(error|failed|✗)\b|error/i.test(text) ? 'error' : 'info',
          })
        }
        const combined = [...existing, ...lines]
        set({
          output: {
            ...state.output,
            [event.runId]: combined.length > MAX_OUTPUT ? combined.slice(combined.length - MAX_OUTPUT) : combined,
          },
        })
        break
      }
      case 'problems': {
        const problems = event.problems
        set({ problems })
        useProblemsStore.getState().setTaskProblems(
          problems.map((problem) => ({
            id: `task:${problem.path}:${problem.line}:${problem.column}:${problem.message}`,
            path: problem.path,
            message: problem.message,
            line: problem.line,
            column: problem.column,
            severity: problem.severity,
            source: problem.source ?? 'task',
          })),
        )
        break
      }
      case 'exited': {
        set({
          runs: state.runs.map((run) =>
            run.id === event.runId
              ? { ...run, state: event.failed ? 'failed' : 'exited', exitCode: event.exitCode }
              : run,
          ),
        })
        break
      }
      default:
        break
    }
  },
}))

export function initTasksRuntime(): () => void {
  void useTasksStore.getState().load()
  return window.veylora.tasks.onEvent((event) => useTasksStore.getState().applyEvent(event))
}
