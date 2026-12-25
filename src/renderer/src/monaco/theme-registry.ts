import type { ExtensionThemeContribution } from '@shared/types'
import { monaco } from './runtime'
import type * as Monaco from 'monaco-editor'

interface RegisteredTheme {
  contribution: ExtensionThemeContribution
  defined: boolean
}

const registry = new Map<string, RegisteredTheme>()
const appliedVariables = new Set<string>()

const WORKBENCH_VARIABLES: Record<string, string> = {
  'editor.background': '--bg-editor',
  'editor.foreground': '--text',
  'sideBar.background': '--bg-sidebar',
  'sideBar.foreground': '--text',
  'sideBarSectionHeader.background': '--bg-sidebar',
  'activityBar.background': '--bg-activity',
  'activityBar.foreground': '--text',
  'activityBarBadge.background': '--accent',
  'statusBar.background': '--bg-status',
  'statusBar.foreground': '--text',
  'statusBarItem.hoverBackground': '--bg-hover',
  'titleBar.activeBackground': '--bg-titlebar',
  'titleBar.activeForeground': '--text',
  'titleBar.inactiveBackground': '--bg-titlebar',
  'panel.background': '--bg-panel',
  'panel.border': '--border',
  'panelTitle.activeForeground': '--text',
  'panelTitle.inactiveForeground': '--text-dim',
  'editorGroupHeader.tabsBackground': '--bg-tabs',
  'tab.activeBackground': '--bg-editor',
  'tab.inactiveBackground': '--bg-tabs',
  'tab.activeForeground': '--text',
  'tab.inactiveForeground': '--text-dim',
  'tab.border': '--border',
  'tab.activeBorderTop': '--accent',
  'input.background': '--bg-input',
  'input.foreground': '--text',
  'input.border': '--border-strong',
  'dropdown.background': '--bg-input',
  'dropdown.border': '--border-strong',
  'focusBorder': '--accent',
  'button.background': '--accent',
  'button.foreground': '#ffffff',
  'button.hoverBackground': '--accent-strong',
  'badge.background': '--accent',
  'badge.foreground': '#ffffff',
  'list.hoverBackground': '--bg-hover',
  'list.activeSelectionBackground': '--bg-active',
  'list.activeSelectionForeground': '--text',
  'list.inactiveSelectionBackground': '--bg-active',
  'editorCursor.foreground': '--accent-strong',
  'editor.selectionBackground': '--selection',
  'editor.lineHighlightBackground': '--bg-hover',
  'editorLineNumber.foreground': '--text-faint',
  'editorLineNumber.activeForeground': '--text-dim',
  'editorWidget.background': '--bg-panel',
  'editorWidget.border': '--border-strong',
  'editorSuggestWidget.background': '--bg-panel',
  'editorSuggestWidget.selectedBackground': '--bg-active',
  'editorHoverWidget.background': '--bg-panel',
  'minimap.background': '--bg-editor',
  'scrollbarSlider.background': '--border-strong',
  'scrollbarSlider.hoverBackground': '--text-faint',
  'terminal.background': '--bg-editor',
  'terminal.foreground': '--text',
  'terminalCursor.foreground': '--accent-strong',
  'gitDecoration.modifiedResourceForeground': '--modified',
  'gitDecoration.deletedResourceForeground': '--danger',
  'gitDecoration.untrackedResourceForeground': '--success',
  'problemsErrorIcon.foreground': '--danger',
  'problemsWarningIcon.foreground': '--warning',
  'problemsInfoIcon.foreground': '--info',
  'errorForeground': '--danger',
  'editorError.foreground': '--danger',
  'editorWarning.foreground': '--warning',
  'editorInfo.foreground': '--info',
}

const TOKEN_ALIASES: [RegExp, string][] = [
  [/^comment|comment\./, 'comment'],
  [/^string|string\./, 'string'],
  [/constant\.numeric|constant\.language|^number/, 'number'],
  [/constant\.character|constant\.other/, 'number'],
  [/^keyword|storage\./, 'keyword'],
  [/^entity\.name\.function|support\.function|meta\.function/, 'function'],
  [/^entity\.name\.type|support\.type|entity\.name\.class|entity\.name\.interface|storage\.type/, 'type'],
  [/^entity\.other\.attribute-name/, 'attribute.name'],
  [/^entity\.name\.tag|meta\.tag/, 'tag'],
  [/^entity\.name|^variable|^meta\.definition/, 'variable'],
  [/^constant/, 'constant'],
  [/^invalid/, 'invalid'],
  [/^namespace|^entity\.name\.namespace|^entity\.name\.module/, 'namespace'],
  [/^operator/, 'operator'],
  [/^punctuation|^delimiter/, 'delimiter'],
  [/^markup\.heading/, 'markdown.heading'],
  [/^markup\.bold/, 'markdown.bold'],
  [/^markup\.italic/, 'markdown.italic'],
  [/^markup\.quote/, 'markdown.quote'],
  [/^markup\.inline\.raw/, 'markdown.inline'],
]

export function registerExtensionTheme(contribution: ExtensionThemeContribution): void {
  const existing = registry.get(contribution.id)
  if (existing?.defined) return
  try {
    monaco.editor.defineTheme(contribution.id, toMonacoTheme(contribution))
    registry.set(contribution.id, { contribution, defined: true })
  } catch {
    /* Ignore malformed themes so one extension cannot break the editor. */
  }
}

export function hasExtensionTheme(id: string): boolean {
  return registry.get(id)?.defined ?? false
}

export function listExtensionThemes(): ExtensionThemeContribution[] {
  return [...registry.values()].map((entry) => entry.contribution)
}

export function applyExtensionTheme(id: string): boolean {
  const entry = registry.get(id)
  if (!entry?.defined) return false
  monaco.editor.setTheme(id)
  applyWorkbenchColors(entry.contribution)
  return true
}

export function clearExtensionWorkbenchColors(): void {
  const root = document.documentElement
  for (const variable of appliedVariables) root.style.removeProperty(variable)
  appliedVariables.clear()
  root.style.removeProperty('color-scheme')
}

function applyWorkbenchColors(theme: ExtensionThemeContribution): void {
  clearExtensionWorkbenchColors()
  const root = document.documentElement
  for (const [key, value] of Object.entries(theme.colors)) {
    const variable = WORKBENCH_VARIABLES[key]
    if (!variable || typeof value !== 'string') continue
    root.style.setProperty(variable, normalizeCssColor(value))
    appliedVariables.add(variable)
  }
  const light =
    theme.uiTheme === 'vs' ||
    theme.uiTheme === 'hc-light' ||
    (theme.uiTheme !== 'hc-black' && isLightColor(theme.colors['editor.background']))
  root.style.setProperty('color-scheme', light ? 'light' : 'dark')
}

function toMonacoTheme(theme: ExtensionThemeContribution): Monaco.editor.IStandaloneThemeData {
  const base = theme.uiTheme === 'vs' ? 'vs' : theme.uiTheme === 'hc-black' || theme.uiTheme === 'hc-light' ? 'hc-black' : 'vs-dark'
  const ruleMap = new Map<string, Monaco.editor.ITokenThemeRule>()
  const tokenColors = theme.tokenColors as {
    scope?: string | string[]
    settings?: { foreground?: string; background?: string; fontStyle?: string }
  }[]

  for (const entry of tokenColors) {
    if (!entry || typeof entry !== 'object') continue
    const scopes = Array.isArray(entry.scope) ? entry.scope : entry.scope ? [entry.scope] : []
    const settings = entry.settings ?? {}
    const rule: Monaco.editor.ITokenThemeRule = { token: '' }
    if (settings.foreground) rule.foreground = normalizeHex(settings.foreground)
    if (settings.background) rule.background = normalizeHex(settings.background)
    if (settings.fontStyle) rule.fontStyle = settings.fontStyle.replace(/strikethrough/g, 'strikethrough').trim()
    if (!rule.foreground && !rule.background && !rule.fontStyle) continue

    for (const scope of scopes) {
      if (!scope) continue
      const clean = scope.replace(/^source\.|^text\./, '')
      const full = clean.replace(/[.]/g, '.')
      ruleMap.set(full, { ...rule, token: full })
      const segments = clean.split('.')
      for (let index = 1; index < segments.length; index += 1) {
        const suffix = segments.slice(index).join('.')
        if (!ruleMap.has(suffix)) ruleMap.set(suffix, { ...rule, token: suffix })
      }
      for (const [pattern, alias] of TOKEN_ALIASES) {
        if (pattern.test(clean) && !ruleMap.has(alias)) ruleMap.set(alias, { ...rule, token: alias })
      }
    }
  }

  const colors: Record<string, string> = {}
  for (const [key, value] of Object.entries(theme.colors ?? {})) {
    if (typeof value !== 'string') continue
    if (/^#[0-9a-fA-F]{3,8}$/.test(value)) colors[key] = normalizeHex(value)
  }

  return {
    base,
    inherit: true,
    rules: [...ruleMap.values()],
    colors,
  }
}

function normalizeHex(value: string): string {
  let color = value.trim()
  if (!color.startsWith('#')) color = `#${color}`
  if (color.length === 4) {
    color = `#${color[1]}${color[1]}${color[2]}${color[2]}${color[3]}${color[3]}`
  }
  return color
}

function normalizeCssColor(value: string): string {
  if (/^#[0-9a-fA-F]{3,8}$/.test(value)) return normalizeHex(value)
  return value
}

function isLightColor(value: string | undefined): boolean {
  if (!value) return false
  const normalized = normalizeHex(value).slice(1)
  if (normalized.length < 6) return false
  const r = Number.parseInt(normalized.slice(0, 2), 16)
  const g = Number.parseInt(normalized.slice(2, 4), 16)
  const b = Number.parseInt(normalized.slice(4, 6), 16)
  return (r * 299 + g * 587 + b * 114) / 1000 > 150
}
