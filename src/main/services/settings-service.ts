import { BrowserWindow } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import { DEFAULT_SETTINGS } from '../../shared/defaults'
import type { Settings } from '../../shared/types'
import { readJsonFile, userDataFile, writeJsonFile } from './json-store'

const SETTINGS_FILE = () => userDataFile('settings.json')

export type SettingsTarget = 'user' | 'workspace'

export interface SettingsScopeInfo {
  hasWorkspace: boolean
  workspacePath: string | null
  userPath: string
}

/**
 * User settings live in the Veylora user-data folder, workspace settings live in
 * `<workspace>/.vscode/settings.json`. Workspace values override user values.
 * Unknown VS Code keys are preserved when Veylora writes the workspace file.
 */
export class SettingsService {
  private userSettings: Settings = DEFAULT_SETTINGS
  private workspaceSettings: Partial<Settings> = {}
  private settings: Settings = DEFAULT_SETTINGS
  private workspaceRoot: string | null = null

  async init(): Promise<void> {
    const stored = await readJsonFile<Partial<Settings>>(SETTINGS_FILE(), {})
    this.userSettings = mergeSettings(DEFAULT_SETTINGS, stored)
    const exists = await fs.access(SETTINGS_FILE()).then(
      () => true,
      () => false,
    )
    if (!exists) await writeJsonFile(SETTINGS_FILE(), this.userSettings)
    this.recompute()
  }

  get(): Settings {
    return this.settings
  }

  getScopeInfo(): SettingsScopeInfo {
    return {
      hasWorkspace: Boolean(this.workspaceRoot),
      workspacePath: this.workspacePath(),
      userPath: SETTINGS_FILE(),
    }
  }

  async setWorkspaceRoot(root: string | null): Promise<void> {
    this.workspaceRoot = root
    await this.loadWorkspaceSettings()
    this.recompute()
    this.broadcast()
  }

  async reloadWorkspace(): Promise<Settings> {
    await this.loadWorkspaceSettings()
    this.recompute()
    this.broadcast()
    return this.settings
  }

  async update(patch: Partial<Settings>, target: SettingsTarget = 'user'): Promise<Settings> {
    if (target === 'workspace') {
      const targetPath = this.workspacePath()
      if (!targetPath) throw new Error('Open a folder before changing workspace settings.')
      const raw = await readJsonFile<Record<string, unknown>>(targetPath, {})
      Object.assign(raw, patch)
      await fs.mkdir(path.dirname(targetPath), { recursive: true })
      await writeJsonFile(targetPath, raw)
      await this.loadWorkspaceSettings()
    } else {
      this.userSettings = mergeSettings(this.userSettings, patch)
      await writeJsonFile(SETTINGS_FILE(), this.userSettings)
    }
    this.recompute()
    this.broadcast()
    return this.settings
  }

  async set(settings: Settings, target: SettingsTarget = 'user'): Promise<Settings> {
    return this.update(settings, target)
  }

  private workspacePath(): string | null {
    return this.workspaceRoot ? path.join(this.workspaceRoot, '.vscode', 'settings.json') : null
  }

  private async loadWorkspaceSettings(): Promise<void> {
    this.workspaceSettings = {}
    const target = this.workspacePath()
    if (!target) return
    const raw = await readJsonFile<Record<string, unknown>>(target, {})
    this.workspaceSettings = workspaceSettingsFromJson(raw)
  }

  private recompute(): void {
    this.settings = mergeSettings(this.userSettings, this.workspaceSettings)
  }

  private broadcast(): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('settings:changed', this.settings)
    }
  }
}

/**
 * Maps the most common VS Code setting keys onto Veylora's configuration model and
 * copies Veylora's native flat keys through unchanged.
 */
export function workspaceSettingsFromJson(raw: Record<string, unknown>): Partial<Settings> {
  const result: Partial<Settings> = {}
  const assign = <K extends keyof Settings>(key: K, value: Settings[K] | undefined): void => {
    if (value !== undefined) result[key] = value
  }
  const read = (key: string): unknown => raw[key]
  const bool = (key: string): boolean | undefined => {
    const value = read(key)
    return typeof value === 'boolean' ? value : undefined
  }
  const num = (key: string): number | undefined => {
    const value = read(key)
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined
  }
  const str = (key: string): string | undefined => {
    const value = read(key)
    return typeof value === 'string' ? value : undefined
  }

  const nativeKeys: (keyof Settings)[] = [
    'theme',
    'extensionTheme',
    'fontSize',
    'fontFamily',
    'fontLigatures',
    'lineHeight',
    'tabSize',
    'insertSpaces',
    'wordWrap',
    'minimap',
    'smoothScrolling',
    'cursorBlinking',
    'bracketPairColorization',
    'renderWhitespace',
    'autoSave',
    'autoSaveDelay',
    'formatOnSave',
    'trimTrailingWhitespace',
    'insertFinalNewline',
    'terminalFontSize',
    'terminalFontFamily',
    'terminalCursorBlink',
    'terminalScrollback',
    'autoReveal',
    'confirmDelete',
    'explorerExclude',
    'searchExclude',
    'wordBasedSuggestions',
    'breadcrumbs',
    'stickyScroll',
    'ai',
    'lsp',
  ]
  for (const key of nativeKeys) {
    if (raw[key] !== undefined) {
      ;(result as Record<string, unknown>)[key] = raw[key]
    }
  }

  assign('fontSize', num('editor.fontSize'))
  assign('fontFamily', str('editor.fontFamily'))
  assign('fontLigatures', bool('editor.fontLigatures'))
  assign('tabSize', num('editor.tabSize'))
  assign('insertSpaces', bool('editor.insertSpaces'))
  assign('minimap', bool('editor.minimap.enabled'))
  assign('smoothScrolling', bool('editor.smoothScrolling'))
  assign('wordBasedSuggestions', bool('editor.suggest.showWords'))
  assign('stickyScroll', bool('editor.stickyScroll.enabled'))
  assign('breadcrumbs', bool('breadcrumbs.enabled'))
  assign('formatOnSave', bool('editor.formatOnSave'))
  assign('trimTrailingWhitespace', bool('files.trimTrailingWhitespace'))
  assign('insertFinalNewline', bool('files.insertFinalNewline'))
  assign('confirmDelete', bool('explorer.confirmDelete'))
  assign('terminalFontSize', num('terminal.integrated.fontSize'))
  assign('terminalFontFamily', str('terminal.integrated.fontFamily'))
  assign('terminalScrollback', num('terminal.integrated.scrollback'))
  assign('terminalCursorBlink', bool('terminal.integrated.cursorBlinking'))
  assign('autoSaveDelay', num('files.autoSaveDelay'))

  const wordWrap = str('editor.wordWrap')
  if (wordWrap) assign('wordWrap', wordWrap !== 'off')

  const autoSave = str('files.autoSave')
  if (autoSave === 'off' || autoSave === 'afterDelay' || autoSave === 'onFocusChange') {
    assign('autoSave', autoSave)
  }

  const cursorBlinking = str('editor.cursorBlinking')
  if (
    cursorBlinking === 'blink' ||
    cursorBlinking === 'smooth' ||
    cursorBlinking === 'phase' ||
    cursorBlinking === 'expand' ||
    cursorBlinking === 'solid'
  ) {
    assign('cursorBlinking', cursorBlinking)
  }

  const renderWhitespace = str('editor.renderWhitespace')
  if (
    renderWhitespace === 'none' ||
    renderWhitespace === 'boundary' ||
    renderWhitespace === 'selection' ||
    renderWhitespace === 'trailing' ||
    renderWhitespace === 'all'
  ) {
    assign('renderWhitespace', renderWhitespace)
  }

  assign('bracketPairColorization', bool('editor.bracketPairColorization.enabled'))

  const filesExclude = read('files.exclude')
  if (filesExclude && typeof filesExclude === 'object' && !Array.isArray(filesExclude)) {
    assign(
      'explorerExclude',
      Object.entries(filesExclude as Record<string, unknown>)
        .filter(([, enabled]) => enabled === true)
        .map(([pattern]) => pattern.replace(/\\/g, '/')),
    )
  }

  const searchExclude = read('search.exclude')
  if (searchExclude && typeof searchExclude === 'object' && !Array.isArray(searchExclude)) {
    assign(
      'searchExclude',
      Object.entries(searchExclude as Record<string, unknown>)
        .filter(([, enabled]) => enabled === true)
        .map(([pattern]) => pattern.replace(/\\/g, '/')),
    )
  }

  return result
}

function mergeSettings(base: Settings, patch: Partial<Settings>): Settings {
  return {
    ...base,
    ...patch,
    ai: { ...base.ai, ...(patch.ai ?? {}) },
    lsp: {
      enabled: patch.lsp?.enabled ?? base.lsp?.enabled ?? true,
      servers: Array.isArray(patch.lsp?.servers)
        ? patch.lsp!.servers
        : Array.isArray(base.lsp?.servers)
          ? base.lsp.servers
          : [],
    },
    explorerExclude: Array.isArray(patch.explorerExclude) ? patch.explorerExclude : base.explorerExclude,
    searchExclude: Array.isArray(patch.searchExclude) ? patch.searchExclude : base.searchExclude,
  }
}
