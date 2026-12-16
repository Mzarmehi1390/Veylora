/**
 * The message channel the extension host and the workbench talk over.
 *
 * VS Code's own host uses a socket / MessagePort; Veylora starts in-process, so a
 * pair of emitters is enough. `IMessagePassingProtocol` and `RPCProtocol` are
 * upstream code and stay unchanged either way.
 */
import type { VSBuffer } from 'vs/base/common/buffer'
import { Emitter } from 'vs/base/common/event'
import type { IMessagePassingProtocol } from 'vs/base/parts/ipc/common/ipc'

export interface ChannelPair {
  /** The extension host side. */
  host: IMessagePassingProtocol
  /** The workbench side. */
  main: IMessagePassingProtocol
  dispose(): void
}

export function createInMemoryChannelPair(): ChannelPair {
  const incomingForHost = new Emitter<VSBuffer>()
  const incomingForMain = new Emitter<VSBuffer>()
  return {
    host: {
      // Messages are delivered asynchronously, like a real transport, so a
      // synchronous reply can never re-enter the sender's stack.
      send: (buffer) => queueMicrotask(() => incomingForMain.fire(buffer)),
      onMessage: incomingForHost.event,
    },
    main: {
      send: (buffer) => queueMicrotask(() => incomingForHost.fire(buffer)),
      onMessage: incomingForMain.event,
    },
    dispose: () => {
      incomingForHost.dispose()
      incomingForMain.dispose()
    },
  }
}
