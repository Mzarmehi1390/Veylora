import { useEffect, useRef, useState } from 'react'
import { useUiStore } from '../stores/ui'
import { Icon } from './Icon'

export function ContextMenu() {
  const menu = useUiStore((state) => state.contextMenu)
  const close = useUiStore((state) => state.closeContextMenu)
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ x: 0, y: 0 })

  useEffect(() => {
    if (!menu) return
    const element = ref.current
    const width = element?.offsetWidth ?? 220
    const height = element?.offsetHeight ?? 300
    setPosition({
      x: Math.min(menu.x, window.innerWidth - width - 8),
      y: Math.min(menu.y, window.innerHeight - height - 8),
    })
  }, [menu])

  useEffect(() => {
    if (!menu) return
    const onDown = (event: MouseEvent): void => {
      if (ref.current && !ref.current.contains(event.target as Node)) close()
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
    }
  }, [menu, close])

  if (!menu) return null

  return (
    <div ref={ref} className="context-menu fade-in" style={{ left: position.x, top: position.y }}>
      {menu.items.map((item, index) =>
        item.separator ? (
          <div className="context-sep" key={`sep-${index}`} />
        ) : (
          <div
            key={`${item.label}-${index}`}
            className={`context-item ${item.danger ? 'danger' : ''} ${item.disabled ? 'disabled' : ''}`}
            onClick={() => {
              if (item.disabled) return
              close()
              void item.action?.()
            }}
          >
            {item.icon ? <Icon name={item.icon} /> : <span style={{ width: 16 }} />}
            <span className="ctx-label">{item.label}</span>
            {item.shortcut ? <span className="ctx-shortcut">{item.shortcut}</span> : null}
          </div>
        ),
      )}
    </div>
  )
}
