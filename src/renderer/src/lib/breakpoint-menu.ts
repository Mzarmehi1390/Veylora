import { notify } from '../stores/notifications'
import { useDebugStore } from '../stores/debug'
import { promptDialog, useUiStore, type ContextItem } from '../stores/ui'

const HIT_CONDITION_PATTERN = /^(>=|<=|==|!=|>|<|%|=)?\s*\d+$/

/**
 * Opens the breakpoint context menu used by the editor gutter and the Run and
 * Debug view. It exposes conditional breakpoints, hit counts and logpoints.
 */
export function openBreakpointMenu(path: string, line: number, x: number, y: number): void {
  const breakpoint = (useDebugStore.getState().breakpoints[path] ?? []).find(
    (item) => item.line === line,
  )
  const items: ContextItem[] = []

  if (!breakpoint) {
    items.push(
      {
        label: 'Add Breakpoint',
        icon: 'codicon-debug-breakpoint',
        action: () => useDebugStore.getState().toggleBreakpoint(path, line),
      },
      {
        label: 'Add Conditional Breakpoint…',
        icon: 'codicon-debug-breakpoint-conditional',
        action: () => editBreakpointCondition(path, line),
      },
      {
        label: 'Add Logpoint…',
        icon: 'codicon-debug-console',
        action: () => editBreakpointLogMessage(path, line),
      },
    )
  } else {
    items.push(
      {
        label: 'Edit Condition…',
        icon: 'codicon-edit',
        action: () => editBreakpointCondition(path, line),
      },
      {
        label: 'Edit Hit Count…',
        icon: 'codicon-symbol-numeric',
        action: () => editBreakpointHitCount(path, line),
      },
      {
        label: breakpoint.logMessage ? 'Edit Log Message…' : 'Add Log Message…',
        icon: 'codicon-comment',
        action: () => editBreakpointLogMessage(path, line),
      },
      { separator: true },
      {
        label: breakpoint.enabled === false ? 'Enable Breakpoint' : 'Disable Breakpoint',
        icon: breakpoint.enabled === false ? 'codicon-debug-breakpoint' : 'codicon-circle-slash',
        action: () =>
          useDebugStore
            .getState()
            .updateBreakpoint(path, line, { enabled: breakpoint.enabled === false }),
      },
      {
        label: 'Remove Breakpoint',
        icon: 'codicon-close',
        danger: true,
        action: () => useDebugStore.getState().removeBreakpoint(path, line),
      },
      { separator: true },
      {
        label: 'Remove All Breakpoints',
        icon: 'codicon-clear-all',
        danger: true,
        action: () => useDebugStore.getState().clearBreakpoints(),
      },
    )
  }

  useUiStore.getState().openContextMenu(x, y, items)
}

export async function editBreakpointCondition(path: string, line: number): Promise<void> {
  const breakpoint = (useDebugStore.getState().breakpoints[path] ?? []).find(
    (item) => item.line === line,
  )
  const value = await promptDialog({
    title: breakpoint ? 'Breakpoint Condition' : 'Conditional Breakpoint',
    message: 'The debugger pauses only when this expression is truthy.',
    value: breakpoint?.condition ?? '',
    placeholder: 'e.g. user.id === 42',
    confirmLabel: breakpoint ? 'Set Condition' : 'Add Breakpoint',
  })
  if (value === null) return
  if (breakpoint) {
    await useDebugStore
      .getState()
      .updateBreakpoint(path, line, { condition: value.trim() || undefined })
    return
  }
  await addBreakpoint(path, line, { condition: value.trim() || undefined })
}

export async function editBreakpointHitCount(path: string, line: number): Promise<void> {
  const breakpoint = (useDebugStore.getState().breakpoints[path] ?? []).find(
    (item) => item.line === line,
  )
  if (!breakpoint) return
  const value = await promptDialog({
    title: 'Breakpoint Hit Count',
    message:
      'Pause only after the breakpoint is hit a number of times. Supports =N, >N, >=N, <N, <=N, !=N and %N.',
    value: breakpoint.hitCondition ?? '',
    placeholder: 'e.g. >= 5',
    confirmLabel: 'Set Hit Count',
  })
  if (value === null) return
  const trimmed = value.trim()
  if (trimmed && !HIT_CONDITION_PATTERN.test(trimmed)) {
    notify.warning('Invalid hit count. Use a number such as 5 or >= 5.', 'Debug')
    return
  }
  await useDebugStore.getState().updateBreakpoint(path, line, { hitCondition: trimmed || undefined })
}

export async function editBreakpointLogMessage(path: string, line: number): Promise<void> {
  const breakpoint = (useDebugStore.getState().breakpoints[path] ?? []).find(
    (item) => item.line === line,
  )
  const value = await promptDialog({
    title: breakpoint ? 'Logpoint Message' : 'Add Logpoint',
    message:
      'Logpoints print a message to the Debug Console instead of pausing. Use {expression} to interpolate values.',
    value: breakpoint?.logMessage ?? '',
    placeholder: 'e.g. value of x is {x}',
    confirmLabel: breakpoint ? 'Set Log Message' : 'Add Logpoint',
  })
  if (value === null) return
  const trimmed = value.trim()
  if (breakpoint) {
    await useDebugStore.getState().updateBreakpoint(path, line, { logMessage: trimmed || undefined })
    return
  }
  if (!trimmed) return
  await addBreakpoint(path, line, { logMessage: trimmed })
}

async function addBreakpoint(
  path: string,
  line: number,
  extra: { condition?: string; logMessage?: string; hitCondition?: string },
): Promise<void> {
  const store = useDebugStore.getState()
  const list = [...(store.breakpoints[path] ?? []), { path, line, enabled: true, ...extra }].sort(
    (a, b) => a.line - b.line,
  )
  await store.setBreakpointList(path, list)
}
