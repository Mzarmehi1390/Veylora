/**
 * The workbench half of the extension host protocol.
 *
 * Every `MainThread*` method an extension can reach is a hook into Veylora. The
 * handlers are deliberately thin: they convert protocol DTOs into plain values,
 * call the matching Veylora service and return what upstream code expects. VS Code
 * does the same in `workbench/services/extensions/electron-browser/*`.
 */
import Severity from 'vs/base/common/severity'
import { URI } from 'vs/base/common/uri'
import { ExtensionIdentifier } from 'vs/platform/extensions/common/extensions'
import { LogLevel } from 'vs/platform/log/common/log'
import type {
  IDocumentsAndEditorsDelta,
  ILanguageStatusDto,
  IModelAddedData,
  MainThreadMessageOptions,
} from 'vs/workbench/api/common/extHost.protocol'
import type { MainThreadHandlers } from './main-thread'

/** A text document as Veylora's workbench sees it. */
export interface HostDocument {
  uri: URI
  content: string
  languageId: string
  versionId?: number
  /** Defaults to `\n` when the document does not specify one. */
  endOfLine?: '\n' | '\r\n'
  isDirty?: boolean
  isReadonly?: boolean
  encoding?: string
}

export interface HostMessageRequest {
  severity: Severity
  message: string
  options: MainThreadMessageOptions
  commands: { title: string; isCloseAffordance: boolean; handle: number }[]
}

/**
 * Everything the handlers need from the editor. All of it is optional: a hook
 * that is missing turns into the same "not supported" answer extensions get
 * from a host that genuinely cannot do it.
 */
export interface HostHooks {
  /** Opens (or loads) a document. Returning `undefined` makes the call fail. */
  openDocument?(uri: URI, options?: { encoding?: string }): Promise<HostDocument | undefined>
  /** Writes a document back to disk. */
  saveDocument?(uri: URI): Promise<boolean>
  /** Creates an untitled document, used by `workspace.openTextDocument()`. */
  createDocument?(options?: {
    language?: string
    content?: string
    encoding?: string
  }): Promise<HostDocument | undefined>
  /** Shows a notification and resolves the picked command, if any. */
  showMessage?(request: HostMessageRequest): Promise<number | undefined>
  /** `env.openExternal`. */
  openExternal?(uri: URI, uriString: string | undefined): Promise<boolean>
  /** `languages.setTextDocumentLanguage`. */
  changeLanguage?(uri: URI, languageId: string): Promise<void>
  /** `languages.createLanguageStatusItem` lifecycle. */
  setLanguageStatus?(handle: number, status: ILanguageStatusDto | undefined): void
}

export interface CoreHandlerContext {
  log(message: string, level?: 'info' | 'error'): void
  /** Extension-contributed command ids, kept in sync with the host. */
  commands: Set<string>
  /** Pushes document/editor state into `ExtHostDocumentsAndEditors`. */
  acceptDocuments(delta: IDocumentsAndEditorsDelta): void
  storage: {
    read(shared: boolean, extensionId: string): Promise<string | undefined>
    write(shared: boolean, extensionId: string, value: unknown): Promise<void>
  }
  host?: HostHooks
}

export function toModelData(document: HostDocument): IModelAddedData {
  const text = document.content
  const endOfLine = document.endOfLine ?? (text.includes('\r\n') ? '\r\n' : '\n')
  return {
    uri: document.uri.toJSON(),
    versionId: document.versionId ?? 1,
    lines: text.split(/\r\n|\r|\n/),
    EOL: endOfLine,
    languageId: document.languageId,
    isDirty: document.isDirty ?? false,
    isReadonly: document.isReadonly,
    encoding: document.encoding ?? 'utf8',
  }
}

export function createCoreHandlers(context: CoreHandlerContext): MainThreadHandlers {
  const log = context.log
  const host = context.host ?? {}

  return {
    MainThreadCommands: {
      $registerCommand: (id: string) => {
        context.commands.add(id)
      },
      $unregisterCommand: (id: string) => {
        context.commands.delete(id)
      },
      $fireCommandActivationEvent: () => undefined,
      $executeCommand: (id: string) => {
        // Extension commands are executed through
        // `ExtHostCommands.$executeContributedCommand`, so reaching this means a
        // command id that only ever existed inside a host that is gone.
        log(`command '${id}' was not found`, 'error')
        return Promise.resolve(undefined)
      },
      $getCommands: () => [...context.commands],
    },
    MainThreadLogger: {
      $createLogger: () => undefined,
      $log: (file, messages: [LogLevel, string][]) => {
        const name = fileNameOf(URI.revive(file).path)
        for (const [level, message] of messages) {
          log(`[${name}] ${message}`, level >= LogLevel.Warning ? 'error' : 'info')
        }
      },
      $flush: () => undefined,
      $setVisibility: () => undefined,
      $dispose: () => undefined,
    },
    MainThreadConsole: {
      $logExtensionHostMessage: (message: unknown) => log(`extension host: ${describe(message)}`),
    },
    MainThreadWindow: {
      $getInitialState: () => ({ isFocused: true, isActive: true }),
      $openUri: async (uri, uriString) => {
        const resource = URI.revive(uri)
        return (await host.openExternal?.(resource, uriString)) ?? false
      },
      $asExternalUri: (uri) => uri,
    },
    MainThreadExtensionService: {
      $onWillActivateExtension: () => undefined,
      $onDidActivateExtension: () => undefined,
      $onExtensionActivationError: (id: ExtensionIdentifier, error: { message?: string }) => {
        log(`extension ${id.value} failed to activate: ${error?.message ?? 'unknown error'}`, 'error')
      },
      $onExtensionRuntimeError: (id: ExtensionIdentifier, error: { message?: string }) => {
        log(`extension ${id.value} threw: ${error?.message ?? 'unknown error'}`, 'error')
      },
    },
    MainThreadErrors: {
      $onUnexpectedError: (error: { message?: string }) => {
        log(`unexpected extension host error: ${error?.message ?? describe(error)}`, 'error')
      },
    },
    MainThreadStorage: {
      $initializeExtensionStorage: (shared: boolean, extensionId: string) =>
        context.storage.read(shared, extensionId),
      $setValue: (shared: boolean, extensionId: string, value: unknown) =>
        context.storage.write(shared, extensionId, value),
      $registerExtensionStorageKeysToSync: () => undefined,
    },
    MainThreadTelemetry: {
      $publicLog: (eventName: string, data?: unknown) => {
        log(`telemetry ${eventName} ${describeOptional(data)}`)
      },
      $publicLog2: (eventName: string, data?: unknown) => {
        log(`telemetry ${eventName} ${describeOptional(data)}`)
      },
    },
    MainThreadMessageService: {
      $showMessage: async (
        severity: Severity,
        message: string,
        options: MainThreadMessageOptions,
        commands: { title: string; isCloseAffordance: boolean; handle: number }[],
      ) => (await host.showMessage?.({ severity, message, options, commands })) ?? undefined,
    },
    MainThreadDocuments: {
      $tryOpenDocument: async (uri, options?: { encoding?: string }) => {
        const resource = URI.revive(uri)
        const document = await host.openDocument?.(resource, options)
        if (!document) throw new Error(`cannot open '${resource.toString()}'`)
        const canonical = document.uri.toString()
        context.acceptDocuments({ addedDocuments: [toModelData(document)] })
        return URI.parse(canonical).toJSON()
      },
      $tryCreateDocument: async (options?: { language?: string; content?: string; encoding?: string }) => {
        const document = await host.createDocument?.(options)
        if (!document) throw new Error('untitled documents are not supported')
        context.acceptDocuments({ addedDocuments: [toModelData({ ...document, isDirty: true })] })
        return document.uri.toJSON()
      },
      $trySaveDocument: async (uri) => (await host.saveDocument?.(URI.revive(uri))) ?? false,
    },
    MainThreadLanguages: {
      $changeLanguage: async (resource, languageId: string) => {
        await host.changeLanguage?.(URI.revive(resource), languageId)
      },
      $tokensAtPosition: async () => undefined,
      $computeFullSyntaxHighlighting: async () => {
        throw new Error('syntax highlighting computation is provided by the editor, not the host')
      },
      $setLanguageStatus: (handle: number, status: ILanguageStatusDto) => {
        host.setLanguageStatus?.(handle, status)
      },
      $removeLanguageStatus: (handle: number) => {
        host.setLanguageStatus?.(handle, undefined)
      },
    },
  }
}

function fileNameOf(path: string): string {
  const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return index === -1 ? path : path.slice(index + 1)
}

function describeOptional(value: unknown): string {
  return value === undefined ? '' : describe(value)
}

function describe(value: unknown): string {
  try {
    return typeof value === 'string' ? value : JSON.stringify(value)
  } catch {
    return String(value)
  }
}
