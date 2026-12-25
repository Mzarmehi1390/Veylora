import type * as MonacoNamespace from 'monaco-editor'

type Monaco = typeof import('monaco-editor')
/** Type-only namespace alias so `monaco.editor.ITextModel` works in annotations. */
export type { MonacoNamespace as monaco }

let current: Monaco | null = null
let loading: Promise<Monaco> | null = null

/**
 * Loads the Monaco editor feature bundle on demand and applies its themes and
 * language defaults once. The shell renders before this finishes so startup
 * stays off the editor's critical path.
 */
export function loadMonaco(): Promise<Monaco> {
  if (current) return Promise.resolve(current)
  if (!loading) {
    loading = import('./setup').then((module) => {
      module.setupMonaco()
      current = module.monaco
      return module.monaco
    })
  }
  return loading
}

export function isMonacoLoaded(): boolean {
  return current !== null
}

/**
 * Lazy handle so modules can keep importing `monaco` without pulling the
 * editor bundle into the initial chunk.
 */
export const monaco: Monaco = new Proxy({} as Monaco, {
  get(_target, property) {
    if (!current) throw new Error('Monaco has not been loaded yet.')
    return (current as unknown as Record<PropertyKey, unknown>)[property]
  },
})
