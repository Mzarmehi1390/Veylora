import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { fuzzyFilter } from '../lib/fuzzy'
import { useUiStore, type QuickPickItem } from '../stores/ui'
import { Icon } from './Icon'

export function QuickPick() {
  const config = useUiStore((state) => state.quickPick)
  const close = useUiStore((state) => state.closeQuickPick)
  const resolve = useUiStore((state) => state.resolveQuickPick)
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<QuickPickItem[]>([])
  const [active, setActive] = useState(0)
  const [loading, setLoading] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const tokenRef = useRef(0)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const load = useCallback(
    async (configValue: NonNullable<typeof config>, search: string) => {
      const token = ++tokenRef.current
      if (configValue.getItems) {
        setLoading(true)
        try {
          const result = await configValue.getItems(search)
          if (token !== tokenRef.current) return
          setItems(result)
          setActive(0)
        } finally {
          if (token === tokenRef.current) setLoading(false)
        }
      } else {
        const source = configValue.items ?? []
        setItems(
          search.trim()
            ? fuzzyFilter(source, search, (item) => `${item.label} ${item.description ?? ''} ${item.group ?? ''}`, 120)
            : source,
        )
        setActive(0)
        setLoading(false)
      }
    },
    [],
  )

  useEffect(() => {
    if (!config) return
    setQuery('')
    void load(config, '')
    const timer = setTimeout(() => inputRef.current?.focus(), 20)
    return () => clearTimeout(timer)
  }, [config, load])

  const onQueryChange = (value: string): void => {
    setQuery(value)
    if (!config) return
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => void load(config, value), config.getItems ? 100 : 0)
  }

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [])

  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const element = list.querySelector<HTMLElement>(`[data-index="${active}"]`)
    element?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const run = (item: QuickPickItem | undefined): void => {
    if (!item || item.disabled) return
    if (config?.onResolve) {
      resolve(item)
      return
    }
    close()
    setTimeout(() => void item.run(), 0)
  }

  if (!config) return null

  const viewport = 12
  const clampedActive = Math.min(Math.max(0, active), Math.max(0, items.length - 1))

  return (
    <>
      <div className="overlay" onMouseDown={close} />
      <div className="quickpick fade-in" role="dialog">
        <div className="quickpick-input-row">
          <Icon name="codicon-search" />
          <input
            ref={inputRef}
            className="quickpick-input"
            value={query}
            placeholder={config.placeholder}
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setActive((value) => Math.min(items.length - 1, value + 1))
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                setActive((value) => Math.max(0, value - 1))
              } else if (event.key === 'PageDown') {
                event.preventDefault()
                setActive((value) => Math.min(items.length - 1, value + viewport))
              } else if (event.key === 'PageUp') {
                event.preventDefault()
                setActive((value) => Math.max(0, value - viewport))
              } else if (event.key === 'Home') {
                event.preventDefault()
                setActive(0)
              } else if (event.key === 'End') {
                event.preventDefault()
                setActive(Math.max(0, items.length - 1))
              } else if (event.key === 'Enter') {
                event.preventDefault()
                run(items[clampedActive])
              } else if (event.key === 'Escape') {
                event.preventDefault()
                close()
              }
            }}
          />
          {loading ? <Icon name="codicon-loading" className="spin" /> : null}
        </div>
        <div className="quickpick-list" ref={listRef}>
          {items.length === 0 ? (
            <div className="quickpick-empty">{config.emptyText ?? 'No results.'}</div>
          ) : (
            items.map((item, index) => {
              const showGroup = item.group && (index === 0 || items[index - 1].group !== item.group)
              return (
                <div key={`${item.id}-${index}`}>
                  {showGroup ? <div className="quickpick-group">{item.group}</div> : null}
                  <div
                    data-index={index}
                    className={`quickpick-item ${index === clampedActive ? 'active' : ''}`}
                    onMouseMove={() => setActive(index)}
                    onClick={() => run(item)}
                  >
                    {item.icon ? <Icon name={item.icon} /> : <span style={{ width: 15 }} />}
                    <span className="q-label">{item.label}</span>
                    {item.description ? <span className="q-desc">{item.description}</span> : null}
                    {item.keybinding ? <span className="kbd q-key">{item.keybinding}</span> : null}
                  </div>
                </div>
              )
            })
          )}
        </div>
        <div className="quickpick-footer">
          <span>{items.length} result{items.length === 1 ? '' : 's'}</span>
          <span className="grow" />
          <span>{config.footer ?? '↑↓ to navigate · Enter to select · Esc to close'}</span>
        </div>
      </div>
    </>
  )
}
