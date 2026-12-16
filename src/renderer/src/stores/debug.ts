import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type {
  DebugBreakpoint,
  DebugEvaluateResult,
  DebugEvent,
  DebugExceptionFilter,
  DebugLaunchConfig,
  DebugScope,
  DebugSessionInfo,
  DebugStackFrame,
  DebugVariable,
} from '@shared/types'
import {
  launchConfigForPath,
  loadLaunchFile,
  resolveLaunchConfig,
  supportsDebugType,
} from '../lib/debug-config'
import { basename } from '../lib/path'
import { useFilesStore } from './files'
import { notify } from './notifications'
import { useTasksStore } from './tasks'
import { useWorkspaceStore } from './workspace'

export type DebugStatus = 'idle' | 'starting' | 'running' | 'paused'

export interface DebugOutputLine {
  id: number
  text: string
  kind: 'stdout' | 'stderr' | 'console' | 'input' | 'result' | 'error' | 'info'
}

export interface WatchResult {
  value: string
  error: boolean
}

interface DebugState {
  session: DebugSessionInfo | null
  status: DebugStatus
  reason: string | null
  frames: DebugStackFrame[]
  breakpoints: Record<string, DebugBreakpoint[]>
  functionBreakpoints: string[]
  exceptionFilters: string[] | null
  exceptionFilterOptions: DebugExceptionFilter[]
  watch: string[]
  watchResults: Record<string, WatchResult>
  scopes: Record<number, DebugScope[]>
  variables: Record<number, DebugVariable[]>
  loadingVariables: Record<number, boolean>
  output: DebugOutputLine[]
  configurations: DebugLaunchConfig[]
  launchFile: string | null
  launchError: string | null
  selectedConfig: string | null
  supportsFunctionBreakpoints: boolean

  loadConfigurations(): Promise<void>
  selectConfig(name: string | null): void
  defaultConfig(): DebugLaunchConfig | null
  start(config?: DebugLaunchConfig): Promise<void>
  startOrContinue(): Promise<void>
  stop(): Promise<void>
  restart(): Promise<void>
  continue(): Promise<void>
  pause(): Promise<void>
  step(kind: 'over' | 'into' | 'out'): Promise<void>
  stepAndFocus(kind: 'over' | 'into' | 'out'): Promise<void>
  toggleBreakpoint(path: string, line: number): void
  setBreakpointList(path: string, breakpoints: DebugBreakpoint[]): Promise<void>
  updateBreakpoint(
    path: string,
    line: number,
    patch: Partial<Omit<DebugBreakpoint, 'path' | 'line'>>,
  ): Promise<void>
  addFunctionBreakpoint(name: string): Promise<void>
  removeFunctionBreakpoint(name: string): Promise<void>
  clearFunctionBreakpoints(): Promise<void>
  removeBreakpoint(path: string, line: number): void
  clearBreakpoints(): void
  setExceptionFilters(filters: string[]): Promise<void>
  loadScopes(frameId: number): Promise<void>
  loadVariables(reference: number): Promise<void>
  evaluate(expression: string, frameId?: number): Promise<DebugEvaluateResult>
  addWatch(expression: string): Promise<void>
  removeWatch(expression: string): Promise<void>
  refreshWatch(): Promise<void>
  openFrame(frame: DebugStackFrame): void
  applyEvent(event: DebugEvent): void
  clearConsole(): void
}

const MAX_OUTPUT = 5000
let outputCounter = 0

function line(text: string, kind: DebugOutputLine['kind']): DebugOutputLine {
  return { id: ++outputCounter, text, kind }
}

function statusFor(session: DebugSessionInfo): DebugStatus {
  if (session.state === 'starting') return 'starting'
  if (session.state === 'paused') return 'paused'
  return 'running'
}

export const useDebugStore = create<DebugState>()(
  persist(
    (set, get) => ({
      session: null,
      status: 'idle',
      reason: null,
      frames: [],
      breakpoints: {},
      functionBreakpoints: [],
      exceptionFilters: null,
      exceptionFilterOptions: [],
      watch: [],
      watchResults: {},
      scopes: {},
      variables: {},
      loadingVariables: {},
      output: [],
      configurations: [],
      launchFile: null,
      launchError: null,
      selectedConfig: null,
      supportsFunctionBreakpoints: true,

      async loadConfigurations() {
        const root = useWorkspaceStore.getState().root
        const result = await loadLaunchFile(root)
        const selected = get().selectedConfig
        const keep = selected && result.configs.some((config) => config.name === selected) ? selected : null
        set({
          configurations: result.configs,
          launchFile: result.file,
          launchError: result.error,
          selectedConfig: keep ?? result.configs[0]?.name ?? null,
        })
      },

      selectConfig(name) {
        set({ selectedConfig: name })
      },

      defaultConfig() {
        const state = get()
        const root = useWorkspaceStore.getState().root
        const active = useFilesStore.getState().active
        if (state.selectedConfig) {
          const selected = state.configurations.find((config) => config.name === state.selectedConfig)
          if (selected) return resolveLaunchConfig(selected, root, active)
        }
        const generated = launchConfigForPath(active)
        if (generated) return generated
        const first = state.configurations[0]
        return first ? resolveLaunchConfig(first, root, active) : null
      },

      async start(config) {
        if (get().status !== 'idle') return
        const target = config ?? get().defaultConfig()
        if (!target) {
          notify.warning(
            'No launch configuration is available. Open a JavaScript file or create .vscode/launch.json.',
            'Debug',
          )
          return
        }
        if (!supportsDebugType(target)) {
          notify.error(
            `No debug adapter is configured for "${target.type}". Add "debugServer" or "adapterCommand" to the launch configuration, or use the built-in Node.js and Python debuggers.`,
            'Debug',
          )
          return
        }
        const root = useWorkspaceStore.getState().root
        const active = useFilesStore.getState().active
        const resolved = resolveLaunchConfig(target, root, active)
        if (resolved.preLaunchTask) {
          set({ output: [...get().output, line(`Running pre-launch task "${resolved.preLaunchTask}"…`, 'info')] })
          const ready = await runPreLaunchTask(resolved.preLaunchTask)
          if (!ready) return
        }
        const breakpoints = get().breakpoints
        set({
          status: 'starting',
          session: null,
          frames: [],
          reason: null,
          scopes: {},
          variables: {},
          watchResults: {},
          launchError: null,
          output: [line(`Starting ${resolved.name}…`, 'info')],
        })
        try {
          const session = await window.veylora.debug.start(resolved, breakpoints, get().functionBreakpoints)
          set({ session, status: statusFor(session) })
          const filters = get().exceptionFilters
          if (filters) void window.veylora.debug.setExceptionBreakpoints(filters).catch(() => undefined)
          if (statusFor(session) === 'running') {
            set({ output: [...get().output, line(`Debugger attached to ${resolved.name}.`, 'info')] })
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          set({ status: 'idle', session: null, launchError: message })
          notify.error(message, 'Debug')
        }
      },

      async startOrContinue() {
        const status = get().status
        if (status === 'paused') {
          await get().continue()
          return
        }
        if (status === 'idle') await get().start()
      },

      async stop() {
        await window.veylora.debug.stop().catch(() => undefined)
        set({
          status: 'idle',
          session: null,
          frames: [],
          reason: null,
          scopes: {},
          variables: {},
          watchResults: {},
        })
      },

      async restart() {
        set({ status: 'starting', frames: [], scopes: {}, variables: {} })
        try {
          await window.veylora.debug.restart()
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          set({ status: 'idle', session: null })
          notify.error(message, 'Debug')
        }
      },

      async continue() {
        if (get().status !== 'paused') return
        await window.veylora.debug.continue().catch((error) => notify.error(String(error), 'Debug'))
      },

      async pause() {
        if (get().status !== 'running') return
        await window.veylora.debug.pause().catch((error) => notify.error(String(error), 'Debug'))
      },

      async step(kind) {
        if (get().status !== 'paused') return
        await window.veylora.debug.step(kind).catch((error) => notify.error(String(error), 'Debug'))
      },

      async stepAndFocus(kind) {
        await get().step(kind)
      },

      toggleBreakpoint(path, breakpointLine) {
        const current = get().breakpoints[path] ?? []
        const existing = current.find((breakpoint) => breakpoint.line === breakpointLine)
        const next = existing
          ? current.filter((breakpoint) => breakpoint.line !== breakpointLine)
          : [...current, { path, line: breakpointLine, enabled: true }].sort((a, b) => a.line - b.line)
        void get().setBreakpointList(path, next)
      },

      async setBreakpointList(path, breakpoints) {
        set({ breakpoints: { ...get().breakpoints, [path]: breakpoints } })
        if (get().status !== 'idle') {
          await window.veylora.debug.setBreakpoints(path, breakpoints).catch(() => undefined)
        }
      },

      async updateBreakpoint(path, breakpointLine, patch) {
        const current = get().breakpoints[path] ?? []
        const next = current
          .map((breakpoint) =>
            breakpoint.line === breakpointLine
              ? { ...breakpoint, ...patch, path, line: breakpointLine }
              : breakpoint,
          )
          .sort((a, b) => a.line - b.line)
        await get().setBreakpointList(path, next)
      },

      async addFunctionBreakpoint(name) {
        const trimmed = name.trim()
        if (!trimmed) return
        if (get().functionBreakpoints.includes(trimmed)) return
        const next = [...get().functionBreakpoints, trimmed]
        set({ functionBreakpoints: next })
        await window.veylora.debug.setFunctionBreakpoints(next).catch(() => undefined)
      },

      async removeFunctionBreakpoint(name) {
        const next = get().functionBreakpoints.filter((entry) => entry !== name)
        set({ functionBreakpoints: next })
        await window.veylora.debug.setFunctionBreakpoints(next).catch(() => undefined)
      },

      async clearFunctionBreakpoints() {
        set({ functionBreakpoints: [] })
        await window.veylora.debug.setFunctionBreakpoints([]).catch(() => undefined)
      },

      removeBreakpoint(path, breakpointLine) {
        const current = get().breakpoints[path] ?? []
        void get().setBreakpointList(
          path,
          current.filter((breakpoint) => breakpoint.line !== breakpointLine),
        )
      },

      clearBreakpoints() {
        const paths = Object.keys(get().breakpoints)
        set({ breakpoints: {} })
        if (get().status !== 'idle') {
          for (const path of paths) void window.veylora.debug.setBreakpoints(path, []).catch(() => undefined)
        }
      },

      async setExceptionFilters(filters) {
        set({ exceptionFilters: [...filters] })
        await window.veylora.debug.setExceptionBreakpoints(filters).catch(() => undefined)
      },

      async loadScopes(frameId) {
        if (get().scopes[frameId]) return
        const scopes = await window.veylora.debug.scopes(frameId).catch(() => [])
        set({ scopes: { ...get().scopes, [frameId]: scopes } })
      },

      async loadVariables(reference) {
        if (!reference || get().loadingVariables[reference]) return
        set({ loadingVariables: { ...get().loadingVariables, [reference]: true } })
        const variables = await window.veylora.debug.variables(reference).catch(() => [])
        set({
          variables: { ...get().variables, [reference]: variables },
          loadingVariables: { ...get().loadingVariables, [reference]: false },
        })
      },

      async evaluate(expression, frameId) {
        const trimmed = expression.trim()
        if (!trimmed) return { ok: false, value: '' }
        const id = frameId ?? get().frames[0]?.id
        const result = await window.veylora.debug.evaluate(trimmed, id)
        set({
          output: [
            ...get().output,
            line(`> ${trimmed}`, 'input'),
            line(result.ok ? result.value : result.value, result.ok ? 'result' : 'error'),
          ].slice(-MAX_OUTPUT),
        })
        return result
      },

      async addWatch(expression) {
        const trimmed = expression.trim()
        if (!trimmed || get().watch.includes(trimmed)) return
        set({ watch: [...get().watch, trimmed] })
        await get().refreshWatch()
      },

      async removeWatch(expression) {
        set({ watch: get().watch.filter((item) => item !== expression) })
        const results = { ...get().watchResults }
        delete results[expression]
        set({ watchResults: results })
      },

      async refreshWatch() {
        if (get().status !== 'paused') return
        const frameId = get().frames[0]?.id
        const results: Record<string, WatchResult> = {}
        await Promise.all(
          get().watch.map(async (expression) => {
            const result = await window.veylora.debug.evaluate(expression, frameId).catch(() => null)
            results[expression] = result
              ? { value: result.value, error: !result.ok }
              : { value: 'Unable to evaluate.', error: true }
          }),
        )
        set({ watchResults: results })
      },

      openFrame(frame) {
        if (!frame.path) return
        void useFilesStore.getState().open(frame.path, { line: frame.line, column: frame.column })
      },

      applyEvent(event) {
        switch (event.type) {
          case 'state': {
            set({
              session: event.session,
              status: statusFor(event.session),
              supportsFunctionBreakpoints: event.session.supportsFunctionBreakpoints ?? true,
            })
            break
          }
          case 'paused': {
            const top = event.frames[0]
            set({
              status: 'paused',
              frames: event.frames,
              reason: event.description ?? prettifyReason(event.reason),
              scopes: {},
              variables: {},
              watchResults: {},
            })
            const target = event.frames.find((frame) => frame.path)
            if (target) void useFilesStore.getState().open(target.path as string, { line: target.line, column: target.column })
            if (top) void get().loadScopes(top.id)
            void get().refreshWatch()
            break
          }
          case 'resumed': {
            set({ status: 'running', frames: [], reason: null, scopes: {}, variables: {}, watchResults: {} })
            break
          }
          case 'output': {
            const kind: DebugOutputLine['kind'] =
              event.category === 'stdout' ? 'stdout' : event.category === 'stderr' ? 'stderr' : 'console'
            const lines = event.text.split(/\r?\n/).filter((entry, index, all) => entry !== '' || index < all.length - 1)
            if (lines.length === 0) break
            set({ output: [...get().output, ...lines.map((text) => line(text, kind))].slice(-MAX_OUTPUT) })
            break
          }
          case 'breakpoints': {
            const current = get().breakpoints[event.path] ?? []
            const verified = new Map(event.breakpoints.map((breakpoint) => [breakpoint.line, breakpoint]))
            const merged = current.map((breakpoint) => {
              const update = verified.get(breakpoint.line)
              return update ? { ...breakpoint, verified: update.verified } : breakpoint
            })
            set({ breakpoints: { ...get().breakpoints, [event.path]: merged } })
            break
          }
          case 'exceptionFilters': {
            set({ exceptionFilterOptions: event.filters, exceptionFilters: event.active })
            break
          }
          case 'stopped': {
            const wasActive = get().status !== 'idle'
            set({
              status: 'idle',
              session: null,
              frames: [],
              reason: null,
              scopes: {},
              variables: {},
              watchResults: {},
            })
            if (wasActive) {
              set({ output: [...get().output, line('The debug session has ended.', 'info')].slice(-MAX_OUTPUT) })
            }
            break
          }
          case 'error': {
            set({ output: [...get().output, line(event.message, 'error')].slice(-MAX_OUTPUT) })
            notify.error(event.message, 'Debug')
            break
          }
          default:
            break
        }
      },

      clearConsole() {
        set({ output: [] })
      },
    }),
    {
      name: 'veylora-debug',
      partialize: (state) => ({
        breakpoints: state.breakpoints,
        functionBreakpoints: state.functionBreakpoints,
        watch: state.watch,
        selectedConfig: state.selectedConfig,
        exceptionFilters: state.exceptionFilters,
      }),
    },
  ),
)

export function initDebugRuntime(): () => void {
  void useDebugStore.getState().loadConfigurations()
  void window.veylora.debug.session().then((session) => {
    if (!session) return
    useDebugStore.setState({ session, status: statusFor(session) })
  })
  return window.veylora.debug.onEvent((event) => useDebugStore.getState().applyEvent(event))
}

export function breakpointSummary(breakpoints: Record<string, DebugBreakpoint[]>): string {
  const total = Object.values(breakpoints).reduce((count, list) => count + list.length, 0)
  if (total === 1) return '1 breakpoint'
  return `${total} breakpoints`
}

export function breakpointFileLabel(path: string): string {
  return basename(path)
}

async function runPreLaunchTask(label: string): Promise<boolean> {
  const tasks = useTasksStore.getState()
  await tasks.load()
  const definition = useTasksStore.getState().tasks.find((task) => task.label === label)
  if (!definition) {
    notify.error(`The pre-launch task "${label}" was not found.`, 'Debug')
    return false
  }
  await useTasksStore.getState().run(definition.id)
  if (definition.isBackground) {
    await new Promise((resolve) => setTimeout(resolve, 1200))
    return true
  }
  const runId = useTasksStore.getState().activeRunId
  if (!runId) return true
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    const run = useTasksStore.getState().runs.find((item) => item.id === runId)
    if (run && run.state !== 'running') {
      if (run.state === 'failed') {
        notify.error(`The pre-launch task "${label}" failed. Debugging was not started.`, 'Debug')
        return false
      }
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  notify.warning(`The pre-launch task "${label}" is still running. Starting the debugger anyway.`, 'Debug')
  return true
}

function prettifyReason(reason: string): string {
  switch (reason) {
    case 'exception':
      return 'Paused on exception'
    case 'promiseRejection':
      return 'Paused on promise rejection'
    case 'Break on start':
    case 'entry':
      return 'Paused on entry'
    case 'breakpoint':
      return 'Paused on breakpoint'
    case 'step':
      return 'Paused after step'
    case 'debugCommand':
      return 'Paused'
    case 'other':
      return 'Paused'
    default:
      return reason
  }
}
