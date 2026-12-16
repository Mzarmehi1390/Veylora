export interface LspSerializedRange {
  startLine: number
  startColumn: number
  endLine: number
  endColumn: number
}

export interface LspTextEdit {
  range: LspSerializedRange
  newText: string
}

export interface LspWorkspaceEntry {
  path: string
  edits: LspTextEdit[]
}

interface RawRange {
  start: { line: number; character: number }
  end: { line: number; character: number }
}

export function lspRangeToSerialized(range: RawRange | undefined): LspSerializedRange {
  return {
    startLine: range?.start.line ?? 0,
    startColumn: range?.start.character ?? 0,
    endLine: range?.end.line ?? range?.start.line ?? 0,
    endColumn: range?.end.character ?? range?.start.character ?? 0,
  }
}

export function uriToPath(uri: string | undefined): string | null {
  if (!uri) return null
  if (!uri.startsWith('file://')) return null
  try {
    const url = new URL(uri)
    let pathname = decodeURIComponent(url.pathname)
    if (/^\/[a-zA-Z]:/.test(pathname)) pathname = pathname.slice(1)
    return window.veylora.platform === 'win32' ? pathname.replace(/\//g, '\\') : pathname
  } catch {
    return null
  }
}

export function entriesFromWorkspaceEdit(edit: unknown): LspWorkspaceEntry[] {
  const value = edit as
    | {
        changes?: Record<string, { range?: RawRange; newText?: string }[]>
        documentChanges?: {
          textDocument?: { uri?: string }
          edits?: { range?: RawRange; newText?: string }[]
        }[]
      }
    | null
  if (!value) return []
  const entries: LspWorkspaceEntry[] = []
  if (value.changes) {
    for (const [uri, edits] of Object.entries(value.changes)) {
      const target = uriToPath(uri)
      if (!target || !Array.isArray(edits)) continue
      entries.push({
        path: target,
        edits: edits.map((item) => ({ range: lspRangeToSerialized(item.range), newText: item.newText ?? '' })),
      })
    }
  }
  if (Array.isArray(value.documentChanges)) {
    for (const change of value.documentChanges) {
      const target = uriToPath(change.textDocument?.uri)
      if (!target || !Array.isArray(change.edits)) continue
      entries.push({
        path: target,
        edits: change.edits.map((item) => ({ range: lspRangeToSerialized(item.range), newText: item.newText ?? '' })),
      })
    }
  }
  return entries
}
