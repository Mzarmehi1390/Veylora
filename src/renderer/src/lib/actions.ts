import { getActiveEditor } from '../monaco/editor-ref'
import { getModel, isUntitled as isUntitledPath } from '../monaco/model-registry'
import { notifyDocument } from './extension-notify'
import { notify } from '../stores/notifications'
import { logOutput } from '../stores/output'
import { useFilesStore } from '../stores/files'
import { useGitStore } from '../stores/git'
import { useLayoutStore } from '../stores/layout'
import { useSettingsStore } from '../stores/settings'
import { useTerminalStore } from '../stores/terminal'
import { useWorkspaceStore } from '../stores/workspace'
import { basename, dirname, isInside, joinPath } from './path'

export async function openFolderDialog(): Promise<boolean> {
  if (!(await confirmSaveAll())) return false
  return useWorkspaceStore.getState().open()
}

export async function openFolder(path: string): Promise<boolean> {
  if (!(await confirmSaveAll())) return false
  const opened = await useWorkspaceStore.getState().open(path)
  if (opened) useLayoutStore.getState().setSidebarView('explorer')
  return opened
}

export async function closeFolder(): Promise<void> {
  if (!(await confirmSaveAll())) return
  await useWorkspaceStore.getState().close()
}

export async function openFileDialog(): Promise<void> {
  const path = await window.veylora.dialog.openFile()
  if (path) {
    await useFilesStore.getState().open(path)
    useLayoutStore.getState().setSidebarView('explorer')
  }
}

export async function openPath(path: string, line?: number, column?: number, preview = false): Promise<void> {
  await useWorkspaceStore.getState().activateRootForPath(path)
  await useFilesStore.getState().open(path, { line, column, preview })
}

export async function createWorkspaceFile(): Promise<boolean> {
  const state = useWorkspaceStore.getState()
  if (state.roots.length === 0) {
    notify.info('Open a folder first to create a workspace file.', 'Workspace')
    return false
  }
  const safeName = (state.name || 'workspace').replace(/[\\/:*?"<>|]/g, '-')
  const defaultPath =
    state.root && !state.root.startsWith('ssh://')
      ? joinPath(state.root, `${safeName}.veylora-workspace`)
      : `${safeName}.veylora-workspace`
  const filePath = await window.veylora.dialog.saveFile({
    defaultPath,
    filters: [{ name: 'Veylora Workspace', extensions: ['veylora-workspace'] }],
  })
  if (!filePath) return false
  return state.createWorkspaceFile(filePath)
}

export async function openWorkspaceFile(): Promise<boolean> {
  if (!(await confirmSaveAll())) return false
  const filePath = await window.veylora.dialog.openFile()
  if (!filePath) return false
  const opened = await useWorkspaceStore.getState().open(filePath)
  if (opened) useLayoutStore.getState().setSidebarView('explorer')
  return opened
}

export async function addFolderToWorkspace(): Promise<boolean> {
  if (useWorkspaceStore.getState().roots.length === 0) return openFolderDialog()
  const folderPath = await window.veylora.dialog.openFolder()
  if (!folderPath) return false
  return useWorkspaceStore.getState().addRoot(folderPath)
}

export async function removeFolderFromWorkspace(folderPath: string): Promise<boolean> {
  return useWorkspaceStore.getState().removeRoot(folderPath)
}

export async function savePath(path: string): Promise<boolean> {
  const files = useFilesStore.getState()
  const tab = files.tabs.find((item) => item.path === path)
  if (!tab) return false
  const settings = useSettingsStore.getState().settings

  if (tab.kind !== 'text') return false

  if (getActiveEditor()?.getModel() === getModel(path) && settings.formatOnSave) {
    try {
      await getActiveEditor()?.getAction('editor.action.formatDocument')?.run()
    } catch {
      /* No formatter for this language. */
    }
  }

  const model = getModel(path)
  if (!model) return false

  let content = model.getValue()
  if (settings.trimTrailingWhitespace) {
    content = content
      .split('\n')
      .map((line) => line.replace(/[ \t]+$/, ''))
      .join('\n')
  }
  if (settings.insertFinalNewline && content.length > 0 && !content.endsWith('\n')) {
    content += '\n'
  }
  if (content !== model.getValue()) {
    const { setModelContent } = await import('../monaco/model-registry')
    setModelContent(path, content)
  }

  let targetPath = path
  if (isUntitledPath(path)) {
    const workspaceRoot = useWorkspaceStore.getState().root
    const extension = tab.language === 'plaintext' ? 'txt' : tab.language
    const savePath = await window.veylora.dialog.saveFile({
      defaultPath: workspaceRoot ? joinPath(workspaceRoot, tab.name) : tab.name,
      filters: [
        { name: 'All Files', extensions: ['*'] },
        { name: 'Text', extensions: [extension] },
      ],
    })
    if (!savePath) return false
    targetPath = savePath
  }

  try {
    const result = await window.veylora.fs.writeFile(targetPath, content, { eol: tab.eol, bom: tab.bom })
    if (targetPath !== path) {
      files.replacePath(path, targetPath, {
        eol: tab.eol,
        bom: tab.bom,
        mtime: result.mtime,
        size: result.size,
      })
      void useWorkspaceStore.getState().refreshIndex()
    } else {
      files.markSaved(path, { eol: tab.eol, bom: tab.bom, mtime: result.mtime, size: result.size })
    }
    notifyDocument('save', targetPath, tab.language, content)
    void import('./lsp-runtime')
      .then((module) => module.notifyLspSaved(targetPath, content))
      .catch(() => undefined)
    return true
  } catch (error) {
    notify.error(`Unable to save ${basename(targetPath)}: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

export async function saveActive(): Promise<boolean> {
  const active = useFilesStore.getState().active
  if (!active) return true
  return savePath(active)
}

export async function saveAs(): Promise<boolean> {
  const active = useFilesStore.getState().active
  if (!active) return true
  const tab = useFilesStore.getState().tabs.find((item) => item.path === active)
  if (!tab) return true
  if (isUntitledPath(active)) return savePath(active)
  const target = await window.veylora.dialog.saveFile({ defaultPath: active })
  if (!target) return false
  const model = getModel(active)
  if (!model) return false
  try {
    const result = await window.veylora.fs.writeFile(target, model.getValue(), { eol: tab.eol, bom: tab.bom })
    useFilesStore.getState().replacePath(active, target, {
      eol: tab.eol,
      bom: tab.bom,
      mtime: result.mtime,
      size: result.size,
    })
    void useWorkspaceStore.getState().refreshIndex()
    return true
  } catch (error) {
    notify.error(error instanceof Error ? error.message : String(error))
    return false
  }
}

export async function saveAll(): Promise<boolean> {
  for (const tab of useFilesStore.getState().tabs) {
    if (tab.dirty && tab.kind === 'text') {
      const saved = await savePath(tab.path)
      if (!saved) return false
    }
  }
  return true
}

export async function newUntitledFile(): Promise<void> {
  await useFilesStore.getState().newUntitled()
}

export async function closeTab(path: string): Promise<void> {
  const tab = useFilesStore.getState().tabs.find((item) => item.path === path)
  if (!tab) return
  if (tab.dirty) {
    const response = await window.veylora.dialog.message({
      type: 'warning',
      title: 'Unsaved Changes',
      message: `Do you want to save the changes you made to ${tab.name}?`,
      detail: "Your changes will be lost if you don't save them.",
      buttons: ['Save', "Don't Save", 'Cancel'],
      defaultId: 0,
      cancelId: 2,
    })
    if (response === 2) return
    if (response === 0) {
      const saved = await savePath(path)
      if (!saved) return
    }
  }
  useFilesStore.getState().close(path)
}

export async function closeAllTabs(): Promise<void> {
  const paths = useFilesStore.getState().tabs.map((tab) => tab.path)
  for (const path of paths) {
    const before = useFilesStore.getState().tabs.length
    await closeTab(path)
    const after = useFilesStore.getState().tabs.length
    if (after === before) return
  }
}

export async function createEntry(parentDir: string, name: string, isDirectory: boolean): Promise<boolean> {
  const target = joinPath(parentDir, name)
  try {
    if (isDirectory) {
      await window.veylora.fs.createDir(target)
    } else {
      await window.veylora.fs.createFile(target)
      await useFilesStore.getState().open(target)
    }
    void useWorkspaceStore.getState().refreshIndex()
    return true
  } catch (error) {
    notify.error(`Unable to create ${name}: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

export async function moveEntryToDir(source: string, targetDir: string): Promise<boolean> {
  const target = joinPath(targetDir, basename(source))
  if (source === target) return true
  try {
    await window.veylora.fs.rename(source, target)
    useFilesStore.getState().movePathPrefix(source, target)
    void useWorkspaceStore.getState().refreshIndex()
    return true
  } catch (error) {
    notify.error(`Unable to move: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

export async function renameEntry(path: string, newName: string): Promise<boolean> {
  const name = newName.trim()
  if (!name) return false
  const target = joinPath(dirname(path), name)
  if (target === path) return true
  try {
    await window.veylora.fs.rename(path, target)
    useFilesStore.getState().movePathPrefix(path, target)
    void useWorkspaceStore.getState().refreshIndex()
    return true
  } catch (error) {
    notify.error(`Unable to rename: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

export async function deleteEntry(path: string): Promise<boolean> {
  const files = useFilesStore.getState()
  const affected = files.tabs.filter((tab) => isInside(path, tab.path))
  for (const tab of affected) {
    if (!tab.dirty) continue
    const response = await window.veylora.dialog.message({
      type: 'warning',
      title: 'Unsaved Changes',
      message: `${tab.name} has unsaved changes.`,
      detail: 'Save before deleting?',
      buttons: ['Save', "Don't Save", 'Cancel'],
      defaultId: 0,
      cancelId: 2,
    })
    if (response === 2) return false
    if (response === 0 && !(await savePath(tab.path))) return false
  }

  const confirmed = await window.veylora.dialog.message({
    type: 'warning',
    title: 'Delete',
    message: `Are you sure you want to delete ${basename(path)}?`,
    detail: 'This action moves the item to the Recycle Bin.',
    buttons: ['Delete', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
  })
  if (confirmed !== 0) return false

  try {
    await window.veylora.fs.delete(path)
    for (const tab of affected) files.close(tab.path)
    void useWorkspaceStore.getState().refreshIndex()
    void useGitStore.getState().refresh()
    notify.success(`Deleted ${basename(path)}.`)
    return true
  } catch (error) {
    notify.error(`Unable to delete: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

export async function refreshAfterGitOperation(): Promise<void> {
  await useGitStore.getState().refresh()
  void useWorkspaceStore.getState().refreshIndex()
}

export function runInTerminal(cwd: string, command: string, title?: string): void {
  const layout = useLayoutStore.getState()
  layout.setPanelTab('terminal')
  const terminals = useTerminalStore.getState()
  void (async () => {
    const id = await terminals.create(cwd)
    if (!id) return
    logOutput(`${title ? `${title} · ` : ''}$ ${command}`, 'command')
    setTimeout(() => {
      window.veylora.terminal.write(id, `${command}\r`)
    }, 120)
  })()
}

export function runActiveFile(): void {
  const files = useFilesStore.getState()
  const active = files.active
  if (!active) {
    notify.info('Open a file to run first.')
    return
  }
  const tab = files.tabs.find((item) => item.path === active)
  if (!tab) return
  if (tab.path.startsWith('untitled:')) {
    notify.warning('Save the file before running it.')
    return
  }
  const cwd = dirname(tab.path)
  const quoted = `"${tab.path}"`
  const ext = tab.path.split('.').pop()?.toLowerCase() ?? ''
  let command: string | null = null
  switch (ext) {
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'ts':
    case 'mts':
    case 'cts':
      command = `node ${quoted}`
      break
    case 'tsx':
    case 'jsx':
      command = `npx tsx ${quoted}`
      break
    case 'py':
      command = `python ${quoted}`
      break
    case 'ps1':
      command = `powershell -NoProfile -ExecutionPolicy Bypass -File ${quoted}`
      break
    case 'bat':
    case 'cmd':
      command = `cmd /c ${quoted}`
      break
    case 'sh':
      command = `bash ${quoted}`
      break
    case 'html':
    case 'htm':
      command = `start "" ${quoted}`
      break
    case 'rb':
      command = `ruby ${quoted}`
      break
    case 'php':
      command = `php ${quoted}`
      break
    case 'go':
      command = `go run ${quoted}`
      break
    default:
      command = null
  }
  if (!command) {
    notify.info(`No runner is configured for .${ext} files.`, 'Run')
    return
  }
  runInTerminal(cwd, command, 'Run')
}

export function runNpmScript(script: string): void {
  const root = useWorkspaceStore.getState().activeRoot ?? useWorkspaceStore.getState().root
  if (!root) return
  runInTerminal(root, `npm run ${script}`, `npm run ${script}`)
}

export async function openSettingsJson(target: 'user' | 'workspace' = 'user'): Promise<void> {
  let file: string | null = null
  if (target === 'workspace') {
    const root = useWorkspaceStore.getState().root
    if (!root) {
      notify.info('Open a folder to edit workspace settings.', 'Settings')
      return
    }
    await window.veylora.fs.createDir(joinPath(root, '.vscode')).catch(() => undefined)
    file = joinPath(joinPath(root, '.vscode'), 'settings.json')
    if (!(await window.veylora.fs.exists(file).catch(() => false))) {
      await window.veylora.fs.createFile(file, '{}\n').catch(() => undefined)
    }
  } else {
    const userData = await window.veylora.app.getPath('userData')
    file = joinPath(userData, 'settings.json')
  }
  if (file) await useFilesStore.getState().open(file)
  useLayoutStore.getState().toggleSidebar('explorer')
}

export function closeFolderView(): void {
  void closeFolder()
}

async function confirmSaveAll(): Promise<boolean> {
  const dirty = useFilesStore.getState().tabs.filter((tab) => tab.dirty)
  if (dirty.length === 0) return true
  const response = await window.veylora.dialog.message({
    type: 'warning',
    title: 'Unsaved Changes',
    message: `${dirty.length} file${dirty.length === 1 ? ' has' : 's have'} unsaved changes.`,
    detail: 'Do you want to save them before continuing?',
    buttons: ['Save All', "Don't Save", 'Cancel'],
    defaultId: 0,
    cancelId: 2,
  })
  if (response === 2) return false
  if (response === 1) return true
  return saveAll()
}
