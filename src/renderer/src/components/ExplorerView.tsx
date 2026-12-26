import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FileEntry, GitChangeStatus, WorkspaceRoot } from '@shared/types'
import {
  addFolderToWorkspace,
  closeFolder,
  createEntry,
  createWorkspaceFile,
  deleteEntry,
  moveEntryToDir,
  openFolderDialog,
  openPath,
  openWorkspaceFile,
  removeFolderFromWorkspace,
  renameEntry,
} from '../lib/actions'
import { fileVisual } from '../lib/file-icons'
import { dirname, isInside, joinPath } from '../lib/path'
import {
  findRootForPath,
  isPathInRoot,
  sameWorkspacePath,
  workspaceRelativePath,
} from '../lib/workspace-roots'
import { useFilesStore } from '../stores/files'
import { useGitStore } from '../stores/git'
import { useLayoutStore } from '../stores/layout'
import { useSettingsStore } from '../stores/settings'
import { useUiStore, type ContextItem } from '../stores/ui'
import { useWorkspaceStore } from '../stores/workspace'
import { useTerminalStore } from '../stores/terminal'
import { Icon } from './Icon'

interface Editing {
  mode: 'create' | 'rename'
  parent: string
  path?: string
  name: string
  isDirectory: boolean
}

const STATUS_LETTER: Record<GitChangeStatus, string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  untracked: 'U',
  conflicted: '!',
}

export function ExplorerView() {
  const root = useWorkspaceStore((state) => state.root)
  const roots = useWorkspaceStore((state) => state.roots)
  const activeRoot = useWorkspaceStore((state) => state.activeRoot)
  const workspaceName = useWorkspaceStore((state) => state.name)
  const workspaceFile = useWorkspaceStore((state) => state.workspaceFile)
  const [entries, setEntries] = useState<Record<string, FileEntry[]>>({})
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [collapsedRoots, setCollapsedRoots] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [dragOver, setDragOver] = useState<string | null>(null)
  const active = useFilesStore((state) => state.active)
  const autoReveal = useSettingsStore((state) => state.settings.autoReveal)
  const gitStatus = useGitStore((state) => state.status)
  const loadVersion = useRef(0)

  const multiRoot = roots.length > 1 || Boolean(workspaceFile)
  const rootsKey = useMemo(() => roots.map((item) => item.path).join('\u0000'), [roots])
  const expansionKey = workspaceFile ?? root ?? 'none'
  const activeRootPath =
    roots.find((item) => sameWorkspacePath(item.path, activeRoot ?? ''))?.path ?? root

  const changes = useMemo(() => {
    const map = new Map<string, GitChangeStatus>()
    for (const change of gitStatus?.changes ?? []) map.set(change.path.toLowerCase(), change.status)
    return map
  }, [gitStatus])

  const loadDir = useCallback(async (dir: string) => {
    try {
      const list = await window.veylora.fs.readDir(dir)
      setEntries((previous) => ({ ...previous, [dir]: list }))
    } catch {
      setEntries((previous) => ({ ...previous, [dir]: [] }))
    }
  }, [])

  useEffect(() => {
    setEntries({})
    setExpanded(new Set())
    setCollapsedRoots(new Set())
    setSelected(null)
    setEditing(null)
    if (roots.length === 0) return
    for (const item of roots) void loadDir(item.path)
    try {
      const saved = localStorage.getItem(`veylora.expanded:${workspaceFile ?? root}`)
      if (saved) setExpanded(new Set(JSON.parse(saved) as string[]))
    } catch {
      /* Ignore malformed state. */
    }
  }, [rootsKey, workspaceFile, root, loadDir])

  useEffect(() => {
    if (!root) return
    try {
      localStorage.setItem(`veylora.expanded:${expansionKey}`, JSON.stringify([...expanded]))
    } catch {
      /* Ignore storage errors. */
    }
  }, [expanded, root, expansionKey])

  useEffect(() => {
    for (const dir of expanded) {
      if (!(dir in entries)) void loadDir(dir)
    }
  }, [expanded, entries, loadDir])

  useEffect(() => {
    if (roots.length === 0) return
    let timer: ReturnType<typeof setTimeout> | null = null
    let pending = new Set<string>()
    const unsubscribe = window.veylora.fs.onChanged((paths) => {
      for (const path of paths) {
        pending.add(dirname(path))
        pending.add(path)
      }
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        const dirs = new Set(pending)
        pending = new Set()
        const version = ++loadVersion.current
        void (async () => {
          const keys = new Set<string>([...roots.map((item) => item.path), ...Object.keys(entries)])
          for (const dir of dirs) {
            if (roots.some((item) => isPathInRoot(item.path, dir))) keys.add(dir)
            else if (roots.some((item) => isPathInRoot(dir, item.path))) {
              for (const item of roots) keys.add(item.path)
            }
          }
          for (const dir of keys) {
            const isRoot = roots.some((item) => sameWorkspacePath(item.path, dir))
            if (isRoot || expanded.has(dir) || dirs.has(dir)) {
              if (version === loadVersion.current) await loadDir(dir)
            }
          }
        })()
      }, 120)
    })
    return () => {
      unsubscribe()
      if (timer) clearTimeout(timer)
    }
  }, [rootsKey, entries, expanded, loadDir])

  useEffect(() => {
    if (!autoReveal || !active || active.startsWith('untitled:')) return
    const activeRoot = findRootForPath(roots, active)
    if (!activeRoot) return
    const rootPath = activeRoot.path
    const parts = active.slice(rootPath.length).split(/[\\/]/).filter(Boolean)
    const ancestors: string[] = []
    let current = rootPath
    for (let i = 0; i < parts.length - 1; i += 1) {
      current = joinPath(current, parts[i])
      ancestors.push(current)
    }
    if (collapsedRoots.has(rootPath)) {
      setCollapsedRoots((previous) => {
        const next = new Set(previous)
        next.delete(rootPath)
        return next
      })
    }
    if (ancestors.length > 0) {
      setExpanded((previous) => {
        const next = new Set(previous)
        for (const ancestor of ancestors) next.add(ancestor)
        return next
      })
    }
    setSelected(active)
    setTimeout(() => {
      document.getElementById(`tree-row-${encodeURIComponent(active)}`)?.scrollIntoView({ block: 'nearest' })
    }, 80)
  }, [active, rootsKey, autoReveal])

  const activateRoot = (path: string): void => {
    void useWorkspaceStore.getState().setActiveRoot(path)
  }

  const toggleRootCollapsed = (path: string): void => {
    setCollapsedRoots((previous) => {
      const next = new Set(previous)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const expandRoot = (path: string): void => {
    setCollapsedRoots((previous) => {
      if (!previous.has(path)) return previous
      const next = new Set(previous)
      next.delete(path)
      return next
    })
  }

  const startCreate = (isDirectory: boolean, targetPath?: string): void => {
    const targetRoot =
      (targetPath ? findRootForPath(roots, targetPath) : null) ??
      findRootForPath(roots, selected) ??
      findRootForPath(roots, activeRoot) ??
      roots[0]
    if (!targetRoot) return
    let baseDir = targetPath ?? targetRoot.path
    if (!targetPath && selected) {
      const entry = findEntry(entries, selected)
      if (entry) baseDir = entry.isDirectory ? selected : dirname(selected)
      else if (roots.some((item) => sameWorkspacePath(item.path, selected))) baseDir = selected
      else if (isPathInRoot(targetRoot.path, selected)) baseDir = dirname(selected)
    }
    const baseRoot = findRootForPath(roots, baseDir) ?? targetRoot
    activateRoot(baseRoot.path)
    expandRoot(baseRoot.path)
    setExpanded((previous) => new Set(previous).add(baseDir))
    setEditing({ mode: 'create', parent: baseDir, name: '', isDirectory })
    if (baseDir !== baseRoot.path && !(baseDir in entries)) void loadDir(baseDir)
  }

  const startRename = (entry: FileEntry): void => {
    setEditing({
      mode: 'rename',
      parent: dirname(entry.path),
      path: entry.path,
      name: entry.name,
      isDirectory: entry.isDirectory,
    })
  }

  const submitEditing = async (value: string): Promise<void> => {
    if (!editing) return
    const name = value.trim()
    if (!name) {
      setEditing(null)
      return
    }
    if (editing.mode === 'create') {
      const ok = await createEntry(editing.parent, name, editing.isDirectory)
      if (ok) {
        setEditing(null)
        await loadDir(editing.parent)
      }
    } else if (editing.path) {
      const ok = await renameEntry(editing.path, name)
      if (ok) {
        setEditing(null)
        if (editing.path === selected) setSelected(joinPath(editing.parent, name))
        await Promise.all([loadDir(editing.parent), ...(editing.isDirectory ? [] : [])])
      }
    }
  }

  const showContextMenu = (event: React.MouseEvent, entry: FileEntry | null): void => {
    event.preventDefault()
    event.stopPropagation()
    const fallbackRoot =
      roots.find((item) => sameWorkspacePath(item.path, activeRoot ?? '')) ?? roots[0]
    const target =
      entry ??
      (fallbackRoot ? ({ path: fallbackRoot.path, isDirectory: true } as FileEntry) : null)
    if (!target) return
    const targetRoot = findRootForPath(roots, target.path) ?? fallbackRoot
    const parent = target.isDirectory ? target.path : dirname(target.path)
    if (entry) setSelected(entry.path)
    const items: ContextItem[] = [
      {
        label: 'New File…',
        icon: 'codicon-new-file',
        action: () => {
          if (targetRoot) activateRoot(targetRoot.path)
          setEditing({ mode: 'create', parent, name: '', isDirectory: false })
        },
      },
      {
        label: 'New Folder…',
        icon: 'codicon-new-folder',
        action: () => {
          if (targetRoot) activateRoot(targetRoot.path)
          setEditing({ mode: 'create', parent, name: '', isDirectory: true })
        },
      },
      { separator: true },
      ...(entry
        ? [
            { label: 'Rename…', icon: 'codicon-edit', shortcut: 'F2', action: () => startRename(target) },
            { label: 'Delete', icon: 'codicon-trash', danger: true, shortcut: 'Del', action: () => void deleteEntry(target.path) },
            { separator: true },
          ]
        : []),
      { label: 'Copy Path', icon: 'codicon-copy', action: () => void window.veylora.fs.copyPath(target.path) },
      {
        label: 'Copy Relative Path',
        icon: 'codicon-copy',
        action: () => {
          const rel = workspaceRelativePath(roots, target.path)
          void navigator.clipboard.writeText(rel)
        },
      },
      { label: 'Reveal in File Explorer', icon: 'codicon-go-to-file', action: () => void window.veylora.fs.reveal(target.path) },
      { separator: true },
      {
        label: entry ? 'Open in Integrated Terminal' : 'Open Folder…',
        icon: 'codicon-terminal',
        action: () => {
          if (!entry) {
            void openFolderDialog()
            return
          }
          useLayoutStore.getState().setPanelTab('terminal')
          void useTerminalStore
            .getState()
            .create(target.isDirectory ? target.path : dirname(target.path))
        },
      },
      { label: 'Refresh', icon: 'codicon-refresh', action: () => void loadDir(parent) },
    ]
    useUiStore.getState().openContextMenu(event.clientX, event.clientY, items)
  }

  const showRootMenu = (event: React.MouseEvent, item: WorkspaceRoot): void => {
    event.preventDefault()
    event.stopPropagation()
    activateRoot(item.path)
    const items: ContextItem[] = [
      {
        label: 'New File…',
        icon: 'codicon-new-file',
        action: () => {
          expandRoot(item.path)
          setEditing({ mode: 'create', parent: item.path, name: '', isDirectory: false })
        },
      },
      {
        label: 'New Folder…',
        icon: 'codicon-new-folder',
        action: () => {
          expandRoot(item.path)
          setEditing({ mode: 'create', parent: item.path, name: '', isDirectory: true })
        },
      },
      { separator: true },
      {
        label: 'Open in Integrated Terminal',
        icon: 'codicon-terminal',
        action: () => {
          useLayoutStore.getState().setPanelTab('terminal')
          void useTerminalStore.getState().create(item.path)
        },
      },
      { label: 'Copy Path', icon: 'codicon-copy', action: () => void window.veylora.fs.copyPath(item.path) },
      { label: 'Reveal in File Explorer', icon: 'codicon-go-to-file', action: () => void window.veylora.fs.reveal(item.path) },
      { separator: true },
      {
        label: 'Remove Folder from Workspace',
        icon: 'codicon-close',
        danger: true,
        disabled: roots.length <= 1,
        action: () => void removeFolderFromWorkspace(item.path),
      },
    ]
    useUiStore.getState().openContextMenu(event.clientX, event.clientY, items)
  }

  const showWorkspaceMenu = (x: number, y: number): void => {
    const items: ContextItem[] = [
      {
        label: 'Create Workspace File…',
        icon: 'codicon-save-as',
        action: () => void createWorkspaceFile(),
      },
      {
        label: 'Open Workspace File…',
        icon: 'codicon-folder-opened',
        action: () => void openWorkspaceFile(),
      },
      { separator: true },
      {
        label: 'Add Folder to Workspace…',
        icon: 'codicon-add',
        action: () => void addFolderToWorkspace(),
      },
      {
        label: 'Remove Active Folder from Workspace',
        icon: 'codicon-close',
        danger: true,
        disabled: roots.length <= 1 || !activeRootPath,
        action: () => {
          if (activeRootPath) void removeFolderFromWorkspace(activeRootPath)
        },
      },
      { separator: true },
      {
        label: 'Refresh',
        icon: 'codicon-refresh',
        action: () => {
          for (const item of roots) void loadDir(item.path)
          for (const dir of Object.keys(entries)) void loadDir(dir)
        },
      },
      {
        label: 'Collapse Folders',
        icon: 'codicon-collapse-all',
        action: () => {
          setExpanded(new Set())
          setCollapsedRoots(new Set(roots.map((item) => item.path)))
          setEditing(null)
        },
      },
      { separator: true },
      { label: 'Close Workspace', icon: 'codicon-close-all', action: () => void closeFolder() },
    ]
    useUiStore.getState().openContextMenu(x, y, items)
  }

  const onDrop = async (event: React.DragEvent, targetDir: string): Promise<void> => {
    event.preventDefault()
    setDragOver(null)
    const source = event.dataTransfer.getData('text/veylora-path')
    if (!source) return
    if (source === targetDir || isInside(source, targetDir)) return
    if (dirname(source) === targetDir) return
    await moveEntryToDir(source, targetDir)
    await loadDir(targetDir)
    await loadDir(dirname(source))
  }

  if (roots.length === 0 || !root) {
    return (
      <div className="explorer-view">
        <div className="explorer-empty">
          You have not opened a folder yet.
          <div style={{ height: 10 }} />
          <button className="btn primary block" onClick={openFolderDialog}>
            <Icon name="codicon-folder-opened" /> Open Folder
          </button>
          <div style={{ height: 8 }} />
          <button className="btn block" onClick={() => void openWorkspaceFile()}>
            <Icon name="codicon-layout" /> Open Workspace File…
          </button>
        </div>
      </div>
    )
  }

  const handleIconAction = (index: number): void => {
    if (index === 0) startCreate(false)
    else if (index === 1) startCreate(true)
    else if (index === 2) void addFolderToWorkspace()
    else if (index === 3) {
      for (const item of roots) void loadDir(item.path)
      for (const dir of Object.keys(entries)) void loadDir(dir)
    } else if (index === 4) {
      setExpanded(new Set())
      setCollapsedRoots(new Set(roots.map((item) => item.path)))
      setEditing(null)
    }
  }

  const renderTreeRow = (entry: FileEntry, depth: number, ownerRoot: string) => (
    <TreeRow
      key={entry.path}
      entry={entry}
      depth={depth}
      entries={entries}
      expanded={expanded}
      selected={selected}
      editing={editing}
      dragOver={dragOver}
      changes={changes}
      onToggle={(path) =>
        setExpanded((previous) => {
          const next = new Set(previous)
          if (next.has(path)) next.delete(path)
          else next.add(path)
          return next
        })
      }
      onSelect={(path) => {
        setSelected(path)
        activateRoot(ownerRoot)
      }}
      onOpen={(path, preview) => {
        activateRoot(ownerRoot)
        const files = useFilesStore.getState()
        void files.open(path, { preview })
        if (!preview) files.pin(path)
      }}
      onContextMenu={showContextMenu}
      onStartRename={startRename}
      onEditingCancel={() => setEditing(null)}
      onEditingSubmit={submitEditing}
      onDragOver={setDragOver}
      onDrop={onDrop}
    />
  )

  return (
    <div
      className="explorer-view"
      onContextMenu={(event) =>
        !(event.target as HTMLElement).closest('.tree-row') && showContextMenu(event, null)
      }
    >
      <div
        className="workspace-name"
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          showWorkspaceMenu(event.clientX, event.clientY)
        }}
      >
        <span className="truncate" title={workspaceFile ?? root}>
          {workspaceName || root}
        </span>
        {multiRoot ? <Icon name="codicon-layout" size={12} style={{ color: 'var(--text-faint)' }} /> : null}
        <span className="grow" />
        {(['codicon-new-file', 'codicon-new-folder', 'codicon-folder-opened', 'codicon-refresh', 'codicon-collapse-all'] as const).map(
          (icon, index) => (
            <button
              key={icon}
              className="icon-btn"
              title={
                ['New File', 'New Folder', 'Add Folder to Workspace', 'Refresh', 'Collapse Folders'][index]
              }
              onClick={(event) => {
                event.stopPropagation()
                handleIconAction(index)
              }}
            >
              <Icon name={icon} size={14} />
            </button>
          ),
        )}
        <button
          className="icon-btn"
          title="Workspace Actions"
          onClick={(event) => {
            event.stopPropagation()
            const rect = event.currentTarget.getBoundingClientRect()
            showWorkspaceMenu(rect.left, rect.bottom + 4)
          }}
        >
          <Icon name="codicon-ellipsis" size={14} />
        </button>
      </div>
      <div
        className="sidebar-content"
        onDragOver={(event) => {
          event.preventDefault()
          if (activeRootPath) setDragOver(activeRootPath)
        }}
        onDragLeave={() => setDragOver((value) => (value === activeRootPath ? null : value))}
        onDrop={(event) => {
          if (activeRootPath) void onDrop(event, activeRootPath)
        }}
      >
        <div className="tree">
          {multiRoot ? (
            roots.map((item) => {
              const collapsed = collapsedRoots.has(item.path)
              const isActive = sameWorkspacePath(item.path, activeRoot ?? '')
              return (
                <div key={item.path} className="root-section">
                  <div
                    className={`tree-row root-row ${isActive ? 'selected active-root' : ''} ${
                      dragOver === item.path ? 'drop-target' : ''
                    }`}
                    style={{ paddingLeft: 6 }}
                    title={item.path}
                    onClick={() => {
                      activateRoot(item.path)
                      toggleRootCollapsed(item.path)
                    }}
                    onContextMenu={(event) => showRootMenu(event, item)}
                    onDragOver={(event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      setDragOver(item.path)
                    }}
                    onDragLeave={() => setDragOver((value) => (value === item.path ? null : value))}
                    onDrop={(event) => {
                      event.stopPropagation()
                      void onDrop(event, item.path)
                    }}
                  >
                    <span
                      className={`tree-twistie ${collapsed ? '' : 'expanded'}`}
                      onClick={(event) => {
                        event.stopPropagation()
                        activateRoot(item.path)
                        toggleRootCollapsed(item.path)
                      }}
                    >
                      <Icon name="codicon-chevron-right" />
                    </span>
                    <span className="tree-icon" style={{ color: isActive ? 'var(--accent-strong)' : 'var(--text-dim)' }}>
                      <Icon name="codicon-folder-opened" />
                    </span>
                    <span className="root-label">
                      <span className="root-name truncate">{item.name}</span>
                      <span className="root-path truncate">{item.path}</span>
                    </span>
                    {roots.length > 1 ? (
                      <button
                        className="icon-btn root-remove"
                        title="Remove Folder from Workspace"
                        onClick={(event) => {
                          event.stopPropagation()
                          void removeFolderFromWorkspace(item.path)
                        }}
                      >
                        <Icon name="codicon-close" size={12} />
                      </button>
                    ) : null}
                  </div>
                  {!collapsed ? (
                    <div className="root-children">
                      {editing?.mode === 'create' && editing.parent === item.path ? (
                        <InlineEditor
                          depth={0}
                          isDirectory={editing.isDirectory}
                          initial=""
                          onCancel={() => setEditing(null)}
                          onSubmit={submitEditing}
                        />
                      ) : null}
                      {(entries[item.path] ?? []).map((entry) => renderTreeRow(entry, 0, item.path))}
                      {(entries[item.path] ?? []).length === 0 &&
                      !(editing?.mode === 'create' && editing.parent === item.path) ? (
                        <div className="explorer-empty root-empty">This folder is empty.</div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )
            })
          ) : (
            <>
              {editing?.mode === 'create' && editing.parent === root ? (
                <InlineEditor
                  depth={0}
                  isDirectory={editing.isDirectory}
                  initial=""
                  onCancel={() => setEditing(null)}
                  onSubmit={submitEditing}
                />
              ) : null}
              {(entries[root] ?? []).map((entry) => renderTreeRow(entry, 0, root))}
              {(entries[root] ?? []).length === 0 && !editing ? (
                <div className="explorer-empty">This folder is empty. Create a file to get started.</div>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function findEntry(entries: Record<string, FileEntry[]>, path: string): FileEntry | undefined {
  for (const list of Object.values(entries)) {
    const found = list.find((entry) => entry.path === path)
    if (found) return found
  }
  return undefined
}

interface TreeRowProps {
  entry: FileEntry
  depth: number
  entries: Record<string, FileEntry[]>
  expanded: Set<string>
  selected: string | null
  editing: Editing | null
  dragOver: string | null
  changes: Map<string, GitChangeStatus>
  onToggle(path: string): void
  onSelect(path: string): void
  onOpen(path: string, preview: boolean): void
  onContextMenu(event: React.MouseEvent, entry: FileEntry): void
  onStartRename(entry: FileEntry): void
  onEditingCancel(): void
  onEditingSubmit(value: string): Promise<void>
  onDragOver(dir: string | null): void
  onDrop(event: React.DragEvent, targetDir: string): Promise<void>
}

function TreeRow(props: TreeRowProps) {
  const {
    entry,
    depth,
    entries,
    expanded,
    selected,
    editing,
    dragOver,
    changes,
    onToggle,
    onSelect,
    onOpen,
    onContextMenu,
    onStartRename,
    onEditingCancel,
    onEditingSubmit,
    onDragOver,
    onDrop,
  } = props
  const isExpanded = expanded.has(entry.path)
  const visual = fileVisual(entry.name, entry.isDirectory, isExpanded)
  const isRenaming = editing?.mode === 'rename' && editing.path === entry.path
  const gitState = changes.get(entry.path.toLowerCase())
  const isDropTarget = dragOver === entry.path && entry.isDirectory

  return (
    <>
      {isRenaming ? (
        <InlineEditor
          depth={depth}
          isDirectory={entry.isDirectory}
          initial={entry.name}
          onCancel={onEditingCancel}
          onSubmit={onEditingSubmit}
        />
      ) : (
        <div
          id={`tree-row-${encodeURIComponent(entry.path)}`}
          className={`tree-row ${selected === entry.path ? 'selected' : ''} ${isDropTarget ? 'drop-target' : ''}`}
          style={{ paddingLeft: 8 + depth * 12 }}
          draggable
          onClick={() => {
            onSelect(entry.path)
            if (entry.isDirectory) onToggle(entry.path)
            else onOpen(entry.path, true)
          }}
          onDoubleClick={() => {
            if (!entry.isDirectory) onOpen(entry.path, false)
          }}
          onContextMenu={(event) => onContextMenu(event, entry)}
          onDragStart={(event) => {
            event.dataTransfer.setData('text/veylora-path', entry.path)
            event.dataTransfer.effectAllowed = 'move'
          }}
          onDragOver={(event) => {
            if (!entry.isDirectory) return
            event.preventDefault()
            event.stopPropagation()
            onDragOver(entry.path)
          }}
          onDragLeave={() => onDragOver(null)}
          onDrop={(event) => {
            if (!entry.isDirectory) return
            event.stopPropagation()
            void onDrop(event, entry.path)
          }}
        >
          {entry.isDirectory ? (
            <span
              className={`tree-twistie ${isExpanded ? 'expanded' : ''}`}
              onClick={(event) => {
                event.stopPropagation()
                onToggle(entry.path)
              }}
            >
              <Icon name="codicon-chevron-right" />
            </span>
          ) : (
            <span className="tree-twistie" />
          )}
          <span className="tree-icon" style={{ color: visual.color }}>
            <Icon name={visual.icon} />
          </span>
          <span className="tree-name">{entry.name}</span>
          {gitState ? <span className="git-badge" style={{ color: gitColor(gitState) }}>{STATUS_LETTER[gitState]}</span> : null}
          {!entry.isDirectory ? (
            <span className="tree-actions">
              <button
                className="icon-btn"
                title="Open to the Side"
                onClick={(event) => {
                  event.stopPropagation()
                  void openPath(entry.path)
                }}
              >
                <Icon name="codicon-split-horizontal" size={12} />
              </button>
            </span>
          ) : null}
        </div>
      )}

      {entry.isDirectory && isExpanded ? (
        <>
          {editing?.mode === 'create' && editing.parent === entry.path ? (
            <InlineEditor
              depth={depth + 1}
              isDirectory={editing.isDirectory}
              initial=""
              onCancel={onEditingCancel}
              onSubmit={onEditingSubmit}
            />
          ) : null}
          {(entries[entry.path] ?? []).map((child) => (
            <TreeRow
              key={child.path}
              {...props}
              entry={child}
              depth={depth + 1}
            />
          ))}
        </>
      ) : null}
    </>
  )
}

function InlineEditor({
  depth,
  isDirectory,
  initial,
  onCancel,
  onSubmit,
}: {
  depth: number
  isDirectory: boolean
  initial: string
  onCancel(): void
  onSubmit(value: string): void | Promise<void>
}) {
  const [value, setValue] = useState(initial)
  const inputRef = useRef<HTMLInputElement>(null)
  const finished = useRef(false)

  useEffect(() => {
    setTimeout(() => {
      inputRef.current?.focus()
      const dot = initial.lastIndexOf('.')
      inputRef.current?.setSelectionRange(0, dot > 0 ? dot : initial.length)
    }, 20)
  }, [initial])

  const submit = (): void => {
    if (finished.current) return
    finished.current = true
    if (value.trim()) void onSubmit(value)
    else onCancel()
  }

  return (
    <div className="inline-editor" style={{ marginLeft: 8 + depth * 12 }}>
      <Icon name={isDirectory ? 'codicon-folder' : 'codicon-file'} style={{ marginRight: 6, color: 'var(--text-faint)' }} />
      <input
        ref={inputRef}
        value={value}
        placeholder={isDirectory ? 'folder-name' : 'file-name.ts'}
        onChange={(event) => setValue(event.target.value)}
        onClick={(event) => event.stopPropagation()}
        onBlur={submit}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === 'Enter') {
            event.preventDefault()
            submit()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            finished.current = true
            onCancel()
          }
        }}
      />
    </div>
  )
}

function gitColor(status: GitChangeStatus): string {
  switch (status) {
    case 'modified':
      return 'var(--modified)'
    case 'added':
    case 'untracked':
      return 'var(--success)'
    case 'deleted':
      return 'var(--danger)'
    case 'renamed':
      return 'var(--info)'
    case 'conflicted':
      return 'var(--warning)'
    default:
      return 'var(--text-dim)'
  }
}
