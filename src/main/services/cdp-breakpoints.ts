import type { DebugBreakpoint } from '../../shared/types'

/**
 * Chrome DevTools Protocol breakpoints only support a boolean `condition`.
 * Veylora therefore compiles richer VS Code breakpoint features (hit counts and
 * logpoints) into equivalent JavaScript expressions:
 *
 * - hit counts use a per-breakpoint counter stored on `globalThis`;
 * - logpoints evaluate `console.log(...)` and then force the condition to
 *   `false`, so the debuggee keeps running after logging.
 */
export function buildCdpBreakpointCondition(
  breakpoint: DebugBreakpoint,
): string | undefined {
  const gates: string[] = []
  const hit = hitConditionExpression(breakpoint)
  if (hit) gates.push(hit)
  const condition = breakpoint.condition?.trim()
  if (condition) gates.push(`(${condition})`)

  if (breakpoint.logMessage) {
    const log = logMessageExpression(breakpoint.logMessage)
    const gate = gates.length > 0 ? `(${gates.join(' && ')}) && ` : ''
    return `(${gate}${log}, false)`
  }

  return gates.length > 0 ? gates.join(' && ') : undefined
}

/** Compiles `"x = {x}"` into `"x = " + (x)`. Exported for tests. */
export function logMessageExpression(message: string): string {
  const pieces: string[] = []
  let lastIndex = 0
  const pattern = /\{([^{}]*)\}/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(message)) !== null) {
    if (match.index > lastIndex) {
      pieces.push(JSON.stringify(message.slice(lastIndex, match.index)))
    }
    const expression = match[1].trim()
    pieces.push(expression ? `(${expression})` : '""')
    lastIndex = match.index + match[0].length
  }
  if (lastIndex < message.length) {
    pieces.push(JSON.stringify(message.slice(lastIndex)))
  }
  if (pieces.length === 0) pieces.push('""')
  return `console.log(${pieces.length === 1 ? pieces[0] : pieces.join(' + ')})`
}

function hitConditionExpression(breakpoint: DebugBreakpoint): string | null {
  const raw = breakpoint.hitCondition?.trim()
  if (!raw) return null
  const match = /^(>=|<=|==|!=|>|<|%|=)?\s*(\d+)$/.exec(raw)
  if (!match) return null
  const operator = match[1] ?? '='
  const value = Number.parseInt(match[2], 10)
  if (!Number.isFinite(value) || value < 0) return null

  const key = JSON.stringify(`${breakpoint.path}:${breakpoint.line}:${breakpoint.column ?? 0}`)
  const store = `(globalThis.__veyloraBreakpointHits = globalThis.__veyloraBreakpointHits || {})`
  const increment = `(${store}[${key}] = (${store}[${key}] || 0) + 1)`
  const count = `${store}[${key}]`

  if (operator === '%') {
    if (value === 0) return null
    return `(${increment}, (${count} % ${value}) === 0)`
  }
  const symbol =
    operator === '=' || operator === '==' ? '==='
      : operator === '!=' ? '!=='
        : operator
  return `(${increment}, ${count} ${symbol} ${value})`
}
