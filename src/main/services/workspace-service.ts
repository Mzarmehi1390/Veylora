import { BrowserWindow, dialog } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { RecentFolder, WorkspaceInfo } from '../../shared/types'
import { readJsonFile, userDataFile, writeJsonFile } from './json-store'

interface WorkspaceState {
  recentFolders: RecentFolder[]
  lastFolder: string | null
}

const STATE_FILE = () => userDataFile('workspace-state.json')
const MAX_RECENT = 12

export class WorkspaceService {
  private root: string | null = null
  private state: WorkspaceState = { recentFolders: [], lastFolder: null }

  async init(): Promise<void> {
    this.state = await readJsonFile<WorkspaceState>(STATE_FILE(), {
      recentFolders: [],
      lastFolder: null,
    })
    if (!Array.isArray(this.state.recentFolders)) this.state.recentFolders = []
  }

  getRoot(): string | null {
    return this.root
  }

  getRecent(): RecentFolder[] {
    return this.state.recentFolders
  }

  getLastFolder(): string | null {
    return this.state.lastFolder
  }

  async open(folderPath?: string): Promise<WorkspaceInfo | null> {
    let target = folderPath
    if (!target) {
      const result = await dialog.showOpenDialog({
        title: 'Open Folder',
        properties: ['openDirectory', 'createDirectory'],
        buttonLabel: 'Open',
      })
      if (result.canceled || result.filePaths.length === 0) return null
      target = result.filePaths[0]
    }

    const stat = await fs.stat(target).catch(() => null)
    if (!stat || !stat.isDirectory()) {
      throw new Error(`Folder does not exist: ${target}`)
    }

    this.root = path.resolve(target)
    this.state.lastFolder = this.root
    const entry: RecentFolder = {
      path: this.root,
      name: path.basename(this.root) || this.root,
      lastOpened: Date.now(),
    }
    this.state.recentFolders = [entry, ...this.state.recentFolders.filter((r) => r.path !== entry.path)].slice(
      0,
      MAX_RECENT,
    )
    await this.persist()
    this.broadcast()
    return { root: this.root, name: entry.name }
  }

  async close(): Promise<void> {
    this.root = null
    this.broadcast()
  }

  async removeRecent(folderPath: string): Promise<void> {
    this.state.recentFolders = this.state.recentFolders.filter((r) => r.path !== folderPath)
    if (this.state.lastFolder === folderPath) this.state.lastFolder = null
    await this.persist()
  }

  private async persist(): Promise<void> {
    await writeJsonFile(STATE_FILE(), this.state)
  }

  private broadcast(): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('workspace:changed', this.root)
    }
  }
}
