/**
 * Main-thread side of the extension host RPC protocol.
 *
 * `MainContext` declares one proxy identifier per workbench-facing service.
 * Until a handler is supplied for a method, calls resolve to an empty array
 * (upstream code treats most of these as lists) and are recorded, so missing
 * integration shows up as a diagnostic instead of a hang.
 */
import type { RPCProtocol } from 'vs/workbench/services/extensions/common/rpcProtocol'
import { MainContext } from 'vs/workbench/api/common/extHost.protocol'

export type MainThreadHandler = (...args: any[]) => unknown
export type MainThreadHandlers = Record<string, Record<string, MainThreadHandler>>

export interface MainThreadActorOptions {
  /** Handlers keyed by the `MainContext` name, e.g. `MainThreadCommands`. */
  handlers: MainThreadHandlers
  /** Called for every method invocation, before the handler runs. */
  onCall?(name: string, method: string, args: readonly unknown[]): void
  /** Value returned for methods without a handler. Defaults to `[]`. */
  fallback?(name: string, method: string): unknown
}

export function registerMainThreadActors(rpc: RPCProtocol, options: MainThreadActorOptions): void {
  // `RPCProtocol.set` is generic over each shape; the proxies are built
  // dynamically, so a cast through the bound method keeps the call site honest.
  const set = rpc.set.bind(rpc) as (identifier: unknown, instance: unknown) => void
  for (const [name, identifier] of Object.entries(MainContext)) {
    const actor = new Proxy(
      {},
      {
        get(_target, property) {
          if (typeof property !== 'string') return undefined
          return (...args: unknown[]) => {
            options.onCall?.(name, property, args)
            const handler = options.handlers[name]?.[property]
            if (handler) return handler(...args)
            return options.fallback ? options.fallback(name, property) : []
          }
        },
      },
    )
    set(identifier, actor)
  }
}
