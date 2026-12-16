import type { ExtensionKeybindingContribution } from '@shared/types'
import {
  getCommands,
  newTerminal,
  pickTheme,
  runCommand,
  showCommandPalette,
  showGoToLine,
  showQuickOpen,
  splitTerminal,
  toggleTerminal,
} from './commands'
import { openFileDialog, openFolderDialog, runActiveFile, saveActive, saveAs } from './actions'
import { useKeybindingsStore } from '../stores/keybindings'
import { useLayoutStore } from '../stores/layout'
import { useDebugStore } from '../stores/debug'
import { useFilesStore } from '../stores/files'
import { useUiStore } from '../stores/ui'
import { closeTab } from './actions'

interface Binding {
  run: () => unknown
}

export function comboOf(event: KeyboardEvent): string {
  const parts: string[] = []
  if (event.ctrlKey) parts.push('Ctrl')
  if (event.shiftKey) parts.push('Shift')
  if (event.altKey) parts.push('Alt')
  if (event.metaKey) parts.push('Meta')
  let key = event.key
  if (key === ' ') key = 'Space'
  if (key === 'Escape') key = 'Esc'
  if (key === 'ArrowUp') key = 'Up'
  if (key === 'ArrowDown') key = 'Down'
  if (key === 'ArrowLeft') key = 'Left'
  if (key === 'ArrowRight') key = 'Right'
  if (key.length === 1) key = key.toUpperCase()
  parts.push(key)
  return parts.join('+')
}

const DIRECT: Record<string, Binding> = {
  'Ctrl+Shift+P': { run: showCommandPalette },
  F1: { run: showCommandPalette },
  'Ctrl+P': { run: showQuickOpen },
  'Ctrl+S': { run: saveActive },
  'Ctrl+Shift+S': { run: saveAs },
  'Ctrl+N': { run: () => import('./commands').then((m) => m.runCommand('file.newFile')) },
  'Ctrl+O': { run: openFileDialog },
  'Ctrl+Shift+O': { run: () => import('./commands').then((m) => m.runCommand('language.goToSymbol')) },
  'Ctrl+T': { run: () => import('./commands').then((m) => m.runCommand('language.workspaceSymbol')) },
  F2: { run: () => import('./commands').then((m) => m.runCommand('language.rename')) },
  F12: { run: () => import('./commands').then((m) => m.runCommand('language.goToDefinition')) },
  'Alt+F12': { run: () => import('./commands').then((m) => m.runCommand('language.peekDefinition')) },
  'Shift+F12': { run: () => import('./commands').then((m) => m.runCommand('language.findReferences')) },
  'Ctrl+.': { run: () => import('./commands').then((m) => m.runCommand('language.quickFix')) },
  'Shift+Alt+F': { run: () => import('./commands').then((m) => m.runCommand('edit.formatDocument')) },
  'Ctrl+W': { run: async () => { const active = useFilesStore.getState().active; if (active) await closeTab(active) } },
  'Ctrl+Shift+T': { run: () => import('./commands').then((m) => m.runCommand('file.reopenClosedEditor')) },
  'Ctrl+\\': { run: () => import('./commands').then((m) => m.runCommand('view.splitEditor')) },
  'Ctrl+1': { run: () => import('./commands').then((m) => m.runCommand('view.focusMainGroup')) },
  'Ctrl+2': { run: () => import('./commands').then((m) => m.runCommand('view.focusSideGroup')) },
  'Ctrl+B': { run: () => useLayoutStore.getState().toggleSidebar() },
  'Ctrl+J': { run: () => useLayoutStore.getState().togglePanel() },
  'Ctrl+`': { run: toggleTerminal },
  'Ctrl+Shift+`': { run: newTerminal },
  'Ctrl+Shift+5': { run: splitTerminal },
  'Ctrl+Shift+E': { run: () => useLayoutStore.getState().toggleSidebar('explorer') },
  'Ctrl+Shift+F': { run: () => useLayoutStore.getState().toggleSidebar('search') },
  'Ctrl+Shift+G': { run: () => useLayoutStore.getState().toggleSidebar('scm') },
  'Ctrl+Shift+D': { run: () => useLayoutStore.getState().toggleSidebar('run') },
  'Ctrl+Shift+X': { run: () => useLayoutStore.getState().toggleSidebar('extensions') },
  'Ctrl+Shift+A': { run: () => useLayoutStore.getState().toggleSidebar('ai') },
  'Ctrl+,': { run: () => useLayoutStore.getState().setSidebarView('settings') },
  'Ctrl+G': { run: showGoToLine },
  'Ctrl+Tab': { run: () => cycle(1) },
  'Ctrl+Shift+Tab': { run: () => cycle(-1) },
  'Alt+Z': { run: () => import('./commands').then((m) => m.runCommand('view.toggleWordWrap')) },
  F11: {
    run: () => {
      if (useDebugStore.getState().status === 'paused') return useDebugStore.getState().step('into')
      return window.veylora.window.isFullScreen().then((current) => window.veylora.window.setFullScreen(!current))
    },
  },
  F10: { run: () => useDebugStore.getState().step('over') },
  'Shift+F11': { run: () => useDebugStore.getState().step('out') },
  F9: { run: () => import('./commands').then((m) => m.runCommand('debug.toggleBreakpoint')) },
  F6: { run: () => useDebugStore.getState().pause() },
  F5: { run: () => useDebugStore.getState().startOrContinue() },
  'Ctrl+F5': { run: runActiveFile },
  'Shift+F5': { run: () => useDebugStore.getState().stop() },
  'Ctrl+Shift+F5': { run: () => useDebugStore.getState().restart() },
  'Ctrl+Shift+M': { run: () => useLayoutStore.getState().setPanelTab('problems') },
  'Ctrl+Shift+R': { run: () => import('./commands').then((m) => m.runCommand('run.npmScript')) },
  'Ctrl+=': { run: () => window.veylora.window.zoom(0.5) },
  'Ctrl+-': { run: () => window.veylora.window.zoom(-0.5) },
  'Ctrl+0': { run: () => window.veylora.window.resetZoom() },
  'Ctrl+Shift+I': { run: () => import('./commands').then((m) => m.runCommand('ai.focus')) },
}

const CHORDS: Record<string, Binding> = {
  'Ctrl+K Ctrl+S': { run: () => useUiStore.getState().openShortcuts() },
  'Ctrl+K Ctrl+T': { run: pickTheme },
  'Ctrl+K Z': { run: () => useLayoutStore.getState().toggleZen() },
  'Ctrl+K O': { run: openFolderDialog },
  'Ctrl+K S': { run: () => import('./commands').then((m) => m.runCommand('file.saveAll')) },
  'Ctrl+K W': { run: () => import('./commands').then((m) => m.runCommand('file.closeAllEditors')) },
  'Ctrl+K Ctrl+0': { run: () => import('./commands').then((m) => m.runCommand('edit.foldAll')) },
  'Ctrl+K Ctrl+J': { run: () => import('./commands').then((m) => m.runCommand('edit.unfoldAll')) },
  'Ctrl+K Ctrl+F': { run: () => import('./commands').then((m) => m.runCommand('edit.formatSelection')) },
  'Ctrl+K Ctrl+X': { run: () => import('./commands').then((m) => m.runCommand('edit.trimWhitespace')) },
  'Ctrl+K Ctrl+C': { run: () => import('./commands').then((m) => m.runCommand('edit.addLineComment')) },
  'Ctrl+K Ctrl+U': { run: () => import('./commands').then((m) => m.runCommand('edit.removeLineComment')) },
  'Ctrl+K Ctrl+B': { run: () => import('./commands').then((m) => m.runCommand('edit.toggleBlockComment')) },
  'Ctrl+K Ctrl+\\': { run: () => import('./commands').then((m) => m.runCommand('view.splitEditorOrthogonal')) },
  'Ctrl+K Ctrl+L': { run: () => import('./commands').then((m) => m.runCommand('edit.toggleFold')) },
  'Ctrl+K Ctrl+1': { run: () => import('./commands').then((m) => m.runCommand('edit.foldLevel1')) },
  'Ctrl+K Ctrl+2': { run: () => import('./commands').then((m) => m.runCommand('edit.foldLevel2')) },
  'Ctrl+K Ctrl+3': { run: () => import('./commands').then((m) => m.runCommand('edit.foldLevel3')) },
  'Ctrl+K Ctrl+4': { run: () => import('./commands').then((m) => m.runCommand('edit.foldLevel4')) },
  'Ctrl+K Ctrl+5': { run: () => import('./commands').then((m) => m.runCommand('edit.foldLevel5')) },
  'Ctrl+K Ctrl+6': { run: () => import('./commands').then((m) => m.runCommand('edit.foldLevel6')) },
  'Ctrl+K Ctrl+7': { run: () => import('./commands').then((m) => m.runCommand('edit.foldLevel7')) },
  'Ctrl+K Ctrl+8': { run: () => import('./commands').then((m) => m.runCommand('edit.foldLevel8')) },
  'Ctrl+K Ctrl+9': { run: () => import('./commands').then((m) => m.runCommand('edit.foldAll')) },
}

let extensionDirect = new Map<string, string>()
let extensionChords = new Map<string, string>()
let extensionStarters = new Set<string>()

export function setExtensionKeybindings(bindings: ExtensionKeybindingContribution[], platform = window.veylora.platform): void {
  extensionDirect = new Map()
  extensionChords = new Map()
  extensionStarters = new Set()
  for (const binding of bindings) {
    const raw = platform === 'darwin' && binding.mac ? binding.mac : binding.key
    const combo = normalizeKeybinding(raw)
    if (!combo) continue
    if (combo.includes(' ')) {
      const [starter] = combo.split(' ')
      extensionStarters.add(starter)
      extensionChords.set(combo, binding.command)
    } else {
      extensionDirect.set(combo, binding.command)
    }
  }
}

let defaultComboCache: { count: number; map: Map<string, string> } | null = null

/**
 * The default key combination for every registered command, used so that a
 * user override can free the command's original shortcut.
 */
function defaultCommandForCombo(combo: string): string | undefined {
  const commands = getCommands()
  if (!defaultComboCache || defaultComboCache.count !== commands.length) {
    const map = new Map<string, string>()
    for (const command of commands) {
      if (!command.keybinding) continue
      const normalized = normalizeKeybinding(command.keybinding)
      if (normalized) map.set(normalized, command.id)
    }
    defaultComboCache = { count: commands.length, map }
  }
  return defaultComboCache.map.get(combo)
}

export function normalizeKeybinding(value: string): string {  return value
    .trim()
    .split(/\s+/)
    .map((part) =>
      part
        .split('+')
        .map((token) => {
          const lower = token.toLowerCase()
          if (lower === 'ctrl' || lower === 'control') return 'Ctrl'
          if (lower === 'shift') return 'Shift'
          if (lower === 'alt' || lower === 'option') return 'Alt'
          if (lower === 'meta' || lower === 'cmd' || lower === 'command' || lower === 'win') return 'Meta'
          if (lower === 'escape') return 'Esc'
          if (lower === 'space') return 'Space'
          if (lower === 'up' || lower === 'down' || lower === 'left' || lower === 'right') {
            return lower.charAt(0).toUpperCase() + lower.slice(1)
          }
          return token.length === 1 ? token.toUpperCase() : token
        })
        .join('+'),
    )
    .filter(Boolean)
    .join(' ')
}

function runExtensionCommand(command: string): void {
  void window.veylora.extensions.executeCommand(command).catch(() => undefined)
}

export function installKeybindings(): () => void {
  let pendingChord = ''
  let chordTimer: ReturnType<typeof setTimeout> | null = null

  const onKeyDown = (event: KeyboardEvent): void => {
    if (useKeybindingsStore.getState().recording) return
    const combo = comboOf(event)

    if (event.key === 'Escape') {
      const ui = useUiStore.getState()
      if (ui.quickPick) {
        ui.closeQuickPick()
        event.preventDefault()
        return
      }
      if (ui.contextMenu) {
        ui.closeContextMenu()
        event.preventDefault()
        return
      }
      if (ui.modal) {
        ui.resolveModal(null)
        event.preventDefault()
        return
      }
      if (ui.aboutOpen) {
        ui.closeAbout()
        event.preventDefault()
        return
      }
      if (ui.shortcutsOpen) {
        ui.closeShortcuts()
        event.preventDefault()
        return
      }
    }

    if (pendingChord) {
      const full = `${pendingChord} ${combo}`
      pendingChord = ''
      if (chordTimer) clearTimeout(chordTimer)
      const override = useKeybindingsStore.getState().overrides[full]
      if (override !== undefined) {
        event.preventDefault()
        event.stopPropagation()
        if (override) void runCommand(override)
        return
      }
      const extensionChord = extensionChords.get(full)
      if (extensionChord) {
        event.preventDefault()
        event.stopPropagation()
        runExtensionCommand(extensionChord)
        return
      }
      const chord = CHORDS[full]
      if (chord) {
        event.preventDefault()
        void chord.run()
        return
      }
    }

    if (combo === 'Ctrl+K' || extensionStarters.has(combo)) {
      const target = event.target as HTMLElement | null
      if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable) return
      pendingChord = combo
      if (chordTimer) clearTimeout(chordTimer)
      chordTimer = setTimeout(() => {
        pendingChord = ''
      }, 1800)
      event.preventDefault()
      return
    }

    const overrides = useKeybindingsStore.getState().overrides
    const directOverride = overrides[combo]
    if (directOverride !== undefined) {
      event.preventDefault()
      event.stopPropagation()
      if (directOverride) void runCommand(directOverride)
      return
    }
    const defaultCommand = defaultCommandForCombo(combo)
    if (defaultCommand && defaultCommand in overrides) {
      // The command was rebound (or unbound), so its old shortcut is free.
      event.preventDefault()
      event.stopPropagation()
      return
    }

    const extensionCommand = extensionDirect.get(combo)
    if (extensionCommand) {
      const target = event.target as HTMLElement | null
      const typing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable
      if (typing && !event.ctrlKey && !event.altKey && !event.metaKey && event.key.length === 1) return
      event.preventDefault()
      event.stopPropagation()
      runExtensionCommand(extensionCommand)
      return
    }

    const binding = DIRECT[combo]
    if (binding) {
      const target = event.target as HTMLElement | null
      const typing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable
      if (typing && !event.ctrlKey && !event.altKey && !event.metaKey && event.key.length === 1) return
      event.preventDefault()
      event.stopPropagation()
      void binding.run()
    }
  }

  window.addEventListener('keydown', onKeyDown, true)
  return () => {
    window.removeEventListener('keydown', onKeyDown, true)
    if (chordTimer) clearTimeout(chordTimer)
  }
}

function cycle(direction: 1 | -1): void {
  const { tabs, active, setActive } = useFilesStore.getState()
  if (tabs.length === 0) return
  const index = tabs.findIndex((tab) => tab.path === active)
  const next = (index + direction + tabs.length) % tabs.length
  setActive(tabs[next].path)
}
