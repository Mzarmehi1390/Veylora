import { useEffect, useState } from 'react'
import { newTerminal } from '../lib/commands'
import { runActiveFile, runInTerminal } from '../lib/actions'
import { basename, joinPath } from '../lib/path'
import { useFilesStore } from '../stores/files'
import { useDebugStore, breakpointSummary } from '../stores/debug'
import { createLaunchFile, launchConfigForPath } from '../lib/debug-config'
import { useLayoutStore } from '../stores/layout'
import { useTasksStore } from '../stores/tasks'
import { useWorkspaceStore } from '../stores/workspace'
import { Icon } from './Icon'

type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun'

const PRIORITY = ['dev', 'start', 'build', 'test', 'lint', 'serve', 'preview']

export function RunView() {
  const root = useWorkspaceStore((state) => state.root)
  const active = useFilesStore((state) => state.active)
  const tasks = useTasksStore((state) => state.tasks)
  const tasksLoading = useTasksStore((state) => state.loading)
  const runs = useTasksStore((state) => state.runs)
  const [scripts, setScripts] = useState<[string, string][]>([])
  const [packageManager, setPackageManager] = useState<PackageManager>('npm')
  const [error, setError] = useState<string | null>(null)
  const [token, setToken] = useState(0)
  const debugStatus = useDebugStore((state) => state.status)
  const debugSession = useDebugStore((state) => state.session)
  const debugConfigs = useDebugStore((state) => state.configurations)
  const selectedConfig = useDebugStore((state) => state.selectedConfig)
  const breakpoints = useDebugStore((state) => state.breakpoints)

  useEffect(() => {
    void useDebugStore.getState().loadConfigurations()
  }, [root])

  useEffect(() => {
    void useTasksStore.getState().load(true)
  }, [root, token])

  useEffect(() => {
    let cancelled = false
    const load = async (): Promise<void> => {
      if (!root) {
        setScripts([])
        setError(null)
        return
      }
      const file = await window.veylora.fs.readFile(joinPath(root, 'package.json')).catch(() => null)
      if (cancelled) return
      if (!file) {
        setScripts([])
        setError(null)
      } else {
        try {
          const parsed = JSON.parse(file.content) as { scripts?: Record<string, string> }
          const list = Object.entries(parsed.scripts ?? {})
          list.sort(([a], [b]) => {
            const ai = PRIORITY.indexOf(a)
            const bi = PRIORITY.indexOf(b)
            if (ai !== -1 || bi !== -1) return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi)
            return a.localeCompare(b)
          })
          setScripts(list)
          setError(null)
        } catch {
          setScripts([])
          setError('package.json could not be parsed.')
        }
      }
      const locks: [string, PackageManager][] = [
        ['pnpm-lock.yaml', 'pnpm'],
        ['yarn.lock', 'yarn'],
        ['bun.lockb', 'bun'],
        ['package-lock.json', 'npm'],
      ]
      for (const [lock, manager] of locks) {
        if (await window.veylora.fs.exists(joinPath(root, lock)).catch(() => false)) {
          if (!cancelled) setPackageManager(manager)
          return
        }
      }
      if (!cancelled) setPackageManager('npm')
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [root, token])

  const activeName = active ? basename(active) : null
  const runner = activeName ? describeRunner(activeName) : null

  return (
    <div className="run-view">
      <div className="run-card">
        <div className="run-card-title">
          <Icon name="codicon-debug-alt" style={{ color: 'var(--accent)' }} />
          Run and Debug
          {debugStatus === 'paused' ? <span className="run-debug-state paused">paused</span> : null}
          {debugStatus === 'running' ? <span className="run-debug-state running">running</span> : null}
        </div>
        {debugSession ? (
          <div className="run-debug-session" title={debugSession.program}>
            <Icon name="codicon-debug-console" size={12} />
            <span className="script-name">{debugSession.name}</span>
            <span className="grow" />
            {debugStatus === 'paused' ? (
              <button
                className="icon-btn"
                title="Continue (F5)"
                onClick={() => void useDebugStore.getState().continue()}
              >
                <Icon name="codicon-debug-continue" />
              </button>
            ) : null}
            <button className="icon-btn" title="Stop (Shift+F5)" onClick={() => void useDebugStore.getState().stop()}>
              <Icon name="codicon-debug-stop" />
            </button>
          </div>
        ) : (
          <>
            {debugConfigs.length > 0 ? (
              <select
                className="run-select"
                value={selectedConfig ?? ''}
                onChange={(event) => useDebugStore.getState().selectConfig(event.target.value)}
                disabled={!root}
              >
                {debugConfigs.map((config) => (
                  <option key={config.name} value={config.name}>
                    {config.name}
                  </option>
                ))}
              </select>
            ) : null}
            <div className="run-card-desc">
              {debugConfigs.length === 0
                ? launchConfigForPath(active)
                  ? `Debugging ${activeName} with the built-in Node.js inspector.`
                  : 'Open a JavaScript or TypeScript file, or create .vscode/launch.json.'
                : breakpointSummary(breakpoints)}
            </div>
            <button
              className="btn primary block"
              disabled={!root || (debugConfigs.length === 0 && !launchConfigForPath(active))}
              onClick={() => void useDebugStore.getState().start()}
            >
              <Icon name="codicon-debug-alt" /> Start Debugging
            </button>
            <button
              className="btn ghost block"
              disabled={!root}
              onClick={async () => {
                if (!root) return
                const file = await createLaunchFile(root, active)
                await useFilesStore.getState().open(file)
                await useDebugStore.getState().loadConfigurations()
              }}
            >
              <Icon name="codicon-json" /> Open launch.json
            </button>
          </>
        )}
      </div>

      <div className="run-card">
        <div className="run-card-title">
          <Icon name="codicon-play" style={{ color: 'var(--success)' }} />
          Run Active File
        </div>
        <div className="run-card-desc">
          {activeName
            ? `${activeName} — ${runner ?? 'No runner detected. Save the file and use the terminal.'}`
            : 'Open a file to run it with the right runtime.'}
        </div>
        <button className="btn primary block" disabled={!activeName || !runner} onClick={runActiveFile}>
          <Icon name="codicon-play" /> Run {activeName ?? ''}
        </button>
      </div>

      <div className="run-card">
        <div className="run-card-title">
          <Icon name="codicon-terminal" />
          Integrated Terminal
        </div>
        <div className="run-card-desc">
          {root ? `Start a shell in ${root}` : 'Open a folder to start a terminal.'}
        </div>
        <button className="btn block" disabled={!root} onClick={() => void newTerminal()}>
          <Icon name="codicon-terminal" /> New Terminal
        </button>
      </div>

      <div className="run-scripts-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span>Tasks</span>
        <span className="grow" />
        <button className="icon-btn" title="Reload tasks" onClick={() => void useTasksStore.getState().load(true)}>
          <Icon name="codicon-refresh" size={13} />
        </button>
      </div>

      {tasksLoading && tasks.length === 0 ? (
        <div className="faint" style={{ padding: '4px 8px', fontSize: 11.5 }}>
          <Icon name="codicon-loading codicon-modifier-spin" size={11} /> Discovering tasks…
        </div>
      ) : null}
      {!tasksLoading && tasks.length === 0 ? (
        <div className="faint" style={{ padding: '4px 8px', fontSize: 11.5 }}>
          No tasks found. Add a <b>.vscode/tasks.json</b> or a package.json script.
        </div>
      ) : null}

      {tasks.map((task) => {
        const run = runs.find((item) => item.taskId === task.id && item.state === 'running')
        return (
          <div
            key={task.id}
            className="run-script"
            title={task.detail ?? task.label}
            onClick={() => {
              useLayoutStore.getState().setPanelTab('tasks')
              void useTasksStore.getState().run(task.id)
            }}
          >
            <Icon
              name={run ? 'codicon-loading codicon-modifier-spin' : 'codicon-play'}
              style={task.group === 'test' ? { color: 'var(--warning)' } : undefined}
            />
            <span className="script-name">{task.label}</span>
            <span className="script-cmd">
              {task.group ? `${task.group} · ` : ''}
              {task.source === 'builtin' ? 'detected' : task.source}
            </span>
          </div>
        )
      })}

      <div className="run-scripts-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span>{packageManager} Scripts</span>
        <span className="grow" />
        <button className="icon-btn" title="Reload package.json" onClick={() => setToken((value) => value + 1)}>
          <Icon name="codicon-refresh" size={13} />
        </button>
      </div>

      {error ? <div className="faint" style={{ padding: '4px 8px', fontSize: 11.5 }}>{error}</div> : null}

      {root && scripts.length === 0 && !error ? (
        <div className="faint" style={{ padding: '4px 8px', fontSize: 11.5 }}>
          No scripts found in package.json.
        </div>
      ) : null}

      {scripts.map(([name, command]) => (
        <div
          key={name}
          className="run-script"
          title={command}
          onClick={() => root && runInTerminal(root, `${packageManager} run ${name}`, `${packageManager} run ${name}`)}
        >
          <Icon name="codicon-play" />
          <span className="script-name">{name}</span>
          <span className="script-cmd">{command}</span>
        </div>
      ))}

      {!root ? (
        <div className="faint" style={{ padding: '4px 8px', fontSize: 11.5 }}>
          Open a folder with a package.json to list npm scripts here.
        </div>
      ) : null}
    </div>
  )
}

function describeRunner(name: string): string | null {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  switch (ext) {
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'node'
    case 'ts':
    case 'mts':
    case 'cts':
      return 'node (TypeScript)'
    case 'tsx':
    case 'jsx':
      return 'tsx'
    case 'py':
      return 'python'
    case 'ps1':
      return 'PowerShell'
    case 'bat':
    case 'cmd':
      return 'Command Prompt'
    case 'sh':
      return 'bash'
    case 'html':
    case 'htm':
      return 'default browser'
    case 'rb':
      return 'ruby'
    case 'php':
      return 'php'
    case 'go':
      return 'go run'
    default:
      return null
  }
}
