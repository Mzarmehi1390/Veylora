import { lazy, Suspense } from 'react'
import { runCommand } from '../lib/commands'
import { useDebugStore } from '../stores/debug'
import { useFilesStore } from '../stores/files'
import { useLayoutStore, type PanelTab } from '../stores/layout'
import { useProblemsStore } from '../stores/problems'
import { useOutputStore } from '../stores/output'
import { useTasksStore } from '../stores/tasks'
import { useTestsStore, testStatusCounts } from '../stores/tests'
import { useHistoryStore } from '../stores/history'
import { useHierarchyStore } from '../stores/hierarchy'
import { useTerminalStore } from '../stores/terminal'
import { Icon } from './Icon'

const DebugView = lazy(() => import('./DebugView').then((module) => ({ default: module.DebugView })))
const OutputView = lazy(() => import('./OutputView').then((module) => ({ default: module.OutputView })))
const ProblemsView = lazy(() =>
  import('./ProblemsView').then((module) => ({ default: module.ProblemsView })),
)
const TasksPanel = lazy(() => import('./TasksPanel').then((module) => ({ default: module.TasksPanel })))
const TerminalPane = lazy(() =>
  import('./TerminalPane').then((module) => ({ default: module.TerminalPane })),
)
const TestsPanel = lazy(() => import('./TestsPanel').then((module) => ({ default: module.TestsPanel })))
const TimelinePanel = lazy(() =>
  import('./TimelinePanel').then((module) => ({ default: module.TimelinePanel })),
)
const HierarchyPanel = lazy(() =>
  import('./HierarchyPanel').then((module) => ({ default: module.HierarchyPanel })),
)

const TABS: { id: PanelTab; label: string; icon: string }[] = [
  { id: 'terminal', label: 'Terminal', icon: 'codicon-terminal' },
  { id: 'problems', label: 'Problems', icon: 'codicon-warning' },
  { id: 'tests', label: 'Testing', icon: 'codicon-beaker' },
  { id: 'timeline', label: 'Timeline', icon: 'codicon-history' },
  { id: 'hierarchy', label: 'Hierarchy', icon: 'codicon-type-hierarchy-sub' },
  { id: 'tasks', label: 'Tasks', icon: 'codicon-tasks' },
  { id: 'output', label: 'Output', icon: 'codicon-output' },
  { id: 'debug', label: 'Debug', icon: 'codicon-debug-alt' },
]

export function Panel({ visible, height }: { visible: boolean; height: number }) {
  const panelTab = useLayoutStore((state) => state.panelTab)
  const setPanelTab = useLayoutStore((state) => state.setPanelTab)
  const setPanelVisible = useLayoutStore((state) => state.setPanelVisible)
  const problems = useProblemsStore((state) => state.items.length)
  const terminals = useTerminalStore((state) => state.sessions.length)
  const outputLines = useOutputStore((state) => state.lines.length)
  const taskRuns = useTasksStore((state) => state.runs.length)
  const testControllers = useTestsStore((state) => state.controllers)
  const testRuns = useTestsStore((state) => state.runs)
  const testFailures = testControllers.reduce((count, controller) => {
    const counts = testStatusCounts(controller)
    return count + counts.failed
  }, 0)
  const testsRunning = Object.keys(testRuns).length > 0
  const debugStatus = useDebugStore((state) => state.status)
  const breakpointCount = useDebugStore((state) =>
    Object.values(state.breakpoints).reduce((count, list) => count + list.length, 0),
  )
  const refreshProblems = useProblemsStore((state) => state.refresh)
  const clearOutput = useOutputStore((state) => state.clear)

  return (
    <div className="panel" style={{ height, display: visible ? 'flex' : 'none' }}>
      <div className="panel-tabs">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            className={`panel-tab ${panelTab === tab.id ? 'active' : ''}`}
            onClick={() => setPanelTab(tab.id)}
          >
            <Icon name={tab.icon} size={12} />
            {tab.label}
            {tab.id === 'problems' && problems > 0 ? <span className="count">{problems}</span> : null}
            {tab.id === 'terminal' && terminals > 1 ? <span className="count">{terminals}</span> : null}
            {tab.id === 'output' && outputLines > 0 ? <span className="count">{outputLines}</span> : null}
            {tab.id === 'tasks' && taskRuns > 0 ? <span className="count">{taskRuns}</span> : null}
            {tab.id === 'tests' && testFailures > 0 ? (
              <span className="count tests-failure-count">{testFailures}</span>
            ) : testsRunning && tab.id === 'tests' ? (
              <span className="count">
                <Icon name="codicon-loading" size={10} className="spin" />
              </span>
            ) : null}
            {tab.id === 'debug' && debugStatus === 'paused' ? <span className="count debug-paused-count">●</span> : null}
            {tab.id === 'debug' && debugStatus === 'idle' && breakpointCount > 0 ? (
              <span className="count">{breakpointCount}</span>
            ) : null}
          </button>
        ))}
        <div className="panel-actions">
          {panelTab === 'terminal' ? (
            <>
              <button className="icon-btn" title="New Terminal" onClick={() => void runCommand('terminal.new')}>
                <Icon name="codicon-add" />
              </button>
              <button className="icon-btn" title="New Terminal with Profile" onClick={() => void runCommand('terminal.profile')}>
                <Icon name="codicon-chevron-down" />
              </button>
              <button className="icon-btn" title="Split Terminal" onClick={() => void runCommand('terminal.split')}>
                <Icon name="codicon-split-horizontal" />
              </button>
              <button className="icon-btn" title="Clear Terminal" onClick={() => void runCommand('terminal.clear')}>
                <Icon name="codicon-clear-all" />
              </button>
              <button className="icon-btn" title="Kill Terminal" onClick={() => void runCommand('terminal.kill')}>
                <Icon name="codicon-trash" />
              </button>
            </>
          ) : null}
          {panelTab === 'problems' ? (
            <button className="icon-btn" title="Refresh Problems" onClick={refreshProblems}>
              <Icon name="codicon-refresh" />
            </button>
          ) : null}
          {panelTab === 'output' ? (
            <button className="icon-btn" title="Clear Output" onClick={clearOutput}>
              <Icon name="codicon-clear-all" />
            </button>
          ) : null}
          {panelTab === 'tests' ? (
            <>
              <button
                className="icon-btn"
                title="Run All Tests"
                onClick={() => void useTestsStore.getState().runAll()}
              >
                <Icon name="codicon-play" />
              </button>
              <button
                className="icon-btn"
                title="Refresh Tests"
                onClick={() => void useTestsStore.getState().refresh()}
              >
                <Icon name="codicon-refresh" />
              </button>
              <button
                className="icon-btn"
                title="Stop Test Run"
                disabled={!testsRunning}
                onClick={() => {
                  for (const runId of Object.keys(useTestsStore.getState().runs)) {
                    useTestsStore.getState().cancel(runId)
                  }
                }}
              >
                <Icon name="codicon-debug-stop" />
              </button>
              <button
                className="icon-btn"
                title="Clear Test Results"
                onClick={() => useTestsStore.getState().clearResults()}
              >
                <Icon name="codicon-clear-all" />
              </button>
            </>
          ) : null}
          {panelTab === 'timeline' ? (
            <>
              <button
                className="icon-btn"
                title="Refresh Local History"
                onClick={() => void useHistoryStore.getState().load(useFilesStore.getState().active)}
              >
                <Icon name="codicon-refresh" />
              </button>
              <button
                className="icon-btn"
                title="Clear Local History for File"
                onClick={() => void useHistoryStore.getState().clear()}
              >
                <Icon name="codicon-clear-all" />
              </button>
            </>
          ) : null}
          {panelTab === 'hierarchy' ? (
            <>
              <button
                className="icon-btn"
                title="Show Call Hierarchy"
                onClick={() => void runCommand('editor.showCallHierarchy')}
              >
                <Icon name="codicon-call-incoming" />
              </button>
              <button
                className="icon-btn"
                title="Show Type Hierarchy"
                onClick={() => void runCommand('editor.showTypeHierarchy')}
              >
                <Icon name="codicon-type-hierarchy-sub" />
              </button>
              <button
                className="icon-btn"
                title="Refresh Hierarchy"
                onClick={() => void useHierarchyStore.getState().refresh()}
              >
                <Icon name="codicon-refresh" />
              </button>
            </>
          ) : null}
          <div className="divider" />
          <button className="icon-btn" title="Close Panel" onClick={() => setPanelVisible(false)}>
            <Icon name="codicon-chevron-down" />
          </button>
        </div>
      </div>

      <div className="panel-body">
        <Suspense fallback={null}>
          <div style={{ display: panelTab === 'terminal' ? 'block' : 'none', height: '100%' }}>
            <TerminalPane visible={visible && panelTab === 'terminal'} />
          </div>
          {panelTab === 'problems' ? <ProblemsView /> : null}
          {panelTab === 'tests' ? <TestsPanel /> : null}
          {panelTab === 'timeline' ? <TimelinePanel /> : null}
          {panelTab === 'hierarchy' ? <HierarchyPanel /> : null}
          {panelTab === 'tasks' ? <TasksPanel /> : null}
          {panelTab === 'output' ? <OutputView /> : null}
          {panelTab === 'debug' ? <DebugView /> : null}
        </Suspense>
      </div>
    </div>
  )
}
