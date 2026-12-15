/**
 * In-renderer message bus that delivers extension-originated messages to the
 * iframe hosting a webview. Keeping it separate from the zustand stores avoids
 * re-rendering a webview whenever unrelated state changes.
 */
type Listener = (message: unknown) => void

const listeners = new Map<string, Set<Listener>>()

export function subscribeWebview(id: string, listener: Listener): () => void {
  let set = listeners.get(id)
  if (!set) {
    set = new Set()
    listeners.set(id, set)
  }
  set.add(listener)
  return () => {
    set?.delete(listener)
    if (set && set.size === 0) listeners.delete(id)
  }
}

export function publishWebviewMessage(id: string, message: unknown): void {
  const set = listeners.get(id)
  if (!set) return
  for (const listener of [...set]) {
    try {
      listener(message)
    } catch {
      /* ignore broken listeners */
    }
  }
}
