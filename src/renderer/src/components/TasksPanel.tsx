import { useEffect, useRef } from 'react'
import { useTasksStore } from '../stores/tasks'
import { Icon } from './Icon'

export function TasksPanel() {
  const runs = useTasksStore((state) => state.runs)
  const activeRunId = useTasksStore((state) => state.activeRunId)
  const output = useTasksStore((state) => state.output)
  const setActiveRun = useTasksStore((state) => state.setActiveRun)
  const terminate = useTasksStore((state) => state.terminate)
  const clearOutput = useTasksStore((state) => state.clearOutput)
  const scrollRef = useRef<HTMLDivElement>(null)

  const activeRun = runs.find((run) => run.id === activeRunId) ?? runs[runs.length - 1]
  const lines = activeRun ? (output[activeRun.id] ?? []) : []

  useEffect(() => {
    const node = scrollRef.current
    if (node) node.scrollTop = node.scrollHeight
  }, [lines.length, activeRun?.id])

  return (
    <div className="tasks-panel">
      <div className="tasks-runs">
        {runs.length === 0 ? (
          <span className="faint" style={{ padding: '0 10px', fontSize: 11.5 }}>
            No task has run yet.
          </span>
        ) : null}
        {runs.map((run) => (
          <button
            key={run.id}
            className={`task-chip ${run.id === activeRun?.id ? 'active' : ''} ${run.state}`}
            title={`${run.label} · ${run.state}${run.exitCode !== undefined ? ` (${run.exitCode})` : ''}`}
            onClick={() => setActiveRun(run.id)}
          >
            <Icon
              name={
                run.state === 'running'
                  ? 'codicon-loading codicon-modifier-spin'
                  : run.state === 'failed'
                    ? 'codicon-error'
                    : 'codicon-pass'
              }
              size={11}
            />
            <span className="task-chip-label">{run.label}</span>
            {run.state === 'running' ? (
              <span
                className="task-chip-kill"
                title="Terminate task"
                onClick={(event) => {
                  event.stopPropagation()
                  terminate(run.id)
                }}
              >
                <Icon name="codicon-stop-circle" size={11} />
              </span>
            ) : null}
          </button>
        ))}
        <div className="spacer" />
        {activeRun ? (
          <>
            <button
              className="icon-btn"
              title={activeRun.state === 'running' ? 'Terminate' : 'Task finished'}
              disabled={activeRun.state !== 'running'}
              onClick={() => terminate(activeRun.id)}
            >
              <Icon name="codicon-stop-circle" size={13} />
            </button>
            <button className="icon-btn" title="Clear output" onClick={clearOutput}>
              <Icon name="codicon-clear-all" size={13} />
            </button>
          </>
        ) : null}
      </div>
      <div className="tasks-output" ref={scrollRef}>
        {lines.length === 0 ? (
          <div className="faint" style={{ padding: 10, fontSize: 12 }}>
            Run a task from <b>Run and Scripts</b> or the command palette to see its output here.
          </div>
        ) : (
          lines.map((line) => (
            <div key={line.id} className={`tasks-line ${line.kind}`}>
              {line.text || '\u00a0'}
            </div>
          ))
        )}
      </div>
    </div>
  )
}
