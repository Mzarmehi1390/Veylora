import { create } from 'zustand'
import type { TestControllerSnapshot, TestEvent, TestItemSnapshot, TestRunProfileSnapshot } from '@shared/types'
import { notify } from './notifications'

export interface TestOutputLine {
  id: number
  text: string
}

export interface TestRunSummary {
  passed: number
  failed: number
  skipped: number
}

interface TestRunInfo {
  controllerId: string
  profileId: string
  startedAt: number
}

interface TestsState {
  controllers: TestControllerSnapshot[]
  loading: boolean
  activating: boolean
  activated: boolean
  collapsing: Record<string, boolean>
  runs: Record<string, TestRunInfo>
  lastSummary: TestRunSummary | null
  output: TestOutputLine[]
  load(activate?: boolean): Promise<void>
  refresh(controllerId?: string): Promise<void>
  run(controllerId: string, profileId?: string | null, itemIds?: string[]): Promise<void>
  runAll(): Promise<void>
  cancel(runId: string): void
  toggle(id: string): void
  collapseAll(): void
  clearResults(): void
  clearOutput(): void
  applyEvent(event: TestEvent): void
}

let outputId = 0

export const useTestsStore = create<TestsState>((set, get) => ({
  controllers: [],
  loading: false,
  activating: false,
  activated: false,
  collapsing: {},
  runs: {},
  lastSummary: null,
  output: [],

  async load(activate = false) {
    if (get().loading) return
    set({ loading: true, ...(activate ? { activating: true } : {}) })
    try {
      if (activate && !get().activated) {
        await window.veylora.tests.activate().catch((error) => {
          const message = error instanceof Error ? error.message : String(error)
          notify.error(`Unable to activate testing extensions: ${message}`, 'Testing')
        })
        set({ activated: true })
      }
      const controllers = await window.veylora.tests.snapshot()
      set({ controllers })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      notify.error(`Unable to load tests: ${message}`, 'Testing')
    } finally {
      set({ loading: false, activating: false })
    }
  },

  async refresh(controllerId) {
    set({ loading: true })
    try {
      await window.veylora.tests.refresh(controllerId)
      const controllers = await window.veylora.tests.snapshot()
      set({ controllers, activated: true })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      notify.error(`Unable to refresh tests: ${message}`, 'Testing')
    } finally {
      set({ loading: false })
    }
  },

  async run(controllerId, profileId, itemIds) {
    try {
      await window.veylora.tests.run(controllerId, profileId, itemIds)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      notify.error(`Unable to run tests: ${message}`, 'Testing')
    }
  },

  async runAll() {
    const controllers = get().controllers
    let started = 0
    for (const controller of controllers) {
      const profile = defaultProfile(controller.profiles)
      if (!profile) continue
      started += 1
      await get().run(controller.id, profile.id)
    }
    if (started === 0) notify.info('No test run profiles are registered yet.', 'Testing')
  },

  cancel(runId) {
    window.veylora.tests.cancel(runId)
  },

  toggle(id) {
    const collapsing = { ...get().collapsing }
    if (collapsing[id]) delete collapsing[id]
    else collapsing[id] = true
    set({ collapsing })
  },

  collapseAll() {
    const collapsing: Record<string, boolean> = {}
    const walk = (controllerId: string, items: TestItemSnapshot[]): void => {
      for (const item of items) {
        if (item.children.length > 0) collapsing[`${controllerId}:${item.id}`] = true
        walk(controllerId, item.children)
      }
    }
    for (const controller of get().controllers) walk(controller.id, controller.items)
    set({ collapsing })
  },

  clearResults() {
    const clear = (items: TestItemSnapshot[]): TestItemSnapshot[] =>
      items.map((item) => ({
        ...item,
        status: 'unset',
        duration: undefined,
        message: undefined,
        children: clear(item.children),
      }))
    set({
      controllers: get().controllers.map((controller) => ({
        ...controller,
        items: clear(controller.items),
      })),
      lastSummary: null,
    })
  },

  clearOutput() {
    set({ output: [] })
  },

  applyEvent(event) {
    switch (event.type) {
      case 'snapshot':
        set({ controllers: event.controllers })
        break
      case 'run-started':
        set({
          runs: {
            ...get().runs,
            [event.runId]: {
              controllerId: event.controllerId,
              profileId: event.profileId,
              startedAt: Date.now(),
            },
          },
        })
        appendOutput(set, get, `▶ Starting test run…`)
        break
      case 'run-ended': {
        const runs = { ...get().runs }
        delete runs[event.runId]
        set({
          runs,
          lastSummary: { passed: event.passed, failed: event.failed, skipped: event.skipped },
        })
        const parts = [`${event.passed} passed`]
        if (event.failed > 0) parts.push(`${event.failed} failed`)
        if (event.skipped > 0) parts.push(`${event.skipped} skipped`)
        appendOutput(set, get, `■ Test run finished: ${parts.join(', ')}`)
        if (event.failed > 0) notify.warning(`Test run finished with ${event.failed} failing test(s).`, 'Testing')
        break
      }
      case 'output':
        appendOutput(set, get, event.text)
        break
      case 'error':
        appendOutput(set, get, `✖ ${event.message}`)
        notify.error(event.message, 'Testing')
        break
      default:
        break
    }
  },
}))

function appendOutput(
  set: (partial: Partial<TestsState>) => void,
  get: () => TestsState,
  text: string,
): void {
  if (!text) return
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const additions: TestOutputLine[] = lines.map((line) => ({ id: ++outputId, text: line }))
  set({ output: [...get().output, ...additions].slice(-3000) })
}

export function initTestsRuntime(): () => void {
  const unsubscribe = window.veylora.tests.onEvent((event) => useTestsStore.getState().applyEvent(event))
  void useTestsStore.getState().load(false)
  return unsubscribe
}

export function defaultProfile(profiles: TestRunProfileSnapshot[]): TestRunProfileSnapshot | undefined {
  return (
    profiles.find((profile) => profile.isDefault && profile.kind === 'run') ??
    profiles.find((profile) => profile.kind === 'run') ??
    profiles[0]
  )
}

export function testStatusCounts(controller: TestControllerSnapshot): TestRunSummary {
  const summary: TestRunSummary = { passed: 0, failed: 0, skipped: 0 }
  const walk = (items: TestItemSnapshot[]): void => {
    for (const item of items) {
      if (item.status === 'passed') summary.passed += 1
      else if (item.status === 'failed' || item.status === 'errored') summary.failed += 1
      else if (item.status === 'skipped') summary.skipped += 1
      walk(item.children)
    }
  }
  walk(controller.items)
  return summary
}
