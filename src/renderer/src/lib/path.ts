export function joinPath(dir: string, name: string): string {
  const sep = dir.includes('\\') ? '\\' : '/'
  return `${dir.replace(/[\\/]+$/, '')}${sep}${name}`
}

export function basename(target: string): string {
  return target.split(/[\\/]/).filter(Boolean).pop() ?? target
}

export function dirname(target: string): string {
  const index = Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\'))
  return index <= 0 ? target : target.slice(0, index)
}

export function relativePath(root: string, target: string): string {
  const normalizedRoot = root.replace(/\\/g, '/').replace(/\/+$/, '')
  const normalizedTarget = target.replace(/\\/g, '/')
  if (normalizedTarget.toLowerCase().startsWith(`${normalizedRoot.toLowerCase()}/`)) {
    return normalizedTarget.slice(normalizedRoot.length + 1)
  }
  return normalizedTarget
}

export function samePath(a: string, b: string): boolean {
  return a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase()
}

export function isInside(parent: string, child: string): boolean {
  const normalizedParent = parent.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  const normalizedChild = child.replace(/\\/g, '/').toLowerCase()
  return normalizedChild === normalizedParent || normalizedChild.startsWith(`${normalizedParent}/`)
}
