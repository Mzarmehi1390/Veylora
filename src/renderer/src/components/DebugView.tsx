import { useEffect, useRef, useState } from 'react'
import type { DebugBreakpoint, DebugVariable } from '@shared/types'
import { createLaunchFile, launchConfigForPath, resolveLaunchConfig, supportsDebugType } from '../lib/debug-config'
import { basename, relativePath } from '../lib/path'
import { openBreakpointMenu } from '../lib/breakpoint-menu'
import { useDebugStore } from '../stores/debug'
import { useFilesStore } from '../stores/files'
import { notify } from '../stores/notifications'
import { promptDialog } from '../stores/ui'
import { useWorkspaceStore } from '../stores/workspace'
import { Icon } from './Icon'

export function DebugView() {
  const status = useDebugStore((state) => state.status)
  const session = useDebugStore((state) => state.session)
  const reason = useDebugStore((state) => state.reason)
  const frames = useDebugStore((state) => state.frames)
  const [selectedFrame, setSelectedFrame] = useState<number | null>(null)

  useEffect(() => {
    setSelectedFrame(frames[0]?.id ?? null)
  }, [frames])

  return (
    <div className="debug-view">
      <div className="debug-toolbar">
        <span className={`debug-status ${status}`} />
        <div className="debug-title" title={session?.program ?? ''}>
          {session ? session.name : 'Run and Debug'}
          {reason && status === 'paused' ? <span className="debug-reason">{reason}</span> : null}
        </div>
        <span className="grow" />
        <DebugActions />
      </div>

      <div className="debug-content">
        <div className="debug-column">
          {status === 'idle' ? <LaunchSection /> : null}
          <CallStackSection selected={selectedFrame} onSelect={setSelectedFrame} />
          <BreakpointsSection />
          <FunctionBreakpointsSection />
          <ExceptionBreakpointsSection />
        </div>
        <div className="debug-column">
          <VariablesSection frameId={selectedFrame} />
          <WatchSection />
        </div>
      </div>

      <DebugConsole />
    </div>
  )
}

function DebugActions() {
  const status = useDebugStore((state) => state.status)
  const paused = status === 'paused'
  const running = status === 'running' || status === 'starting'

  return (
    <div className="debug-actions">
      {paused ? (
        <button className="icon-btn" title="Continue (F5)" onClick={() => void useDebugStore.getState().continue()}>
          <Icon name="codicon-debug-continue" style={{ color: 'var(--success)' }} />
        </button>
      ) : (
        <button
          className="icon-btn"
          title="Pause (F6)"
          disabled={!running}
          onClick={() => void useDebugStore.getState().pause()}
        >
          <Icon name="codicon-debug-pause" />
        </button>
      )}
      <button
        className="icon-btn"
        title="Step Over (F10)"
        disabled={!paused}
        onClick={() => void useDebugStore.getState().step('over')}
      >
        <Icon name="codicon-debug-step-over" />
      </button>
      <button
        className="icon-btn"
        title="Step Into (F11)"
        disabled={!paused}
        onClick={() => void useDebugStore.getState().step('into')}
      >
        <Icon name="codicon-debug-step-into" />
      </button>
      <button
        className="icon-btn"
        title="Step Out (Shift+F11)"
        disabled={!paused}
        onClick={() => void useDebugStore.getState().step('out')}
      >
        <Icon name="codicon-debug-step-out" />
      </button>
      <button
        className="icon-btn"
        title="Restart (Ctrl+Shift+F5)"
        disabled={status === 'idle'}
        onClick={() => void useDebugStore.getState().restart()}
      >
        <Icon name="codicon-debug-restart" />
      </button>
      <button
        className="icon-btn"
        title="Stop (Shift+F5)"
        disabled={status === 'idle'}
        onClick={() => void useDebugStore.getState().stop()}
      >
        <Icon name="codicon-debug-stop" />
      </button>
    </div>
  )
}

function LaunchSection() {
  const configurations = useDebugStore((state) => state.configurations)
  const selectedConfig = useDebugStore((state) => state.selectedConfig)
  const launchError = useDebugStore((state) => state.launchError)
  const launchFile = useDebugStore((state) => state.launchFile)
  const active = useFilesStore((state) => state.active)
  const root = useWorkspaceStore((state) => state.root)
  const generated = launchConfigForPath(active)

  const start = (index: number): void => {
    const config = configurations[index]
    if (!config) return
    useDebugStore.getState().selectConfig(config.name)
    void useDebugStore.getState().start(resolveLaunchConfig(config, root, active))
  }

  const openLaunchFile = async (): Promise<void> => {
    if (!root) return
    const file = await createLaunchFile(root, active)
    await useFilesStore.getState().open(file)
    await useDebugStore.getState().loadConfigurations()
  }

  return (
    <div className="debug-section debug-launch">
      <div className="debug-section-head">
        <Icon name="codicon-debug-alt" size={12} />
        <span>Launch Configurations</span>
        <span className="grow" />
        <button className="icon-btn" title="Open launch.json" onClick={() => void openLaunchFile()}>
          <Icon name="codicon-json" size={12} />
        </button>
        <button
          className="icon-btn"
          title="Reload launch.json"
          onClick={() => void useDebugStore.getState().loadConfigurations()}
        >
          <Icon name="codicon-refresh" size={12} />
        </button>
      </div>

      {launchError ? <div className="debug-error">{launchError}</div> : null}

      {configurations.map((config, index) => {
        const supported = supportsDebugType(config)
        return (
          <div
            key={`${config.name}-${index}`}
            className={`debug-config ${selectedConfig === config.name ? 'selected' : ''} ${supported ? '' : 'unsupported'}`}
            title={config.program ? String(config.program) : `${config.name} (${config.type})`}
            onClick={() => useDebugStore.getState().selectConfig(config.name)}
          >
            <button
              className="icon-btn"
              title={supported ? `Start ${config.name}` : `${config.type} has no debug adapter configured`}
              disabled={!supported}
              onClick={(event) => {
                event.stopPropagation()
                start(index)
              }}
            >
              <Icon name="codicon-play" size={12} />
            </button>
            <span className="debug-config-name">{config.name}</span>
            <span className="debug-config-type">{config.request === 'attach' ? 'attach' : config.type}</span>
          </div>
        )
      })}

      {generated ? (
        <div className="debug-config" title={generated.program}>
          <button
            className="icon-btn"
            title={`Debug ${basename(active ?? '')}`}
            onClick={() => void useDebugStore.getState().start(generated)}
          >
            <Icon name="codicon-play" size={12} />
          </button>
          <span className="debug-config-name">Run Active File</span>
          <span className="debug-config-type">node</span>
        </div>
      ) : null}

      {configurations.length === 0 && !generated ? (
        <div className="debug-hint">
          {root
            ? 'No launch configurations. Open a JavaScript or TypeScript file, or create a launch.json.'
            : 'Open a folder to configure and start debugging.'}
        </div>
      ) : null}

      <div className="debug-launch-footer">
        <button className="btn small ghost" disabled={!root} onClick={() => void openLaunchFile()}>
          <Icon name="codicon-add" size={12} /> Open launch.json
        </button>
        <span className="faint">Node.js inspector</span>
      </div>
      {launchFile ? <div className="debug-file-hint">{root ? relativePath(root, launchFile) : launchFile}</div> : null}
    </div>
  )
}

function CallStackSection({
  selected,
  onSelect,
}: {
  selected: number | null
  onSelect: (frameId: number) => void
}) {
  const frames = useDebugStore((state) => state.frames)
  const status = useDebugStore((state) => state.status)

  return (
    <div className="debug-section">
      <div className="debug-section-head">
        <Icon name="codicon-debug-stackframe" size={12} />
        <span>Call Stack</span>
        <span className="grow" />
        {frames.length > 0 ? <span className="debug-count">{frames.length}</span> : null}
      </div>
      <div className="debug-list">
        {status === 'paused' && frames.length === 0 ? (
          <div className="debug-empty">No call frames.</div>
        ) : null}
        {status !== 'paused' ? (
          <div className="debug-empty">
            {status === 'idle' ? 'Not debugging.' : 'Running…'}
          </div>
        ) : null}
        {frames.map((frame, index) => (
          <div
            key={frame.id}
            className={`debug-frame ${selected === frame.id ? 'selected' : ''}`}
            title={frame.path ?? frame.name}
            onClick={() => {
              onSelect(frame.id)
              useDebugStore.getState().openFrame(frame)
            }}
          >
            <Icon
              name={index === 0 ? 'codicon-debug-stackframe-focused' : 'codicon-debug-stackframe'}
              size={12}
            />
            <span className="debug-frame-name">{frame.name}</span>
            {frame.path ? (
              <span className="debug-frame-location">
                {basename(frame.path)}:{frame.line}
              </span>
            ) : (
              <span className="debug-frame-location">line {frame.line}</span>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

function BreakpointsSection() {
  const breakpoints = useDebugStore((state) => state.breakpoints)
  const root = useWorkspaceStore((state) => state.root)
  const groups = Object.entries(breakpoints)
    .filter(([, list]) => list.length > 0)
    .sort(([a], [b]) => a.localeCompare(b))

  return (
    <div className="debug-section">
      <div className="debug-section-head">
        <Icon name="codicon-debug-breakpoint" size={12} style={{ color: '#e51400' }} />
        <span>Breakpoints</span>
        <span className="grow" />
        {groups.length > 0 ? (
          <button
            className="icon-btn"
            title="Remove All Breakpoints"
            onClick={() => useDebugStore.getState().clearBreakpoints()}
          >
            <Icon name="codicon-clear-all" size={12} />
          </button>
        ) : null}
      </div>
      <div className="debug-list">
        {groups.length === 0 ? (
          <div className="debug-empty">Click the editor gutter to add a breakpoint.</div>
        ) : null}
        {groups.map(([file, list]) => (
          <div key={file} className="debug-breakpoint-group">
            <div className="debug-breakpoint-file" title={file}>
              <Icon name="codicon-file-code" size={11} />
              <span>{root ? relativePath(root, file) : basename(file)}</span>
            </div>
            {list.map((breakpoint) => (
              <BreakpointRow key={breakpoint.line} file={file} breakpoint={breakpoint} />
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

function FunctionBreakpointsSection() {
  const names = useDebugStore((state) => state.functionBreakpoints)
  const supported = useDebugStore((state) => state.supportsFunctionBreakpoints)
  const add = async (): Promise<void> => {
    if (!supported) {
      notify.info('The active debugger does not support function breakpoints.', 'Debug')
      return
    }
    const value = await promptDialog({
      title: 'Add Function Breakpoint',
      message: 'Pause whenever the named function is called.',
      placeholder: 'e.g. calculateTotal',
      confirmLabel: 'Add Breakpoint',
    })
    if (value === null) return
    await useDebugStore.getState().addFunctionBreakpoint(value)
  }
  return (
    <div className="debug-section">
      <div className="debug-section-head">
        <Icon name="codicon-debug-breakpoint-function" size={12} style={{ color: '#d7ba7d' }} />
        <span>Function Breakpoints</span>
        <span className="grow" />
        {names.length > 0 ? (
          <button
            className="icon-btn"
            title="Remove All Function Breakpoints"
            onClick={() => void useDebugStore.getState().clearFunctionBreakpoints()}
          >
            <Icon name="codicon-clear-all" size={12} />
          </button>
        ) : null}
        <button
          className="icon-btn"
          title={supported ? 'Add Function Breakpoint' : 'Not supported by this debugger'}
          disabled={!supported}
          onClick={() => void add()}
        >
          <Icon name="codicon-add" size={12} />
        </button>
      </div>
      <div className="debug-list">
        {names.length === 0 ? (
          <div className="debug-empty">
            {supported
              ? 'Break when a named function is called.'
              : 'This debugger does not support function breakpoints.'}
          </div>
        ) : (
          names.map((name) => (
            <div key={name} className="debug-breakpoint" title={`Function breakpoint: ${name}`}>
              <span className="debug-bp-dot conditional" style={{ marginLeft: 6 }} />
              <span className="debug-bp-line">{name}</span>
              <span className="grow" />
              <button
                className="icon-btn debug-bp-remove"
                title="Remove Function Breakpoint"
                onClick={() => void useDebugStore.getState().removeFunctionBreakpoint(name)}
              >
                <Icon name="codicon-close" size={12} />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  )
}

function ExceptionBreakpointsSection() {
  const options = useDebugStore((state) => state.exceptionFilterOptions)
  const active = useDebugStore((state) => state.exceptionFilters)
  if (options.length === 0) return null
  const enabled = new Set(active ?? [])
  return (
    <div className="debug-section">
      <div className="debug-section-head">
        <Icon name="codicon-debug-breakpoint-conditional" size={12} style={{ color: '#d7ba7d' }} />
        <span>Exception Breakpoints</span>
      </div>
      <div className="debug-list">
        {options.map((option) => {
          const on = enabled.has(option.filter)
          return (
            <label key={option.filter} className="debug-exception-row" title={option.description ?? option.label}>
              <input
                type="checkbox"
                checked={on}
                onChange={() => {
                  const next = new Set(enabled)
                  if (on) next.delete(option.filter)
                  else next.add(option.filter)
                  void useDebugStore.getState().setExceptionFilters([...next])
                }}
              />
              <span>{option.label}</span>
            </label>
          )
        })}
      </div>
    </div>
  )
}

function BreakpointRow({ file, breakpoint }: { file: string; breakpoint: DebugBreakpoint }) {
  const verified = breakpoint.verified !== false
  const kind = breakpoint.logMessage
    ? 'logpoint'
    : breakpoint.condition || breakpoint.hitCondition
      ? 'conditional'
      : ''
  const summary = breakpoint.logMessage
    ? `Log: ${breakpoint.logMessage}`
    : breakpoint.hitCondition
      ? `Hit count: ${breakpoint.hitCondition}`
      : breakpoint.condition
        ? breakpoint.condition
        : ''
  return (
    <div
      className={`debug-breakpoint ${kind}`}
      title={summary ? `${summary} — ${file}:${breakpoint.line}` : `Breakpoint at ${file}:${breakpoint.line}`}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
        openBreakpointMenu(file, breakpoint.line, event.clientX, event.clientY)
      }}
    >
      <button
        className={`debug-bp-toggle ${breakpoint.enabled === false ? 'off' : ''}`}
        title={breakpoint.enabled === false ? 'Enable breakpoint' : 'Disable breakpoint'}
        onClick={() =>
          void useDebugStore
            .getState()
            .updateBreakpoint(file, breakpoint.line, { enabled: breakpoint.enabled === false })
        }
      >
        <span className={`debug-bp-dot ${kind} ${verified ? '' : 'unverified'}`} />
      </button>
      <button
        className="debug-bp-line"
        onClick={() => void useFilesStore.getState().open(file, { line: breakpoint.line })}
      >
        Line {breakpoint.line}
      </button>
      {summary ? (
        <span className={`debug-bp-condition ${breakpoint.logMessage ? 'logpoint' : ''}`}>{summary}</span>
      ) : null}
      <span className="grow" />
      <button
        className="icon-btn debug-bp-remove"
        title="Breakpoint options"
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect()
          openBreakpointMenu(file, breakpoint.line, rect.left, rect.bottom)
        }}
      >
        <Icon name="codicon-edit" size={11} />
      </button>
      <button
        className="icon-btn debug-bp-remove"
        title="Remove Breakpoint"
        onClick={() => useDebugStore.getState().removeBreakpoint(file, breakpoint.line)}
      >
        <Icon name="codicon-close" size={12} />
      </button>
    </div>
  )
}

function VariablesSection({ frameId }: { frameId: number | null }) {
  const status = useDebugStore((state) => state.status)
  const scopes = useDebugStore((state) => (frameId ? state.scopes[frameId] : undefined))
  const loadScopes = useDebugStore((state) => state.loadScopes)

  useEffect(() => {
    if (status === 'paused' && frameId) void loadScopes(frameId)
  }, [status, frameId, loadScopes])

  return (
    <div className="debug-section">
      <div className="debug-section-head">
        <Icon name="codicon-symbol-variable" size={12} />
        <span>Variables</span>
      </div>
      <div className="debug-list debug-variables">
        {status !== 'paused' ? <div className="debug-empty">Variables are available while paused.</div> : null}
        {status === 'paused' && (!scopes || scopes.length === 0) ? (
          <div className="debug-empty">No variables.</div>
        ) : null}
        {(scopes ?? []).map((scope, index) => (
          <ScopeNode key={`${frameId}-${scope.variablesReference}`} scope={scope} defaultOpen={index === 0} />
        ))}
      </div>
    </div>
  )
}

function ScopeNode({
  scope,
  defaultOpen,
}: {
  scope: { name: string; variablesReference: number }
  defaultOpen: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  const variables = useDebugStore((state) => state.variables[scope.variablesReference])
  const loading = useDebugStore((state) => state.loadingVariables[scope.variablesReference])

  useEffect(() => {
    if (open) void useDebugStore.getState().loadVariables(scope.variablesReference)
  }, [open, scope.variablesReference])

  return (
    <div className="debug-scope">
      <div className="debug-section-row" onClick={() => setOpen((value) => !value)}>
        <Icon name={open ? 'codicon-chevron-down' : 'codicon-chevron-right'} size={11} />
        <span className="debug-scope-name">{scope.name}</span>
      </div>
      {open ? (
        <div className="debug-scope-vars">
          {loading && !variables ? <div className="debug-loading">Loading…</div> : null}
          {(variables ?? []).map((variable) => (
            <VariableNode key={variable.name} variable={variable} depth={0} />
          ))}
          {variables && variables.length === 0 ? <div className="debug-empty">Empty</div> : null}
        </div>
      ) : null}
    </div>
  )
}

function VariableNode({ variable, depth }: { variable: DebugVariable; depth: number }) {
  const [open, setOpen] = useState(false)
  const children = useDebugStore((state) => state.variables[variable.variablesReference])
  const loading = useDebugStore((state) => state.loadingVariables[variable.variablesReference])
  const expandable = variable.variablesReference > 0

  useEffect(() => {
    if (open && expandable) void useDebugStore.getState().loadVariables(variable.variablesReference)
  }, [open, expandable, variable.variablesReference])

  return (
    <>
      <div
        className={`debug-var ${expandable ? 'expandable' : ''}`}
        style={{ paddingLeft: 8 + depth * 12 }}
        title={`${variable.name}: ${variable.value}`}
        onClick={() => {
          if (expandable) setOpen((value) => !value)
        }}
      >
        <span className="debug-var-arrow">
          {expandable ? <Icon name={open ? 'codicon-chevron-down' : 'codicon-chevron-right'} size={10} /> : null}
        </span>
        <span className="debug-var-name">{variable.name}</span>
        <span className={`debug-var-value ${variable.type === 'string' ? 'string' : ''}`}>{variable.value}</span>
      </div>
      {open && expandable ? (
        <>
          {loading && !children ? <div className="debug-loading" style={{ paddingLeft: 20 }}>Loading…</div> : null}
          {(children ?? []).map((child) => (
            <VariableNode key={child.name} variable={child} depth={depth + 1} />
          ))}
          {children && children.length === 0 ? <div className="debug-empty">Empty</div> : null}
        </>
      ) : null}
    </>
  )
}

function WatchSection() {
  const watch = useDebugStore((state) => state.watch)
  const results = useDebugStore((state) => state.watchResults)
  const status = useDebugStore((state) => state.status)
  const [value, setValue] = useState('')

  const add = async (): Promise<void> => {
    const expression = value.trim()
    if (!expression) return
    await useDebugStore.getState().addWatch(expression)
    setValue('')
  }

  return (
    <div className="debug-section">
      <div className="debug-section-head">
        <Icon name="codicon-eye" size={12} />
        <span>Watch</span>
        <span className="grow" />
        <button
          className="icon-btn"
          title="Refresh Watch Expressions"
          disabled={status !== 'paused'}
          onClick={() => void useDebugStore.getState().refreshWatch()}
        >
          <Icon name="codicon-refresh" size={12} />
        </button>
      </div>
      <div className="debug-list">
        {watch.map((expression) => {
          const result = results[expression]
          return (
            <div key={expression} className="debug-watch" title={result?.value}>
              <Icon name="codicon-symbol-variable" size={11} />
              <span className="debug-watch-expression">{expression}</span>
              <span className={`debug-watch-value ${result?.error ? 'error' : ''}`}>
                {result ? result.value : status === 'paused' ? '…' : ''}
              </span>
              <button
                className="icon-btn debug-bp-remove"
                title="Remove Watch Expression"
                onClick={() => void useDebugStore.getState().removeWatch(expression)}
              >
                <Icon name="codicon-close" size={11} />
              </button>
            </div>
          )
        })}
        <div className="debug-watch-input">
          <Icon name="codicon-add" size={11} />
          <input
            value={value}
            placeholder="Add expression"
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void add()
            }}
          />
        </div>
      </div>
    </div>
  )
}

function DebugConsole() {
  const output = useDebugStore((state) => state.output)
  const status = useDebugStore((state) => state.status)
  const [value, setValue] = useState('')
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const host = scrollRef.current
    if (host) host.scrollTop = host.scrollHeight
  }, [output.length])

  const submit = async (): Promise<void> => {
    const expression = value.trim()
    if (!expression) return
    setValue('')
    await useDebugStore.getState().evaluate(expression)
  }

  return (
    <div className="debug-console">
      <div className="debug-console-head">
        <Icon name="codicon-terminal" size={11} />
        <span>Debug Console</span>
        <span className="grow" />
        <button className="icon-btn" title="Clear Console" onClick={() => useDebugStore.getState().clearConsole()}>
          <Icon name="codicon-clear-all" size={12} />
        </button>
      </div>
      <div className="debug-console-output" ref={scrollRef}>
        {output.length === 0 ? (
          <div className="debug-empty">
            Debugger output and expression results appear here.
          </div>
        ) : null}
        {output.map((entry) => (
          <div key={entry.id} className={`debug-output-line ${entry.kind}`}>
            {entry.text}
          </div>
        ))}
      </div>
      <div className="debug-console-input">
        <span className="prompt">&gt;</span>
        <input
          value={value}
          placeholder={status === 'idle' ? 'Start a debug session to evaluate expressions' : 'Evaluate expression'}
          disabled={status === 'idle'}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void submit()
          }}
        />
      </div>
    </div>
  )
}
