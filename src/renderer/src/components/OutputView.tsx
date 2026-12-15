import { useEffect, useRef } from 'react'
import { useOutputStore } from '../stores/output'
import { Icon } from './Icon'

export function OutputView() {
  const lines = useOutputStore((state) => state.lines)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = ref.current
    if (!element) return
    element.scrollTop = element.scrollHeight
  }, [lines.length])

  if (lines.length === 0) {
    return (
      <div className="panel-empty">
        <Icon name="codicon-output" size={26} />
        <div>No output yet. Run a file or a script to see activity here.</div>
      </div>
    )
  }

  return (
    <div className="output-view" ref={ref}>
      {lines.map((line) => (
        <div key={line.id} className={`output-line ${line.kind === 'error' ? 'error' : ''}`}>
          {line.kind === 'command' ? '$ ' : ''}
          {line.text}
        </div>
      ))}
    </div>
  )
}
