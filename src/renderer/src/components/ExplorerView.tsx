import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FileEntry, GitChangeStatus } from '@shared/types'
import { createEntry, deleteEntry, moveEntryToDir, openFolderDialog, openPath, renameEntry } from '../lib/actions'
import { fileVisual } from '../lib/file-icons'
import { basename, dirname, isInside, joinPath } from '../lib/path'
import { useFilesStore } from '../stores/files'
import { useGitStore } from '../stores/git'
import { useLayoutStore } from '../stores/layout'
import { useSettingsStore } from '../stores/settings'
import { useUiStore, type ContextItem } from '../stores/ui'
import { useWorkspaceStore } from '../stores/workspace'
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
  const workspaceName = useWorkspaceStore((state) => state.name)
  const [entries, setEntries] = useState<Record<string, FileEntry[]>>({})
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [dragOver, setDragOver] = useState<string | null>(null)
  const active = useFilesStore((state) => state.active)
  const autoReveal = useSettingsStore((state) => state.settings.autoReveal)
  const gitStatus = useGitStore((state) => state.status)
  const loadVersion = useRef(0)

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
    setSelected(null)
    setEditing(null)
    if (!root) return
    void loadDir(root)
    try {
      const saved = localStorage.getItem(`veylora.expanded:${root}`)
      if (saved) setExpanded(new Set(JSON.parse(saved) as string[]))
    } catch {
      /* Ignore malformed state. */
    }
  }, [root, loadDir])

  useEffect(() => {
    if (!root) return
    try {
      localStorage.setItem(`veylora.expanded:${root}`, JSON.stringify([...expanded]))
    } catch {
      /* Ignore storage errors. */
    }
  }, [expanded, root])

  useEffect(() => {
    for (const dir of expanded) {
      if (!(dir in entries)) void loadDir(dir)
    }
  }, [expanded, entries, loadDir])

  useEffect(() => {
    if (!root) return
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
          const keys = new Set([root, ...Object.keys(entries)])
          for (const dir of dirs) {
            if (isInside(root, dir)) keys.add(dir)
            else if (isInside(dir, root)) keys.add(root)
          }
          for (const dir of keys) {
            if (dir === root || expanded.has(dir) || dirs.has(dir)) {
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
  }, [root, entries, expanded, loadDir])

  useEffect(() => {
    if (!root || !autoReveal || !active || active.startsWith('untitled:')) return
    if (!isInside(root, active)) return
    const parts = active.slice(root.length).split(/[\\/]/).filter(Boolean)
    const ancestors: string[] = []
    let current = root
    for (let i = 0; i < parts.length - 1; i += 1) {
      current = joinPath(current, parts[i])
      ancestors.push(current)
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
  }, [active, root, autoReveal])

  const startCreate = (isDirectory: boolean): void => {
    if (!root) return
    const baseDir = selected
      ? (() => {
          const entry = findEntry(entries, selected)
          return entry?.isDirectory ? selected : dirname(selected)
        })()
      : root
    setExpanded((previous) => new Set(previous).add(baseDir))
    setEditing({ mode: 'create', parent: baseDir, name: '', isDirectory })
    if (baseDir !== root && !(baseDir in entries)) void loadDir(baseDir)
  }

  const startRename = (entry: FileEntry): void => {
    setEditing({ mode: 'rename', parent: dirname(entry.path), path: entry.path, name: entry.name, isDirectory: entry.isDirectory })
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
    const target = entry ?? (root ? ({ path: root, isDirectory: true } as FileEntry) : null)
    if (!target) return
    const parent = target.isDirectory ? target.path : dirname(target.path)
    if (entry) setSelected(entry.path)
    const items: ContextItem[] = [
      { label: 'New File…', icon: 'codicon-new-file', action: () => { setEditing({ mode: 'create', parent, name: '', isDirectory: false }) } },
      { label: 'New Folder…', icon: 'codicon-new-folder', action: () => { setEditing({ mode: 'create', parent, name: '', isDirectory: true }) } },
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
          if (!root) return
          const rel = target.path.replace(root, '').replace(/^[\\/]/, '')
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
          void import('../stores/terminal').then(({ useTerminalStore }) =>
            useTerminalStore.getState().create(target.isDirectory ? target.path : dirname(target.path)),
          )
        },
      },
      { label: 'Refresh', icon: 'codicon-refresh', action: () => void loadDir(parent) },
    ]
    useUiStore.getState().openContextMenu(event.clientX, event.clientY, items)
  }

  const onDrop = async (event: React.DragEvent, targetDir: string): Promise<void> => {
    event.preventDefault()
    setDragOver(null)
    const source = event.dataTransfer.getData('text/veylora-path')
    if (!source || !root) return
    if (source === targetDir || isInside(source, targetDir)) return
    if (dirname(source) === targetDir) return
    await moveEntryToDir(source, targetDir)
    await loadDir(targetDir)
    await loadDir(dirname(source))
  }

  if (!root) {
    return (
      <div className="explorer-view">
        <div className="explorer-empty">
          You have not opened a folder yet.
          <div style={{ height: 10 }} />
          <button className="btn primary block" onClick={openFolderDialog}>
            <Icon name="codicon-folder-opened" /> Open Folder
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="explorer-view" onContextMenu={(event) => !(event.target as HTMLElement).closest('.tree-row') && showContextMenu(event, null)}>
      <div className="workspace-name">
        <span className="truncate" title={root}>{workspaceName || root}</span>
        <span className="grow" />
        {(['codicon-new-file', 'codicon-new-folder', 'codicon-refresh', 'codicon-collapse-all'] as const).map((icon, index) => (
          <button
            key={icon}
            className="icon-btn"
            title={['New File', 'New Folder', 'Refresh', 'Collapse Folders'][index]}
            onClick={(event) => {
              event.stopPropagation()
              if (index === 0) startCreate(false)
              else if (index === 1) startCreate(true)
              else if (index === 2) {
                for (const dir of Object.keys(entries)) void loadDir(dir)
                void loadDir(root)
              } else {
                setExpanded(new Set())
                setEditing(null)
              }
            }}
          >
            <Icon name={icon} size={14} />
          </button>
        ))}
      </div>
      <div
        className="sidebar-content"
        onDragOver={(event) => {
          event.preventDefault()
          setDragOver(root)
        }}
        onDragLeave={() => setDragOver((value) => (value === root ? null : value))}
        onDrop={(event) => void onDrop(event, root)}
      >
        <div className="tree">
          {editing?.mode === 'create' && editing.parent === root ? (
            <InlineEditor
              depth={0}
              isDirectory={editing.isDirectory}
              initial=""
              onCancel={() => setEditing(null)}
              onSubmit={submitEditing}
            />
          ) : null}
          {(entries[root] ?? []).map((entry) => (
            <TreeRow
              key={entry.path}
              entry={entry}
              depth={0}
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
              onSelect={setSelected}
              onOpen={(path, preview) => {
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
          ))}
          {(entries[root] ?? []).length === 0 && !editing ? (
            <div className="explorer-empty">This folder is empty. Create a file to get started.</div>
          ) : null}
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
