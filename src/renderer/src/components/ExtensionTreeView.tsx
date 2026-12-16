import { useCallback, useEffect, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import type { SerializedTreeItem } from '@shared/types'
import { runCommand, getCommand } from '../lib/commands'
import { useExtensionViewsStore } from '../stores/extension-views'
import { useUiStore, type ContextItem } from '../stores/ui'
import { Icon } from './Icon'

interface TreeNode extends SerializedTreeItem {
  children?: TreeNode[]
  expanded?: boolean
  loading?: boolean
}

const THEME_COLORS: Record<string, string> = {
  'charts.red': '#f87171',
  'charts.blue': '#60a5fa',
  'charts.yellow': '#fbbf24',
  'charts.orange': '#fb923c',
  'charts.green': '#34d399',
  'charts.purple': '#a78bfa',
  'charts.foreground': '#d7dce5',
  'terminal.ansiRed': '#f87171',
  'terminal.ansiGreen': '#34d399',
  'terminal.ansiBlue': '#60a5fa',
  'terminal.ansiYellow': '#fbbf24',
  'terminal.ansiMagenta': '#e879f9',
  'terminal.ansiCyan': '#22d3ee',
  'terminal.ansiWhite': '#e5e7eb',
}

function toNode(item: SerializedTreeItem): TreeNode {
  return { ...item, children: undefined, expanded: false, loading: false }
}

function updateNode(nodes: TreeNode[], navId: string, patch: Partial<TreeNode>): TreeNode[] {
  return nodes.map((node) => {
    if (node.navId === navId) return { ...node, ...patch }
    if (node.children) return { ...node, children: updateNode(node.children, navId, patch) }
    return node
  })
}

export function ExtensionTreeView({ viewId, emptyText }: { viewId: string; emptyText?: string }) {
  const refreshToken = useExtensionViewsStore((state) => state.refreshTokens[viewId] ?? 0)
  const [roots, setRoots] = useState<TreeNode[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)

  const loadRoots = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const result = await window.veylora.extensions.treeChildren(viewId)
      setRoots(result.items.map(toNode))
      if (result.message) setError(result.message)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [viewId])

  useEffect(() => {
    let cancelled = false
    void window.veylora.extensions
      .activateView(viewId)
      .then(() => {
        if (!cancelled) return loadRoots()
        return undefined
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
      window.veylora.extensions.webviewDisposed(viewId)
    }
  }, [viewId, loadRoots])

  useEffect(() => {
    if (refreshToken === 0) return
    void loadRoots()
  }, [refreshToken, loadRoots])

  const toggle = useCallback(
    async (node: TreeNode) => {
      if (!node.navId) return
      if (node.expanded) {
        setRoots((current) => updateNode(current, node.navId!, { expanded: false }))
        return
      }
      if (node.children) {
        setRoots((current) => updateNode(current, node.navId!, { expanded: true }))
        return
      }
      setRoots((current) => updateNode(current, node.navId!, { loading: true, expanded: true }))
      try {
        const result = await window.veylora.extensions.treeChildren(viewId, node.navId)
        setRoots((current) =>
          updateNode(current, node.navId!, {
            children: result.items.map(toNode),
            loading: false,
            expanded: true,
          }),
        )
      } catch {
        setRoots((current) => updateNode(current, node.navId!, { loading: false, expanded: false }))
      }
    },
    [viewId],
  )

  const activate = useCallback(
    async (node: TreeNode) => {
      if (node.navId) setSelected(node.navId)
      if (node.command?.command) {
        if (getCommand(node.command.command)) {
          await runCommand(node.command.command)
        } else {
          await window.veylora.extensions.executeCommand(node.command.command, node.command.arguments)
        }
        return
      }
      if (node.collapsibleState !== 0) await toggle(node)
    },
    [toggle],
  )

  const showMenu = useCallback(
    (event: ReactMouseEvent, node: TreeNode | null) => {
      event.preventDefault()
      event.stopPropagation()
      const items: ContextItem[] = []
      if (node?.command?.command) {
        items.push({
          label: 'Run Command',
          icon: 'codicon-play',
          action: async () => {
            await window.veylora.extensions.executeCommand(node.command!.command, node.command!.arguments)
          },
        })
        items.push({ separator: true })
      }
      if (node?.collapsibleState !== 0) {
        items.push({
          label: node?.expanded ? 'Collapse' : 'Expand',
          icon: node?.expanded ? 'codicon-chevron-right' : 'codicon-chevron-down',
          action: async () => {
            if (node) await toggle(node)
          },
        })
        items.push({ separator: true })
      }
      items.push({
        label: 'Refresh',
        icon: 'codicon-refresh',
        action: () => {
          useExtensionViewsStore.getState().bump(viewId)
        },
      })
      if (node) {
        items.push({
          label: 'Copy Label',
          icon: 'codicon-copy',
          action: () => void navigator.clipboard.writeText(node.label),
        })
        if (node.resourceUri) {
          items.push({
            label: 'Copy Path',
            icon: 'codicon-copy',
            action: () => void navigator.clipboard.writeText(node.resourceUri!),
          })
        }
      }
      useUiStore.getState().openContextMenu(event.clientX, event.clientY, items)
    },
    [toggle, viewId],
  )

  if (loading && roots.length === 0) {
    return (
      <div className="tree-empty faint">
        <Icon name="codicon-loading codicon-modifier-spin" size={13} /> Loading…
      </div>
    )
  }
  if (error && roots.length === 0) {
    return <div className="tree-empty faint">{error}</div>
  }
  if (roots.length === 0) {
    return <div className="tree-empty faint">{emptyText ?? 'No items to display.'}</div>
  }

  const renderNodes = (nodes: TreeNode[], depth: number): ReactNode =>
    nodes.map((node) => {
      const hasChildren = node.collapsibleState !== 0
      const isSelected = selected !== null && node.navId === selected
      const color = node.iconColor ? THEME_COLORS[node.iconColor] : undefined
      return (
        <div key={node.navId ?? `${depth}:${node.label}`} className="tree-node">
          <div
            className={`tree-row ${isSelected ? 'selected' : ''}`}
            style={{ paddingLeft: 8 + depth * 12 }}
            title={node.tooltip}
            onClick={() => void activate(node)}
            onContextMenu={(event) => showMenu(event, node)}
          >
            <span
              className="tree-twistie"
              onClick={(event) => {
                event.stopPropagation()
                if (hasChildren) void toggle(node)
              }}
            >
              {hasChildren ? (
                <Icon
                  name={node.expanded ? 'codicon-chevron-down' : 'codicon-chevron-right'}
                  size={12}
                />
              ) : null}
            </span>
            <span className="tree-icon" style={color ? { color } : undefined}>
              {node.iconUrl ? (
                <img src={node.iconUrl} alt="" />
              ) : (
                <Icon name={node.icon ?? 'codicon-symbol-file'} size={14} />
              )}
            </span>
            <span className="tree-label">
              {node.label}
              {node.description ? <span className="tree-description">{node.description}</span> : null}
            </span>
            {node.loading ? <Icon name="codicon-loading codicon-modifier-spin" size={11} /> : null}
          </div>
          {node.expanded && node.children ? renderNodes(node.children, depth + 1) : null}
        </div>
      )
    })

  return (
    <div className="tree-view" onContextMenu={(event) => showMenu(event, null)}>
      {renderNodes(roots, 0)}
    </div>
  )
}
