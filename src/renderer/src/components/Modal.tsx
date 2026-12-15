import { useEffect, useRef, useState } from 'react'
import { useUiStore } from '../stores/ui'
import { Icon } from './Icon'

export function Modal() {
  const modal = useUiStore((state) => state.modal)
  const resolve = useUiStore((state) => state.resolveModal)
  const [value, setValue] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!modal) return
    setValue(modal.inputValue ?? '')
    if (modal.kind === 'prompt') {
      setTimeout(() => {
        inputRef.current?.focus()
        inputRef.current?.select()
      }, 30)
    }
  }, [modal])

  if (!modal) return null

  const submit = (): void => {
    if (modal.kind === 'prompt') resolve(value)
    else resolve(true)
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) resolve(modal.kind === 'prompt' ? null : false)
      }}
    >
      <div className="modal fade-in" role="dialog">
        <div className="modal-header">
          <Icon name={modal.danger ? 'codicon-warning' : 'codicon-info'} style={modal.danger ? { color: 'var(--danger)' } : undefined} />
          {modal.title}
        </div>
        <div className="modal-body">
          {modal.message ? <p>{modal.message}</p> : null}
          {modal.kind === 'prompt' ? (
            <input
              ref={inputRef}
              className="modal-input"
              value={value}
              placeholder={modal.inputPlaceholder}
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  submit()
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  resolve(null)
                }
              }}
            />
          ) : null}
        </div>
        <div className="modal-footer">
          <button className="btn ghost" onClick={() => resolve(modal.kind === 'prompt' ? null : false)}>
            {modal.cancelLabel ?? 'Cancel'}
          </button>
          <button
            className="btn primary"
            style={modal.danger ? { background: 'var(--danger)', boxShadow: 'none' } : undefined}
            onClick={submit}
            disabled={modal.kind === 'prompt' && value.trim().length === 0}
          >
            {modal.confirmLabel ?? 'OK'}
          </button>
        </div>
      </div>
    </div>
  )
}
