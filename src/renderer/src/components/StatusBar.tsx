import { pickBranch, pickEol, pickIndentation, pickLanguage, showGoToLine } from '../lib/commands'
import { runInTerminal } from '../lib/actions'
import { useEditorStatusStore } from '../stores/editor-status'
import { useExtensionStatusStore } from '../stores/extension-status'
import { useFilesStore } from '../stores/files'
import { useDebugStore } from '../stores/debug'
import { useGitStore } from '../stores/git'
import { useLayoutStore } from '../stores/layout'
import { useProblemsStore } from '../stores/problems'
import { useRemoteStore } from '../stores/remote'
import { useSettingsStore } from '../stores/settings'
import { useUiStore } from '../stores/ui'
import { useWorkspaceStore } from '../stores/workspace'
import { Icon } from './Icon'

export function StatusBar() {
  const status = useGitStore((state) => state.status)
  const root = useWorkspaceStore((state) => state.root)
  const activeRoot = useWorkspaceStore((state) => state.activeRoot ?? state.root)
  const problems = useProblemsStore((state) => state.items)
  const active = useFilesStore((state) => state.active)
  const tab = useFilesStore((state) => state.tabs.find((item) => item.path === active))
  const { line, column, selected, language, eol, indentation } = useEditorStatusStore()
  const ai = useSettingsStore((state) => state.settings.ai)
  const extensionStatus = useExtensionStatusStore((state) => state.items)
  const debugStatus = useDebugStore((state) => state.status)
  const debugSession = useDebugStore((state) => state.session)
  const remoteStatus = useRemoteStore((state) => state.status)
  const setSidebarView = useLayoutStore((state) => state.setSidebarView)
  const setPanelTab = useLayoutStore((state) => state.setPanelTab)

  const errors = problems.filter((problem) => problem.severity === 'error').length
  const warnings = problems.filter((problem) => problem.severity === 'warning').length
  const changes = status?.changes.length ?? 0
  const remoteVisible = (root?.startsWith('ssh://') ?? false) || remoteStatus.state !== 'disconnected'
  const remoteLabel =
    remoteStatus.state === 'connected'
      ? `SSH: ${remoteStatus.profileName ?? remoteStatus.host ?? 'Connected'}`
      : remoteStatus.state === 'reconnecting'
        ? 'SSH: Reconnecting…'
        : 'SSH: Offline'
  const remoteTitle =
    remoteStatus.state === 'connected'
      ? `Remote SSH connected to ${remoteStatus.host ?? remoteStatus.profileName ?? 'host'}${remoteStatus.root ? ` (${remoteStatus.root})` : ''}`
      : remoteStatus.state === 'reconnecting'
        ? remoteStatus.error
          ? `Reconnecting… ${remoteStatus.error}`
          : 'Reconnecting…'
        : remoteStatus.error ?? 'Remote SSH connection is offline'

  return (
    <footer className="statusbar">
      <button className="status-item branch" title="Source Control" onClick={() => setSidebarView('scm')}>
        <Icon name="codicon-source-control" />
        {status?.isRepo ? status.branch ?? 'HEAD' : 'No repository'}
        {changes > 0 ? <span className="badge">{changes}</span> : null}
      </button>

      {status?.isRepo ? (
        <button
          className="status-item"
          title="Switch branch"
          onClick={() => void pickBranch()}
        >
          <Icon name="codicon-git-branch" />
        </button>
      ) : null}

      {activeRoot && status?.isRepo && status.behind > 0 ? (
        <button
          className="status-item"
          title={`Pull ${status.behind} commit(s)`}
          onClick={() => runInTerminal(activeRoot, 'git pull', 'git pull')}
        >
          <Icon name="codicon-cloud-download" />
          {status.behind}
        </button>
      ) : null}
      {activeRoot && status?.isRepo && status.ahead > 0 ? (
        <button
          className="status-item"
          title={`Push ${status.ahead} commit(s)`}
          onClick={() => runInTerminal(activeRoot, 'git push', 'git push')}
        >
          <Icon name="codicon-cloud-upload" />
          {status.ahead}
        </button>
      ) : null}

      <button className="status-item errors" title="Show Problems" onClick={() => setPanelTab('problems')}>
        <Icon name="codicon-error" />
        {errors}
      </button>
      <button className="status-item warnings" title="Show Problems" onClick={() => setPanelTab('problems')}>
        <Icon name="codicon-warning" />
        {warnings}
      </button>

      {extensionStatus
        .filter((item) => item.alignment === 'left')
        .map((item) => (
          <button
            key={item.id}
            className="status-item"
            title={item.tooltip ?? item.text}
            onClick={() => item.command && void window.veylora.extensions.executeCommand(item.command)}
          >
            {item.text}
          </button>
        ))}

      <span className="grow" />

      {debugStatus !== 'idle' ? (
        <button
          className={`status-item debug-status-item ${debugStatus}`}
          title={debugSession ? `Debugging ${debugSession.name}` : 'Debug session'}
          onClick={() => setPanelTab('debug')}
        >
          <Icon name={debugStatus === 'paused' ? 'codicon-debug-pause' : 'codicon-debug-alt'} />
          {debugStatus === 'paused' ? 'Paused' : debugStatus === 'starting' ? 'Starting…' : 'Debugging'}
        </button>
      ) : null}

      {extensionStatus
        .filter((item) => item.alignment === 'right')
        .map((item) => (
          <button
            key={item.id}
            className="status-item"
            title={item.tooltip ?? item.text}
            onClick={() => item.command && void window.veylora.extensions.executeCommand(item.command)}
          >
            {item.text}
          </button>
        ))}

      {remoteVisible ? (
        <button
          className={`status-item remote-status-item ${remoteStatus.state}`}
          title={remoteTitle}
          onClick={() => setSidebarView('remote')}
        >
          <Icon
            name={remoteStatus.state === 'reconnecting' ? 'codicon-sync' : 'codicon-remote'}
            className={remoteStatus.state === 'reconnecting' ? 'spin' : ''}
          />
          {remoteLabel}
        </button>
      ) : null}

      <button
        className="status-item"
        title="Performance & Diagnostics"
        onClick={() => useUiStore.getState().openDiagnostics()}
      >
        <Icon name="codicon-dashboard" />
      </button>

      <button className="status-item" title="Veylora AI" onClick={() => setSidebarView('ai')}>
        <span className={`status-dot`} style={ai.provider === 'none' ? { background: 'var(--text-faint)', boxShadow: 'none' } : undefined} />
        {ai.provider === 'none' ? 'AI off' : ai.model}
      </button>

      {tab ? (
        <>
          <button className="status-item" title="Go to Line/Column" onClick={showGoToLine}>
            Ln {line}, Col {column}
            {selected > 0 ? ` (${selected} selected)` : ''}
          </button>
          <button className="status-item" title="Select Indentation" onClick={() => void pickIndentation()}>
            {indentation}
          </button>
          <button className="status-item" title="Select End of Line Sequence" onClick={() => void pickEol()}>
            {eol}
          </button>
          <span className="status-item" title="File encoding">
            UTF-8
          </span>
          <button className="status-item" title="Select Language Mode" onClick={() => void pickLanguage()}>
            {language}
          </button>
        </>
      ) : (
        <span className="status-item" title="No editor">
          No editor
        </span>
      )}
    </footer>
  )
}
