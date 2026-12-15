import { app } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { LocalHistoryEntry } from '../../shared/types'

const MAX_BYTES = 2 * 1024 * 1024
const MAX_ENTRIES = 60
const MAX_AGE = 60 * 24 * 60 * 60 * 1000
const EXCLUDED_SEGMENTS = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'dist',
  'out',
  'build',
  '.next',
  '.nuxt',
  '.cache',
  '.turbo',
  'coverage',
  '.venv',
  'venv',
  '__pycache__',
])

export interface LocalHistoryServiceOptions {
  getWorkspaceRoot(): string | null
  onLog?(message: string, level?: 'info' | 'error'): void
}

interface StoredEntry {
  id: string
  timestamp: number
  size: number
  hash: string
}

/**
 * Local history keeps lightweight snapshots of files whenever they are saved.
 * It is independent of Git and lets users compare or restore earlier versions
 * of any file inside the workspace.
 */
export class LocalHistoryService {
  constructor(private readonly options: LocalHistoryServiceOptions) {}

  private get rootDir(): string {
    return path.join(app.getPath('userData'), 'local-history')
  }

  private dirFor(filePath: string): string {
    const normalized = path.resolve(filePath).toLowerCase()
    const hash = crypto.createHash('sha1').update(normalized).digest('hex')
    return path.join(this.rootDir, hash.slice(0, 32))
  }

  private eligible(filePath: string): boolean {
    const root = this.options.getWorkspaceRoot()
    if (!root) return false
    const resolved = path.resolve(filePath)
    if (!isInside(root, resolved)) return false
    const segments = resolved.slice(path.resolve(root).length).split(/[\\/]/)
    return !segments.some((segment) => EXCLUDED_SEGMENTS.has(segment))
  }

  /** Captures the current contents of a file before it is overwritten. */
  async captureBeforeWrite(filePath: string): Promise<void> {
    try {
      if (!this.eligible(filePath)) return
      const stat = await fs.stat(filePath).catch(() => null)
      if (!stat || !stat.isFile() || stat.size === 0 || stat.size > MAX_BYTES) return
      const buffer = await fs.readFile(filePath)
      if (buffer.subarray(0, 8192).includes(0)) return
      await this.store(filePath, buffer)
    } catch (error) {
      this.options.onLog?.(
        `Unable to capture local history for ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
        'error',
      )
    }
  }

  private async store(filePath: string, buffer: Buffer): Promise<void> {
    const dir = this.dirFor(filePath)
    await fs.mkdir(dir, { recursive: true })
    const hash = crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 12)
    const existing = await this.storedEntries(dir)
    if (existing[0]?.hash === hash) return
    let stamp = Date.now()
    let id = `${stamp}-${hash}.hist`
    while (existsSync(path.join(dir, id))) {
      stamp += 1
      id = `${stamp}-${hash}.hist`
    }
    await fs.writeFile(path.join(dir, id), buffer)
    await this.writeMeta(dir, filePath)
    await this.prune(dir)
  }

  async list(filePath: string): Promise<LocalHistoryEntry[]> {
    const dir = this.dirFor(filePath)
    const entries = await this.storedEntries(dir)
    return entries.map((entry) => ({
      id: entry.id,
      path: filePath,
      timestamp: entry.timestamp,
      size: entry.size,
    }))
  }

  async read(filePath: string, id: string): Promise<string> {
    const file = this.entryPath(filePath, id)
    if (!file) throw new Error('Invalid local history entry.')
    return fs.readFile(file, 'utf8')
  }

  async restore(filePath: string, id: string): Promise<string> {
    const content = await this.read(filePath, id)
    await this.captureBeforeWrite(filePath)
    await fs.writeFile(filePath, content, 'utf8')
    await this.captureBeforeWrite(filePath)
    return content
  }

  async delete(filePath: string, id: string): Promise<void> {
    const file = this.entryPath(filePath, id)
    if (!file) return
    await fs.rm(file, { force: true })
  }

  async clear(filePath: string): Promise<void> {
    await fs.rm(this.dirFor(filePath), { recursive: true, force: true })
  }

  private entryPath(filePath: string, id: string): string | null {
    if (!/^\d+-[a-f0-9]+\.hist$/.test(id)) return null
    return path.join(this.dirFor(filePath), id)
  }

  private async storedEntries(dir: string): Promise<StoredEntry[]> {
    const names = await fs.readdir(dir).catch(() => [] as string[])
    const entries: StoredEntry[] = []
    for (const name of names) {
      const match = /^(\d+)-([a-f0-9]+)\.hist$/.exec(name)
      if (!match) continue
      const stat = await fs.stat(path.join(dir, name)).catch(() => null)
      if (!stat || !stat.isFile()) continue
      entries.push({
        id: name,
        timestamp: Number(match[1]),
        hash: match[2],
        size: stat.size,
      })
    }
    entries.sort((a, b) => b.timestamp - a.timestamp)
    return entries
  }

  private async writeMeta(dir: string, filePath: string): Promise<void> {
    await fs
      .writeFile(path.join(dir, 'meta.json'), JSON.stringify({ path: filePath, updatedAt: Date.now() }, null, 2))
      .catch(() => undefined)
  }

  private async prune(dir: string): Promise<void> {
    const entries = await this.storedEntries(dir)
    const cutoff = Date.now() - MAX_AGE
    const stale = entries
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry, index }) => index >= MAX_ENTRIES || entry.timestamp < cutoff)
    for (const { entry } of stale) {
      await fs.rm(path.join(dir, entry.id), { force: true }).catch(() => undefined)
    }
  }
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}
