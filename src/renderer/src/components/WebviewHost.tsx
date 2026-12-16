import { useEffect, useMemo, useRef } from 'react'
import { buildWebviewDocument } from '../lib/webview-html'
import { subscribeWebview } from '../lib/webview-bus'

interface WebviewHostProps {
  id: string
  html: string
  title?: string
  className?: string
}

/**
 * Hosts extension webview content inside a sandboxed iframe and relays
 * messages between the iframe and the extension host.
 */
export function WebviewHost({ id, html, title, className }: WebviewHostProps) {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const document_ = useMemo(() => buildWebviewDocument(html), [html])

  // Extension -> iframe
  useEffect(() => {
    return subscribeWebview(id, (message) => {
      frameRef.current?.contentWindow?.postMessage({ __veyloraWebviewHost: true, message }, '*')
    })
  }, [id])

  // iframe -> extension
  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      if (event.source !== frameRef.current?.contentWindow) return
      const data = event.data as { __veyloraWebview?: boolean; message?: unknown } | null
      if (!data || data.__veyloraWebview !== true) return
      window.veylora.extensions.webviewMessage(id, data.message)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [id])

  return (
    <iframe
      ref={frameRef}
      className={`webview-frame ${className ?? ''}`}
      title={title ?? 'Extension webview'}
      srcDoc={document_}
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads allow-clipboard-write"
    />
  )
}
