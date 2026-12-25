import { monaco } from '../monaco/runtime'
import type * as Monaco from 'monaco-editor'
import { useWorkspaceStore } from '../stores/workspace'
import { parseJsonc } from './debug-config'
import { resolveSnippetVariables } from './snippet-variables'
import { joinPath } from './path'

/**
 * VS Code compatible user snippets. Each `.vscode/*.code-snippets` file in the
 * workspace is parsed and offered through Monaco's completion engine, with the
 * same JSON structure Visual Studio Code uses.
 */
export interface UserSnippet {
  name: string
  prefixes: string[]
  body: string
  description?: string
  scope: string[]
  source: 'workspace' | 'extension'
}

interface RawSnippet {
  prefix?: string | string[]
  body?: string | string[]
  description?: string
  scope?: string | string[]
}

let snippets: UserSnippet[] = []
let disposables: Monaco.IDisposable[] = []
let loadToken = 0

export function initUserSnippets(): () => void {
  const reload = (): void => {
    void loadUserSnippets(useWorkspaceStore.getState().root)
  }
  const unsubscribeStore = useWorkspaceStore.subscribe((state, previous) => {
    if (state.root !== previous.root) reload()
  })
  const unsubscribeFs = window.veylora.fs.onChanged((paths) => {
    if (paths.some((path) => path.toLowerCase().endsWith('.code-snippets'))) reload()
  })
  reload()
  return () => {
    unsubscribeStore()
    unsubscribeFs()
    disposeProviders()
    snippets = []
  }
}

export function getSnippetsForLanguage(languageId: string): UserSnippet[] {
  return snippets.filter((snippet) => snippet.scope.length === 0 || snippet.scope.includes(languageId))
}

export async function loadUserSnippets(root: string | null): Promise<void> {
  const token = ++loadToken
  if (!root) {
    snippets = []
    disposeProviders()
    return
  }
  const folder = joinPath(root, '.vscode')
  const entries = await window.veylora.fs.readDir(folder).catch(() => [])
  const files = entries.filter((entry) => !entry.isDirectory && entry.name.toLowerCase().endsWith('.code-snippets'))
  const loaded: UserSnippet[] = []
  for (const file of files) {
    const result = await window.veylora.fs.readFile(file.path).catch(() => null)
    if (!result || result.binary || result.tooLarge) continue
    try {
      const parsed = parseJsonc<Record<string, unknown>>(result.content)
      if (!parsed) throw new Error('invalid JSON')
      for (const [name, raw] of Object.entries(parsed)) {
        if (!raw || typeof raw !== 'object') continue
        const snippet = normalizeSnippet(name, raw as RawSnippet)
        if (snippet) loaded.push(snippet)
      }
    } catch {
      /* Ignore malformed snippet files, matching VS Code's tolerance. */
    }
  }
  if (token !== loadToken) return
  snippets = loaded
  registerProviders()
}

/** Creates `.vscode/veylora.code-snippets` if missing, then returns its path. */
export async function ensureSnippetFile(root: string, languageId?: string): Promise<string> {
  const folder = joinPath(root, '.vscode')
  const file = joinPath(folder, 'veylora.code-snippets')
  const exists = await window.veylora.fs.exists(file).catch(() => false)
  if (!exists) {
    const language = languageId && languageId !== 'plaintext' ? languageId : 'javascript'
    const template = {
      // Place your snippets for this workspace here. Each snippet needs a
      // prefix, a body, and optionally a description and scope.
      'Log to console': {
        scope: language,
        prefix: 'log',
        body: ["console.log('$1')", '$2'],
        description: 'Log a value to the console',
      },
      'Insert comment banner': {
        scope: language,
        prefix: 'banner',
        body: ['// ─────────────────────────────────────', '// $1', '// ─────────────────────────────────────', '$0'],
        description: 'Section banner comment',
      },
    }
    await window.veylora.fs.createDir(folder).catch(() => undefined)
    await window.veylora.fs.createFile(file, `${JSON.stringify(template, null, 2)}\n`)
    await loadUserSnippets(root)
  }
  return file
}

function normalizeSnippet(name: string, raw: RawSnippet): UserSnippet | null {
  const prefixes = (Array.isArray(raw.prefix) ? raw.prefix : raw.prefix ? [raw.prefix] : [])
    .map((value) => String(value).trim())
    .filter(Boolean)
  if (prefixes.length === 0) return null
  const body = Array.isArray(raw.body) ? raw.body.join('\n') : raw.body
  if (typeof body !== 'string' || body.length === 0) return null
  const scope = (Array.isArray(raw.scope) ? raw.scope : raw.scope ? String(raw.scope).split(',') : [])
    .map((value) => String(value).trim())
    .filter(Boolean)
  return {
    name,
    prefixes,
    body,
    description: typeof raw.description === 'string' ? raw.description : undefined,
    scope,
    source: 'workspace',
  }
}

function registerProviders(): void {
  disposeProviders()
  if (snippets.length === 0) return
  const disposable = monaco.languages.registerCompletionItemProvider('*', {
    provideCompletionItems(model, position) {
      const language = model.getLanguageId()
      const applicable = getSnippetsForLanguage(language)
      if (applicable.length === 0) return { suggestions: [] }
      const word = model.getWordUntilPosition(position)
      const range = {
        startLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endLineNumber: position.lineNumber,
        endColumn: word.endColumn,
      }
      return {
        suggestions: applicable.map((snippet) => ({
          label: snippet.prefixes[0] || snippet.name,
          kind: monaco.languages.CompletionItemKind.Snippet,
          detail: snippet.description ?? snippet.name,
          documentation: snippet.description ?? snippet.name,
          insertText: resolveSnippetVariables(snippet.body, model),
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          filterText: snippet.prefixes.join(' '),
          sortText: `9${snippet.prefixes[0] ?? snippet.name}`,
          range,
        })) satisfies Monaco.languages.CompletionItem[],
      }
    },
  })
  disposables.push(disposable)
}

function disposeProviders(): void {
  for (const disposable of disposables) disposable.dispose()
  disposables = []
}
