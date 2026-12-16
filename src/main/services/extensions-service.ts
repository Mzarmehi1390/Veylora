import { app, BrowserWindow, dialog, shell } from 'electron'
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { parse as parseJson, type ParseError } from 'vs/base/common/json'
import { languageForPath } from '../../shared/language'
import { ExtensionHost, type HostedExtension } from './extension-host'
import { ExtHostRuntime } from './exthost/runtime'
import { extractZip, type ZipEntry } from './zip'
import type {
  ExtensionCommandContribution,
  ExtensionConfigurationProperty,
  ExtensionContributionBundle,
  ExtensionInfo,
  ExtensionKeybindingContribution,
  ExtensionLanguageContribution,
  ExtensionLanguageRequest,
  ExtensionSnippetContribution,
  ExtensionThemeContribution,
  Settings,
} from '../../shared/types'

const OPEN_VSX = 'https://open-vsx.org'

const BUILTINS: ExtensionInfo[] = [
  {
    id: 'veylora.editor',
    name: 'Monaco Editor Core',
    displayName: 'Monaco Editor Core',
    version: '0.58.0',
    description: 'The editor that powers VS Code: IntelliSense, multi-cursor, find/replace, folding, snippets and more.',
    publisher: 'Veylora',
    builtin: true,
    enabled: true,
    source: 'builtin',
    icon: 'codicon-edit',
    categories: ['Editor'],
  },
  {
    id: 'veylora.typescript',
    name: 'TypeScript & JavaScript',
    displayName: 'TypeScript & JavaScript',
    version: '5.9',
    description: 'Rich language support with diagnostics, completions, refactors, JSX and project-wide IntelliSense.',
    publisher: 'Veylora',
    builtin: true,
    enabled: true,
    source: 'builtin',
    icon: 'codicon-symbol-method',
    categories: ['Languages'],
  },
  {
    id: 'veylora.explorer',
    name: 'File Explorer',
    displayName: 'File Explorer',
    version: '1.0.0',
    description: 'Fast workspace tree with create, rename, delete, reveal, drag-and-drop and live file watching.',
    publisher: 'Veylora',
    builtin: true,
    enabled: true,
    source: 'builtin',
    icon: 'codicon-files',
    categories: ['Workbench'],
  },
  {
    id: 'veylora.search',
    name: 'Workspace Search',
    displayName: 'Workspace Search',
    version: '1.0.0',
    description: 'Search and replace across files with regex, case, whole-word, include and exclude patterns.',
    publisher: 'Veylora',
    builtin: true,
    enabled: true,
    source: 'builtin',
    icon: 'codicon-search',
    categories: ['Workbench'],
  },
  {
    id: 'veylora.git',
    name: 'Source Control (Git)',
    displayName: 'Source Control (Git)',
    version: '1.0.0',
    description: 'Stage, unstage, discard, commit, diff and switch branches without leaving the editor.',
    publisher: 'Veylora',
    builtin: true,
    enabled: true,
    source: 'builtin',
    icon: 'codicon-source-control',
    categories: ['Source Control'],
  },
  {
    id: 'veylora.terminal',
    name: 'Integrated Terminal',
    displayName: 'Integrated Terminal',
    version: '1.0.0',
    description: 'A real PTY-powered terminal with multiple sessions, Unicode and true color support.',
    publisher: 'Veylora',
    builtin: true,
    enabled: true,
    source: 'builtin',
    icon: 'codicon-terminal',
    categories: ['Workbench'],
  },
  {
    id: 'veylora.run',
    name: 'Run & Scripts',
    displayName: 'Run & Scripts',
    version: '1.0.0',
    description: 'Run the active file or any package.json script instantly with smart language detection.',
    publisher: 'Veylora',
    builtin: true,
    enabled: true,
    source: 'builtin',
    icon: 'codicon-run',
    categories: ['Debugging'],
  },
  {
    id: 'veylora.themes',
    name: 'Veylora Themes',
    displayName: 'Veylora Themes',
    version: '1.0.0',
    description: 'Four hand-tuned color themes: Veylora Dark, Midnight, Light and High Contrast.',
    publisher: 'Veylora',
    builtin: true,
    enabled: true,
    source: 'builtin',
    icon: 'codicon-color-mode',
    categories: ['Themes'],
  },
  {
    id: 'veylora.ai',
    name: 'Veylora AI Assistant',
    displayName: 'Veylora AI Assistant',
    version: '1.0.0',
    description: 'Chat with a local Ollama model or any OpenAI-compatible endpoint. Explain, refactor and generate code.',
    publisher: 'Veylora',
    builtin: true,
    enabled: true,
    source: 'builtin',
    icon: 'codicon-sparkle',
    categories: ['AI'],
  },
  {
    id: 'veylora.markdown',
    name: 'Markdown Preview',
    displayName: 'Markdown Preview',
    version: '1.0.0',
    description: 'Live markdown preview with GitHub-flavored styling inside the workbench.',
    publisher: 'Veylora',
    builtin: true,
    enabled: true,
    source: 'builtin',
    icon: 'codicon-markdown',
    categories: ['Languages'],
  },
  {
    id: 'veylora.extensions',
    name: 'VS Code Extension Host',
    displayName: 'VS Code Extension Host',
    version: '1.0.0',
    description:
      'Install VS Code extensions from Open VSX or .vsix files. Supports themes, snippets, languages, commands, diagnostics and language providers.',
    publisher: 'Veylora',
    builtin: true,
    enabled: true,
    source: 'builtin',
    icon: 'codicon-extensions',
    categories: ['Extension Host'],
  },
]

interface InstalledExtension extends HostedExtension {
  dir: string
  manifest: Record<string, unknown>
  installedAt: number
}

interface MarketplaceExtension extends ExtensionInfo {
  downloadUrl?: string
  namespace?: string
  extensionName?: string
  timestamp?: number
}

export interface ExtensionsServiceOptions {
  getWindow(): BrowserWindow | null
  getWorkspaceRoot(): string | null
  getSettings(): Settings
  onLog?(message: string, level?: 'info' | 'error'): void
}

export class ExtensionsService {
  private options: ExtensionsServiceOptions
  private host: ExtensionHost
  private rootDir = ''
  private stateFile = ''
  private disabled = new Set<string>()
  private installed = new Map<string, InstalledExtension>()
  private searchCache = new Map<string, { at: number; items: MarketplaceExtension[] }>()
  private initialized = false
  private initPromise: Promise<void> | null = null
  private nativeHost: ExtHostRuntime | null = null

  constructor(options: ExtensionsServiceOptions) {
    this.options = options
    this.host = new ExtensionHost({
      getWindow: options.getWindow,
      getWorkspaceRoot: options.getWorkspaceRoot,
      getSettings: options.getSettings,
      onLog: options.onLog,
    })
  }

  /**
   * Initializes once, even when the renderer asks for extensions while startup
   * is still in flight (window creation no longer waits for the host).
   */
  async init(): Promise<void> {
    if (this.initialized) return
    this.initPromise ??= this.initOnce().catch((error) => {
      // Allow a later call to retry instead of caching the failure forever.
      this.initPromise = null
      throw error
    })
    await this.initPromise
  }

  private async initOnce(): Promise<void> {
    this.rootDir = path.join(app.getPath('userData'), 'extensions')
    this.stateFile = path.join(app.getPath('userData'), 'extensions-state.json')
    await fs.mkdir(this.rootDir, { recursive: true })
    const state = await readJson<{ disabled?: string[] }>(this.stateFile, {})
    this.disabled = new Set(state.disabled ?? [])
    await this.host.init()
    await this.scan()
    this.initialized = true
    if (this.options.getSettings().extensions?.experimentalNativeHost) {
      await this.startNativeHost()
    }
  }

  /**
   * Runs the real VS Code extension host with the installed extensions.
   *
   * This is the migration path away from the built-in host: the `vscode` API,
   * activation and module loading are upstream code, Veylora only supplies the
   * workbench hooks below.
   */
  private async startNativeHost(): Promise<void> {
    const log = this.options.onLog
    try {
      const extensions = [...this.installed.values()]
        .filter((extension) => extension.enabled)
        .map((extension) => ({
          id: extension.id,
          displayName: extension.displayName,
          description: extension.description,
          version: extension.version,
          publisher: extension.publisher,
          extensionPath: extension.extensionPath,
          main: extension.main,
          activationEvents: extension.activationEvents,
          contributes: extension.contributes,
        }))
      const runtime = new ExtHostRuntime({
        extensions,
        workspaceRoot: this.options.getWorkspaceRoot(),
        storageHome: path.join(app.getPath('userData'), 'extension-host'),
        onLog: log,
        host: {
          openDocument: async (uri) => {
            try {
              const content = await fs.readFile(uri.fsPath, 'utf8')
              return { uri, content, languageId: languageForPath(uri.fsPath) }
            } catch {
              return undefined
            }
          },
        },
      })
      await runtime.start()
      await runtime.activateByEvent('onStartupFinished')
      this.nativeHost = runtime
      log?.(
        `native host: ${extensions.length} extension(s), ${runtime.registeredCommands.length} command(s) registered`,
      )
    } catch (error) {
      log?.(`native host failed: ${error instanceof Error ? error.message : String(error)}`, 'error')
    }
  }

  get extensionHost(): ExtensionHost {
    return this.host
  }

  private async scan(): Promise<void> {
    const entries = await fs.readdir(this.rootDir, { withFileTypes: true }).catch(() => [])
    this.installed.clear()
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const dir = path.join(this.rootDir, entry.name)
      const manifestPath = existsSync(path.join(dir, 'package.json'))
        ? path.join(dir, 'package.json')
        : path.join(dir, 'extension', 'package.json')
      const raw = await fs.readFile(manifestPath, 'utf8').catch(() => null)
      if (!raw) continue
      try {
        const manifest = JSON.parse(raw) as Record<string, unknown>
        const name = String(manifest.name ?? entry.name)
        const publisher = String(manifest.publisher ?? 'local')
        const id = `${publisher}.${name}`
        const contributes = (manifest.contributes as Record<string, unknown> | undefined) ?? {}
        const extensionRoot = path.dirname(manifestPath)
        const activationEvents = deriveActivationEvents(manifest, contributes)
        const extension: InstalledExtension = {
          id,
          displayName: String(manifest.displayName ?? name),
          description: String(manifest.description ?? 'Installed VS Code extension'),
          version: String(manifest.version ?? '0.0.0'),
          publisher,
          extensionPath: extensionRoot,
          main: typeof manifest.main === 'string' ? manifest.main : undefined,
          activationEvents,
          contributes,
          enabled: !this.disabled.has(id),
          dir: extensionRoot,
          manifest,
          installedAt: Number(manifest.__veyloraInstalledAt ?? Date.now()),
        }
        this.installed.set(id, extension)
      } catch {
        /* Skip malformed manifests. */
      }
    }
    this.host.setExtensions([...this.installed.values()])
  }

  async list(): Promise<ExtensionInfo[]> {
    await this.init()
    const installed = [...this.installed.values()]
      .sort((a, b) => a.displayName.localeCompare(b.displayName))
      .map((extension) => this.toInfo(extension))
    return [...BUILTINS, ...installed]
  }

  async contributions(): Promise<ExtensionContributionBundle> {
    await this.init()
    const bundle: ExtensionContributionBundle = {
      commands: [],
      languages: [],
      themes: [],
      snippets: [],
      grammars: [],
      keybindings: [],
      configuration: {},
      views: [],
      viewContainers: [],
      menus: [],
    }
    for (const extension of this.installed.values()) {
      if (!extension.enabled) continue
      const contributes = extension.contributes

      const containers = (contributes.viewsContainers as Record<string, unknown> | undefined) ?? {}
      for (const list of Object.values(containers)) {
        if (!Array.isArray(list)) continue
        for (const raw of list) {
          const container = raw as { id?: string; title?: string; icon?: string }
          if (typeof container.id !== 'string' || typeof container.title !== 'string') continue
          const iconValue = typeof container.icon === 'string' ? container.icon : ''
          const isImage = /\.(svg|png|jpe?g|webp|gif|ico)$/i.test(iconValue) || iconValue.includes('/')
          bundle.viewContainers.push({
            id: container.id,
            title: container.title,
            icon: isImage || !iconValue ? 'codicon-extensions' : iconValue,
            iconUrl: isImage ? this.extensionIconUrl(extension.id, iconValue) : undefined,
            extensionId: extension.id,
          })
        }
      }

      const views = (contributes.views as Record<string, unknown> | undefined) ?? {}
      for (const [containerId, list] of Object.entries(views)) {
        if (!Array.isArray(list)) continue
        for (const raw of list) {
          const view = raw as { id?: string; name?: string; icon?: string; when?: string; type?: string; webview?: boolean }
          if (typeof view.id !== 'string') continue
          const iconValue = typeof view.icon === 'string' ? view.icon : ''
          const isImage = /\.(svg|png|jpe?g|webp|gif|ico)$/i.test(iconValue) || iconValue.includes('/')
          bundle.views.push({
            id: view.id,
            name: typeof view.name === 'string' ? view.name : view.id,
            containerId,
            icon: isImage || !iconValue ? undefined : iconValue,
            iconUrl: isImage ? this.extensionIconUrl(extension.id, iconValue) : undefined,
            when: typeof view.when === 'string' ? view.when : undefined,
            type: view.type === 'webview' || view.webview === true ? 'webview' : 'tree',
            extensionId: extension.id,
          })
        }
      }

      const menus = (contributes.menus as Record<string, unknown> | undefined) ?? {}
      for (const [location, list] of Object.entries(menus)) {
        if (!Array.isArray(list)) continue
        for (const raw of list) {
          const item = raw as { command?: string; group?: string; when?: string }
          if (typeof item.command !== 'string') continue
          bundle.menus.push({
            location,
            command: item.command,
            group: typeof item.group === 'string' ? item.group : undefined,
            when: typeof item.when === 'string' ? item.when : undefined,
            extensionId: extension.id,
          })
        }
      }

      const commands = (contributes.commands as Record<string, unknown>[] | undefined) ?? []
      for (const command of commands) {
        if (typeof command.command !== 'string' || typeof command.title !== 'string') continue
        bundle.commands.push({
          command: command.command,
          title: command.title,
          category: typeof command.category === 'string' ? command.category : extension.displayName,
          icon: typeof command.icon === 'string' ? command.icon : undefined,
        })
      }

      const languages = (contributes.languages as Record<string, unknown>[] | undefined) ?? []
      for (const language of languages) {
        if (typeof language.id !== 'string') continue
        const contribution: ExtensionLanguageContribution = {
          id: language.id,
          aliases: arrayOfStrings(language.aliases),
          extensions: arrayOfStrings(language.extensions),
          filenames: arrayOfStrings(language.filenames),
        }
        if (typeof language.configuration === 'string') {
          const config = await readJsonc(path.resolve(extension.extensionPath, language.configuration))
          if (config) contribution.configuration = config as Record<string, unknown>
        }
        bundle.languages.push(contribution)
      }

      const grammars = (contributes.grammars as Record<string, unknown>[] | undefined) ?? []
      for (const grammar of grammars) {
        if (typeof grammar.path !== 'string' || typeof grammar.scopeName !== 'string') continue
        if (/^[a-z]+:\/\//i.test(grammar.path)) continue
        const data = await readJsonc(path.resolve(extension.extensionPath, grammar.path))
        if (!data || typeof data !== 'object') continue
        const record = data as Record<string, unknown>
        bundle.grammars.push({
          language: typeof grammar.language === 'string' ? grammar.language : undefined,
          scopeName:
            typeof record.scopeName === 'string' && record.scopeName
              ? record.scopeName
              : grammar.scopeName,
          grammar: record,
          embeddedLanguages:
            grammar.embeddedLanguages && typeof grammar.embeddedLanguages === 'object'
              ? (grammar.embeddedLanguages as Record<string, string>)
              : undefined,
          injectTo: arrayOfStrings(grammar.injectTo),
          extensionId: extension.id,
        })
      }

      const themes = (contributes.themes as Record<string, unknown>[] | undefined) ?? []
      for (const theme of themes) {
        if (typeof theme.path !== 'string') continue
        const data = await readJsonc(path.resolve(extension.extensionPath, theme.path))
        if (!data) continue
        const record = data as { colors?: Record<string, string>; tokenColors?: unknown[] }
        const label = String(theme.label ?? path.basename(theme.path, path.extname(theme.path)))
        const contribution: ExtensionThemeContribution = {
          id: `${extension.id}/${label}`,
          label,
          uiTheme: String(theme.uiTheme ?? 'vs-dark'),
          extensionId: extension.id,
          colors: record.colors ?? {},
          tokenColors: Array.isArray(record.tokenColors) ? record.tokenColors : [],
        }
        bundle.themes.push(contribution)
      }

      const snippets = (contributes.snippets as Record<string, unknown>[] | undefined) ?? []
      for (const snippet of snippets) {
        if (typeof snippet.path !== 'string') continue
        const data = await readJsonc(path.resolve(extension.extensionPath, snippet.path))
        if (!data || typeof data !== 'object') continue
        const language = typeof snippet.language === 'string' ? snippet.language : undefined
        const groups = language ? [{ language, data }] : Object.entries(data as Record<string, unknown>).map(([key, value]) => ({ language: key, data: value }))
        for (const group of groups) {
          const parsed = normalizeSnippets(group.data)
          if (Object.keys(parsed).length === 0) continue
          const contribution: ExtensionSnippetContribution = {
            language: group.language,
            name: typeof snippet.name === 'string' ? snippet.name : undefined,
            extensionId: extension.id,
            snippets: parsed,
          }
          bundle.snippets.push(contribution)
        }
      }

      const keybindings = (contributes.keybindings as Record<string, unknown>[] | undefined) ?? []
      for (const keybinding of keybindings) {
        if (typeof keybinding.command !== 'string' || typeof keybinding.key !== 'string') continue
        const contribution: ExtensionKeybindingContribution = {
          command: keybinding.command,
          key: keybinding.key,
          mac: typeof keybinding.mac === 'string' ? keybinding.mac : undefined,
          when: typeof keybinding.when === 'string' ? keybinding.when : undefined,
          extensionId: extension.id,
        }
        bundle.keybindings.push(contribution)
      }

      collectConfiguration(contributes.configuration, bundle.configuration)
    }
    return bundle
  }

  async search(query: string): Promise<ExtensionInfo[]> {
    await this.init()
    const key = query.trim().toLowerCase()
    const cached = this.searchCache.get(key)
    if (cached && Date.now() - cached.at < 5 * 60_000) return cached.items.map((item) => this.marketplaceInfo(item))

    const params = new URLSearchParams({ size: '48' })
    if (key) params.set('query', key)
    else params.set('sortBy', 'downloadCount')
    params.set('includeAllVersions', 'false')
    const response = await fetch(`${OPEN_VSX}/api/-/search?${params.toString()}`, {
      headers: { Accept: 'application/json' },
    })
    if (!response.ok) throw new Error(`Open VSX returned ${response.status}`)
    const data = (await response.json()) as { extensions?: Record<string, unknown>[] }
    const items: MarketplaceExtension[] = (data.extensions ?? []).map((raw) => {
      const namespace = String(raw.namespace ?? 'unknown')
      const name = String(raw.name ?? 'extension')
      const files = (raw.files as Record<string, string> | undefined) ?? {}
      const allVersions = (raw.allVersions as Record<string, unknown>[] | undefined) ?? []
      const latest = allVersions[0] as Record<string, unknown> | undefined
      const version = String(raw.version ?? latest?.version ?? '0.0.0')
      const downloadUrl =
        files.download ??
        (latest && (latest.files as Record<string, string> | undefined)?.download) ??
        `${OPEN_VSX}/api/${namespace}/${name}/${version}/file/${namespace}.${name}-${version}.vsix`
      return {
        id: `${namespace}.${name}`,
        name,
        displayName: String(raw.displayName ?? raw.name ?? name),
        version,
        description: String(raw.description ?? ''),
        publisher: namespace,
        builtin: false,
        enabled: true,
        icon: 'codicon-extensions',
        source: 'marketplace',
        installed: this.installed.has(`${namespace}.${name}`),
        installedVersion: this.installed.get(`${namespace}.${name}`)?.version,
        installs: Number(raw.downloadCount ?? 0),
        rating: Number(raw.averageRating ?? 0) || undefined,
        repository: repositoryUrl(raw),
        license: typeof raw.license === 'string' ? raw.license : undefined,
        categories: arrayOfStrings(raw.categories),
        lastUpdated: typeof raw.timestamp === 'string' ? Date.parse(raw.timestamp) : undefined,
        downloadUrl,
        namespace,
        extensionName: name,
        timestamp: typeof raw.timestamp === 'string' ? Date.parse(raw.timestamp) : undefined,
      }
    })
    this.searchCache.set(key, { at: Date.now(), items })
    return items.map((item) => this.marketplaceInfo(item))
  }

  async install(id: string): Promise<ExtensionInfo> {
    await this.init()
    if (this.installed.has(id)) return this.toInfo(this.installed.get(id)!)
    const [namespace, name] = splitExtensionId(id)
    const response = await fetch(`${OPEN_VSX}/api/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`, {
      headers: { Accept: 'application/json' },
    })
    if (!response.ok) throw new Error(`Extension ${id} was not found on Open VSX.`)
    const data = (await response.json()) as Record<string, unknown>
    const version = String(data.version ?? '')
    const files = (data.files as Record<string, string> | undefined) ?? {}
    const download =
      files.download ??
      `${OPEN_VSX}/api/${namespace}/${name}/${version}/file/${namespace}.${name}-${version}.vsix`
    const fileResponse = await fetch(download.startsWith('http') ? download : `${OPEN_VSX}${download}`)
    if (!fileResponse.ok) throw new Error(`Unable to download ${id} (HTTP ${fileResponse.status}).`)
    const buffer = Buffer.from(await fileResponse.arrayBuffer())
    const temp = path.join(app.getPath('temp'), `veylora-${namespace}-${name}-${Date.now()}.vsix`)
    await fs.writeFile(temp, buffer)
    try {
      const extension = await this.installVsixPath(temp)
      this.searchCache.clear()
      return extension
    } finally {
      await fs.rm(temp, { force: true }).catch(() => undefined)
    }
  }

  async installFromDialog(): Promise<ExtensionInfo | null> {
    const win = this.options.getWindow()
    const result = win
      ? await dialog.showOpenDialog(win, {
          title: 'Install VS Code Extension',
          properties: ['openFile'],
          filters: [
            { name: 'VS Code Extension', extensions: ['vsix'] },
            { name: 'All Files', extensions: ['*'] },
          ],
        })
      : await dialog.showOpenDialog({
          title: 'Install VS Code Extension',
          properties: ['openFile'],
          filters: [{ name: 'VS Code Extension', extensions: ['vsix'] }],
        })
    if (result.canceled || !result.filePaths[0]) return null
    const extension = await this.installVsixPath(result.filePaths[0])
    this.searchCache.clear()
    return extension
  }

  async installVsixPath(vsixPath: string): Promise<ExtensionInfo> {
    await this.init()
    const buffer = await fs.readFile(vsixPath)
    const entries = extractZip(buffer)
    if (entries.length === 0) throw new Error('The VSIX archive is empty or unsupported.')
    const manifestEntry = findManifest(entries)
    if (!manifestEntry) throw new Error('The VSIX package does not contain an extension manifest (package.json).')
    const manifest = JSON.parse(manifestEntry.data.toString('utf8')) as Record<string, unknown>
    const name = String(manifest.name ?? '')
    if (!name) throw new Error('The extension manifest has no name.')
    const publisher = String(manifest.publisher ?? 'local')
    const version = String(manifest.version ?? '0.0.0')
    const id = `${publisher}.${name}`
    const prefix = manifestEntry.name.slice(0, manifestEntry.name.length - 'package.json'.length)
    const folder = `${sanitize(publisher)}.${sanitize(name)}-${sanitize(version)}`
    const targetDir = path.join(this.rootDir, folder)
    await fs.rm(targetDir, { recursive: true, force: true })
    await fs.mkdir(targetDir, { recursive: true })
    for (const entry of entries) {
      if (!entry.name.startsWith(prefix)) continue
      const relative = entry.name.slice(prefix.length)
      if (!relative || relative === '.vsixmanifest') continue
      const destination = path.join(targetDir, relative)
      if (!isInside(targetDir, destination)) continue
      await fs.mkdir(path.dirname(destination), { recursive: true })
      await fs.writeFile(destination, entry.data)
    }
    manifest.__veyloraInstalledAt = Date.now()
    await fs.writeFile(path.join(targetDir, 'package.json'), JSON.stringify(manifest, null, 2), 'utf8')
    for (const [installedId, extension] of this.installed) {
      if (installedId === id && path.resolve(extension.dir) !== path.resolve(targetDir)) {
        await fs.rm(extension.dir, { recursive: true, force: true })
      }
    }
    this.disabled.delete(id)
    await this.persistState()
    await this.scan()
    await this.host.reload()
    const installed = this.installed.get(id)
    if (!installed) throw new Error('The extension was installed but could not be loaded.')
    return this.toInfo(installed)
  }

  async uninstall(id: string): Promise<void> {
    await this.init()
    const extension = this.installed.get(id)
    if (!extension) return
    await fs.rm(extension.dir, { recursive: true, force: true }).catch(() => undefined)
    this.disabled.delete(id)
    await this.persistState()
    await this.scan()
    await this.host.reload()
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    await this.init()
    if (!this.installed.has(id)) return
    if (enabled) this.disabled.delete(id)
    else this.disabled.add(id)
    await this.persistState()
    await this.scan()
    await this.host.reload()
  }

  async openFolder(): Promise<void> {
    await this.init()
    await shell.openPath(this.rootDir)
  }

  async reload(): Promise<void> {
    await this.init()
    await this.scan()
    await this.host.reload()
    if (this.nativeHost) {
      await this.nativeHost.stop()
      this.nativeHost = null
      await this.startNativeHost()
    }
  }

  async activateAll(): Promise<void> {
    await this.init()
    await this.host.activateAll()
  }

  async activateForLanguage(languageId: string): Promise<void> {
    await this.host.activateForLanguage(languageId)
  }

  async executeCommand(id: string, args?: unknown[]): Promise<unknown> {
    return this.host.executeCommand(id, args)
  }

  async provideLanguage(request: ExtensionLanguageRequest): Promise<unknown> {
    return this.host.provideLanguage(request)
  }

  async activateView(viewId: string): Promise<void> {
    await this.init()
    await this.host.activateForView(viewId)
  }

  async treeChildren(viewId: string, navId?: string) {
    return this.host.treeChildren(viewId, navId)
  }

  async testSnapshot() {
    await this.init()
    return this.host.testSnapshot()
  }

  async activateForTests(): Promise<void> {
    await this.init()
    await this.host.activateAll()
  }

  async runTests(controllerKey: string, profileId?: string | null, itemIds?: string[]) {
    await this.init()
    return this.host.runTests(controllerKey, profileId, itemIds)
  }

  async resolveTestItem(controllerKey: string, itemId?: string): Promise<void> {
    await this.init()
    await this.host.resolveTestItem(controllerKey, itemId)
  }

  async refreshTests(controllerKey?: string): Promise<void> {
    await this.init()
    await this.host.refreshTests(controllerKey)
  }

  cancelTestRun(runId: string): void {
    this.host.cancelTestRun(runId)
  }

  async resolveWebviewView(viewId: string) {
    await this.init()
    return this.host.resolveWebviewView(viewId)
  }

  webviewMessage(id: string, message: unknown): void {
    this.host.deliverWebviewMessage(id, message)
  }

  webviewDisposed(id: string): void {
    this.host.webviewDisposedByRenderer(id)
  }

  /** Resolves a `veylora-webview://ext/<extensionId>/<path>` request to a file on disk. */
  resolveWebviewResource(extensionId: string, relativePath: string): string | null {
    const extension = this.installed.get(extensionId)
    if (!extension) return null
    const target = path.resolve(extension.extensionPath, relativePath)
    if (!isInside(extension.extensionPath, target)) return null
    return existsSync(target) ? target : null
  }

  private extensionIconUrl(extensionId: string, iconValue: string): string | undefined {
    return this.host.extensionResourceUrl(extensionId, iconValue)
  }

  respond(id: string, result?: unknown, error?: string): void {
    this.host.handleResponse(id, result, error)
  }

  notify(event: { type: 'save' | 'change' | 'active' | 'close'; path?: string; languageId?: string; text?: string }): void {
    this.host.notifyFromRenderer(event)
  }

  async dispose(): Promise<void> {
    await this.nativeHost?.stop()
    this.nativeHost = null
    await this.host.dispose()
  }

  private async persistState(): Promise<void> {
    await fs.mkdir(path.dirname(this.stateFile), { recursive: true })
    await fs.writeFile(this.stateFile, JSON.stringify({ disabled: [...this.disabled] }, null, 2), 'utf8')
  }

  private toInfo(extension: InstalledExtension): ExtensionInfo {
    const manifest = extension.manifest
    return {
      id: extension.id,
      name: extension.displayName,
      displayName: extension.displayName,
      version: extension.version,
      description: extension.description,
      publisher: extension.publisher,
      builtin: false,
      enabled: extension.enabled,
      source: 'installed',
      installed: true,
      installedVersion: extension.version,
      icon: 'codicon-extensions',
      activationEvents: extension.activationEvents,
      main: extension.main,
      extensionPath: extension.extensionPath,
      repository: repositoryUrl(manifest),
      license: typeof manifest.license === 'string' ? manifest.license : undefined,
      categories: arrayOfStrings(manifest.categories),
      lastUpdated: extension.installedAt,
    }
  }

  private marketplaceInfo(item: MarketplaceExtension): ExtensionInfo {
    const installed = this.installed.get(item.id)
    return {
      ...item,
      installed: Boolean(installed),
      installedVersion: installed?.version,
      enabled: installed?.enabled ?? true,
      source: 'marketplace',
    }
  }
}

function findManifest(entries: ZipEntry[]): ZipEntry | undefined {
  return (
    entries.find((entry) => entry.name === 'extension/package.json') ??
    entries.find((entry) => entry.name === 'package.json') ??
    entries.find((entry) => /^[^/]+\/package\.json$/.test(entry.name) && !entry.name.startsWith('extension.vsixmanifest'))
  )
}

function deriveActivationEvents(manifest: Record<string, unknown>, contributes: Record<string, unknown>): string[] {
  const explicit = Array.isArray(manifest.activationEvents)
    ? manifest.activationEvents.filter((item): item is string => typeof item === 'string')
    : []
  if (explicit.length > 0) return explicit
  const events = new Set<string>()
  for (const language of (contributes.languages as Record<string, unknown>[] | undefined) ?? []) {
    if (typeof language.id === 'string') events.add(`onLanguage:${language.id}`)
  }
  for (const command of (contributes.commands as Record<string, unknown>[] | undefined) ?? []) {
    if (typeof command.command === 'string') events.add(`onCommand:${command.command}`)
  }
  for (const view of (contributes.views as Record<string, unknown> | undefined) ? Object.values(contributes.views as Record<string, unknown>) : []) {
    if (Array.isArray(view)) {
      for (const item of view) {
        const id = (item as { id?: string }).id
        if (id) events.add(`onView:${id}`)
      }
    }
  }
  if (events.size === 0 && manifest.main) events.add('onStartupFinished')
  return [...events]
}

function collectConfiguration(value: unknown, target: Record<string, ExtensionConfigurationProperty>): void {
  if (!value) return
  const values = Array.isArray(value) ? value : [value]
  for (const item of values) {
    if (!item || typeof item !== 'object') continue
    const properties = (item as { properties?: Record<string, unknown> }).properties
    if (!properties) continue
    for (const [key, raw] of Object.entries(properties)) {
      if (!raw || typeof raw !== 'object') continue
      const property = raw as Record<string, unknown>
      target[key] = {
        key,
        type: property.type as string | string[] | undefined,
        default: property.default,
        description: typeof property.description === 'string' ? property.description : undefined,
        enum: Array.isArray(property.enum) ? property.enum : undefined,
        ...property,
      }
    }
  }
}

function normalizeSnippets(value: unknown): ExtensionSnippetContribution['snippets'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const result: ExtensionSnippetContribution['snippets'] = {}
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object') continue
    const snippet = raw as { prefix?: unknown; body?: unknown; description?: string; scope?: string }
    if (snippet.prefix === undefined || snippet.body === undefined) continue
    const body = Array.isArray(snippet.body)
      ? snippet.body.map((line) => String(line))
      : String(snippet.body).split('\n')
    result[key] = {
      prefix: Array.isArray(snippet.prefix) ? snippet.prefix.map(String) : String(snippet.prefix),
      body,
      description: snippet.description,
      scope: snippet.scope,
    }
  }
  return result
}

function arrayOfStrings(value: unknown): string[] | undefined {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string')
  if (typeof value === 'string') return [value]
  return undefined
}

function repositoryUrl(manifest: Record<string, unknown>): string | undefined {
  const repository = manifest.repository
  if (typeof repository === 'string') return repository
  if (repository && typeof repository === 'object') {
    const value = repository as { url?: string }
    return value.url
  }
  return undefined
}

function splitExtensionId(id: string): [string, string] {
  const index = id.indexOf('.')
  if (index === -1) throw new Error(`Invalid extension id: ${id}`)
  return [id.slice(0, index), id.slice(index + 1)]
}

function sanitize(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, '-')
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

async function readJsonc(file: string): Promise<unknown | null> {
  try {
    const raw = await fs.readFile(file, 'utf8')
    const errors: ParseError[] = []
    const value = parseJson(raw, errors, { allowTrailingComma: true, allowEmptyContent: true })
    return errors.length > 0 ? null : (value ?? null)
  } catch {
    return null
  }
}

export const BUILTIN_EXTENSIONS = BUILTINS
