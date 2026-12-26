import type { WorkspaceRoot } from '@shared/types'

export function normalizePathForMatch(value: string): string {
  const normalized = value.replace(/\\/g, '/')
  if (normalized === '/') return '/'
  return normalized.replace(/\/+$/, '')
}

export function sameWorkspacePath(a: string, b: string): boolean {
  return normalizePathForMatch(a).toLowerCase() === normalizePathForMatch(b).toLowerCase()
}

export function isPathInRoot(root: string, path: string): boolean {
  const base = normalizePathForMatch(root)
  const target = normalizePathForMatch(path)
  if (base === '/') return target.startsWith('/')
  const lowerBase = base.toLowerCase()
  const lowerTarget = target.toLowerCase()
  return lowerTarget === lowerBase || lowerTarget.startsWith(`${lowerBase}/`)
}

export function findRootForPath(
  roots: WorkspaceRoot[],
  path: string | null | undefined,
): WorkspaceRoot | null {
  if (!path) return null
  const matches = roots.filter((root) => isPathInRoot(root.path, path))
  if (matches.length === 0) return null
  return matches.sort(
    (left, right) =>
      normalizePathForMatch(right.path).length - normalizePathForMatch(left.path).length,
  )[0]
}

export function workspaceRelativePath(roots: WorkspaceRoot[], path: string): string {
  const root = findRootForPath(roots, path)
  if (!root) return path
  const base = normalizePathForMatch(root.path)
  const target = normalizePathForMatch(path)
  if (base === '/') return target.replace(/^\/+/, '')
  return target.slice(base.length).replace(/^\/+/, '')
}

export function workspaceDisplayPath(roots: WorkspaceRoot[], path: string): string {
  const root = findRootForPath(roots, path)
  if (!root) return path
  const relative = workspaceRelativePath(roots, path)
  return relative ? `${root.name}/${relative}` : root.name
}
