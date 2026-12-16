import { useEffect, useRef, useState } from 'react'
import { runCommand, showCommandPalette } from '../lib/commands'
import { useFilesStore } from '../stores/files'
import { useWorkspaceStore } from '../stores/workspace'
import { Icon } from './Icon'

interface MenuEntry {
  label?: string
  command?: string
  shortcut?: string
  separator?: boolean
  danger?: boolean
  disabled?: boolean
}

interface MenuDef {
  label: string
  items: MenuEntry[]
}

const MENUS: MenuDef[] = [
  {
    label: 'File',
    items: [
      { label: 'New File', command: 'file.newFile', shortcut: 'Ctrl+N' },
      { label: 'New Folder', command: 'file.newFolder' },
      { separator: true },
      { label: 'Open File…', command: 'file.openFile', shortcut: 'Ctrl+O' },
      { label: 'Open Folder…', command: 'file.openFolder', shortcut: 'Ctrl+Shift+O' },
      { label: 'Open Recent…', command: 'file.openRecent' },
      { separator: true },
      { label: 'Save', command: 'file.save', shortcut: 'Ctrl+S' },
      { label: 'Save As…', command: 'file.saveAs', shortcut: 'Ctrl+Shift+S' },
      { label: 'Save All', command: 'file.saveAll', shortcut: 'Ctrl+K S' },
      { separator: true },
      { label: 'Close Editor', command: 'file.closeEditor', shortcut: 'Ctrl+W' },
      { label: 'Close All Editors', command: 'file.closeAllEditors' },
      { separator: true },
      { label: 'Settings', command: 'file.openSettings', shortcut: 'Ctrl+,' },
      { label: 'Settings (JSON)', command: 'file.openSettingsJson' },
    ],
  },
  {
    label: 'Edit',
    items: [
      { label: 'Undo', command: 'edit.undo', shortcut: 'Ctrl+Z' },
      { label: 'Redo', command: 'edit.redo', shortcut: 'Ctrl+Y' },
      { separator: true },
      { label: 'Cut', command: 'edit.cut', shortcut: 'Ctrl+X' },
      { label: 'Copy', command: 'edit.copy', shortcut: 'Ctrl+C' },
      { label: 'Paste', command: 'edit.paste', shortcut: 'Ctrl+V' },
      { separator: true },
      { label: 'Find', command: 'edit.find', shortcut: 'Ctrl+F' },
      { label: 'Replace', command: 'edit.replace', shortcut: 'Ctrl+H' },
      { separator: true },
      { label: 'Format Document', command: 'edit.formatDocument', shortcut: 'Shift+Alt+F' },
      { label: 'Toggle Line Comment', command: 'edit.toggleComment', shortcut: 'Ctrl+/' },
      { label: 'Duplicate Line', command: 'edit.duplicateLine', shortcut: 'Shift+Alt+Down' },
      { label: 'Delete Line', command: 'edit.deleteLine', shortcut: 'Ctrl+Shift+K' },
      { separator: true },
      { label: 'Change Language Mode', command: 'language.change' },
      { label: 'Change Indentation', command: 'language.indentation' },
      { label: 'Change End of Line', command: 'language.eol' },
    ],
  },
  {
    label: 'Selection',
    items: [
      { label: 'Select All', command: 'edit.selectAll', shortcut: 'Ctrl+A' },
      { label: 'Expand Line Selection', command: 'edit.selectAll', shortcut: 'Ctrl+L' },
    ],
  },
  {
    label: 'View',
    items: [
      { label: 'Command Palette…', command: 'go.commandPalette', shortcut: 'Ctrl+Shift+P' },
      { label: 'Open View…', command: 'go.quickOpen', shortcut: 'Ctrl+P' },
      { separator: true },
      { label: 'Explorer', command: 'view.explorer', shortcut: 'Ctrl+Shift+E' },
      { label: 'Search', command: 'view.search', shortcut: 'Ctrl+Shift+F' },
      { label: 'Source Control', command: 'view.scm', shortcut: 'Ctrl+Shift+G' },
      { label: 'Run and Scripts', command: 'view.run', shortcut: 'Ctrl+Shift+D' },
      { label: 'Extensions', command: 'view.extensions', shortcut: 'Ctrl+Shift+X' },
      { label: 'Veylora AI', command: 'view.ai', shortcut: 'Ctrl+Shift+A' },
      { label: 'Settings', command: 'view.settings', shortcut: 'Ctrl+,' },
      { separator: true },
      { label: 'Toggle Primary Side Bar', command: 'view.toggleSidebar', shortcut: 'Ctrl+B' },
      { label: 'Toggle Panel', command: 'view.togglePanel', shortcut: 'Ctrl+J' },
      { label: 'Problems', command: 'view.problems', shortcut: 'Ctrl+Shift+M' },
      { label: 'Output', command: 'view.output' },
      { separator: true },
      { label: 'Color Theme', command: 'view.theme', shortcut: 'Ctrl+K Ctrl+T' },
      { label: 'Toggle Word Wrap', command: 'view.toggleWordWrap', shortcut: 'Alt+Z' },
      { label: 'Zen Mode', command: 'view.zenMode', shortcut: 'Ctrl+K Z' },
      { label: 'Toggle Full Screen', command: 'view.fullscreen', shortcut: 'F11' },
      { separator: true },
      { label: 'Zoom In', command: 'view.zoomIn', shortcut: 'Ctrl+=' },
      { label: 'Zoom Out', command: 'view.zoomOut', shortcut: 'Ctrl+-' },
      { label: 'Reset Zoom', command: 'view.zoomReset', shortcut: 'Ctrl+0' },
    ],
  },
  {
    label: 'Go',
    items: [
      { label: 'Go to File…', command: 'go.quickOpen', shortcut: 'Ctrl+P' },
      { label: 'Go to Line/Column…', command: 'go.gotoLine', shortcut: 'Ctrl+G' },
      { separator: true },
      { label: 'Next Editor', command: 'go.nextTab', shortcut: 'Ctrl+Tab' },
      { label: 'Previous Editor', command: 'go.previousTab', shortcut: 'Ctrl+Shift+Tab' },
    ],
  },
  {
    label: 'Run',
    items: [
      { label: 'Run Active File', command: 'run.activeFile', shortcut: 'F5' },
      { label: 'Run npm Script…', command: 'run.npmScript', shortcut: 'Ctrl+Shift+R' },
      { separator: true },
      { label: 'Show Run and Scripts', command: 'view.run', shortcut: 'Ctrl+Shift+D' },
    ],
  },
  {
    label: 'Terminal',
    items: [
      { label: 'New Terminal', command: 'terminal.new', shortcut: 'Ctrl+Shift+`' },
      { label: 'Toggle Terminal', command: 'view.toggleTerminal', shortcut: 'Ctrl+`' },
      { label: 'Clear Terminal', command: 'terminal.clear' },
      { label: 'Kill Terminal', command: 'terminal.kill' },
    ],
  },
  {
    label: 'Help',
    items: [
      { label: 'Keyboard Shortcuts', command: 'help.shortcuts', shortcut: 'Ctrl+K Ctrl+S' },
      { label: 'Reload Window', command: 'help.reload' },
      { separator: true },
      { label: 'About Veylora', command: 'help.about' },
    ],
  },
]

export function TitleBar() {
  const [openMenu, setOpenMenu] = useState<string | null>(null)
  const [maximized, setMaximized] = useState(false)
  const barRef = useRef<HTMLDivElement>(null)
  const workspace = useWorkspaceStore((state) => state.name)
  const active = useFilesStore((state) => state.active)
  const activeTab = useFilesStore((state) => state.tabs.find((tab) => tab.path === active))

  useEffect(() => {
    void window.veylora.window.isMaximized().then(setMaximized)
    return window.veylora.window.onMaximizeChange(setMaximized)
  }, [])

  useEffect(() => {
    if (!openMenu) return
    const onDown = (event: MouseEvent): void => {
      if (barRef.current && !barRef.current.contains(event.target as Node)) setOpenMenu(null)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpenMenu(null)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [openMenu])

  const runEntry = (entry: MenuEntry): void => {
    if (entry.disabled || !entry.command) return
    setOpenMenu(null)
    void runCommand(entry.command)
  }

  return (
    <header
      className="titlebar"
      ref={barRef}
      onDoubleClick={(event) => {
        const target = event.target as HTMLElement
        if (target.closest('.no-drag')) return
        window.veylora.window.toggleMaximize()
      }}
    >
      <div className="titlebar-left">
        <div className="app-mark">N</div>
        <nav className="menubar">
          {MENUS.map((menu) => (
            <div key={menu.label} style={{ position: 'relative' }}>
              <button
                className={`menu-item ${openMenu === menu.label ? 'open' : ''}`}
                onClick={() => setOpenMenu(openMenu === menu.label ? null : menu.label)}
                onMouseEnter={() => openMenu && setOpenMenu(menu.label)}
              >
                {menu.label}
              </button>
              {openMenu === menu.label ? (
                <div
                  className="context-menu fade-in"
                  style={{ position: 'absolute', top: 30, left: 0, minWidth: 250, maxHeight: '76vh', overflow: 'auto' }}
                >
                  {menu.items.map((entry, index) =>
                    entry.separator ? (
                      <div className="context-sep" key={`sep-${index}`} />
                    ) : (
                      <div
                        key={`${entry.label}-${index}`}
                        className={`context-item ${entry.disabled ? 'disabled' : ''} ${entry.danger ? 'danger' : ''}`}
                        onClick={() => runEntry(entry)}
                      >
                        <span className="ctx-label">{entry.label}</span>
                        {entry.shortcut ? <span className="ctx-shortcut">{entry.shortcut}</span> : null}
                      </div>
                    ),
                  )}
                </div>
              ) : null}
            </div>
          ))}
        </nav>
      </div>

      <div className="titlebar-center">
        <button className="command-center no-drag" onClick={showCommandPalette} title="Search commands (Ctrl+Shift+P)">
          <Icon name="codicon-search" />
          <span className="grow">
            {activeTab ? activeTab.name : workspace ? workspace : 'Veylora'}
          </span>
          <span className="kbd" style={{ fontSize: 9.5 }}>Ctrl+Shift+P</span>
        </button>
      </div>

      <div className="titlebar-right">
        <div className="window-controls no-drag">
          <button className="win-btn" onClick={() => window.veylora.window.minimize()} title="Minimize">
            <Icon name="codicon-chrome-minimize" />
          </button>
          <button
            className="win-btn"
            onClick={() => window.veylora.window.toggleMaximize()}
            title={maximized ? 'Restore' : 'Maximize'}
          >
            <Icon name={maximized ? 'codicon-chrome-restore' : 'codicon-chrome-maximize'} />
          </button>
          <button className="win-btn close" onClick={() => window.veylora.window.close()} title="Close">
            <Icon name="codicon-chrome-close" />
          </button>
        </div>
      </div>
    </header>
  )
}
