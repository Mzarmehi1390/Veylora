import type { DebugLaunchConfig } from '@shared/types'
import { parse as parseJson, type ParseError } from 'vs/base/common/json'
import { basename, dirname, isInside, joinPath, relativePath } from './path'

export interface LaunchFileResult {
  configs: DebugLaunchConfig[]
  file: string | null
  error: string | null
}

const NODE_EXTENSIONS = new Set(['js', 'mjs', 'cjs', 'ts', 'mts', 'cts'])
const PYTHON_EXTENSIONS = new Set(['py', 'pyw'])

/** Reads `.vscode/launch.json`, tolerating comments and trailing commas. */
export async function loadLaunchFile(root: string | null): Promise<LaunchFileResult> {
  if (!root) return { configs: [], file: null, error: null }
  const file = joinPath(joinPath(root, '.vscode'), 'launch.json')
  const exists = await window.veylora.fs.exists(file).catch(() => false)
  if (!exists) return { configs: [], file, error: null }
  const result = await window.veylora.fs.readFile(file).catch(() => null)
  if (!result || result.binary || result.tooLarge) {
    return { configs: [], file, error: 'launch.json could not be read.' }
  }
  try {
    const parsed = parseJsonc<{ configurations?: DebugLaunchConfig[] }>(result.content)
    if (!parsed) throw new Error('launch.json is not valid JSON')
    const configs = (parsed.configurations ?? []).filter(
      (config): config is DebugLaunchConfig =>
        Boolean(config) &&
        typeof config.name === 'string' &&
        typeof config.type === 'string' &&
        (config.request === 'launch' || config.request === 'attach'),
    )
    return { configs, file, error: null }
  } catch {
    return { configs: [], file, error: 'launch.json contains invalid JSON.' }
  }
}

/**
 * Builds an implicit launch configuration from an open file. VS Code behaves
 * the same way when no launch.json exists.
 */
export function launchConfigForPath(filePath: string | null): DebugLaunchConfig | null {
  if (!filePath || filePath.startsWith('untitled:')) return null
  const name = basename(filePath)
  const extension = filePath.split('.').pop()?.toLowerCase() ?? ''
  if (PYTHON_EXTENSIONS.has(extension)) {
    return {
      name: `Debug ${name}`,
      type: 'python',
      request: 'launch',
      program: filePath,
      cwd: dirname(filePath),
      console: 'internalConsole',
      justMyCode: true,
    }
  }
  if (!NODE_EXTENSIONS.has(extension)) return null
  return {
    name: `Run ${name}`,
    type: 'node',
    request: 'launch',
    program: filePath,
    cwd: dirname(filePath),
    console: 'internalConsole',
    skipFiles: ['<node_internals>/**'],
  }
}

/** Expands the launch.json variables Veylora understands. */
export function resolveLaunchConfig(
  config: DebugLaunchConfig,
  root: string | null,
  activeFile?: string | null,
): DebugLaunchConfig {
  const expand = (value: unknown): unknown => {
    if (typeof value === 'string') return expandVariables(value, root, activeFile)
    if (Array.isArray(value)) return value.map(expand)
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, expand(entry)]),
      )
    }
    return value
  }
  return expand(config) as DebugLaunchConfig
}

export function expandVariables(value: string, root: string | null, activeFile?: string | null): string {
  const file = activeFile ?? ''
  const vars: Record<string, string> = {
    workspaceFolder: root ?? '',
    workspaceRoot: root ?? '',
    workspaceFolderBasename: root ? basename(root) : '',
    cwd: root ?? '',
    file,
    fileBasename: file ? basename(file) : '',
    fileBasenameNoExtension: file ? basename(file).replace(/\.[^.]+$/, '') : '',
    fileDirname: file ? dirname(file) : '',
    relativeFile: root && file ? relativePath(root, file) : file,
  }
  return value.replace(/\$\{([^}]+)\}/g, (match, name: string) => (name in vars ? vars[name] : match))
}

export function describeDebugType(config: DebugLaunchConfig): string {
  if (config.type === 'node' || config.type === 'pwa-node') return 'Node.js inspector'
  if (config.type === 'python' || config.type === 'debugpy' || config.type === 'python-debugpy') {
    return 'Python (debugpy)'
  }
  if (config.debugServer || config.adapterCommand || config.debugAdapterExecutable) {
    return `${config.type} (debug adapter)`
  }
  return `${config.type} (no adapter configured)`
}

export function supportsDebugType(config: DebugLaunchConfig): boolean {
  return (
    config.type === 'node' ||
    config.type === 'pwa-node' ||
    config.type === 'python' ||
    config.type === 'debugpy' ||
    config.type === 'python-debugpy' ||
    Boolean(config.debugServer || config.adapterCommand || config.debugAdapterExecutable)
  )
}

/** Creates or opens a starter `.vscode/launch.json`. */
export async function createLaunchFile(root: string, activeFile?: string | null): Promise<string> {
  const folder = joinPath(root, '.vscode')
  const file = joinPath(folder, 'launch.json')
  const exists = await window.veylora.fs.exists(file).catch(() => false)
  if (!exists) {
    const inside = activeFile && isInside(root, activeFile) ? activeFile : null
    const extension = inside?.split('.').pop()?.toLowerCase() ?? ''
    const python = PYTHON_EXTENSIONS.has(extension)
    const program = inside ? `\${workspaceFolder}/${relativePath(root, inside)}` : '${workspaceFolder}/index.js'
    const template = {
      version: '0.2.0',
      configurations: [
        python
          ? {
              type: 'python',
              request: 'launch',
              name: 'Debug Current File',
              program,
              cwd: '${workspaceFolder}',
              console: 'internalConsole',
              justMyCode: true,
            }
          : {
              type: 'node',
              request: 'launch',
              name: 'Run Current File',
              program,
              cwd: '${workspaceFolder}',
              console: 'internalConsole',
              skipFiles: ['<node_internals>/**'],
            },
        {
          type: 'node',
          request: 'attach',
          name: 'Attach to Node.js',
          port: 9229,
          host: '127.0.0.1',
        },
        {
          type: 'python',
          request: 'attach',
          name: 'Attach to Python (debugpy)',
          connect: { host: '127.0.0.1', port: 5678 },
        },
      ],
    }
    await window.veylora.fs.createDir(folder).catch(() => undefined)
    await window.veylora.fs.createFile(file, `${JSON.stringify(template, null, 2)}\n`)
  }
  return file
}

/**
 * Parses JSON with comments using VS Code's own parser (`vs/base/common/json`),
 * which tolerates `//` comments, block comments and trailing commas and reports
 * recoverable errors instead of throwing on the first one.
 */
export function parseJsonc<T>(input: string): T | null {
  const errors: ParseError[] = []
  const value = parseJson(input, errors, { allowTrailingComma: true, allowEmptyContent: true })
  if (errors.length > 0) return null
  return (value ?? null) as T | null
}
