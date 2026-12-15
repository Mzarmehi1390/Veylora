import type { HierarchyDirection, HierarchyNode } from '../stores/hierarchy'
import { useHierarchyStore } from '../stores/hierarchy'
import { relativePath } from '../lib/path'
import { useWorkspaceStore } from '../stores/workspace'
import { Icon } from './Icon'

const DIRECTIONS: Record<'call' | 'type', { id: HierarchyDirection; label: string; icon: string }[]> = {
  call: [
    { id: 'incoming', label: 'Incoming Calls', icon: 'codicon-call-incoming' },
    { id: 'outgoing', label: 'Outgoing Calls', icon: 'codicon-call-outgoing' },
  ],
  type: [
    { id: 'supertypes', label: 'Supertypes', icon: 'codicon-type-hierarchy-super' },
    { id: 'subtypes', label: 'Subtypes', icon: 'codicon-type-hierarchy-sub' },
  ],
}

export function HierarchyPanel() {
  const kind = useHierarchyStore((state) => state.kind)
  const root = useHierarchyStore((state) => state.root)
  const status = useHierarchyStore((state) => state.status)
  const message = useHierarchyStore((state) => state.message)
  const direction = useHierarchyStore((state) => state.direction)

  if (!kind || !root) {
    return (
      <div className="panel-empty hierarchy-empty">
        <Icon name="codicon-type-hierarchy-sub" size={26} />
        <div>No hierarchy open.</div>
        <div className="faint">
          Place the cursor on a function or type, then run “Show Call Hierarchy” or “Show Type
          Hierarchy”.
        </div>
      </div>
    )
  }

  const options = DIRECTIONS[kind]

  return (
    <div className="hierarchy-view">
      <div className="hierarchy-head">
        <Icon name={kind === 'call' ? 'codicon-call-incoming' : 'codicon-type-hierarchy-sub'} size={12} />
        <span className="hierarchy-title">{kind === 'call' ? 'Call Hierarchy' : 'Type Hierarchy'}</span>
        <div className="hierarchy-segments">
          {options.map((option) => (
            <button
              key={option.id}
              className={`hierarchy-segment ${direction === option.id ? 'active' : ''}`}
              title={option.label}
              onClick={() => void useHierarchyStore.getState().setDirection(option.id)}
            >
              <Icon name={option.icon} size={11} />
              <span>{option.label}</span>
            </button>
          ))}
        </div>
        <span className="grow" />
        {root.loading ? <Icon name="codicon-loading" size={11} className="spin" /> : null}
        <button
          className="icon-btn"
          title="Refresh Hierarchy"
          onClick={() => void useHierarchyStore.getState().refresh()}
        >
          <Icon name="codicon-refresh" size={12} />
        </button>
        <button
          className="icon-btn"
          title="Close Hierarchy"
          onClick={() => useHierarchyStore.getState().close()}
        >
          <Icon name="codicon-close" size={12} />
        </button>
      </div>

      {status === 'empty' || status === 'idle' ? (
        <div className="hierarchy-message">{message ?? 'No hierarchy items.'}</div>
      ) : (
        <div className="hierarchy-list">
          {root.children.map((child) => (
            <HierarchyRow key={child.id} node={child} depth={0} />
          ))}
        </div>
      )}
    </div>
  )
}

function HierarchyRow({ node, depth }: { node: HierarchyNode; depth: number }) {
  const workspaceRoot = useWorkspaceStore((state) => state.root)
  const location = node.path
    ? `${workspaceRoot ? relativePath(workspaceRoot, node.path) : node.path}:${node.line}`
    : undefined
  const toggle = (): void => {
    void useHierarchyStore.getState().expand(node.id)
  }
  const jump = (): void => {
    useHierarchyStore.getState().jump(node.id)
  }
  const expandable = node.item !== null
  return (
    <>
      <div
        className="hierarchy-row"
        style={{ paddingLeft: 8 + depth * 14 }}
        title={node.detail ? `${node.name} — ${node.detail}` : node.name}
        onDoubleClick={jump}
      >
        {expandable ? (
          <button
            className={`tree-twistie ${node.expanded ? 'expanded' : ''}`}
            title={node.expanded ? 'Collapse' : 'Expand'}
            onClick={toggle}
          >
            {node.loading ? (
              <Icon name="codicon-loading" size={10} className="spin" />
            ) : (
              <Icon name="codicon-chevron-right" size={12} />
            )}
          </button>
        ) : (
          <span className="tree-twistie" />
        )}
        <Icon name={symbolIcon(node.kind)} size={12} className="hierarchy-icon" />
        <button className="hierarchy-name" onClick={jump}>
          {node.name}
        </button>
        {node.detail ? <span className="hierarchy-detail">{node.detail}</span> : null}
        <span className="grow" />
        {location ? <span className="hierarchy-location">{location}</span> : null}
      </div>
      {node.expanded
        ? node.children.map((child) => <HierarchyRow key={child.id} node={child} depth={depth + 1} />)
        : null}
    </>
  )
}

function symbolIcon(kind: number | undefined): string {
  switch (kind) {
    case 4:
    case 5:
    case 10:
    case 22:
      return 'codicon-symbol-class'
    case 8:
    case 9:
      return 'codicon-symbol-enum'
    case 6:
    case 7:
      return 'codicon-symbol-property'
    case 11:
      return 'codicon-symbol-function'
    case 12:
    case 13:
      return 'codicon-symbol-variable'
    case 1:
      return 'codicon-symbol-module'
    case 2:
      return 'codicon-symbol-namespace'
    case 3:
      return 'codicon-symbol-module'
    default:
      return 'codicon-symbol-method'
  }
}
