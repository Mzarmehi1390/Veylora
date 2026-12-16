import { useEffect, useState } from 'react'
import type { AppInfo } from '@shared/types'
import { useLayoutStore } from '../stores/layout'
import { useUiStore } from '../stores/ui'
import { Icon } from './Icon'

const SHORTCUTS: { group: string; items: [string, string][] }[] = [
  {
    group: 'General',
    items: [
      ['Command Palette', 'Ctrl+Shift+P'],
      ['Quick Open File', 'Ctrl+P'],
      ['Open Folder', 'Ctrl+K Ctrl+O'],
      ['Settings', 'Ctrl+,'],
      ['Keyboard Shortcuts', 'Ctrl+K Ctrl+S'],
    ],
  },
  {
    group: 'Files',
    items: [
      ['New File', 'Ctrl+N'],
      ['Open File', 'Ctrl+O'],
      ['Save', 'Ctrl+S'],
      ['Save As', 'Ctrl+Shift+S'],
      ['Save All', 'Ctrl+K S'],
      ['Close Editor', 'Ctrl+W'],
    ],
  },
  {
    group: 'Navigation',
    items: [
      ['Go to Line', 'Ctrl+G'],
      ['Next Editor', 'Ctrl+Tab'],
      ['Previous Editor', 'Ctrl+Shift+Tab'],
      ['Toggle Side Bar', 'Ctrl+B'],
      ['Toggle Panel', 'Ctrl+J'],
      ['Toggle Terminal', 'Ctrl+`'],
    ],
  },
  {
    group: 'Editing',
    items: [
      ['Undo / Redo', 'Ctrl+Z / Ctrl+Y'],
      ['Find / Replace', 'Ctrl+F / Ctrl+H'],
      ['Toggle Comment', 'Ctrl+/'],
      ['Format Document', 'Shift+Alt+F'],
      ['Duplicate Line', 'Shift+Alt+Down'],
      ['Delete Line', 'Ctrl+Shift+K'],
      ['Move Line Up / Down', 'Alt+Up / Alt+Down'],
      ['Toggle Word Wrap', 'Alt+Z'],
      ['Insert Snippet', 'Command Palette'],
    ],
  },
  {
    group: 'Views',
    items: [
      ['Explorer', 'Ctrl+Shift+E'],
      ['Search', 'Ctrl+Shift+F'],
      ['Source Control', 'Ctrl+Shift+G'],
      ['Run', 'Ctrl+Shift+D'],
      ['Extensions', 'Ctrl+Shift+X'],
      ['Veylora AI', 'Ctrl+Shift+A'],
      ['Problems', 'Ctrl+Shift+M'],
      ['Zen Mode', 'Ctrl+K Z'],
      ['Full Screen', 'F11'],
    ],
  },
  {
    group: 'Run and Debug',
    items: [
      ['Start / Continue Debugging', 'F5'],
      ['Run Active File Without Debugging', 'Ctrl+F5'],
      ['Toggle Breakpoint', 'F9'],
      ['Step Over', 'F10'],
      ['Step Into', 'F11'],
      ['Step Out', 'Shift+F11'],
      ['Pause', 'F6'],
      ['Stop Debugging', 'Shift+F5'],
      ['Restart Debugging', 'Ctrl+Shift+F5'],
      ['Run npm Script', 'Ctrl+Shift+R'],
      ['New Terminal', 'Ctrl+Shift+`'],
      ['Split Terminal', 'Ctrl+Shift+5'],
    ],
  },
  {
    group: 'Testing',
    items: [
      ['Focus Test Explorer', 'Testing: Focus Test Explorer'],
      ['Run All Tests', 'Testing: Run All Tests'],
      ['Run Tests in Current File', 'Testing: Run Tests in Current File'],
      ['Refresh Tests', 'Testing: Refresh Tests'],
    ],
  },
]

export function ShortcutsOverlay() {
  const open = useUiStore((state) => state.shortcutsOpen)
  const close = useUiStore((state) => state.closeShortcuts)
  if (!open) return null
  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <div className="modal fade-in" style={{ width: 'min(760px, 92vw)' }}>
        <div className="modal-header">
          <Icon name="codicon-keyboard" />
          Keyboard Shortcuts
          <span className="grow" />
          <button
            className="btn small"
            title="Open the keybinding editor"
            onClick={() => {
              close()
              useLayoutStore.getState().setSidebarView('settings')
            }}
          >
            <Icon name="codicon-edit" /> Customize
          </button>
          <button className="icon-btn" onClick={close}>
            <Icon name="codicon-close" />
          </button>
        </div>
        <div className="modal-body" style={{ maxHeight: '68vh', overflow: 'auto', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 22 }}>
          {SHORTCUTS.map((section) => (
            <div key={section.group}>
              <div className="ext-group-title" style={{ padding: '0 0 6px' }}>{section.group}</div>
              {section.items.map(([label, keys]) => (
                <div className="shortcut-row" key={label}>
                  <span>{label}</span>
                  <span className="kbd">{keys}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

export function AboutDialog() {
  const open = useUiStore((state) => state.aboutOpen)
  const close = useUiStore((state) => state.closeAbout)
  const [info, setInfo] = useState<AppInfo | null>(null)
  useEffect(() => {
    if (open && !info) void window.veylora.app.info().then(setInfo)
  }, [open, info])
  if (!open) return null
  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <div className="modal fade-in" style={{ width: 430 }}>
        <div className="modal-body" style={{ alignItems: 'center', textAlign: 'center', padding: 28 }}>
          <div className="welcome-logo" style={{ width: 64, height: 64, marginBottom: 6 }}>V</div>
          <div style={{ fontSize: 22, fontWeight: 700 }}>
            Vey<span style={{ color: 'var(--accent-strong)' }}>lora</span>
          </div>
          <div className="muted" style={{ fontSize: 12 }}>
            Version {info?.version ?? '0.1.0'} · Professional desktop code editor
          </div>
          <div style={{ height: 10 }} />
          <table style={{ fontSize: 11.5, color: 'var(--text-dim)', borderSpacing: '8px 4px', textAlign: 'left' }}>
            <tbody>
              <tr><td className="faint">Electron</td><td>{info?.electron ?? '—'}</td></tr>
              <tr><td className="faint">Chromium</td><td>{info?.chrome ?? '—'}</td></tr>
              <tr><td className="faint">Node.js</td><td>{info?.node ?? '—'}</td></tr>
              <tr><td className="faint">Platform</td><td>{info?.platform ?? '—'}</td></tr>
            </tbody>
          </table>
          <div className="muted" style={{ fontSize: 11, lineHeight: 1.6, marginTop: 8 }}>
            Built on Monaco, xterm.js and node-pty. Local-first, zero telemetry.
          </div>
        </div>
        <div className="modal-footer" style={{ justifyContent: 'center' }}>
          <button className="btn primary" onClick={close}>Close</button>
        </div>
      </div>
    </div>
  )
}
