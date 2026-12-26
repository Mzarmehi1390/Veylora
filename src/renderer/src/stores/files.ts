import { create } from 'zustand'
import { languageForPath } from '@shared/language'
import type { GitDiff } from '@shared/types'
import {
  disposeAll,
  disposeModel,
  getEntry,
  getModel,
  isUntitled,
  markSaved as markModelSaved,
  openModel,
  rekeyModel,
} from '../monaco/model-registry'
import { loadMonaco } from '../monaco/runtime'
import { recordPerformanceMetrics } from '../lib/performance'
import { useWorkspaceStore } from './workspace'
import { notify } from './notifications'
import { useWebviewsStore } from './webviews'

export type FileKind = 'text' | 'image' | 'binary' | 'webview'

export interface FileTab {
  path: string
  name: string
  language: string
  dirty: boolean
  preview: boolean
  eol: 'LF' | 'CRLF'
  bom: boolean
  kind: FileKind
  mtime: number
  size: number
  imageDataUrl?: string
}

export interface RevealTarget {
  path: string
  line: number
  column: number
  nonce: number
}

interface DiffState extends GitDiff {
  staged: boolean
  label?: string
}

interface FilesState {
  tabs: FileTab[]
  /** Path of the focused editor. With a split this is either `mainPath` or `splitPath`. */
  active: string | null
  /** Path rendered in the primary editor group. */
  mainPath: string | null
  /** Path rendered in the secondary editor group, or null when the editor is not split. */
  splitPath: string | null
  focusedPane: 'main' | 'side'
  /** Most-recently closed editor paths, newest last (used by Reopen Closed Editor). */
  closedPaths: string[]
  diff: DiffState | null
  reveal: RevealTarget | null
  opening: boolean
  open(path: string, options?: { preview?: boolean; line?: number; column?: number }): Promise<void>
  newUntitled(): Promise<void>
  openWebviewTab(id: string, title: string): void
  close(path: string): void
  closeOthers(path: string): void
  closeAll(): void
  setActive(path: string | null): void
  setFocusedPane(pane: 'main' | 'side'): void
  setSplit(path: string | null): void
  openToSide(path?: string | null): Promise<void>
  reopenClosed(): Promise<boolean>
  pin(path: string): void
  markDirty(path: string, dirty: boolean): void
  markSaved(path: string, meta: { eol: 'LF' | 'CRLF'; bom: boolean; mtime: number; size: number }): void
  replacePath(oldPath: string, newPath: string, meta: { eol: 'LF' | 'CRLF'; bom: boolean; mtime: number; size: number }): void
  movePathPrefix(oldPrefix: string, newPrefix: string): void
  setLanguage(path: string, language: string): void
  setEol(path: string, eol: 'LF' | 'CRLF'): void
  setReveal(target: RevealTarget | null): void
  openDiff(path: string, staged?: boolean): Promise<void>
  openCommitDiff(hash: string, path: string, label?: string): Promise<void>
  openTextDiff(path: string, original: string, label?: string): Promise<void>
  closeDiff(): void
  restoreSession(root: string | null): Promise<void>
  persistSession(): void
  reset(): void
}

let untitledCounter = 0

const IMAGE_RE = /\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i

export const useFilesStore = create<FilesState>((set, get) => ({
  tabs: [],
  active: null,
  mainPath: null,
  splitPath: null,
  focusedPane: 'main',
  closedPaths: [],
  diff: null,
  reveal: null,
  opening: false,

  async open(path, options = {}) {
    const existing = get().tabs.find((tab) => tab.path === path)
    if (existing) {
      focusPath(set, get, path)
      if (!options.preview) get().pin(path)
      if (options.line) {
        set({ reveal: { path, line: options.line, column: options.column ?? 1, nonce: Date.now() } })
      }
      get().persistSession()
      return
    }

    if (get().tabs.some((tab) => tab.path === path)) return
    set({ opening: true })
    try {
      const name = path.split(/[\\/]/).pop() ?? path
      const language = languageForPath(path)
      const preview = options.preview ?? false

      if (IMAGE_RE.test(path)) {
        const image = await window.veylora.fs.readBinary(path)
        addTab(set, get, {
          path,
          name,
          language,
          dirty: false,
          preview,
          eol: 'LF',
          bom: false,
          kind: 'image',
          mtime: Date.now(),
          size: image.size,
          imageDataUrl: image.dataUrl,
        })
        return
      }

      const model = getEntry(path)?.model
      let meta: { eol: 'LF' | 'CRLF'; bom: boolean; mtime: number; size: number } = {
        eol: 'LF',
        bom: false,
        mtime: Date.now(),
        size: 0,
      }
      let kind: FileKind = 'text'

      if (!model) {
        const openStartedAt = performance.now()
        const file = await window.veylora.fs.readFile(path)
        if (file.tooLarge) {
          notify.error(`${name} is too large to open (${(file.size / 1024 / 1024).toFixed(1)} MB).`)
          return
        }
        if (file.binary) {
          kind = 'binary'
        } else {
          await loadMonaco()
          openModel(path, file.content, language)
          if (file.size >= 1024 * 1024) {
            recordPerformanceMetrics({
              largeFileOpenMs: Math.round((performance.now() - openStartedAt) * 10) / 10,
              largeFileSizeMb: Math.round((file.size / (1024 * 1024)) * 100) / 100,
              largeFilePath: path,
            })
          }
        }
        meta = { eol: file.eol, bom: file.bom, mtime: file.mtime, size: file.size }
      }

      addTab(set, get, {
        path,
        name,
        language,
        dirty: false,
        preview,
        eol: meta.eol,
        bom: meta.bom,
        kind,
        mtime: meta.mtime,
        size: meta.size,
      })

      if (options.line) {
        set({ reveal: { path, line: options.line, column: options.column ?? 1, nonce: Date.now() } })
      }
    } catch (error) {
      notify.error(`Unable to open ${path}: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      set({ opening: false })
    }
  },

  async newUntitled() {
    await loadMonaco()
    untitledCounter += 1
    const path = `untitled:Untitled-${untitledCounter}`
    openModel(path, '', 'plaintext')
    addTab(set, get, {
      path,
      name: `Untitled-${untitledCounter}`,
      language: 'plaintext',
      dirty: true,
      preview: false,
      eol: 'LF',
      bom: false,
      kind: 'text',
      mtime: Date.now(),
      size: 0,
    })
  },

  openWebviewTab(id, title) {
    const path = `webview:${id}`
    const existing = get().tabs.find((tab) => tab.path === path)
    if (existing) {
      set({ active: path, diff: null })
      return
    }
    addTab(set, get, {
      path,
      name: title || 'Webview',
      language: 'webview',
      dirty: false,
      preview: false,
      eol: 'LF',
      bom: false,
      kind: 'webview',
      mtime: Date.now(),
      size: 0,
    })
  },

  close(path) {
    const state = get()
    const tabs = state.tabs
    const index = tabs.findIndex((tab) => tab.path === path)
    if (index === -1) return
    if (path.startsWith('webview:')) {
      const id = path.slice('webview:'.length)
      window.veylora.extensions.webviewDisposed(id)
      useWebviewsStore.getState().removePanel(id)
    } else {
      window.veylora.extensions.notify({ type: 'close', path })
    }
    disposeModel(path)
    const next = tabs.filter((tab) => tab.path !== path)
    const reusable = !path.startsWith('untitled:') && !path.startsWith('webview:')
    const closedPaths = reusable
      ? [...state.closedPaths.filter((item) => item !== path), path].slice(-30)
      : state.closedPaths

    let mainPath = state.mainPath
    let splitPath = state.splitPath
    let focusedPane = state.focusedPane
    if (splitPath === path) {
      splitPath = null
      focusedPane = 'main'
    }
    if (mainPath === path) mainPath = null
    if (!mainPath) {
      mainPath = next.find((tab) => tab.path !== splitPath)?.path ?? next[0]?.path ?? null
    }
    if (splitPath && mainPath === splitPath) splitPath = null
    if (!splitPath) focusedPane = 'main'
    const active = focusedPane === 'side' && splitPath ? splitPath : mainPath

    set({
      tabs: next,
      active,
      mainPath,
      splitPath,
      focusedPane,
      closedPaths,
      diff: state.diff?.path === path ? null : state.diff,
    })
    get().persistSession()
  },

  closeOthers(path) {
    for (const tab of get().tabs) {
      if (tab.path !== path) disposeModel(tab.path)
    }
    set({
      tabs: get().tabs.filter((tab) => tab.path === path),
      active: path,
      mainPath: path,
      splitPath: null,
      focusedPane: 'main',
      diff: null,
    })
    get().persistSession()
  },

  closeAll() {
    for (const tab of get().tabs) disposeModel(tab.path)
    set({ tabs: [], active: null, mainPath: null, splitPath: null, focusedPane: 'main', diff: null, reveal: null })
    get().persistSession()
  },

  setActive(path) {
    focusPath(set, get, path)
    if (path) get().persistSession()
  },

  setFocusedPane(pane) {
    const state = get()
    if (pane === 'side') {
      if (!state.splitPath) return
      set({ focusedPane: 'side', active: state.splitPath, diff: null })
    } else if (state.mainPath) {
      set({ focusedPane: 'main', active: state.mainPath, diff: null })
    }
  },

  setSplit(path) {
    const state = get()
    if (!path) {
      const mainPath =
        state.mainPath && state.tabs.some((tab) => tab.path === state.mainPath)
          ? state.mainPath
          : state.active ?? state.tabs[0]?.path ?? null
      set({ splitPath: null, focusedPane: 'main', mainPath, active: mainPath })
      get().persistSession()
      return
    }
    const target = state.tabs.find((tab) => tab.path === path)
    if (!target || target.kind !== 'text') return
    const mainPath =
      state.splitPath && state.mainPath && state.tabs.some((tab) => tab.path === state.mainPath)
        ? state.mainPath
        : state.active ?? state.mainPath ?? path
    set({ splitPath: path, mainPath, focusedPane: 'side', active: path })
    get().persistSession()
  },

  async openToSide(path) {
    const target = path ?? get().active
    if (!target) return
    const previousMain = get().mainPath ?? get().active ?? target
    const exists = get().tabs.some((tab) => tab.path === target)
    if (!exists) await get().open(target)
    const tab = get().tabs.find((item) => item.path === target)
    if (!tab) return
    if (tab.kind !== 'text') {
      // Images, binary previews and webviews cannot be rendered by a second Monaco instance.
      focusPath(set, get, target)
      return
    }
    const mainPath = get().tabs.some((item) => item.path === previousMain)
      ? previousMain
      : get().tabs.find((item) => item.path !== target)?.path ?? target
    set({ splitPath: target, mainPath, focusedPane: 'side', active: target, diff: null })
    get().persistSession()
  },

  async reopenClosed() {
    let target: string | null = null
    while (get().closedPaths.length > 0) {
      const candidate = get().closedPaths[get().closedPaths.length - 1]
      set({ closedPaths: get().closedPaths.slice(0, -1) })
      if (await window.veylora.fs.exists(candidate).catch(() => false)) {
        target = candidate
        break
      }
    }
    if (!target) return false
    await get().open(target)
    return true
  },

  pin(path) {
    set({ tabs: get().tabs.map((tab) => (tab.path === path ? { ...tab, preview: false } : tab)) })
  },

  markDirty(path, dirty) {
    set({ tabs: get().tabs.map((tab) => (tab.path === path && tab.dirty !== dirty ? { ...tab, dirty } : tab)) })
  },

  markSaved(path, meta) {
    markModelSaved(path)
    set({
      tabs: get().tabs.map((tab) =>
        tab.path === path ? { ...tab, dirty: false, ...meta } : tab,
      ),
    })
  },

  replacePath(oldPath, newPath, meta) {
    const tab = get().tabs.find((item) => item.path === oldPath)
    if (!tab) return
    const language = languageForPath(newPath)
    rekeyModel(oldPath, newPath, language)
    markModelSaved(newPath)
    const name = newPath.split(/[\\/]/).pop() ?? newPath
    set({
      tabs: get().tabs.map((item) =>
        item.path === oldPath
          ? { ...item, path: newPath, name, language, preview: false, dirty: false, kind: 'text', ...meta }
          : item,
      ),
      active: get().active === oldPath ? newPath : get().active,
      mainPath: get().mainPath === oldPath ? newPath : get().mainPath,
      splitPath: get().splitPath === oldPath ? newPath : get().splitPath,
      reveal: get().reveal?.path === oldPath ? { ...get().reveal!, path: newPath } : get().reveal,
    })
    get().persistSession()
  },

  movePathPrefix(oldPrefix, newPrefix) {
    const affected = (path: string): boolean =>
      path === oldPrefix || path.startsWith(`${oldPrefix}\\`) || path.startsWith(`${oldPrefix}/`)
    const remap = (path: string): string => newPrefix + path.slice(oldPrefix.length)
    const tabs = get().tabs.map((tab) => {
      if (!affected(tab.path)) return tab
      const nextPath = remap(tab.path)
      const language = languageForPath(nextPath)
      if (tab.kind === 'text') rekeyModel(tab.path, nextPath, language)
      return {
        ...tab,
        path: nextPath,
        name: nextPath.split(/[\\/]/).pop() ?? nextPath,
        language,
      }
    })
    const active = get().active && affected(get().active!) ? remap(get().active!) : get().active
    const mainPath = get().mainPath && affected(get().mainPath!) ? remap(get().mainPath!) : get().mainPath
    const splitPath = get().splitPath && affected(get().splitPath!) ? remap(get().splitPath!) : get().splitPath
    const reveal =
      get().reveal && affected(get().reveal!.path)
        ? { ...get().reveal!, path: remap(get().reveal!.path) }
        : get().reveal
    const diff = get().diff && affected(get().diff!.path) ? { ...get().diff!, path: remap(get().diff!.path) } : get().diff
    set({ tabs, active, mainPath, splitPath, reveal, diff })
    get().persistSession()
  },

  setReveal(target) {
    set({ reveal: target })
  },

  setLanguage(path, language) {
    set({
      tabs: get().tabs.map((tab) => (tab.path === path ? { ...tab, language } : tab)),
    })
  },

  setEol(path, eol) {
    set({
      tabs: get().tabs.map((tab) => (tab.path === path ? { ...tab, eol, dirty: true } : tab)),
    })
  },

  async openDiff(path, staged = false) {
    await loadMonaco()
    try {
      const diff = await window.veylora.git.diff(path, staged)
      set({ diff: { ...diff, staged } })
    } catch (error) {
      notify.error(`Unable to load diff: ${error instanceof Error ? error.message : String(error)}`)
    }
  },

  async openCommitDiff(hash, path, label) {
    await loadMonaco()
    try {
      const diff = await window.veylora.git.commitFileDiff(hash, path)
      set({ diff: { ...diff, staged: false, label: label ?? `Commit ${hash.slice(0, 7)}` } })
    } catch (error) {
      notify.error(`Unable to load commit diff: ${error instanceof Error ? error.message : String(error)}`)
    }
  },

  async openTextDiff(path, original, label) {
    await loadMonaco()
    let modified = getModel(path)?.getValue()
    if (modified === undefined) {
      const file = await window.veylora.fs.readFile(path).catch(() => null)
      modified = file && !file.binary && !file.tooLarge ? file.content : ''
    }
    set({
      diff: {
        path,
        original,
        modified,
        language: languageForPath(path),
        staged: false,
        label,
      },
    })
  },

  closeDiff() {
    set({ diff: null })
  },
  async restoreSession(root) {
    const key = `veylora.session:${root ?? 'none'}`
    try {
      const raw = localStorage.getItem(key)
      if (!raw) return
      const session = JSON.parse(raw) as {
        tabs?: string[]
        active?: string | null
        mainPath?: string | null
        splitPath?: string | null
        focusedPane?: 'main' | 'side'
      }
      const paths = (session.tabs ?? []).filter((path) => !isUntitled(path))
      for (const path of paths.slice(0, 24)) {
        const exists = await window.veylora.fs.exists(path).catch(() => false)
        if (exists) await get().open(path)
      }
      const state = get()
      const first = state.tabs[0]?.path ?? null
      const mainPath =
        session.mainPath && existsInTabs(state.tabs, session.mainPath) ? session.mainPath : first
      const splitPath =
        session.splitPath && existsInTabs(state.tabs, session.splitPath) ? session.splitPath : null
      const wanted =
        session.active && existsInTabs(state.tabs, session.active)
          ? session.active
          : splitPath && session.focusedPane === 'side'
            ? splitPath
            : mainPath
      set({
        mainPath,
        splitPath,
        focusedPane: splitPath && wanted === splitPath ? 'side' : 'main',
        active: wanted,
        diff: null,
      })
    } catch {
      /* Ignore malformed sessions. */
    }
  },

  persistSession() {
    const workspace = useWorkspaceStore.getState()
    const root = workspace.workspaceFile ?? workspace.root
    const key = `veylora.session:${root ?? 'none'}`
    const tabs = get()
      .tabs.filter((tab) => !isUntitled(tab.path) && !tab.path.startsWith('webview:'))
      .map((tab) => tab.path)
    const clean = (value: string | null): string | null =>
      value && !isUntitled(value) && !value.startsWith('webview:') ? value : null
    const active = clean(get().active)
    const mainPath = clean(get().mainPath)
    const splitPath = clean(get().splitPath)
    try {
      localStorage.setItem(
        key,
        JSON.stringify({ tabs, active, mainPath, splitPath, focusedPane: get().focusedPane }),
      )
    } catch {
      /* Storage can be unavailable in restricted environments. */
    }
  },

  reset() {
    disposeAll()
    set({
      tabs: [],
      active: null,
      mainPath: null,
      splitPath: null,
      focusedPane: 'main',
      closedPaths: [],
      diff: null,
      reveal: null,
    })
  },
}))

function addTab(
  set: (partial: Partial<FilesState>) => void,
  get: () => FilesState,
  tab: FileTab,
): void {
  const state = get()
  const tabs = previewReplace(state.tabs, tab)
  let { mainPath, splitPath, focusedPane } = state

  if (!splitPath) {
    mainPath = tab.path
    focusedPane = 'main'
  } else if (focusedPane === 'side') {
    splitPath = tab.path
  } else {
    mainPath = tab.path
  }

  if (!mainPath || !tabs.some((item) => item.path === mainPath)) {
    mainPath = tabs.find((item) => item.path !== splitPath)?.path ?? tab.path
  }
  if (splitPath && !tabs.some((item) => item.path === splitPath)) {
    splitPath = null
    focusedPane = 'main'
  }
  if (!splitPath) focusedPane = 'main'

  set({ tabs, active: tab.path, mainPath, splitPath, focusedPane, diff: null })
  get().persistSession()
}

/** Route focus to whichever editor group currently contains `path`. */
function focusPath(
  set: (partial: Partial<FilesState>) => void,
  get: () => FilesState,
  path: string | null,
): void {
  if (!path) {
    set({ active: null, diff: null })
    return
  }
  const state = get()
  if (state.splitPath === path) {
    set({ active: path, focusedPane: 'side', diff: null })
  } else {
    set({ active: path, mainPath: path, focusedPane: 'main', diff: null })
  }
}

function previewReplace(tabs: FileTab[], incoming: FileTab): FileTab[] {
  if (!incoming.preview) {
    return [...tabs.filter((tab) => tab.path !== incoming.path), incoming]
  }
  const previewIndex = tabs.findIndex((tab) => tab.preview)
  if (previewIndex >= 0) {
    const next = [...tabs]
    next[previewIndex] = incoming
    return next
  }
  return [...tabs, incoming]
}

function existsInTabs(tabs: FileTab[], path: string): boolean {
  return tabs.some((tab) => tab.path === path)
}

export { isUntitled }
