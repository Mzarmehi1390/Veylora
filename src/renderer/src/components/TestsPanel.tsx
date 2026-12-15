import { useEffect, useMemo } from 'react'
import type { TestControllerSnapshot, TestItemSnapshot, TestRunProfileSnapshot } from '@shared/types'
import { openPath } from '../lib/actions'
import { basename, relativePath } from '../lib/path'
import { testStatusCounts, useTestsStore } from '../stores/tests'
import { useUiStore } from '../stores/ui'
import { useWorkspaceStore } from '../stores/workspace'
import { Icon } from './Icon'

export function TestsPanel() {
  const controllers = useTestsStore((state) => state.controllers)
  const loading = useTestsStore((state) => state.loading)
  const activating = useTestsStore((state) => state.activating)
  const lastSummary = useTestsStore((state) => state.lastSummary)
  const output = useTestsStore((state) => state.output)
  const runs = useTestsStore((state) => state.runs)
  const load = useTestsStore((state) => state.load)

  useEffect(() => {
    if (controllers.length === 0 && !loading) void load(true)
    // Only attempt activation the first time the view becomes visible.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const totals = useMemo(() => {
    const summary = { passed: 0, failed: 0, skipped: 0 }
    for (const controller of controllers) {
      const counts = testStatusCounts(controller)
      summary.passed += counts.passed
      summary.failed += counts.failed
      summary.skipped += counts.skipped
    }
    return summary
  }, [controllers])

  const consoleVisible = output.length > 0
  const running = Object.keys(runs).length > 0

  if (controllers.length === 0) {
    return (
      <div className="panel-empty tests-empty">
        <Icon name="codicon-beaker" size={26} />
        <div>{activating ? 'Activating testing extensions…' : 'No tests have been discovered yet.'}</div>
        <div className="faint">
          {activating
            ? 'Extensions that register tests are being started.'
            : 'Open a project with tests or install a testing extension.'}
        </div>
        <div className="tests-empty-actions">
          <button className="btn small" onClick={() => void load(true)} disabled={loading || activating}>
            <Icon name={loading ? 'codicon-loading' : 'codicon-beaker'} /> Activate Testing Extensions
          </button>
          <button className="btn small primary" onClick={() => void useTestsStore.getState().refresh()}>
            <Icon name="codicon-refresh" /> Discover Tests
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="tests-view">
      <div className="tests-summary">
        <span className="tests-summary-label">
          {controllers.length} test controller{controllers.length === 1 ? '' : 's'}
        </span>
        {lastSummary ? (
          <span className="tests-summary-counts">
            {lastSummary.passed > 0 ? (
              <span className="tests-count passed">
                <Icon name="codicon-pass-filled" size={11} /> {lastSummary.passed}
              </span>
            ) : null}
            {lastSummary.failed > 0 ? (
              <span className="tests-count failed">
                <Icon name="codicon-error" size={11} /> {lastSummary.failed}
              </span>
            ) : null}
            {lastSummary.skipped > 0 ? (
              <span className="tests-count skipped">
                <Icon name="codicon-circle-slash" size={11} /> {lastSummary.skipped}
              </span>
            ) : null}
          </span>
        ) : (
          <span className="tests-summary-counts">
            {totals.passed > 0 ? <span className="tests-count passed">{totals.passed} passed</span> : null}
            {totals.failed > 0 ? <span className="tests-count failed">{totals.failed} failed</span> : null}
            {totals.skipped > 0 ? <span className="tests-count skipped">{totals.skipped} skipped</span> : null}
          </span>
        )}
        {running ? <span className="tests-running"><Icon name="codicon-loading" className="spin" /> Running</span> : null}
        {loading ? <Icon name="codicon-loading" className="spin tests-refresh" /> : null}
      </div>

      <div className="tests-tree" onClick={(event) => event.stopPropagation()}>
        {controllers.map((controller) => (
          <ControllerSection key={controller.id} controller={controller} />
        ))}
      </div>

      {consoleVisible ? (
        <div className="tests-output">
          <div className="tests-output-head">
            <span>Test Output</span>
            <button
              className="icon-btn"
              title="Clear Test Output"
              onClick={() => useTestsStore.getState().clearOutput()}
            >
              <Icon name="codicon-clear-all" size={12} />
            </button>
          </div>
          <div className="tests-output-body">
            {output.map((line) => (
              <div key={line.id} className={`tests-output-line ${lineClass(line.text)}`}>
                {line.text || '\u00a0'}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}

function ControllerSection({ controller }: { controller: TestControllerSnapshot }) {
  const collapsed = useTestsStore((state) => Boolean(state.collapsing[controller.id]))
  const toggle = useTestsStore((state) => state.toggle)
  const counts = testStatusCounts(controller)
  const profile = controller.profiles.find((entry) => entry.isDefault) ?? controller.profiles[0]

  return (
    <div className="tests-controller">
      <div className="tests-controller-head">
        <button className="tests-twisty" onClick={() => toggle(controller.id)} title="Collapse or expand">
          <Icon name={collapsed ? 'codicon-chevron-right' : 'codicon-chevron-down'} size={12} />
        </button>
        <Icon name="codicon-beaker" size={12} />
        <span className="tests-controller-label" title={controller.extensionId}>
          {controller.label}
        </span>
        {counts.passed > 0 ? <span className="tests-count passed">{counts.passed}</span> : null}
        {counts.failed > 0 ? <span className="tests-count failed">{counts.failed}</span> : null}
        {profile ? (
          <button
            className="icon-btn tests-run-btn"
            title={`Run all tests in ${controller.label}`}
            onClick={() => void useTestsStore.getState().run(controller.id, profile.id)}
          >
            <Icon name="codicon-play" size={12} />
          </button>
        ) : null}
        {controller.canRefresh ? (
          <button
            className="icon-btn tests-run-btn"
            title="Refresh tests"
            onClick={() => void useTestsStore.getState().refresh(controller.id)}
          >
            <Icon name="codicon-refresh" size={12} />
          </button>
        ) : null}
      </div>
      {collapsed ? null : controller.items.length === 0 ? (
        <div className="tests-empty-row">No tests reported by this controller yet.</div>
      ) : (
        controller.items.map((item) => (
          <TestItemRow key={item.id} controller={controller} item={item} depth={0} />
        ))
      )}
    </div>
  )
}

function TestItemRow({
  controller,
  item,
  depth,
}: {
  controller: TestControllerSnapshot
  item: TestItemSnapshot
  depth: number
}) {
  const key = `${controller.id}:${item.id}`
  const collapsed = useTestsStore((state) => Boolean(state.collapsing[key]))
  const toggle = useTestsStore((state) => state.toggle)
  const root = useWorkspaceStore((state) => state.root)
  const status = useMemo(() => statusAppearance(item), [item.status, item.busy])
  const hasChildren = item.children.length > 0

  const run = (profile?: TestRunProfileSnapshot): void => {
    const chosen = profile ?? controller.profiles.find((entry) => entry.isDefault) ?? controller.profiles[0]
    if (!chosen) return
    void useTestsStore.getState().run(controller.id, chosen.id, [item.id])
  }

  const open = (): void => {
    if (item.path) void openPath(item.path, item.line, item.column)
  }

  const showMenu = (event: React.MouseEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    const profiles = controller.profiles
    useUiStore.getState().openContextMenu(event.clientX, event.clientY, [
      ...profiles.map((profile) => ({
        label: `${profile.kind === 'debug' ? 'Debug' : profile.kind === 'coverage' ? 'Run with Coverage' : 'Run'}: ${profile.label}`,
        icon: profile.kind === 'debug' ? 'codicon-debug-alt' : 'codicon-play',
        action: () => run(profile),
      })),
      ...(profiles.length > 0 ? [{ separator: true }] : []),
      { label: 'Go to Test', icon: 'codicon-go-to-file', disabled: !item.path, action: open },
      {
        label: 'Run Tests in Current File',
        icon: 'codicon-run',
        disabled: !item.path,
        action: () => {
          if (!item.path) return
          const ids = collectIds(controller.items)
            .filter((entry) => entry.path === item.path)
            .map((entry) => entry.id)
          const profile = controller.profiles.find((entry) => entry.isDefault) ?? controller.profiles[0]
          if (profile) void useTestsStore.getState().run(controller.id, profile.id, ids)
        },
      },
    ])
  }

  return (
    <div className="tests-item-wrap">
      <div
        className={`tests-item ${item.status === 'failed' || item.status === 'errored' ? 'has-failure' : ''}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        onDoubleClick={open}
        onContextMenu={showMenu}
        title={item.message ?? item.path ?? item.label}
      >
        <button
          className={`tests-twisty ${hasChildren ? '' : 'invisible'}`}
          onClick={() => toggle(key)}
          title="Collapse or expand"
        >
          <Icon name={collapsed ? 'codicon-chevron-right' : 'codicon-chevron-down'} size={11} />
        </button>
        <Icon
          name={status.icon}
          size={12}
          className={status.spin ? 'spin' : undefined}
          style={{ color: status.color }}
        />
        <span className="tests-item-label">{item.label}</span>
        {item.description ? <span className="tests-item-description">{item.description}</span> : null}
        {item.duration !== undefined && item.duration > 0 ? (
          <span className="tests-item-duration">{formatDuration(item.duration)}</span>
        ) : null}
        {item.path ? (
          <span className="tests-item-location">
            {root ? relativePath(root, item.path) : basename(item.path)}
            {item.line ? `:${item.line}` : ''}
          </span>
        ) : null}
        {controller.profiles.length > 0 ? (
          <button className="icon-btn tests-run-btn" title="Run Test" onClick={() => run()}>
            <Icon name="codicon-play" size={11} />
          </button>
        ) : null}
      </div>
      {item.message && (item.status === 'failed' || item.status === 'errored') ? (
        <div className="tests-item-message" style={{ paddingLeft: 26 + depth * 14 }}>
          {item.message}
        </div>
      ) : null}
      {!collapsed && hasChildren
        ? item.children.map((child) => (
            <TestItemRow key={child.id} controller={controller} item={child} depth={depth + 1} />
          ))
        : null}
    </div>
  )
}

function collectIds(items: TestItemSnapshot[]): TestItemSnapshot[] {
  const collected: TestItemSnapshot[] = []
  const walk = (list: TestItemSnapshot[]): void => {
    for (const item of list) {
      collected.push(item)
      walk(item.children)
    }
  }
  walk(items)
  return collected
}

function statusAppearance(item: TestItemSnapshot): { icon: string; color?: string; spin?: boolean } {
  if (item.busy || item.status === 'running') return { icon: 'codicon-loading', color: '#4ea1ff', spin: true }
  switch (item.status) {
    case 'passed':
      return { icon: 'codicon-pass-filled', color: '#3fb950' }
    case 'failed':
      return { icon: 'codicon-error', color: '#f85149' }
    case 'errored':
      return { icon: 'codicon-warning', color: '#d29922' }
    case 'skipped':
      return { icon: 'codicon-circle-slash', color: '#8b93a5' }
    case 'queued':
      return { icon: 'codicon-circle-outline', color: '#8b93a5' }
    default:
      return {
        icon: item.children.length > 0 ? 'codicon-folder' : 'codicon-symbol-method',
        color: item.children.length > 0 ? '#d2a85a' : undefined,
      }
  }
}

function formatDuration(duration: number): string {
  if (duration >= 1000) return `${(duration / 1000).toFixed(2)}s`
  return `${Math.round(duration)}ms`
}

function lineClass(text: string): string {
  if (/✖|failed|error/i.test(text)) return 'error'
  if (/warning/i.test(text)) return 'warn'
  if (/▶|■/.test(text)) return 'info'
  return ''
}
