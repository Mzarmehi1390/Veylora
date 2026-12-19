import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { languageForPath } from '../../shared/language'
import type {
  GitBranchListing,
  GitChange,
  GitChangeStatus,
  GitCommitDetails,
  GitDiff,
  GitLogEntry,
  GitOperationResult,
  GitStashEntry,
  GitStatus,
} from '../../shared/types'

interface GitResult {
  stdout: string
  stderr: string
  code: number
}

export class GitService {
  private root: string | null = null

  setRoot(root: string | null): void {
    this.root = root
  }

  async status(): Promise<GitStatus> {
    const empty: GitStatus = { isRepo: false, branch: null, ahead: 0, behind: 0, changes: [] }
    if (!this.root) return empty
    const inside = await git(['rev-parse', '--is-inside-work-tree'], this.root).catch(() => null)
    if (!inside || inside.stdout.trim() !== 'true') return empty

    const branchResult = await git(['rev-parse', '--abbrev-ref', 'HEAD'], this.root).catch(() => null)
    const branch = branchResult ? branchResult.stdout.trim() || null : null

    let ahead = 0
    let behind = 0
    const upstream = await git(['rev-list', '--left-right', '--count', 'HEAD...@{upstream}'], this.root).catch(
      () => null,
    )
    if (upstream) {
      const [a, b] = upstream.stdout.trim().split(/\s+/)
      ahead = Number(a) || 0
      behind = Number(b) || 0
    }

    const porcelain = await git(
      ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none'],
      this.root,
    ).catch(() => null)
    const changes: GitChange[] = []
    if (porcelain) {
      const tokens = porcelain.stdout.split('\0')
      for (let i = 0; i < tokens.length; i += 1) {
        const token = tokens[i]
        if (!token || token.length < 3) continue
        const x = token[0]
        const y = token[1]
        const filePath = token.slice(3)
        let oldPath: string | undefined
        if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
          oldPath = tokens[i + 1]
          i += 1
        }
        const absolute = path.join(this.root, filePath)
        const staged = x !== ' ' && x !== '?'
        const unstaged = y !== ' ' || x === '?'
        changes.push({
          path: absolute,
          oldPath: oldPath ? path.join(this.root, oldPath) : undefined,
          status: mapStatus(x, y),
          staged,
          unstaged,
        })
      }
      changes.sort((a, b) => a.path.localeCompare(b.path))
    }

    return { isRepo: true, branch, ahead, behind, changes }
  }

  async diff(filePath: string, staged = false): Promise<GitDiff> {
    if (!this.root) throw new Error('No workspace open')
    const rel = path.relative(this.root, filePath).replace(/\\/g, '/')
    const relPosix = rel.split(path.sep).join('/')
    let original = ''
    let modified = ''

    if (staged) {
      original = await this.show(`HEAD:${relPosix}`)
      modified = await this.show(`:${relPosix}`)
    } else {
      const tracked = await git(['ls-files', '--error-unmatch', '--', relPosix], this.root)
        .then(() => true)
        .catch(() => false)
      original = tracked ? await this.show(`:${relPosix}`) : ''
      modified = await fs.readFile(filePath, 'utf8').catch(() => '')
    }

    return {
      path: filePath,
      original: normalize(original),
      modified: normalize(modified),
      language: languageForPath(filePath),
    }
  }

  private async show(spec: string): Promise<string> {
    if (!this.root) return ''
    const result = await git(['show', spec], this.root).catch(() => null)
    return result?.stdout ?? ''
  }

  async stage(paths: string[]): Promise<void> {
    if (!this.root || paths.length === 0) return
    await git(['add', '--', ...paths.map((p) => this.relative(p))], this.root)
  }

  async unstage(paths: string[]): Promise<void> {
    if (!this.root) return
    const rels = paths.map((p) => this.relative(p))
    try {
      await git(['reset', 'HEAD', '--', ...rels], this.root)
    } catch {
      await git(['rm', '--cached', '-r', '--', ...rels], this.root)
    }
  }

  async discard(paths: string[]): Promise<void> {
    if (!this.root) return
    for (const filePath of paths) {
      const rel = this.relative(filePath)
      const status = await git(['status', '--porcelain', '--', rel], this.root).catch(() => null)
      const untracked = status?.stdout.startsWith('??') ?? false
      if (untracked) {
        await fs.rm(filePath, { recursive: true, force: true })
      } else {
        try {
          await git(['restore', '--worktree', '--', rel], this.root)
        } catch {
          await git(['checkout', '--', rel], this.root)
        }
      }
    }
  }

  async stagedDiff(): Promise<string> {
    if (!this.root) return ''
    const result = await git(['diff', '--cached', '--no-color'], this.root).catch(() => null)
    let text = result?.stdout ?? ''
    // Fall back to cached stat + names when the diff is empty but changes are staged.
    if (!text.trim()) {
      const stat = await git(['diff', '--cached', '--stat'], this.root).catch(() => null)
      text = stat?.stdout ?? ''
    }
    const MAX = 24000
    if (text.length > MAX) text = `${text.slice(0, MAX)}\n…(truncated)…`
    return text
  }

  async commit(message: string): Promise<{ ok: boolean; output: string }> {
    if (!this.root) throw new Error('No workspace open')
    try {
      const result = await git(['commit', '-m', message], this.root)
      return { ok: true, output: result.stdout + result.stderr }
    } catch (error) {
      const err = error as GitResult & Error
      return { ok: false, output: (err.stdout ?? '') + (err.stderr ?? err.message) }
    }
  }

  async branches(): Promise<{ current: string | null; all: string[] }> {
    if (!this.root) return { current: null, all: [] }
    const current = await git(['rev-parse', '--abbrev-ref', 'HEAD'], this.root)
      .then((r) => r.stdout.trim())
      .catch(() => null)
    const list = await git(['branch', '--format=%(refname:short)'], this.root)
      .then((r) => r.stdout.split('\n').map((s) => s.trim()).filter(Boolean))
      .catch(() => [])
    return { current, all: list }
  }

  async checkout(branch: string): Promise<void> {
    if (!this.root) return
    await git(['checkout', branch], this.root)
  }

  async checkoutRemoteBranch(remoteBranch: string): Promise<GitOperationResult> {
    if (!this.root) return { ok: false, output: 'No workspace open' }
    const local = remoteBranch.split('/').slice(1).join('/')
    const exists = await git(['rev-parse', '--verify', '--quiet', `refs/heads/${local}`], this.root)
      .then(() => true)
      .catch(() => false)
    if (exists) return this.run(['checkout', local], `Switched to branch ${local}.`)
    return this.run(
      ['checkout', '-b', local, '--track', remoteBranch],
      `Checked out remote branch ${remoteBranch}.`,
    )
  }

  async branchListing(): Promise<GitBranchListing> {
    if (!this.root) return { current: null, local: [], remote: [] }
    const current = await this.currentBranch()
    const local = await git(['branch', '--format=%(refname:short)'], this.root)
      .then((r) => r.stdout.split('\n').map((s) => s.trim()).filter(Boolean))
      .catch(() => [])
    const remote = await git(['branch', '-r', '--format=%(refname:short)'], this.root)
      .then((r) =>
        r.stdout
          .split('\n')
          .map((s) => s.trim())
          .filter((s) => Boolean(s) && !s.endsWith('/HEAD')),
      )
      .catch(() => [])
    return { current, local, remote }
  }

  async createBranch(name: string, checkoutBranch = true): Promise<GitOperationResult> {
    if (!this.root) return { ok: false, output: 'No workspace open' }
    const args = checkoutBranch ? ['checkout', '-b', name] : ['branch', name]
    return this.run(args, `Created branch ${name}.`)
  }

  async deleteBranch(name: string, force = false): Promise<GitOperationResult> {
    if (!this.root) return { ok: false, output: 'No workspace open' }
    return this.run(['branch', force ? '-D' : '-d', name], `Deleted branch ${name}.`)
  }

  async renameBranch(from: string, to: string): Promise<GitOperationResult> {
    if (!this.root) return { ok: false, output: 'No workspace open' }
    return this.run(['branch', '-m', from, to], `Renamed branch ${from} to ${to}.`)
  }

  async merge(branch: string): Promise<GitOperationResult> {
    if (!this.root) return { ok: false, output: 'No workspace open' }
    return this.run(['merge', '--no-edit', branch], `Merged ${branch}.`)
  }

  async fetch(): Promise<GitOperationResult> {
    return this.run(['fetch', '--all', '--prune'], 'Fetched from all remotes.')
  }

  async pull(): Promise<GitOperationResult> {
    return this.run(['pull', '--ff-only'], 'Pulled from the remote.')
  }

  async push(setUpstream = false): Promise<GitOperationResult> {
    if (setUpstream) {
      const branch = await this.currentBranch()
      if (branch) return this.run(['push', '--set-upstream', 'origin', branch], 'Pushed to origin.')
    }
    return this.run(['push'], 'Pushed to the remote.')
  }

  async stash(message?: string): Promise<GitOperationResult> {
    const args = ['stash', 'push', '--include-untracked']
    if (message?.trim()) args.push('-m', message.trim())
    return this.run(args, 'Saved working directory to the stash.')
  }

  async stashList(): Promise<GitStashEntry[]> {
    if (!this.root) return []
    const result = await git(['stash', 'list', '--format=%gd%x00%gs%x00%ci'], this.root).catch(() => null)
    if (!result) return []
    return result.stdout
      .split('\n')
      .filter(Boolean)
      .map((line, fallbackIndex) => {
        const [ref, subject = '', date = ''] = line.split('\0')
        const index = Number(ref?.match(/\{(\d+)\}/)?.[1] ?? fallbackIndex) || 0
        const match = subject.match(/^(?:WIP on|On) ([^:]+): (.*)$/)
        return {
          index,
          branch: match ? match[1] : null,
          message: match ? match[2] : subject,
          date,
        }
      })
  }

  async stashApply(index: number): Promise<GitOperationResult> {
    return this.run(['stash', 'apply', `stash@{${index}}`], 'Applied stashed changes.')
  }

  async stashPop(index: number): Promise<GitOperationResult> {
    return this.run(['stash', 'pop', `stash@{${index}}`], 'Applied and dropped stashed changes.')
  }

  async stashDrop(index: number): Promise<GitOperationResult> {
    return this.run(['stash', 'drop', `stash@{${index}}`], 'Dropped stashed changes.')
  }

  async commitDetails(hash: string): Promise<GitCommitDetails | null> {
    if (!this.root) return null
    const meta = await git(
      ['show', '-s', '--pretty=format:%H%x00%h%x00%an%x00%ae%x00%ad%x00%s%x00%b%x00%P', '--date=iso', hash],
      this.root,
    ).catch(() => null)
    if (!meta) return null
    const [fullHash, shortHash, author, authorEmail, date, message, body, parents] = meta.stdout.split('\0')
    const nameStatus = await git(
      ['show', '--name-status', '--format=', '-M', '--find-renames', hash],
      this.root,
    ).catch(() => null)
    const files: GitCommitDetails['files'] = []
    for (const line of (nameStatus?.stdout ?? '').split('\n')) {
      if (!line.trim()) continue
      const [rawStatus, first, second] = line.split('\t')
      if (!first) continue
      const letter = rawStatus?.[0] ?? 'M'
      const renamed = letter === 'R' || letter === 'C'
      files.push({
        path: path.join(this.root, renamed && second ? second : first),
        oldPath: renamed && second ? path.join(this.root, first) : undefined,
        status: mapCommitStatus(letter),
      })
    }
    return {
      hash: fullHash ?? hash,
      shortHash: shortHash ?? hash.slice(0, 7),
      author: author ?? '',
      authorEmail: authorEmail ?? '',
      date: date ?? '',
      message: message ?? '',
      body: (body ?? '').trim(),
      parents: (parents ?? '').split(' ').filter(Boolean),
      files,
    }
  }

  async commitFileDiff(hash: string, filePath: string): Promise<GitDiff> {
    if (!this.root) throw new Error('No workspace open')
    const rel = this.relative(filePath)
    const details = await this.commitDetails(hash)
    const parent = details?.parents[0]
    const original = parent ? await this.show(`${parent}:${rel}`) : ''
    const modified = await this.show(`${hash}:${rel}`)
    return {
      path: filePath,
      original: normalize(original),
      modified: normalize(modified),
      language: languageForPath(filePath),
    }
  }

  async init(): Promise<void> {
    if (!this.root) return
    await git(['init'], this.root)
  }

  async log(limit = 30): Promise<GitLogEntry[]> {
    if (!this.root) return []
    const result = await git(
      ['log', `-n${limit}`, '--pretty=format:%h%x00%H%x00%an%x00%ad%x00%s%x00%D%x00%P', '--date=iso'],
      this.root,
    ).catch(() => null)
    if (!result) return []
    return result.stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [shortHash, hash, author, date, message, refs, parents] = line.split('\0')
        return {
          shortHash,
          hash,
          author,
          date,
          message,
          refs: refs || undefined,
          parents: (parents ?? '').split(' ').filter(Boolean),
        }
      })
  }

  async blame(filePath: string): Promise<{ line: number; hash: string; shortHash: string; author: string; date: string; summary: string }[]> {
    if (!this.root) return []
    const rel = this.relative(filePath)
    const result = await git(['blame', '--porcelain', '--', rel], this.root).catch(() => null)
    if (!result?.stdout) return []
    const entries: { line: number; hash: string; shortHash: string; author: string; date: string; summary: string }[] = []
    const lines = result.stdout.split('\n')
    let i = 0
    while (i < lines.length) {
      const header = lines[i]
      const match = header.match(/^([0-9a-f]{40}) (\d+) (\d+)(?: (\d+))?$/)
      if (!match) {
        i += 1
        continue
      }
      const hash = match[1]
      const finalLine = Number(match[3])
      i += 1
      let author = ''
      let authorTime = 0
      let summary = ''
      while (i < lines.length && !lines[i].startsWith('\t')) {
        const field = lines[i]
        if (field.startsWith('author ')) author = field.slice(7)
        else if (field.startsWith('author-time ')) authorTime = Number(field.slice(12)) || 0
        else if (field.startsWith('summary ')) summary = field.slice(8)
        i += 1
      }
      // Skip the tab-prefixed content line.
      i += 1
      entries.push({
        line: finalLine,
        hash,
        shortHash: hash.slice(0, 7),
        author,
        date: authorTime ? new Date(authorTime * 1000).toISOString().slice(0, 10) : '',
        summary,
      })
    }
    return entries
  }

  relative(filePath: string): string {
    if (!this.root) return filePath
    return path.relative(this.root, filePath).replace(/\\/g, '/')
  }

  private async currentBranch(): Promise<string | null> {
    if (!this.root) return null
    return git(['rev-parse', '--abbrev-ref', 'HEAD'], this.root)
      .then((result) => result.stdout.trim() || null)
      .catch(() => null)
  }

  private async run(args: string[], successMessage: string): Promise<GitOperationResult> {
    if (!this.root) return { ok: false, output: 'No workspace open' }
    try {
      const result = await git(args, this.root)
      const output = `${result.stdout}${result.stderr}`.trim()
      return { ok: true, output: output || successMessage }
    } catch (error) {
      const err = error as GitResult & Error
      return { ok: false, output: (err.stdout ?? '') + (err.stderr ?? err.message) }
    }
  }
}

function mapStatus(x: string, y: string): GitChangeStatus {
  if (x === '?' || y === '?') return 'untracked'
  if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) return 'conflicted'
  if (x === 'R' || y === 'R' || x === 'C' || y === 'C') return 'renamed'
  if (x === 'A' || y === 'A') return 'added'
  if (x === 'D' || y === 'D') return 'deleted'
  return 'modified'
}

function mapCommitStatus(letter: string): GitChangeStatus {
  switch (letter) {
    case 'A':
      return 'added'
    case 'D':
      return 'deleted'
    case 'R':
    case 'C':
      return 'renamed'
    case 'U':
      return 'conflicted'
    default:
      return 'modified'
  }
}

function normalize(text: string): string {
  return text.replace(/\r\n/g, '\n')
}

function git(args: string[], cwd: string): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd,
      windowsHide: true,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (data: string) => {
      stdout += data
      if (stdout.length > 32 * 1024 * 1024) child.kill()
    })
    child.stderr.on('data', (data: string) => {
      stderr += data
    })
    child.on('error', reject)
    child.on('close', (code) => {
      const result: GitResult & Error = Object.assign(new Error(stderr || `git exited with code ${code}`), {
        stdout,
        stderr,
        code: code ?? 1,
      })
      if (code === 0) resolve({ stdout, stderr, code: 0 })
      else reject(result)
    })
  })
}
