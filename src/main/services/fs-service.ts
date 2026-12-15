import { clipboard, shell } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { FileEntry, FileStat, ReadFileResult, WriteResult } from '../../shared/types'
import { decodeText, encodeText } from './text-file'

const MAX_TEXT_SIZE = 25 * 1024 * 1024

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  pdf: 'application/pdf',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
}

function mimeFor(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() ?? ''
  return MIME[ext] ?? 'application/octet-stream'
}

export class FsService {
  async readDir(dirPath: string): Promise<FileEntry[]> {
    const entries = await fs.readdir(dirPath, { withFileTypes: true })
    const result: FileEntry[] = []
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name)
      let size = 0
      let mtime = 0
      try {
        const stat = await fs.stat(full)
        size = stat.size
        mtime = stat.mtimeMs
      } catch {
        // Broken symlink or inaccessible entry: still show it.
      }
      result.push({
        name: entry.name,
        path: full,
        isDirectory: entry.isDirectory(),
        isSymbolicLink: entry.isSymbolicLink(),
        size,
        mtime,
      })
    }
    result.sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    })
    return result
  }

  async readFile(filePath: string): Promise<ReadFileResult> {
    const stat = await fs.stat(filePath)
    const base = {
      path: filePath,
      size: stat.size,
      mtime: stat.mtimeMs,
      encoding: 'utf8' as const,
    }
    if (stat.size > MAX_TEXT_SIZE) {
      return { ...base, content: '', eol: 'LF', bom: false, binary: false, tooLarge: true }
    }
    const buffer = await fs.readFile(filePath)
    const decoded = decodeText(buffer)
    return {
      ...base,
      content: decoded.content,
      eol: decoded.eol,
      bom: decoded.bom,
      binary: decoded.binary,
      tooLarge: false,
    }
  }

  async writeFile(
    filePath: string,
    content: string,
    options: { eol?: 'LF' | 'CRLF'; bom?: boolean } = {},
  ): Promise<WriteResult> {
    const stat = await fs.stat(filePath).catch(() => null)
    let eol = options.eol
    let bom = options.bom
    if (eol === undefined || bom === undefined) {
      if (stat && stat.isFile() && stat.size <= MAX_TEXT_SIZE) {
        const existing = decodeText(await fs.readFile(filePath))
        eol ??= existing.eol
        bom ??= existing.bom
      }
      eol ??= 'LF'
      bom ??= false
    }
    await fs.writeFile(filePath, encodeText(content, eol, bom), 'utf8')
    const next = await fs.stat(filePath)
    return { mtime: next.mtimeMs, size: next.size }
  }

  async createFile(filePath: string, content = ''): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true })
    await fs.writeFile(filePath, content, { encoding: 'utf8', flag: 'wx' })
  }

  async createDir(dirPath: string): Promise<void> {
    await fs.mkdir(dirPath, { recursive: false })
  }

  async rename(from: string, to: string): Promise<void> {
    const exists = await fs
      .stat(to)
      .then(() => true)
      .catch(() => false)
    if (exists && path.resolve(from) !== path.resolve(to)) {
      throw new Error(`A file or folder already exists at ${to}`)
    }
    await fs.rename(from, to)
  }

  async delete(target: string): Promise<void> {
    try {
      await shell.trashItem(target)
    } catch {
      await fs.rm(target, { recursive: true, force: true })
    }
  }

  async exists(target: string): Promise<boolean> {
    return fs
      .stat(target)
      .then(() => true)
      .catch(() => false)
  }

  async readBinary(filePath: string): Promise<{ dataUrl: string; size: number }> {
    const buffer = await fs.readFile(filePath)
    const mime = mimeFor(filePath)
    return { dataUrl: `data:${mime};base64,${buffer.toString('base64')}`, size: buffer.length }
  }

  async stat(target: string): Promise<FileStat> {
    const stat = await fs.stat(target)
    return {
      path: target,
      isDirectory: stat.isDirectory(),
      size: stat.size,
      mtime: stat.mtimeMs,
      ctime: stat.ctimeMs,
    }
  }

  copyPath(target: string): void {
    clipboard.writeText(target)
  }

  reveal(target: string): void {
    shell.showItemInFolder(target)
  }
}
