import type { CSSProperties } from 'react'

interface IconProps {
  name: string
  size?: number
  className?: string
  style?: CSSProperties
  title?: string
}

export function Icon({ name, size, className = '', style, title }: IconProps) {
  return (
    <span
      className={`codicon ${name} ${className}`}
      style={{ ...(size ? { fontSize: size } : {}), ...style }}
      title={title}
    />
  )
}
