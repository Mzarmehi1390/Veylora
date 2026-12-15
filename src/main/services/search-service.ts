import fs from 'node:fs/promises'
import path from 'node:path'
import ignore, { type Ignore } from 'ignore'
import type { ReplaceResponse, SearchFileResult, SearchMatch, SearchOptions, SearchResponse } from '../../shared/types'
import { decodeText, encodeText } from './text-file'

const MAX_FILE_SIZE = 2 * 1024 * 1024
const MAX_FILES = 8000
const PREVIEW_RADIUS = 120
const PREVIEW_MAX = 260

interface FileRef {
  abs: string
  rel: string
}

export class SearchService {
  async search(root: string, options: SearchOptions): Promise<SearchResponse> {
    const started = Date.now()
    if (!options.query) {
      return { files: [], totalMatches: 0, totalFiles: 0, truncated: false, tookMs: 0 }
    }
    const matcher = buildRegex(options)
    if (!matcher) throw new Error('Invalid regular expression')

    const files = await this.collectFiles(root, options)
    const results: SearchFileResult[] = []
    let totalMatches = 0
    let truncated = false
    const maxResults = options.maxResults ?? 2000

    for (const file of files) {
      if (totalMatches >= maxResults) {
        truncated = true
        break
      }
      const found = await searchFile(file, matcher, maxResults - totalMatches)
      if (found && found.matches.length > 0) {
        results.push({ path: file.abs, matches: found.matches })
        totalMatches += found.matches.length
        if (found.truncated) truncated = true
      }
    }

    return {
      files: results,
      totalMatches,
      totalFiles: results.length,
      truncated,
      tookMs: Date.now() - started,
    }
  }

  async replaceAll(root: string, options: SearchOptions): Promise<ReplaceResponse> {
    if (!options.query) return { filesChanged: 0, replacements: 0 }
    const matcher = buildRegex(options, true)
    if (!matcher) throw new Error('Invalid regular expression')
    const files = await this.collectFiles(root, options)
    let filesChanged = 0
    let replacements = 0

    for (const file of files) {
      const buffer = await fs.readFile(file.abs).catch(() => null)
      if (!buffer) continue
      const decoded = decodeText(buffer)
      if (decoded.binary) continue
      const source = decoded.content
      const globalMatcher = new RegExp(matcher.source, matcher.flags.includes('g') ? matcher.flags : `${matcher.flags}g`)
      const count = [...source.matchAll(globalMatcher)].length
      if (count === 0) continue
      const replacement = options.isRegex
        ? (options.replace ?? '')
        : () => options.replace ?? ''
      const next = source.replace(globalMatcher, replacement as string)
      if (next === source) continue
      await fs.writeFile(file.abs, encodeText(next, decoded.eol, decoded.bom), 'utf8')
      filesChanged += 1
      replacements += count
    }
    return { filesChanged, replacements }
  }

  private async collectFiles(root: string, options: SearchOptions): Promise<FileRef[]> {
    const ig = await buildIgnore(root)
    const include = compileGlobs(options.include)
    const exclude = compileGlobs(options.exclude)
    const files: FileRef[] = []

    const walk = async (dir: string, relDir: string): Promise<void> => {
      if (files.length >= MAX_FILES) return
      let entries: import('node:fs').Dirent[]
      try {
        entries = await fs.readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (files.length >= MAX_FILES) return
        const rel = relDir ? `${relDir}/${entry.name}` : entry.name
        const abs = path.join(dir, entry.name)
        if (entry.isSymbolicLink()) continue
        if (entry.isDirectory()) {
          const posix = `${rel}/`
          if (ig.ignores(posix)) continue
          if (exclude.some((rx) => rx.test(rel))) continue
          await walk(abs, rel)
          continue
        }
        if (!entry.isFile()) continue
        if (ig.ignores(rel)) continue
        if (exclude.some((rx) => rx.test(rel))) continue
        if (include.length > 0 && !include.some((rx) => rx.test(rel))) continue
        const stat = await fs.stat(abs).catch(() => null)
        if (!stat || stat.size > MAX_FILE_SIZE) continue
        files.push({ abs, rel })
      }
    }

    await walk(root, '')
    return files
  }
}

async function buildIgnore(root: string): Promise<Ignore> {
  const ig = ignore()
  ig.add(['node_modules', '.git', 'dist', 'build', 'out', '.next', 'coverage', '.cache', '*.min.js'])
  for (const name of ['.gitignore', '.ignore']) {
    const content = await fs.readFile(path.join(root, name), 'utf8').catch(() => null)
    if (content) ig.add(content)
  }
  return ig
}

function buildRegex(options: SearchOptions, forceGlobal = false): RegExp | null {
  let source = options.isRegex ? options.query : escapeRegExp(options.query)
  if (options.wholeWord) source = `\\b(?:${source})\\b`
  const flags = `${forceGlobal ? 'g' : 'g'}${options.caseSensitive ? '' : 'i'}m`
  try {
    return new RegExp(source, flags)
  } catch {
    return null
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

async function searchFile(
  file: FileRef,
  matcher: RegExp,
  remaining: number,
): Promise<{ matches: SearchMatch[]; truncated: boolean } | null> {
  const buffer = await fs.readFile(file.abs).catch(() => null)
  if (!buffer) return null
  const decoded = decodeText(buffer)
  if (decoded.binary) return null
  const lines = decoded.content.split('\n')
  const matches: SearchMatch[] = []
  let truncated = false

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (line.length > 2000) continue
    const regex = new RegExp(matcher.source, matcher.flags)
    let match: RegExpExecArray | null
    let perLine = 0
    while ((match = regex.exec(line)) !== null) {
      const preview = makePreview(line, match.index, match[0].length)
      matches.push({
        line: i + 1,
        column: match.index + 1,
        length: match[0].length,
        preview: preview.text,
        matchStart: preview.start,
        matchEnd: preview.end,
      })
      totalCountGuard(matches.length, remaining, () => (truncated = true))
      perLine += 1
      if (matches.length >= remaining) {
        truncated = true
        break
      }
      if (perLine >= 12) break
      if (match[0].length === 0) regex.lastIndex += 1
    }
    if (matches.length >= remaining) {
      truncated = true
      break
    }
  }
  return { matches, truncated }
}

function totalCountGuard(_current: number, _remaining: number, onLimit: () => void): void {
  // The outer loop already enforces the limit; this hook exists for readability.
  void _current
  void _remaining
  void onLimit
}

function makePreview(line: string, index: number, length: number): { text: string; start: number; end: number } {
  if (line.length <= PREVIEW_MAX) return { text: line, start: index, end: index + length }
  const from = Math.max(0, index - PREVIEW_RADIUS)
  const to = Math.min(line.length, index + length + PREVIEW_RADIUS)
  const prefix = from > 0 ? '…' : ''
  const suffix = to < line.length ? '…' : ''
  return {
    text: prefix + line.slice(from, to) + suffix,
    start: index - from + prefix.length,
    end: index - from + length + prefix.length,
  }
}

function compileGlobs(input?: string): RegExp[] {
  if (!input) return []
  return input
    .split(/[,\n]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((glob) => {
      let pattern = glob.replace(/\\/g, '/')
      const hasSlash = pattern.includes('/')
      if (pattern.startsWith('/')) pattern = pattern.slice(1)
      const body = pattern
        .split('')
        .map((char) => {
          if (char === '*') return '§STAR§'
          if (char === '?') return '§QM§'
          if (char === '.') return '\\.'
          if ('+^${}()|[]\\'.includes(char)) return `\\${char}`
          return char
        })
        .join('')
        .replace(/§STAR§§STAR§/g, '§GLOBSTAR§')
        .replace(/§STAR§/g, '[^/]*')
        .replace(/§QM§/g, '[^/]')
        .replace(/§GLOBSTAR§/g, '.*')
      const prefix = hasSlash ? '^' : '(?:^|.*/)'
      return new RegExp(`${prefix}${body}$`)
    })
}
