import { useNotificationsStore } from '../stores/notifications'
import { Icon } from './Icon'

const ICONS: Record<string, string> = {
  info: 'codicon-info',
  success: 'codicon-pass',
  warning: 'codicon-warning',
  error: 'codicon-error',
}

export function Toasts() {
  const toasts = useNotificationsStore((state) => state.toasts)
  const dismiss = useNotificationsStore((state) => state.dismiss)

  return (
    <div className="toasts">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast ${toast.type}`}>
          <Icon name={ICONS[toast.type] ?? 'codicon-info'} />
          <div className="toast-body">
            {toast.title ? <div className="toast-title">{toast.title}</div> : null}
            <div>{toast.message}</div>
            {toast.action ? (
              <button
                className="settings-link"
                style={{ marginTop: 6 }}
                onClick={() => {
                  toast.action?.run()
                  dismiss(toast.id)
                }}
              >
                {toast.action.label}
              </button>
            ) : null}
          </div>
          <button className="toast-close" onClick={() => dismiss(toast.id)} aria-label="Dismiss">
            <Icon name="codicon-close" size={13} />
          </button>
        </div>
      ))}
    </div>
  )
}
