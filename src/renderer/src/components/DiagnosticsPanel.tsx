import { useEffect } from 'react'
import type { PerfMark } from '@shared/perf'
import { PERF_BUDGETS } from '@shared/perf'
import { useDiagnosticsStore } from '../stores/diagnostics'
import { useUiStore } from '../stores/ui'
import { Icon } from './Icon'

type BudgetStatus = 'pass' | 'fail' | 'n/a'

function budgetStatus(value: number | null | undefined, budget: number): BudgetStatus {
  if (value === undefined || value === null || !Number.isFinite(value)) return 'n/a'
  return value <= budget ? 'pass' : 'fail'
}

function formatMs(value?: number | null): string {
  if (value === undefined || value === null || !Number.isFinite(value)) return '—'
  return `${value >= 100 ? Math.round(value) : Math.round(value * 10) / 10} ms`
}

function formatMb(value?: number | null): string {
  if (value === undefined || value === null || !Number.isFinite(value)) return '—'
  return `${value.toFixed(1)} MB`
}

const STATUS_COLORS: Record<BudgetStatus, string> = {
  pass: 'var(--success)',
  fail: 'var(--danger)',
  'n/a': 'var(--text-faint)',
}

const ROLE_LABELS: Record<string, string> = {
  core: 'Core',
  ui: 'UI (WebView)',
  extensions: 'Extension host',
  'language-servers': 'Language servers',
  terminals: 'Terminals',
  other: 'Other',
}

export function DiagnosticsPanel() {
  const close = useUiStore((state) => state.closeDiagnostics)
  const snapshot = useDiagnosticsStore((state) => state.snapshot)
  const loading = useDiagnosticsStore((state) => state.loading)
  const error = useDiagnosticsStore((state) => state.error)
  const liveMetrics = useDiagnosticsStore((state) => state.metrics)
  const refresh = useDiagnosticsStore((state) => state.refresh)

  useEffect(() => {
    void refresh()
  }, [refresh])

  const budgets = snapshot?.budgets ?? PERF_BUDGETS
  const metrics = { ...(snapshot?.metrics ?? {}), ...liveMetrics }
  const memory = snapshot?.memory
  const interactiveMs = snapshot?.startup.interactiveMs ?? null
  const idleMemoryMb = memory ? Math.round((memory.coreMb + memory.uiMb) * 10) / 10 : null

  const rows: {
    key: string
    label: string
    value: number | null | undefined
    budget: number
    format: (value?: number | null) => string
    detail?: string
  }[] = [
    {
      key: 'coldStartMs',
      label: 'Cold start to interactive window',
      value: interactiveMs,
      budget: budgets.coldStartMs,
      format: formatMs,
      detail: 'Process start to first painted, responsive shell (core + WebView).',
    },
    {
      key: 'idleMemoryMb',
      label: 'Idle memory (core + UI)',
      value: idleMemoryMb,
      budget: budgets.idleMemoryMb,
      format: formatMb,
      detail: 'Resident memory of the Rust core and its WebView processes.',
    },
    {
      key: 'installerSizeMb',
      label: 'Installer size',
      value: snapshot?.installerSizeMb ?? null,
      budget: budgets.installerSizeMb,
      format: formatMb,
      detail:
        snapshot?.installerSizeMb == null
          ? 'Enforced for the installer in CI; not found next to this build.'
          : 'Windows NSIS installer produced by the build.',
    },
    {
      key: 'largeFileOpenMs',
      label: 'Large-file open',
      value: metrics.largeFileOpenMs ?? null,
      budget: budgets.largeFileOpenMs,
      format: formatMs,
      detail:
        metrics.largeFileSizeMb !== undefined
          ? `${metrics.largeFileSizeMb} MB file${metrics.largeFilePath ? ` · ${metrics.largeFilePath}` : ''}`
          : `Open a text file larger than 1 MB to measure (workload ${budgets.workload.largeFileMb} MB).`,
    },
    {
      key: 'workspaceSearchMs',
      label: 'Workspace search',
      value: metrics.workspaceSearchMs ?? null,
      budget: budgets.workspaceSearchMs,
      format: formatMs,
      detail:
        metrics.workspaceSearchFiles !== undefined
          ? `${metrics.workspaceSearchFiles} files · ${metrics.workspaceSearchMatches ?? 0} matches`
          : `Run a search to measure (workload ${budgets.workload.workspaceFiles} files).`,
    },
  ]

  const marks: PerfMark[] = snapshot?.startup.marks ?? []

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => event.target === event.currentTarget && close()}
    >
      <div
        className="modal fade-in"
        style={{ width: 'min(920px, 94vw)', maxHeight: '86vh', display: 'flex', flexDirection: 'column' }}
      >
        <div className="modal-header">
          <Icon name="codicon-dashboard" />
          Performance &amp; Diagnostics
          <span className="grow" />
          <button
            className="btn small"
            disabled={loading}
            onClick={() => void refresh()}
            title="Refresh measurements"
          >
            <Icon name="codicon-refresh" /> {loading ? 'Measuring…' : 'Refresh'}
          </button>
          <button
            className="btn small"
            title="Copy the diagnostics report as JSON"
            onClick={() => {
              if (snapshot && navigator.clipboard) {
                void navigator.clipboard
                  .writeText(JSON.stringify(snapshot, null, 2))
                  .catch(() => undefined)
              }
            }}
          >
            <Icon name="codicon-copy" /> Copy JSON
          </button>
          <button className="icon-btn" onClick={close} title="Close">
            <Icon name="codicon-close" />
          </button>
        </div>

        <div className="modal-body" style={{ overflow: 'auto', display: 'grid', gap: 20 }}>
          {error ? (
            <div className="faint" style={{ color: 'var(--danger)' }}>
              Unable to read diagnostics: {error}
            </div>
          ) : null}

          <section>
            <div className="ext-group-title" style={{ padding: '0 0 8px' }}>
              Performance budgets
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr className="faint" style={{ textAlign: 'left' }}>
                  <th style={{ padding: '4px 8px' }}>Metric</th>
                  <th style={{ padding: '4px 8px' }}>Measured</th>
                  <th style={{ padding: '4px 8px' }}>Budget</th>
                  <th style={{ padding: '4px 8px' }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const status = budgetStatus(row.value, row.budget)
                  return (
                    <tr key={row.key} style={{ borderTop: '1px solid var(--border)' }}>
                      <td style={{ padding: '7px 8px' }}>
                        <div>{row.label}</div>
                        {row.detail ? (
                          <div className="faint" style={{ fontSize: 10.5 }}>
                            {row.detail}
                          </div>
                        ) : null}
                      </td>
                      <td style={{ padding: '7px 8px', fontVariantNumeric: 'tabular-nums' }}>
                        {row.format(row.value)}
                      </td>
                      <td style={{ padding: '7px 8px', fontVariantNumeric: 'tabular-nums' }}>
                        {row.format(row.budget)}
                      </td>
                      <td style={{ padding: '7px 8px', color: STATUS_COLORS[status], fontWeight: 600 }}>
                        {status === 'pass' ? 'PASS' : status === 'fail' ? 'OVER BUDGET' : 'N/A'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <div className="faint" style={{ fontSize: 10.5, marginTop: 6 }}>
              Budgets live in src/shared/perf-budgets.json. The build checks renderer initial JS and
              installer size; this panel and the benchmark script check startup, memory, large-file
              and search budgets.
            </div>
          </section>

          <section style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20 }}>
            <div>
              <div className="ext-group-title" style={{ padding: '0 0 8px' }}>
                Startup timings
              </div>
              <div style={{ fontSize: 11.5, display: 'grid', gap: 4 }}>
                <TimingRow
                  label="Window created"
                  valueMs={snapshot?.startup.windowCreatedMs}
                />
                <TimingRow label="Page loaded" valueMs={snapshot?.startup.pageLoadedMs} />
                <TimingRow label="Interactive" valueMs={snapshot?.startup.interactiveMs} />
              </div>
              <div className="faint" style={{ fontSize: 10.5, margin: '10px 0 4px' }}>
                Renderer &amp; service milestones
              </div>
              <div style={{ maxHeight: 180, overflow: 'auto', fontSize: 11, display: 'grid', gap: 2 }}>
                {marks.length === 0 ? (
                  <span className="faint">No marks recorded yet.</span>
                ) : (
                  marks.map((mark, index) => (
                    <div
                      key={`${mark.name}-${index}`}
                      style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}
                    >
                      <span>{mark.name}</span>
                      <span className="faint" style={{ fontVariantNumeric: 'tabular-nums' }}>
                        {formatMs(mark.atMs)}
                        {mark.rendererMs !== undefined ? ` · app ${formatMs(mark.rendererMs)}` : ''}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div>
              <div className="ext-group-title" style={{ padding: '0 0 8px' }}>
                Memory &amp; processes
              </div>
              {memory ? (
                <>
                  <div style={{ fontSize: 12, display: 'grid', gridTemplateColumns: '1fr auto', gap: '3px 12px' }}>
                    <span>Core (Rust)</span>
                    <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatMb(memory.coreMb)}</span>
                    <span>UI (WebView)</span>
                    <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatMb(memory.uiMb)}</span>
                    <span>Extensions</span>
                    <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatMb(memory.extensionsMb)}</span>
                    <span>Language servers</span>
                    <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatMb(memory.languageServersMb)}</span>
                    <span>Terminals</span>
                    <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatMb(memory.terminalsMb)}</span>
                    <span>Other</span>
                    <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatMb(memory.otherMb)}</span>
                    <span style={{ fontWeight: 600, borderTop: '1px solid var(--border)', paddingTop: 4 }}>
                      Total ({memory.processCount} processes)
                    </span>
                    <span
                      style={{
                        fontWeight: 600,
                        borderTop: '1px solid var(--border)',
                        paddingTop: 4,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {formatMb(memory.totalMb)}
                    </span>
                  </div>
                  <div style={{ maxHeight: 150, overflow: 'auto', fontSize: 11, marginTop: 8, display: 'grid', gap: 2 }}>
                    {memory.processes.map((process) => (
                      <div
                        key={process.pid}
                        style={{ display: 'grid', gridTemplateColumns: '80px 1fr auto auto', gap: 8 }}
                      >
                        <span className="faint">{process.pid}</span>
                        <span title={process.name} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {process.name}
                        </span>
                        <span className="faint">{ROLE_LABELS[process.role] ?? process.role}</span>
                        <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatMb(process.memoryMb)}</span>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <span className="faint" style={{ fontSize: 12 }}>
                  {loading ? 'Measuring memory…' : 'No memory snapshot yet.'}
                </span>
              )}
            </div>
          </section>

          <section>
            <div className="ext-group-title" style={{ padding: '0 0 8px' }}>
              Services (lazy startup)
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6 }}>
              {(snapshot?.services ?? []).map((service) => (
                <div
                  key={service.name}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '6px 10px',
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    fontSize: 11.5,
                  }}
                >
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: '50%',
                      background: service.running ? 'var(--success)' : 'var(--text-faint)',
                      flex: 'none',
                    }}
                  />
                  <span style={{ fontWeight: 500 }}>{service.name}</span>
                  <span className="grow" />
                  <span className="faint">{service.detail}</span>
                </div>
              ))}
            </div>
          </section>

          <div className="faint" style={{ fontSize: 10.5 }}>
            {snapshot
              ? `Veylora ${snapshot.version} · ${snapshot.platform} · ${
                  snapshot.workspaceRoot ? snapshot.workspaceRoot : 'No folder open'
                }`
              : 'Waiting for the core snapshot…'}
          </div>
        </div>
      </div>
    </div>
  )
}

function TimingRow({ label, valueMs }: { label: string; valueMs?: number }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
      <span>{label}</span>
      <span className="faint" style={{ fontVariantNumeric: 'tabular-nums' }}>
        {formatMs(valueMs)}
      </span>
    </div>
  )
}
