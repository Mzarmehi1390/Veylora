import { create } from 'zustand'
import { getActiveEditor } from '../monaco/editor-ref'
import { getModel } from '../monaco/model-registry'
import { monaco } from '../monaco/runtime'
import type * as Monaco from 'monaco-editor'
import { useFilesStore } from './files'
import { notify } from './notifications'

export type HierarchyKind = 'call' | 'type'
export type HierarchyDirection = 'incoming' | 'outgoing' | 'supertypes' | 'subtypes'
export type HierarchyStatus = 'idle' | 'loading' | 'ready' | 'empty'

export interface HierarchyPosition {
  line: number
  character: number
}

export interface HierarchyRange {
  start: HierarchyPosition
  end: HierarchyPosition
}

/** Serialized LSP `CallHierarchyItem` / `TypeHierarchyItem`. */
export interface HierarchyItem {
  name: string
  kind?: number
  detail?: string
  uri: string
  range: HierarchyRange
  selectionRange?: HierarchyRange
  data?: unknown
}

export interface HierarchyNode {
  id: string
  name: string
  detail?: string
  kind?: number
  path: string | null
  /** 1-based line. */
  line: number
  /** 1-based column. */
  column: number
  item: HierarchyItem | null
  children: HierarchyNode[]
  expanded: boolean
  loading: boolean
  loaded: boolean
}

interface HierarchyState {
  kind: HierarchyKind | null
  direction: HierarchyDirection
  root: HierarchyNode | null
  status: HierarchyStatus
  message: string | null
  trigger: { path: string; line: number; column: number } | null

  open(kind: HierarchyKind): Promise<void>
  refresh(): Promise<void>
  close(): void
  setDirection(direction: HierarchyDirection): Promise<void>
  expand(id: string): Promise<void>
  jump(id: string): void
}

const LABELS: Record<HierarchyKind, string> = {
  call: 'Call Hierarchy',
  type: 'Type Hierarchy',
}

const EMPTY_MESSAGES: Record<HierarchyKind, string> = {
  call: 'No call hierarchy items found. Place the cursor on a function or method.',
  type: 'No type hierarchy items found. Place the cursor on a class, interface or type.',
}

let nodeSequence = 0

function toNode(item: HierarchyItem): HierarchyNode {
  const position = item.selectionRange?.start ?? item.range.start
  let path: string | null = null
  try {
    const uri = monaco.Uri.parse(item.uri)
    path = uri.scheme === 'file' ? uri.fsPath : item.uri
  } catch {
    path = null
  }
  return {
    id: `hierarchy:${++nodeSequence}`,
    name: item.name,
    detail: item.detail,
    kind: item.kind,
    path,
    line: position.line + 1,
    column: position.character + 1,
    item,
    children: [],
    expanded: false,
    loading: false,
    loaded: false,
  }
}

function isItem(value: unknown): value is HierarchyItem {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<HierarchyItem>
  return typeof item.name === 'string' && typeof item.uri === 'string' && Boolean(item.range?.start)
}

function mapNode(
  node: HierarchyNode,
  id: string,
  update: (node: HierarchyNode) => HierarchyNode,
): HierarchyNode {
  if (node.id === id) return update(node)
  if (node.children.length === 0) return node
  let changed = false
  const children = node.children.map((child) => {
    const next = mapNode(child, id, update)
    if (next !== child) changed = true
    return next
  })
  return changed ? { ...node, children } : node
}

function findNode(node: HierarchyNode | null, id: string): HierarchyNode | null {
  if (!node) return null
  if (node.id === id) return node
  for (const child of node.children) {
    const found = findNode(child, id)
    if (found) return found
  }
  return null
}

function languageFor(node: HierarchyNode, fallback: string): string {
  const model = node.path ? getModel(node.path) : undefined
  return model?.getLanguageId() ?? fallback
}

function activeLanguage(fallbackPath: string | null): string {
  const active = useFilesStore.getState().active
  const model = (active ? getModel(active) : undefined) ?? (fallbackPath ? getModel(fallbackPath) : undefined)
  return model?.getLanguageId() ?? 'plaintext'
}

function methodFor(kind: HierarchyKind, direction: HierarchyDirection): string {
  if (kind === 'call') {
    return direction === 'incoming' ? 'callHierarchy/incomingCalls' : 'callHierarchy/outgoingCalls'
  }
  return direction === 'supertypes' ? 'typeHierarchy/supertypes' : 'typeHierarchy/subtypes'
}

async function childrenFor(
  node: HierarchyNode,
  kind: HierarchyKind,
  direction: HierarchyDirection,
  fallbackLanguage: string,
): Promise<HierarchyNode[]> {
  if (!node.path || !node.item) return []
  const method = methodFor(kind, direction)
  const result = await window.veylora.lsp
    .request({
      language: languageFor(node, fallbackLanguage),
      method,
      path: node.path,
      params: { item: node.item },
    })
    .catch(() => null)
  if (!Array.isArray(result)) return []
  const items: HierarchyItem[] = []
  for (const entry of result) {
    if (!entry || typeof entry !== 'object') continue
    const raw = entry as Record<string, unknown>
    // Incoming calls carry `from`, outgoing calls carry `to`; type hierarchy
    // entries are plain items.
    const candidate = kind === 'call' ? raw[direction === 'incoming' ? 'from' : 'to'] : entry
    if (isItem(candidate)) items.push(candidate)
  }
  const seen = new Set<string>()
  const nodes: HierarchyNode[] = []
  for (const item of items) {
    const position = item.selectionRange?.start ?? item.range.start
    const key = `${item.uri}:${position.line}:${position.character}:${item.name}`
    if (seen.has(key)) continue
    seen.add(key)
    nodes.push(toNode(item))
  }
  return nodes
}

function rootNode(kind: HierarchyKind, path: string): HierarchyNode {
  return {
    id: 'hierarchy:root',
    name: LABELS[kind],
    path,
    line: 1,
    column: 1,
    item: null,
    children: [],
    expanded: true,
    loading: true,
    loaded: false,
  }
}

export const useHierarchyStore = create<HierarchyState>()((set, get) => {
  async function prepare(
    kind: HierarchyKind,
    model: Monaco.editor.ITextModel,
    line: number,
    column: number,
    path?: string,
  ): Promise<void> {
    const target = path ?? model.uri.fsPath
    const root = rootNode(kind, target)
    set({
      kind,
      direction: kind === 'call' ? 'incoming' : 'supertypes',
      root,
      status: 'loading',
      message: null,
      trigger: { path: target, line, column },
    })
    const method = kind === 'call' ? 'textDocument/prepareCallHierarchy' : 'textDocument/prepareTypeHierarchy'
    const result = await window.veylora.lsp
      .request({
        language: model.getLanguageId(),
        method,
        path: target,
        params: {
          textDocument: { uri: model.uri.toString() },
          position: { line: Math.max(0, line - 1), character: Math.max(0, column - 1) },
        },
      })
      .catch(() => null)
    const items = Array.isArray(result) ? result.filter(isItem) : []
    if (items.length === 0) {
      set({
        status: 'empty',
        message: EMPTY_MESSAGES[kind],
        root: { ...root, loading: false, loaded: true },
      })
      return
    }
    const children = items.map(toNode)
    set({
      status: 'ready',
      direction: kind === 'call' ? 'incoming' : 'supertypes',
      root: { ...root, children, loading: false, loaded: true },
    })
    const first = children[0]
    if (first) await get().expand(first.id)
  }

  return {
    kind: null,
    direction: 'incoming',
    root: null,
    status: 'idle',
    message: null,
    trigger: null,

    async open(kind) {
      const model = getActiveEditor()?.getModel() ?? undefined
      const position = getActiveEditor()?.getPosition()
      if (!model || !position) {
        notify.warning(
          kind === 'call'
            ? 'Open a file and place the cursor on a function to show its call hierarchy.'
            : 'Open a file and place the cursor on a type to show its hierarchy.',
          LABELS[kind],
        )
        return
      }
      await prepare(kind, model, position.lineNumber, position.column)
    },

    async refresh() {
      const { kind, trigger } = get()
      if (!kind || !trigger) return
      const model = getModel(trigger.path)
      if (!model) return
      await prepare(kind, model, trigger.line, trigger.column, trigger.path)
    },

    close() {
      set({ kind: null, root: null, status: 'idle', message: null, trigger: null })
    },

    async setDirection(direction) {
      const { kind, root } = get()
      if (!kind || !root) return
      const cleared: HierarchyNode = {
        ...root,
        children: root.children.map((child) => ({
          ...child,
          children: [],
          expanded: false,
          loading: false,
          loaded: false,
        })),
      }
      set({ direction, root: cleared })
      const first = cleared.children[0]
      if (first) await get().expand(first.id)
    },

    async expand(id) {
      const { kind, direction, root } = get()
      if (!kind || !root) return
      const node = findNode(root, id)
      if (!node || !node.item) return
      if (node.loading) return
      if (node.loaded) {
        set({
          root: mapNode(root, id, (current) => ({ ...current, expanded: !current.expanded })),
        })
        return
      }
      const language = activeLanguage(node.path)
      set({
        root: mapNode(root, id, (current) => ({ ...current, loading: true, expanded: true })),
      })
      const children = await childrenFor(node, kind, direction, language)
      set({
        root: mapNode(get().root ?? root, id, (current) => ({
          ...current,
          children,
          loaded: true,
          loading: false,
        })),
      })
    },

    jump(id) {
      const node = findNode(get().root, id)
      if (!node?.path) return
      void useFilesStore.getState().open(node.path, { line: node.line, column: node.column })
    },
  }
})
