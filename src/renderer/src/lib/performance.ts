import type { PerfMetrics } from '@shared/perf'
import { useDiagnosticsStore } from '../stores/diagnostics'

let interactiveSent = false

/** Records a renderer milestone locally and forwards it to the core timeline. */
export function markRenderer(name: string, rendererMs = performance.now()): void {
  useDiagnosticsStore.getState().recordMark(name, rendererMs)
  try {
    window.veylora.performance.mark(name, rendererMs)
  } catch {
    /* Bridge unavailable (e.g. unit tests). */
  }
}

/** Publishes a measured operation (large file open, workspace search) as a metric. */
export function recordPerformanceMetrics(metrics: PerfMetrics): void {
  useDiagnosticsStore.getState().recordMetrics(metrics)
  try {
    window.veylora.performance.reportMetrics(metrics)
  } catch {
    /* Bridge unavailable. */
  }
}

/** Runs a task when the renderer is idle, without blocking startup work. */
export function scheduleIdle(task: () => void, timeout = 1200): () => void {
  let cancelled = false
  const run = (): void => {
    if (!cancelled) task()
  }
  const windowWithIdle = window as Window & {
    requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number
    cancelIdleCallback?: (handle: number) => void
  }
  if (typeof windowWithIdle.requestIdleCallback === 'function') {
    const handle = windowWithIdle.requestIdleCallback(run, { timeout })
    return () => {
      cancelled = true
      windowWithIdle.cancelIdleCallback?.(handle)
    }
  }
  const handle = setTimeout(run, 0)
  return () => {
    cancelled = true
    clearTimeout(handle)
  }
}

/**
 * Reports the moment the shell is painted and responsive as the interactive
 * milestone the cold-start budget is measured against.
 */
export function initPerformanceTracking(): void {
  markRenderer('renderer:boot', performance.now())
  const notify = (): void => {
    if (interactiveSent) return
    interactiveSent = true
    const readyMs = performance.now()
    markRenderer('renderer:first-paint', readyMs)
    try {
      window.veylora.performance.interactive(readyMs)
    } catch {
      /* Bridge unavailable. */
    }
  }
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      setTimeout(notify, 0)
    })
  })
}
