import { useEffect, useRef } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal } from '@xterm/xterm'
import type { IBufferRange, ILink, ILinkProvider } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { dirname, joinPath } from '../lib/path'
import { openPath } from '../lib/actions'
import { useFilesStore } from '../stores/files'
import { notify } from '../stores/notifications'
import { useSettingsStore } from '../stores/settings'
import { terminalReplayBuffer, useTerminalStore } from '../stores/terminal'
import { useWorkspaceStore } from '../stores/workspace'
import { Icon } from './Icon'

export function TerminalPane({ visible }: { visible: boolean }) {
  const sessions = useTerminalStore((state) => state.sessions)
  const activeId = useTerminalStore((state) => state.activeId)
  const splitId = useTerminalStore((state) => state.splitId)
  const root = useWorkspaceStore((state) => state.root)
  const activeFile = useFilesStore((state) => state.active)
  const splitSession = splitId ? sessions.find((session) => session.id === splitId) : undefined
  const activeSession = sessions.find((session) => session.id === activeId) ?? sessions[0]

  const cwd = (() => {
    if (activeFile && !activeFile.startsWith('untitled:') && dirname(activeFile) !== activeFile) {
      return dirname(activeFile)
    }
    return root
  })()

  useEffect(() => {
    if (!visible) return
    if (sessions.length > 0 || !cwd) return
    void useTerminalStore.getState().ensure(cwd)
  }, [visible, sessions.length, cwd])

  if (sessions.length === 0) {
    return (
      <div className="panel-empty">
        <Icon name="codicon-terminal" size={26} />
        <div>No terminal session running.</div>
        {cwd ? (
          <button className="btn small primary" onClick={() => void useTerminalStore.getState().create(cwd)}>
            <Icon name="codicon-add" /> New Terminal
          </button>
        ) : (
          <div className="faint">Open a folder to start a terminal in it.</div>
        )}
      </div>
    )
  }

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', position: 'relative' }}>
      {sessions.length > 1 ? (
        <div className="terminal-tabs">
          {sessions.map((session, index) => (
            <div
              key={session.id}
              className={`terminal-tab ${session.id === activeId ? 'active' : ''} ${session.id === splitId ? 'split' : ''}`}
              title={`${session.shell} — ${session.cwd}`}
              onClick={() => useTerminalStore.getState().setActive(session.id)}
            >
              <Icon name="codicon-terminal" />
              {sanitizeName(session.name)} {index + 1}
              <button
                className="icon-btn"
                style={{ width: 16, height: 16 }}
                title="Kill Terminal"
                onClick={(event) => {
                  event.stopPropagation()
                  useTerminalStore.getState().close(session.id)
                }}
              >
                <Icon name="codicon-close" size={10} />
              </button>
            </div>
          ))}
        </div>
      ) : null}

      <div className="terminal-stack" style={sessions.length > 1 ? undefined : { top: 0 }}>
        {splitSession && activeSession && splitSession.id !== activeSession.id ? (
          <div className="terminal-split">
            <div className="terminal-pane" onMouseDown={() => useTerminalStore.getState().setActive(activeSession.id)}>
              <div className="terminal-instance">
                <TerminalInstance id={activeSession.id} active={visible} />
              </div>
            </div>
            <div className="terminal-pane" onMouseDown={() => useTerminalStore.getState().setActive(splitSession.id)}>
              <div className="terminal-instance">
                <TerminalInstance id={splitSession.id} active={false} />
              </div>
            </div>
          </div>
        ) : (
          sessions.map((session) => (
            <div
              key={session.id}
              className={`terminal-instance ${session.id === activeId ? '' : 'hidden'}`}
            >
              <TerminalInstance id={session.id} active={visible && session.id === activeId} />
            </div>
          ))
        )}
      </div>
    </div>
  )
}

function TerminalInstance({ id, active }: { id: string; active: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const terminalRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const settings = useSettingsStore((state) => state.settings)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const styles = getComputedStyle(document.documentElement)
    const terminal = new Terminal({
      fontSize: useSettingsStore.getState().settings.terminalFontSize,
      fontFamily: useSettingsStore.getState().settings.terminalFontFamily,
      cursorBlink: useSettingsStore.getState().settings.terminalCursorBlink,
      scrollback: useSettingsStore.getState().settings.terminalScrollback,
      allowTransparency: true,
      convertEol: false,
      macOptionIsMeta: true,
      theme: terminalTheme(styles),
    })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    terminal.loadAddon(new WebLinksAddon((_event, url) => void window.veylora.app.openExternal(url)))
    terminal.registerLinkProvider(createPathLinkProvider(terminal))
    terminal.open(host)
    terminalRef.current = terminal
    fitRef.current = fit

    const fitNow = (): void => {
      try {
        fit.fit()
        window.veylora.terminal.resize(id, terminal.cols, terminal.rows)
      } catch {
        /* The panel may be hidden or have zero size. */
      }
    }

    const dataSub = terminal.onData((data) => window.veylora.terminal.write(id, data))
    const replay = terminalReplayBuffer(id)
    const receive = window.veylora.terminal.onData((sessionId, data) => {
      if (sessionId === id) terminal.write(data)
    })
    if (replay) terminal.write(replay)
    const observer = new ResizeObserver(() => {
      requestAnimationFrame(fitNow)
    })
    observer.observe(host)
    requestAnimationFrame(fitNow)

    return () => {
      observer.disconnect()
      dataSub.dispose()
      receive()
      terminal.dispose()
      terminalRef.current = null
      fitRef.current = null
    }
  }, [id])

  useEffect(() => {
    const terminal = terminalRef.current
    if (!terminal) return
    const styles = getComputedStyle(document.documentElement)
    terminal.options.fontSize = settings.terminalFontSize
    terminal.options.fontFamily = settings.terminalFontFamily
    terminal.options.cursorBlink = settings.terminalCursorBlink
    terminal.options.scrollback = settings.terminalScrollback
    terminal.options.theme = terminalTheme(styles)
  }, [settings.terminalFontSize, settings.terminalFontFamily, settings.terminalCursorBlink, settings.terminalScrollback, settings.theme])

  useEffect(() => {
    if (!active) return
    const terminal = terminalRef.current
    const fit = fitRef.current
    const timer = setTimeout(() => {
      try {
        fit?.fit()
        if (terminal) window.veylora.terminal.resize(id, terminal.cols, terminal.rows)
        terminal?.focus()
      } catch {
        /* Ignore transient layout errors. */
      }
    }, 40)
    return () => clearTimeout(timer)
  }, [active, id])

  return <div className="terminal-host" ref={hostRef} />
}

function terminalTheme(styles: CSSStyleDeclaration): Record<string, string> {
  return {
    background: styles.getPropertyValue('--bg-panel').trim() || '#10131a',
    foreground: styles.getPropertyValue('--text').trim() || '#d7dce5',
    cursor: styles.getPropertyValue('--accent-strong').trim() || '#a78bfa',
    cursorAccent: styles.getPropertyValue('--bg-panel').trim() || '#10131a',
    selectionBackground: styles.getPropertyValue('--selection').trim() || 'rgba(139, 92, 246, 0.3)',
  }
}

function sanitizeName(name: string): string {
  return name.replace(/\.exe$/i, '')
}

interface PathLink {
  text: string
  index: number
  path: string
  line?: number
  column?: number
}

/**
 * Makes `path/to/file.ts:12:3` tokens in terminal output clickable, mirroring
 * VS Code's terminal link handling for compiler and test output.
 */
function createPathLinkProvider(terminal: Terminal): ILinkProvider {
  return {
    provideLinks(bufferLineNumber, callback) {
      let text = ''
      try {
        const line = terminal.buffer.active.getLine(bufferLineNumber - 1)
        if (!line) {
          callback(undefined)
          return
        }
        text = line.translateToString(true)
      } catch {
        callback(undefined)
        return
      }
      const found = findPathLinks(text)
      if (found.length === 0) {
        callback(undefined)
        return
      }
      callback(
        found.map((match) => {
          const range: IBufferRange = {
            start: { x: match.index + 1, y: bufferLineNumber },
            end: { x: match.index + match.text.length, y: bufferLineNumber },
          }
          const link: ILink = {
            range,
            text: match.text,
            activate: () => void openTerminalPath(match),
          }
          return link
        }),
      )
    },
  }
}

function findPathLinks(text: string): PathLink[] {
  const links: PathLink[] = []
  const tokens = /[^\s"'`<>()[\]{}|]+/g
  let match: RegExpExecArray | null
  while ((match = tokens.exec(text)) !== null) {
    const raw = match[0].replace(/[.,;:!?]+$/, '')
    if (raw.length < 3) continue
    if (!looksLikePath(raw)) continue
    const parsed = parsePathToken(raw)
    if (!parsed) continue
    const index = match.index + raw.length - parsed.text.length
    links.push({ ...parsed, index })
  }
  return links
}

function looksLikePath(raw: string): boolean {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return false
  if (/^[A-Za-z]:[\\/]/.test(raw)) return true
  return /[\\/]/.test(raw)
}

function parsePathToken(raw: string): Omit<PathLink, 'index'> | null {
  let path = raw
  let line: number | undefined
  let column: number | undefined
  const withLocation = /^(.+?):(\d+)(?::(\d+))?$/.exec(raw)
  if (withLocation && !/^[A-Za-z]:$/.test(withLocation[1])) {
    path = withLocation[1]
    line = Number(withLocation[2])
    column = withLocation[3] ? Number(withLocation[3]) : undefined
  }
  if (!path || !/[\\/]/.test(path) && !/^[A-Za-z]:/.test(path)) return null
  return { text: raw, path, line, column }
}

async function openTerminalPath(link: PathLink): Promise<void> {
  const root = useWorkspaceStore.getState().root
  const active = useFilesStore.getState().active
  const base = active && !active.startsWith('untitled:') ? dirname(active) : root
  const isAbsolute = /^[A-Za-z]:[\\/]/.test(link.path) || /^[\\/]/.test(link.path) || link.path.startsWith('\\\\')
  const target = isAbsolute || !base ? link.path : joinPath(base, link.path)

  const exists = await window.veylora.fs.exists(target).catch(() => false)
  if (!exists) {
    notify.info(`Could not find "${link.path}" from the terminal output.`, 'Terminal')
    return
  }
  const stat = await window.veylora.fs.stat(target).catch(() => null)
  if (stat?.isDirectory) {
    notify.info(`"${link.path}" is a folder.`, 'Terminal')
    return
  }
  await openPath(target, link.line, link.column)
}
