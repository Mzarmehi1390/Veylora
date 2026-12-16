import { fileVisual } from '../lib/file-icons'
import { joinPath } from '../lib/path'
import { useFilesStore } from '../stores/files'
import { useLayoutStore } from '../stores/layout'
import { useWorkspaceStore } from '../stores/workspace'
import { Icon } from './Icon'

interface Segment {
  label: string
  path: string
  isDirectory: boolean
}

export function Breadcrumbs() {
  const active = useFilesStore((state) => state.active)
  const tab = useFilesStore((state) => state.tabs.find((item) => item.path === active))
  const root = useWorkspaceStore((state) => state.root)
  const workspaceName = useWorkspaceStore((state) => state.name)

  if (!active || !tab) return null

  const segments: Segment[] = []

  if (active.startsWith('untitled:') || !root) {
    segments.push({ label: tab.name, path: active, isDirectory: false })
  } else {
    const prefix = root.replace(/\\/g, '/').replace(/\/+$/, '')
    const normalized = active.replace(/\\/g, '/')
    if (normalized.toLowerCase().startsWith(`${prefix.toLowerCase()}/`)) {
      const relative = normalized.slice(prefix.length + 1)
      segments.push({ label: workspaceName || root.split(/[\\/]/).pop() || root, path: root, isDirectory: true })
      let current = root
      for (const part of relative.split('/').filter(Boolean)) {
        current = joinPath(current, part)
        segments.push({ label: part, path: current, isDirectory: current !== active })
      }
    } else {
      segments.push({ label: tab.name, path: active, isDirectory: false })
    }
  }

  const activate = (segment: Segment): void => {
    if (segment.isDirectory) {
      useLayoutStore.getState().setSidebarView('explorer')
      if (!segment.path.startsWith('untitled:')) void window.veylora.fs.reveal(segment.path)
      return
    }
    if (!segment.path.startsWith('untitled:')) void useFilesStore.getState().open(segment.path)
  }

  const visual = fileVisual(segments[segments.length - 1]?.label ?? tab.name)

  return (
    <div className="breadcrumbs">
      {segments.map((segment, index) => {
        const isLast = index === segments.length - 1
        const segVisual = isLast
          ? visual
          : { icon: segment.isDirectory ? 'codicon-folder' : 'codicon-file', color: 'var(--text-faint)' }
        return (
          <span key={`${segment.path}-${index}`} style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            {index > 0 ? <span className="breadcrumb-sep">›</span> : null}
            <span
              className="breadcrumb"
              title={segment.path}
              onClick={() => activate(segment)}
            >
              <Icon name={segVisual.icon} style={{ color: segVisual.color }} />
              {segment.label}
            </span>
          </span>
        )
      })}
      {tab.preview ? (
        <span className="faint" style={{ marginLeft: 8, fontSize: 10.5, fontStyle: 'italic' }}>
          preview
        </span>
      ) : null}
    </div>
  )
}
