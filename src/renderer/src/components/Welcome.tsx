import { useEffect, useState } from 'react'
import type { AppInfo } from '@shared/types'
import { openFileDialog, openFolderDialog, openFolder, openWorkspaceFile, newUntitledFile } from '../lib/actions'
import { showCommandPalette, showQuickOpen } from '../lib/commands'
import { useLayoutStore } from '../stores/layout'
import { useWorkspaceStore } from '../stores/workspace'
import { Icon } from './Icon'

const SHORTCUTS: [string, string][] = [
  ['Command Palette', 'Ctrl+Shift+P'],
  ['Quick Open', 'Ctrl+P'],
  ['Toggle Terminal', 'Ctrl+`'],
  ['Search Workspace', 'Ctrl+Shift+F'],
  ['Source Control', 'Ctrl+Shift+G'],
  ['Run Active File', 'F5'],
]

export function Welcome() {
  const recent = useWorkspaceStore((state) => state.recent)
  const close = useWorkspaceStore((state) => state.close)
  const [info, setInfo] = useState<AppInfo | null>(null)

  useEffect(() => {
    void window.veylora.app.info().then(setInfo)
  }, [])

  return (
    <div className="welcome">
      <div className="welcome-inner">
        <div className="welcome-brand">
          <div className="welcome-logo">V</div>
          <div>
            <div className="welcome-title">
              Vey<span>lora</span>
            </div>
          </div>
        </div>
        <div className="welcome-sub">A fast, local-first desktop editor built on Monaco, Tauri and Rust.</div>

        <div className="welcome-actions">
          <button className="btn primary" onClick={() => void newUntitledFile()}>
            <Icon name="codicon-new-file" /> New File
          </button>
          <button className="btn" onClick={() => void openFileDialog()}>
            <Icon name="codicon-go-to-file" /> Open File
          </button>
          <button className="btn" onClick={() => void openFolderDialog()}>
            <Icon name="codicon-folder-opened" /> Open Folder
          </button>
          <button className="btn" onClick={() => void openWorkspaceFile()}>
            <Icon name="codicon-layout" /> Open Workspace…
          </button>
          <button className="btn" onClick={() => useLayoutStore.getState().setSidebarView('remote')}>
            <Icon name="codicon-remote" /> Remote SSH
          </button>
          <button className="btn ghost" onClick={showCommandPalette}>
            <Icon name="codicon-command-palette" /> Commands
          </button>
        </div>

        <div className="welcome-grid">
          <section className="welcome-section">
            <h3>Recent</h3>
            {recent.length === 0 ? (
              <div className="welcome-empty">
                No recent folders yet. Open a folder to unlock the explorer, search, source control and terminal.
              </div>
            ) : (
              <div className="recent-list">
                {recent.slice(0, 8).map((folder) => (
                  <div
                    key={folder.path}
                    className="recent-item"
                    title={folder.path}
                    onClick={() => void openFolder(folder.path)}
                    onContextMenu={(event) => {
                      event.preventDefault()
                      void useWorkspaceStore.getState().removeRecent(folder.path)
                    }}
                  >
                    <Icon name={folder.path.endsWith('.veylora-workspace') ? 'codicon-layout' : 'codicon-folder-opened'} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="name truncate">{folder.name}</div>
                      <div className="path truncate">{folder.path}</div>
                    </div>
                    <span className="faint" style={{ fontSize: 10 }}>
                      Remove
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="welcome-section">
            <h3>Getting Started</h3>
            <div className="shortcut-list">
              {SHORTCUTS.map(([label, keys]) => (
                <div className="shortcut-row" key={label}>
                  <span>{label}</span>
                  <span className="kbd">{keys}</span>
                </div>
              ))}
              <div className="shortcut-row" onClick={showQuickOpen} style={{ cursor: 'pointer' }}>
                <span>Open a file by name</span>
                <span className="kbd">Ctrl+P</span>
              </div>
              <div
                className="shortcut-row"
                onClick={() => void close()}
                style={{ cursor: 'pointer' }}
              >
                <span>Close the current folder</span>
                <span className="faint">Explorer →</span>
              </div>
            </div>
          </section>
        </div>

        <div className="welcome-footer">
          <span>Version {info?.version ?? '0.1.0'}</span>
          <span>Tauri {info?.tauri ?? ''}</span>
          <span>WebView {info?.webview ?? ''}</span>
          <span className="grow" />
          <span>Zero telemetry · Local-first</span>
        </div>
      </div>
    </div>
  )
}
