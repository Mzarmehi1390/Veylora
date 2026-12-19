import { useEffect, useState } from 'react'
import { useFilesStore } from '../stores/files'
import { getModel } from '../monaco/model-registry'
import { renderMarkdown } from '../lib/markdown'

export function MarkdownPreview() {
  const active = useFilesStore((state) => state.active)
  const [html, setHtml] = useState('')

  useEffect(() => {
    if (!active) {
      setHtml('')
      return
    }

    let cancelled = false
    const refresh = async (): Promise<void> => {
      const model = getModel(active)
      let content = model?.getValue() ?? ''
      if (!content) {
        const file = await window.veylora.fs.readFile(active).catch(() => null)
        if (file && !file.binary && !file.tooLarge) content = file.content
      }
      if (cancelled) return
      setHtml(renderMarkdown(content))
    }

    void refresh()
    const timer = window.setInterval(() => void refresh(), 1000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [active])

  return (
    <div
      className="markdown-preview"
      style={{ padding: '16px 24px', overflow: 'auto', height: '100%' }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}