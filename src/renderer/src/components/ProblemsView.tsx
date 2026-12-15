import { useMemo } from 'react'
import { basename, dirname, relativePath } from '../lib/path'
import { openPath } from '../lib/actions'
import { useProblemsStore } from '../stores/problems'
import { useWorkspaceStore } from '../stores/workspace'
import { Icon } from './Icon'

export function ProblemsView() {
  const items = useProblemsStore((state) => state.items)
  const refresh = useProblemsStore((state) => state.refresh)
  const root = useWorkspaceStore((state) => state.root)

  const groups = useMemo(() => {
    const map = new Map<string, typeof items>()
    for (const item of items) {
      const list = map.get(item.path)
      if (list) list.push(item)
      else map.set(item.path, [item])
    }
    return [...map.entries()]
  }, [items])

  if (items.length === 0) {
    return (
      <div className="panel-empty">
        <Icon name="codicon-pass" size={26} />
        <div>No problems have been detected in the workspace.</div>
        <button className="btn small ghost" onClick={refresh}>
          <Icon name="codicon-refresh" /> Re-scan
        </button>
      </div>
    )
  }

  return (
    <div className="problems-list">
      {groups.map(([path, problems]) => {
        const rel = root ? relativePath(root, path) : path
        return (
          <div key={path}>
            <div className="problem-file">
              <Icon name="codicon-file" size={13} />
              <span>{basename(rel)}</span>
              <span className="faint">{dirname(rel) === '.' ? '' : dirname(rel)}</span>
              <span className="badge" style={{ marginLeft: 'auto' }}>
                {problems.length}
              </span>
            </div>
            {problems.map((problem) => (
              <div
                key={problem.id}
                className={`problem ${problem.severity === 'error' ? 'error' : problem.severity === 'warning' ? 'warning' : ''}`}
                title={`${problem.message}${problem.source ? ` (${problem.source})` : ''}`}
                onClick={() => void openPath(path, problem.line, problem.column)}
              >
                <Icon
                  name={
                    problem.severity === 'error'
                      ? 'codicon-error'
                      : problem.severity === 'warning'
                        ? 'codicon-warning'
                        : 'codicon-info'
                  }
                />
                <span style={{ flex: 1, minWidth: 0 }}>{problem.message}</span>
                <span className="pos">
                  {problem.line}:{problem.column}
                </span>
              </div>
            ))}
          </div>
        )
      })}
    </div>
  )
}
