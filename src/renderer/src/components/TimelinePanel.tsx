import { useEffect } from 'react'
import type { LocalHistoryEntry } from '@shared/types'
import { basename, samePath } from '../lib/path'
import { useFilesStore } from '../stores/files'
import { formatWhen, fullWhen, useHistoryStore } from '../stores/history'
import { confirmDialog, useUiStore } from '../stores/ui'
import { Icon } from './Icon'

export function TimelinePanel() {
  const active = useFilesStore((state) => state.active)
  const entries = useHistoryStore((state) => state.entries)
  const loading = useHistoryStore((state) => state.loading)
  const load = useHistoryStore((state) => state.load)

  useEffect(() => {
    void load(active)
  }, [active, load])

  useEffect(() => {
    return window.veylora.fs.onChanged((paths) => {
      const target = useHistoryStore.getState().path
      if (target && paths.some((changed) => samePath(changed, target))) {
        void load(target, true)
      }
    })
  }, [load])

  if (!active || active.startsWith('untitled:')) {
    return (
      <div className="panel-empty timeline-empty">
        <Icon name="codicon-history" size={26} />
        <div>No file selected.</div>
        <div className="faint">Open a file to see its local history.</div>
      </div>
    )
  }

  return (
    <div className="timeline-view">
      <div className="timeline-head">
        <Icon name="codicon-history" size={12} />
        <span className="timeline-head-label">{basename(active)}</span>
        <span className="timeline-head-count">
          {entries.length} version{entries.length === 1 ? '' : 's'}
        </span>
        {loading ? <Icon name="codicon-loading" size={11} className="spin" /> : null}
      </div>
      {entries.length === 0 ? (
        <div className="timeline-empty-list">
          <div>No local history yet for this file.</div>
          <div className="faint">Save the file to create a restore point.</div>
        </div>
      ) : (
        <div className="timeline-list">
          {entries.map((entry) => (
            <TimelineRow key={entry.id} entry={entry} />
          ))}
        </div>
      )}
    </div>
  )
}

function TimelineRow({ entry }: { entry: LocalHistoryEntry }) {
  const showMenu = (event: React.MouseEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    useUiStore.getState().openContextMenu(event.clientX, event.clientY, [
      {
        label: 'Compare with Current File',
        icon: 'codicon-diff',
        action: () => useHistoryStore.getState().showDiff(entry.id),
      },
      {
        label: 'Restore Contents',
        icon: 'codicon-discard',
        action: async () => {
          const confirmed = await confirmDialog({
            title: 'Restore Local History',
            message: `Restore "${basename(entry.path)}" from ${fullWhen(entry.timestamp)}? The current contents will be overwritten.`,
            confirmLabel: 'Restore',
            danger: true,
          })
          if (confirmed) await useHistoryStore.getState().restore(entry.id)
        },
      },
      { separator: true },
      {
        label: 'Delete Entry',
        icon: 'codicon-trash',
        danger: true,
        action: () => useHistoryStore.getState().remove(entry.id),
      },
      {
        label: 'Clear Local History for File',
        icon: 'codicon-clear-all',
        danger: true,
        action: async () => {
          const confirmed = await confirmDialog({
            title: 'Clear Local History',
            message: `Delete all local history entries for "${basename(entry.path)}"?`,
            confirmLabel: 'Clear',
            danger: true,
          })
          if (confirmed) await useHistoryStore.getState().clear()
        },
      },
    ])
  }

  return (
    <div
      className="timeline-row"
      title={fullWhen(entry.timestamp)}
      onClick={() => void useHistoryStore.getState().showDiff(entry.id)}
      onContextMenu={showMenu}
    >
      <Icon name="codicon-history" size={12} style={{ color: '#4ea1ff' }} />
      <span className="timeline-row-label">Local History</span>
      <span className="timeline-row-time">{formatWhen(entry.timestamp)}</span>
      <span className="timeline-row-size">{formatSize(entry.size)}</span>
    </div>
  )
}

function formatSize(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}
