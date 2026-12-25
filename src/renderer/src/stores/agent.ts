import { create } from 'zustand'
import type { AiChatMessage, AiCommandResult } from '@shared/types'
import { useSettingsStore } from './settings'
import { useWorkspaceStore } from './workspace'
import { useFilesStore } from './files'
import { getActiveEditor, getSelectedText } from '../monaco/editor-ref'
import { getModel, pathForModel, setModelContent } from '../monaco/model-registry'
import { basename, dirname, isInside, joinPath, relativePath } from '../lib/path'
import { notify } from './notifications'

export interface AgentDiffLine {
  kind: 'same' | 'add' | 'remove'
  text: string
}

export type AgentHunkStatus = 'pending' | 'accepted' | 'rejected' | 'failed'

export interface AgentHunk {
  id: string
  search: string
  replace: string
  status: AgentHunkStatus
  error?: string
  diff: AgentDiffLine[]
  added: number
  removed: number
}

export interface AgentFileEdit {
  path: string
  absolutePath: string
  exists: boolean
  eol: 'LF' | 'CRLF'
  bom: boolean
  currentContent: string
  hunks: AgentHunk[]
}

export type AgentCommandStatus = 'idle' | 'running' | 'ok' | 'failed'

export interface AgentCommand {
  id: string
  label: string
  command: string
  cwd?: string
  status: AgentCommandStatus
  exitCode?: number
  output?: string
  error?: string
}

export type AgentEntry =
  | { kind: 'user'; id: string; content: string }
  | { kind: 'assistant'; id: string; content: string; streaming?: boolean; error?: boolean; phase?: string }
  | {
      kind: 'proposal'
      id: string
      files: AgentFileEdit[]
      commands: AgentCommand[]
    }

type ProposalEntry = Extract<AgentEntry, { kind: 'proposal' }>

interface AgentStore {
  entries: AgentEntry[]
  running: boolean
  activeRequest: string | null
  send(prompt: string): Promise<void>
  stop(): void
  clear(): void
  acceptHunk(proposalId: string, path: string, hunkId: string): Promise<void>
  rejectHunk(proposalId: string, path: string, hunkId: string): void
  acceptFile(proposalId: string, path: string): Promise<void>
  rejectFile(proposalId: string, path: string): void
  acceptAll(proposalId: string): Promise<void>
  rejectAll(proposalId: string): void
  runCommand(proposalId: string, commandId: string): Promise<void>
  runAllCommands(proposalId: string): Promise<void>
}

interface ParsedRead {
  path?: string
  query?: string
}

interface ParsedHunk {
  search: string
  replace: string
}

interface ParsedEdit {
  path?: string
  hunks: ParsedHunk[]
}

interface ParsedCommand {
  label?: string
  command?: string
  cwd?: string
}

interface ParsedAgentResponse {
  message: string
  read: ParsedRead[]
  edits: ParsedEdit[]
  commands: ParsedCommand[]
}

const MAX_ROUNDS = 6
const MAX_READ_REQUESTS = 6
const MAX_FILE_CHARS = 60_000
const MAX_CONTEXT_CHARS = 180_000

const AGENT_SYSTEM_PROMPT = `You are Veylora's workspace AI agent embedded in a desktop code editor.
You inspect the user's open workspace and propose concrete, multi-file code changes as reviewable hunks.
You never edit files directly: your edits are shown to the user as diffs and applied only after they accept each hunk.

Respond with ONE JSON object and nothing else (no prose outside JSON, no markdown fences):
{
  "message": "short explanation shown to the user",
  "read": [ { "path": "relative/file.ts" } | { "query": "search text" } ],
  "edits": [
    {
      "path": "relative/file.ts",
      "hunks": [
        { "search": "exact existing text from the file", "replace": "replacement text" }
      ]
    }
  ],
  "commands": [ { "label": "Run tests", "command": "npm test", "cwd": "." } ]
}

Rules:
- All paths are relative to the workspace root. Never use absolute paths or "..".
- If you need to see file contents or find code, return "read" requests (and leave "edits" empty for that turn). The workspace tool results will be sent back to you, then you continue with the same JSON schema. Use at most ${MAX_READ_REQUESTS} read requests per turn.
- Every "search" string must be copied EXACTLY from the current file content (preserve whitespace and newlines) and should be unique in that file.
- To create a new file, use one hunk with "search": "" and the complete file content as "replace".
- "commands" are optional follow-up verification commands (build, tests, lint) that the user can run after reviewing the edits. Keep them non-destructive and relevant.
- If no change is needed, return empty "edits" and explain why in "message".
- Be concise and production-quality. Prefer minimal, focused hunks over rewriting whole files.`

let requestCounter = 0
let generation = 0

function nextId(prefix: string): string {
  requestCounter += 1
  return `${prefix}_${Date.now()}_${requestCounter}`
}

function cleanText(text: string): string {
  return text.replace(/\r\n/g, '\n')
}

function normalizeRelativePath(input: string): string | null {
  const cleaned = input.trim().replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '')
  if (!cleaned || /^[a-zA-Z]:/.test(cleaned)) return null
  const parts = cleaned.split('/').filter(Boolean)
  if (parts.length === 0 || parts.some((part) => part === '..' || part === '.')) return null
  return parts.join('/')
}

function resolveInRoot(root: string, input: string): { absolute: string; relative: string } | null {
  const relative = normalizeRelativePath(input)
  if (!relative) return null
  const separator = root.includes('\\') ? '\\' : '/'
  const absolute = joinPath(root, relative.split('/').join(separator))
  if (!isInside(root, absolute)) return null
  return { absolute, relative }
}

function computeDiff(before: string, after: string): {
  diff: AgentDiffLine[]
  added: number
  removed: number
} {
  const oldText = cleanText(before)
  const newText = cleanText(after)
  const oldLines = oldText === '' ? [] : oldText.split('\n')
  const newLines = newText === '' ? [] : newText.split('\n')
  let start = 0
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) {
    start += 1
  }
  let oldEnd = oldLines.length
  let newEnd = newLines.length
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd -= 1
    newEnd -= 1
  }
  const prefix = oldLines.slice(0, start)
  const suffix = oldLines.slice(oldEnd)
  const removedLines = oldLines.slice(start, oldEnd)
  const addedLines = newLines.slice(start, newEnd)
  const contextBefore = prefix.slice(Math.max(0, prefix.length - 2))
  const contextAfter = suffix.slice(0, 2)
  const diff: AgentDiffLine[] = []
  if (prefix.length > contextBefore.length) diff.push({ kind: 'same', text: '…' })
  for (const line of contextBefore) diff.push({ kind: 'same', text: line })
  for (const line of removedLines) diff.push({ kind: 'remove', text: line })
  for (const line of addedLines) diff.push({ kind: 'add', text: line })
  for (const line of contextAfter) diff.push({ kind: 'same', text: line })
  if (suffix.length > contextAfter.length) diff.push({ kind: 'same', text: '…' })
  const limited = diff.length > 400 ? [...diff.slice(0, 400), { kind: 'same' as const, text: '… diff truncated' }] : diff
  return { diff: limited, added: addedLines.length, removed: removedLines.length }
}

function parseAgentResponse(raw: string): ParsedAgentResponse | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const candidates: string[] = []
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) candidates.push(fence[1].trim())
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start >= 0 && end > start) candidates.push(trimmed.slice(start, end + 1))
  candidates.push(trimmed)
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate) as Record<string, unknown>
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      if (
        !('message' in value) &&
        !('read' in value) &&
        !('edits' in value) &&
        !('commands' in value)
      ) {
        continue
      }
      return normalizeParsedResponse(value)
    } catch {
      continue
    }
  }
  return null
}

function normalizeParsedResponse(value: Record<string, unknown>): ParsedAgentResponse {
  const message = typeof value.message === 'string' ? value.message.trim() : ''
  const read: ParsedRead[] = []
  if (Array.isArray(value.read)) {
    for (const raw of value.read.slice(0, MAX_READ_REQUESTS)) {
      if (!raw || typeof raw !== 'object') continue
      const entry = raw as { path?: unknown; query?: unknown }
      const path = typeof entry.path === 'string' && entry.path.trim() ? entry.path.trim() : undefined
      const query = typeof entry.query === 'string' && entry.query.trim() ? entry.query.trim() : undefined
      if (path) read.push({ path })
      else if (query) read.push({ query })
    }
  }
  const edits: ParsedEdit[] = []
  if (Array.isArray(value.edits)) {
    for (const raw of value.edits.slice(0, 12)) {
      if (!raw || typeof raw !== 'object') continue
      const entry = raw as { path?: unknown; hunks?: unknown }
      const path = typeof entry.path === 'string' ? entry.path : undefined
      const hunks: ParsedHunk[] = []
      if (Array.isArray(entry.hunks)) {
        for (const rawHunk of entry.hunks.slice(0, 80)) {
          if (!rawHunk || typeof rawHunk !== 'object') continue
          const hunk = rawHunk as { search?: unknown; replace?: unknown }
          if (typeof hunk.search !== 'string' || typeof hunk.replace !== 'string') continue
          hunks.push({ search: cleanText(hunk.search), replace: cleanText(hunk.replace) })
        }
      }
      if (path && hunks.length > 0) edits.push({ path, hunks })
    }
  }
  const commands: ParsedCommand[] = []
  if (Array.isArray(value.commands)) {
    for (const raw of value.commands.slice(0, 8)) {
      if (!raw || typeof raw !== 'object') continue
      const entry = raw as { command?: unknown; label?: unknown; cwd?: unknown }
      if (typeof entry.command !== 'string' || !entry.command.trim()) continue
      commands.push({
        command: entry.command.trim(),
        label: typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : undefined,
        cwd: typeof entry.cwd === 'string' && entry.cwd.trim() ? entry.cwd.trim() : undefined,
      })
    }
  }
  return { message, read, edits, commands }
}

function streamRequest(messages: AiChatMessage[], requestId: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = ''
    let settled = false
    const cleanups: (() => void)[] = []
    const finish = (callback: () => void): void => {
      if (settled) return
      settled = true
      for (const cleanup of cleanups.splice(0)) {
        try {
          cleanup()
        } catch {
          /* ignore */
        }
      }
      callback()
    }
    cleanups.push(
      window.veylora.ai.onChunk((id, chunk) => {
        if (id === requestId) text += chunk
      }),
    )
    cleanups.push(
      window.veylora.ai.onDone((id) => {
        if (id === requestId) finish(() => resolve(text))
      }),
    )
    cleanups.push(
      window.veylora.ai.onError((id, message) => {
        if (id === requestId) finish(() => reject(new Error(message)))
      }),
    )
    try {
      window.veylora.ai.start({ id: requestId, messages })
    } catch (error) {
      finish(() => reject(error instanceof Error ? error : new Error(String(error))))
    }
  })
}

async function buildContext(root: string, task: string): Promise<string> {
  const workspace = useWorkspaceStore.getState()
  let files = workspace.fileIndex
  if (files.length === 0) {
    try {
      files = await window.veylora.workspace.listFiles()
    } catch {
      files = []
    }
  }
  const relativeFiles = files.map((file) => relativePath(root, file)).sort()
  const shown = relativeFiles.slice(0, 300)
  const parts: string[] = []
  parts.push(`Workspace: ${workspace.name || basename(root)}`)
  parts.push(`Root path: ${root}`)
  if (shown.length > 0) {
    parts.push(
      `Workspace files (${shown.length} of ${relativeFiles.length}):\n${shown.map((file) => `- ${file}`).join('\n')}`,
    )
  } else {
    parts.push('Workspace file listing is empty.')
  }
  const editor = getActiveEditor()
  const model = editor?.getModel()
  const activePath =
    (model ? pathForModel(model) : null) ?? (model?.uri.scheme === 'file' ? model.uri.fsPath : undefined)
  if (activePath && isInside(root, activePath)) {
    const relative = relativePath(root, activePath)
    parts.push(`Active editor file: ${relative}`)
    const selection = getSelectedText()
    if (selection) {
      parts.push(`Selected text:\n\`\`\`\n${selection.slice(0, 12_000)}\n\`\`\``)
    } else if (model) {
      const content = model.getValue()
      parts.push(
        `Active file contents (${relative}):\n\`\`\`\n${content.slice(0, 30_000)}${content.length > 30_000 ? '\n… [truncated]' : ''}\n\`\`\``,
      )
    }
  }
  parts.push(`User request:\n${task}`)
  return parts.join('\n\n')
}

async function executeReads(root: string, reads: ParsedRead[]): Promise<string> {
  const chunks: string[] = []
  let budget = MAX_CONTEXT_CHARS
  for (const request of reads) {
    if (budget <= 0) {
      chunks.push('(Context limit reached; proceed with what you have.)')
      break
    }
    if (request.path) {
      const resolved = resolveInRoot(root, request.path)
      if (!resolved) {
        chunks.push(`### Read ${request.path}\nInvalid path: paths must be relative to the workspace root.`)
        continue
      }
      try {
        const file = await window.veylora.fs.readFile(resolved.absolute)
        if (file.binary) {
          chunks.push(`### File: ${resolved.relative}\n(binary file)`)
          continue
        }
        if (file.tooLarge) {
          chunks.push(`### File: ${resolved.relative}\n(file too large: ${file.size} bytes)`)
          continue
        }
        const limit = Math.min(budget, MAX_FILE_CHARS)
        const content =
          file.content.length > limit ? `${file.content.slice(0, limit)}\n… [truncated]` : file.content
        budget -= content.length
        chunks.push(`### File: ${resolved.relative}\n${content}`)
      } catch (error) {
        chunks.push(
          `### Read ${request.path}\n${error instanceof Error ? error.message : String(error)}`,
        )
      }
    } else if (request.query) {
      try {
        const response = await window.veylora.search.search({
          query: request.query,
          caseSensitive: false,
          wholeWord: false,
          isRegex: false,
          include: '',
          exclude: '',
          maxResults: 40,
        })
        const lines: string[] = []
        for (const file of response.files.slice(0, 12)) {
          const relative = relativePath(root, file.path)
          for (const match of file.matches.slice(0, 4)) {
            lines.push(
              `${relative}:${match.line}:${match.column}: ${match.preview.replace(/\s+/g, ' ').trim().slice(0, 220)}`,
            )
          }
        }
        const text = lines.length > 0 ? lines.join('\n') : 'No matches.'
        const clipped = text.length > 12_000 ? `${text.slice(0, 12_000)}\n… [truncated]` : text
        budget -= clipped.length
        chunks.push(`### Search: ${request.query}\n${clipped}`)
      } catch (error) {
        chunks.push(
          `### Search: ${request.query}\n${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
  }
  return chunks.join('\n\n') || 'No results.'
}

async function loadFileBase(absolutePath: string): Promise<{
  exists: boolean
  content: string
  eol: 'LF' | 'CRLF'
  bom: boolean
}> {
  let exists = false
  let content = ''
  let eol: 'LF' | 'CRLF' = 'LF'
  let bom = false
  try {
    exists = await window.veylora.fs.exists(absolutePath)
  } catch {
    exists = false
  }
  if (exists) {
    try {
      const file = await window.veylora.fs.readFile(absolutePath)
      if (file.binary) throw new Error('File is binary.')
      if (file.tooLarge) throw new Error('File is too large.')
      content = file.content
      eol = file.eol
      bom = file.bom
    } catch (error) {
      const model = getModel(absolutePath)
      if (!model) throw error
      content = model.getValue()
      eol = model.getEOL() === '\r\n' ? 'CRLF' : 'LF'
    }
  }
  const model = getModel(absolutePath)
  if (model) {
    content = model.getValue()
    exists = true
  }
  return { exists, content, eol, bom }
}

async function buildProposalFiles(root: string, edits: ParsedEdit[]): Promise<AgentFileEdit[]> {
  const files: AgentFileEdit[] = []
  let hunkCounter = 0
  for (const edit of edits) {
    if (!edit.path) continue
    const resolved = resolveInRoot(root, edit.path)
    if (!resolved) continue
    let file = files.find((entry) => entry.path === resolved.relative)
    if (!file) {
      try {
        const base = await loadFileBase(resolved.absolute)
        file = {
          path: resolved.relative,
          absolutePath: resolved.absolute,
          exists: base.exists,
          eol: base.eol,
          bom: base.bom,
          currentContent: base.content,
          hunks: [],
        }
      } catch {
        continue
      }
      files.push(file)
    }
    for (const raw of edit.hunks) {
      hunkCounter += 1
      const { diff, added, removed } = computeDiff(raw.search, raw.replace)
      file.hunks.push({
        id: `${resolved.relative}#${hunkCounter}`,
        search: raw.search,
        replace: raw.replace,
        status: 'pending',
        diff,
        added,
        removed,
      })
    }
  }
  return files.filter((file) => file.hunks.length > 0)
}

function normalizeCommands(commands: ParsedCommand[]): AgentCommand[] {
  const result: AgentCommand[] = []
  let counter = 0
  for (const raw of commands) {
    if (!raw.command) continue
    counter += 1
    result.push({
      id: `cmd_${counter}_${Date.now()}`,
      label: raw.label ?? raw.command,
      command: raw.command,
      cwd: raw.cwd,
      status: 'idle',
    })
  }
  return result
}

function findProposal(entries: AgentEntry[], proposalId: string): ProposalEntry | undefined {
  const entry = entries.find((item) => item.kind === 'proposal' && item.id === proposalId)
  return entry && entry.kind === 'proposal' ? entry : undefined
}

function updateEntries(
  entries: AgentEntry[],
  proposalId: string,
  updater: (proposal: ProposalEntry) => ProposalEntry,
): AgentEntry[] {
  return entries.map((entry) =>
    entry.kind === 'proposal' && entry.id === proposalId ? updater(entry) : entry,
  )
}

function updateFile(
  entries: AgentEntry[],
  proposalId: string,
  path: string,
  updater: (file: AgentFileEdit) => AgentFileEdit,
): AgentEntry[] {
  return updateEntries(entries, proposalId, (proposal) => ({
    ...proposal,
    files: proposal.files.map((file) => (file.path === path ? updater(file) : file)),
  }))
}

export const useAgentStore = create<AgentStore>((set, get) => ({
  entries: [],
  running: false,
  activeRequest: null,

  async send(prompt) {
    const text = prompt.trim()
    if (!text || get().running) return
    const settings = useSettingsStore.getState().settings
    if (settings.ai.provider === 'none') {
      notify.warning('Configure an AI provider in Settings before using the agent.', 'AI Agent')
      return
    }
    const root = useWorkspaceStore.getState().root
    if (!root) {
      notify.warning('Open a folder so the agent can read workspace context.', 'AI Agent')
      return
    }
    const runId = ++generation
    const userEntry: AgentEntry = { kind: 'user', id: nextId('user'), content: text }
    set({ entries: [...get().entries, userEntry], running: true, activeRequest: null })
    try {
      const conversation: AiChatMessage[] = [
        { role: 'system', content: AGENT_SYSTEM_PROMPT },
        { role: 'user', content: await buildContext(root, text) },
      ]
      for (let round = 0; round < MAX_ROUNDS; round += 1) {
        if (runId !== generation) break
        const requestId = nextId('agent')
        const assistantEntryId = requestId
        set({
          entries: [
            ...get().entries,
            {
              kind: 'assistant',
              id: assistantEntryId,
              content: '',
              streaming: true,
              phase: round === 0 ? 'Planning changes…' : 'Reviewing workspace context…',
            },
          ],
          activeRequest: requestId,
        })
        let raw = ''
        try {
          raw = await streamRequest(conversation, requestId)
        } catch (error) {
          if (runId !== generation) {
            set({
              entries: get().entries.map((entry) =>
                entry.kind === 'assistant' && entry.id === assistantEntryId
                  ? { ...entry, streaming: false, content: entry.content || 'Stopped.' }
                  : entry,
              ),
            })
            break
          }
          const message = error instanceof Error ? error.message : String(error)
          set({
            entries: get().entries.map((entry) =>
              entry.kind === 'assistant' && entry.id === assistantEntryId
                ? { ...entry, streaming: false, error: true, content: message }
                : entry,
            ),
          })
          break
        }
        if (runId !== generation) {
          set({
            entries: get().entries.map((entry) =>
              entry.kind === 'assistant' && entry.id === assistantEntryId
                ? { ...entry, streaming: false, content: entry.content || 'Stopped.' }
                : entry,
            ),
          })
          break
        }
        const parsed = parseAgentResponse(raw)
        if (!parsed) {
          const fallback = raw.trim() || 'The agent returned an empty response.'
          set({
            entries: get().entries.map((entry) =>
              entry.kind === 'assistant' && entry.id === assistantEntryId
                ? { ...entry, streaming: false, content: fallback }
                : entry,
            ),
          })
          break
        }
        const hasReads = parsed.read.length > 0
        const hasEdits = parsed.edits.length > 0
        if (hasReads && !hasEdits) {
          const stepMessage = parsed.message || 'Inspecting workspace files…'
          set({
            entries: get().entries.map((entry) =>
              entry.kind === 'assistant' && entry.id === assistantEntryId
                ? { ...entry, streaming: false, content: stepMessage }
                : entry,
            ),
          })
          conversation.push({ role: 'assistant', content: raw })
          const results = await executeReads(root, parsed.read)
          conversation.push({
            role: 'user',
            content: `Workspace context results:\n\n${results}\n\nContinue and return the same JSON schema.`,
          })
          continue
        }
        const files = await buildProposalFiles(root, parsed.edits)
        const commands = normalizeCommands(parsed.commands)
        const summary =
          parsed.message ||
          (files.length > 0 || commands.length > 0
            ? `Proposed changes to ${files.length} file${files.length === 1 ? '' : 's'}${
                commands.length > 0
                  ? ` and ${commands.length} follow-up command${commands.length === 1 ? '' : 's'}`
                  : ''
              }.`
            : 'No changes proposed.')
        set({
          entries: get().entries.map((entry) =>
            entry.kind === 'assistant' && entry.id === assistantEntryId
              ? { ...entry, streaming: false, content: summary }
              : entry,
          ),
        })
        if (files.length > 0 || commands.length > 0) {
          const proposal: AgentEntry = {
            kind: 'proposal',
            id: nextId('proposal'),
            files,
            commands,
          }
          set({ entries: [...get().entries, proposal] })
        }
        break
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      set({
        entries: [
          ...get().entries,
          { kind: 'assistant', id: nextId('agent'), content: message, error: true },
        ],
      })
    } finally {
      if (runId === generation) set({ running: false, activeRequest: null })
    }
  },

  stop() {
    generation += 1
    const id = get().activeRequest
    if (id) window.veylora.ai.abort(id)
    set({
      running: false,
      activeRequest: null,
      entries: get().entries.map((entry) =>
        entry.kind === 'assistant' && entry.streaming
          ? { ...entry, streaming: false, content: entry.content || 'Stopped.' }
          : entry,
      ),
    })
  },

  clear() {
    if (get().running) get().stop()
    set({ entries: [], activeRequest: null })
  },

  async acceptHunk(proposalId, path, hunkId) {
    await applyHunks(get, set, proposalId, path, [hunkId])
  },

  rejectHunk(proposalId, path, hunkId) {
    set({
      entries: updateFile(get().entries, proposalId, path, (file) => ({
        ...file,
        hunks: file.hunks.map((hunk) =>
          hunk.id === hunkId && hunk.status === 'pending' ? { ...hunk, status: 'rejected' } : hunk,
        ),
      })),
    })
  },

  async acceptFile(proposalId, path) {
    const proposal = findProposal(get().entries, proposalId)
    const file = proposal?.files.find((entry) => entry.path === path)
    if (!file) return
    const ids = file.hunks.filter((hunk) => hunk.status === 'pending').map((hunk) => hunk.id)
    if (ids.length > 0) await applyHunks(get, set, proposalId, path, ids)
  },

  rejectFile(proposalId, path) {
    set({
      entries: updateFile(get().entries, proposalId, path, (file) => ({
        ...file,
        hunks: file.hunks.map((hunk) =>
          hunk.status === 'pending' ? { ...hunk, status: 'rejected' } : hunk,
        ),
      })),
    })
  },

  async acceptAll(proposalId) {
    const proposal = findProposal(get().entries, proposalId)
    if (!proposal) return
    for (const file of proposal.files) {
      const ids = file.hunks.filter((hunk) => hunk.status === 'pending').map((hunk) => hunk.id)
      if (ids.length > 0) await applyHunks(get, set, proposalId, file.path, ids)
    }
  },

  rejectAll(proposalId) {
    set({
      entries: updateEntries(get().entries, proposalId, (proposal) => ({
        ...proposal,
        files: proposal.files.map((file) => ({
          ...file,
          hunks: file.hunks.map((hunk) =>
            hunk.status === 'pending' ? { ...hunk, status: 'rejected' } : hunk,
          ),
        })),
      })),
    })
  },

  async runCommand(proposalId, commandId) {
    const proposal = findProposal(get().entries, proposalId)
    const command = proposal?.commands.find((entry) => entry.id === commandId)
    if (!command || command.status === 'running') return
    const setCommand = (updater: (command: AgentCommand) => AgentCommand): void => {
      set({
        entries: updateEntries(get().entries, proposalId, (entry) => ({
          ...entry,
          commands: entry.commands.map((item) => (item.id === commandId ? updater(item) : item)),
        })),
      })
    }
    setCommand((item) => ({ ...item, status: 'running', error: undefined, output: undefined }))
    try {
      const result: AiCommandResult = await window.veylora.ai.runCommand(
        command.command,
        command.cwd,
      )
      const output = result.output
      const extra = result.truncated ? `${output}\n… [output truncated]` : output
      setCommand((item) => ({
        ...item,
        status: result.ok ? 'ok' : 'failed',
        exitCode: result.exitCode,
        output: extra,
        error: result.timedOut ? 'The command timed out after 180 seconds.' : undefined,
      }))
    } catch (error) {
      setCommand((item) => ({
        ...item,
        status: 'failed',
        error: error instanceof Error ? error.message : String(error),
      }))
    }
  },

  async runAllCommands(proposalId) {
    const proposal = findProposal(get().entries, proposalId)
    if (!proposal) return
    for (const command of proposal.commands) {
      if (command.status === 'running') continue
      await get().runCommand(proposalId, command.id)
    }
  },
}))

async function ensureParentDirectory(absolutePath: string): Promise<void> {
  const parent = dirname(absolutePath)
  if (!parent || parent === absolutePath) return
  const missing: string[] = []
  let current = parent
  while (current && !(await window.veylora.fs.exists(current).catch(() => false))) {
    missing.push(current)
    const next = dirname(current)
    if (!next || next === current) break
    current = next
  }
  for (const directory of missing.reverse()) {
    await window.veylora.fs.createDir(directory).catch(() => undefined)
  }
}

async function applyHunks(
  get: () => AgentStore,
  set: (partial: Partial<AgentStore>) => void,
  proposalId: string,
  path: string,
  hunkIds: string[],
): Promise<void> {
  const proposal = findProposal(get().entries, proposalId)
  const file = proposal?.files.find((entry) => entry.path === path)
  if (!file) return
  const pending = new Set(
    file.hunks.filter((hunk) => hunk.status === 'pending' && hunkIds.includes(hunk.id)).map((hunk) => hunk.id),
  )
  if (pending.size === 0) return

  let content = file.currentContent
  const acceptedIds = new Set<string>()
  const failures = new Map<string, string>()
  for (const hunk of file.hunks) {
    if (!pending.has(hunk.id)) continue
    if (hunk.search === '') {
      if (!file.exists && content === '') {
        content = hunk.replace
        acceptedIds.add(hunk.id)
      } else {
        failures.set(hunk.id, 'Empty search is only supported when creating a new file.')
      }
      continue
    }
    const position = content.indexOf(hunk.search)
    if (position < 0) {
      failures.set(hunk.id, 'The proposed text was not found in the current file.')
      continue
    }
    content = content.slice(0, position) + hunk.replace + content.slice(position + hunk.search.length)
    acceptedIds.add(hunk.id)
  }

  let nextContent = file.currentContent
  let nextExists = file.exists
  const needsWrite =
    acceptedIds.size > 0 && (content !== file.currentContent || !file.exists)
  if (needsWrite) {
    try {
      if (!file.exists) await ensureParentDirectory(file.absolutePath)
      const result = await window.veylora.fs.writeFile(file.absolutePath, content, {
        eol: file.eol,
        bom: file.bom,
      })
      nextContent = content
      nextExists = true
      const model = getModel(file.absolutePath)
      if (model) {
        setModelContent(file.absolutePath, content, true)
        const filesStore = useFilesStore.getState()
        const tab = filesStore.tabs.find((item) => item.path === file.absolutePath)
        if (tab) {
          filesStore.markSaved(tab.path, {
            eol: file.eol,
            bom: file.bom,
            mtime: result.mtime,
            size: result.size,
          })
        }
      }
      if (!file.exists) void useWorkspaceStore.getState().refreshIndex()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      for (const id of [...acceptedIds]) {
        acceptedIds.delete(id)
        failures.set(id, `Unable to write file: ${message}`)
      }
    }
  }

  set({
    entries: updateFile(get().entries, proposalId, path, (entry) => ({
      ...entry,
      exists: nextExists,
      currentContent: nextContent,
      hunks: entry.hunks.map((hunk) => {
        if (!pending.has(hunk.id)) return hunk
        if (acceptedIds.has(hunk.id)) return { ...hunk, status: 'accepted', error: undefined }
        return {
          ...hunk,
          status: 'failed',
          error: failures.get(hunk.id) ?? 'Unable to apply this change.',
        }
      }),
    })),
  })
}
