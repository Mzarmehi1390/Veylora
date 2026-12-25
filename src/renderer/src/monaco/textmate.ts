import * as oniguruma from 'vscode-oniguruma'
import * as vsctm from 'vscode-textmate'
import onigWasmUrl from 'vscode-oniguruma/release/onig.wasm?url'
import type { ExtensionGrammarContribution } from '@shared/types'
import { monaco } from './runtime'
import type * as Monaco from 'monaco-editor'

/**
 * TextMate grammar support for languages contributed by VS Code extensions.
 *
 * VS Code extensions declare grammars through `contributes.grammars`. The
 * extension service forwards the raw grammar documents to the renderer, where
 * this module compiles them with `vscode-textmate` on top of the Oniguruma
 * WASM regex engine and installs a Monaco tokenizer for each language.
 */

const INITIAL_STATE = vsctm.INITIAL

let onigLib: Promise<vsctm.IOnigLib> | null = null
let generation = 0

const providers = new Map<string, Monaco.IDisposable>()

interface CompileResult {
  registry: vsctm.Registry
  languageScopes: Map<string, string>
}

function loadOnigLib(): Promise<vsctm.IOnigLib> {
  if (!onigLib) {
    onigLib = (async () => {
      const response = await fetch(onigWasmUrl)
      if (!response.ok) throw new Error(`Unable to load Oniguruma WASM (${response.status}).`)
      const data = await response.arrayBuffer()
      await oniguruma.loadWASM({ data })
      return {
        createOnigScanner: (patterns) => oniguruma.createOnigScanner(patterns),
        createOnigString: (value) => oniguruma.createOnigString(value),
      }
    })()
  }
  return onigLib
}

/**
 * Installs every grammar in the contribution bundle. Safe to call repeatedly:
 * the previous tokenizers are disposed and the newest bundle wins.
 */
export async function applyExtensionGrammars(
  contributions: ExtensionGrammarContribution[],
): Promise<void> {
  const current = ++generation
  disposeGrammarProviders()

  const usable = contributions.filter(
    (entry) =>
      entry &&
      typeof entry.scopeName === 'string' &&
      entry.grammar &&
      typeof entry.grammar === 'object',
  )
  if (usable.length === 0) return

  const sources = new Map<string, vsctm.IRawGrammar>()
  const injections = new Map<string, string[]>()
  const languageScopes = new Map<string, string>()

  for (const contribution of usable) {
    sources.set(contribution.scopeName, contribution.grammar as unknown as vsctm.IRawGrammar)
    for (const target of contribution.injectTo ?? []) {
      if (typeof target !== 'string') continue
      const list = injections.get(target) ?? []
      if (!list.includes(contribution.scopeName)) list.push(contribution.scopeName)
      injections.set(target, list)
    }
    if (contribution.language) {
      // First registration wins; later duplicates usually come from re-installs.
      if (!languageScopes.has(contribution.language)) {
        languageScopes.set(contribution.language, contribution.scopeName)
      }
    }
  }

  if (languageScopes.size === 0) return

  const lib = await loadOnigLib()
  if (current !== generation) return

  const registry = new vsctm.Registry({
    onigLib: Promise.resolve(lib),
    loadGrammar: (scopeName) => {
      const found = sources.get(scopeName)
      if (found) return Promise.resolve(found)
      // Grammars commonly include scopes from other extensions (for example a
      // Vue grammar embedding `source.js`). Return an empty stub instead of
      // failing the whole compilation so the outer grammar keeps working.
      return Promise.resolve({
        scopeName,
        patterns: [],
      } as unknown as vsctm.IRawGrammar)
    },
    getInjections: (scopeName) => injections.get(scopeName),
  })

  const result: CompileResult = { registry, languageScopes }
  await installProviders(result, current)
}

async function installProviders(result: CompileResult, current: number): Promise<void> {
  await Promise.all(
    [...result.languageScopes.entries()].map(async ([languageId, scopeName]) => {
      try {
        const grammar = await result.registry.loadGrammar(scopeName)
        if (!grammar || current !== generation) return
        const disposable = monaco.languages.setTokensProvider(
          languageId,
          createProvider(grammar),
        )
        providers.set(languageId, disposable)
      } catch (error) {
        console.warn(
          `[textmate] Unable to install grammar ${scopeName} for ${languageId}:`,
          error,
        )
      }
    }),
  )
}

function createProvider(grammar: vsctm.IGrammar): Monaco.languages.TokensProvider {
  return {
    getInitialState(): Monaco.languages.IState {
      return new TextMateState(INITIAL_STATE)
    },
    tokenize(line: string, state: Monaco.languages.IState): Monaco.languages.ILineTokens {
      const previous = state instanceof TextMateState ? state.stack : INITIAL_STATE
      let tokens: vsctm.IToken[]
      let ruleStack: vsctm.StateStack
      try {
        const tokenized = grammar.tokenizeLine(line, previous)
        tokens = tokenized.tokens
        ruleStack = tokenized.ruleStack
      } catch {
        tokens = [{ startIndex: 0, endIndex: line.length, scopes: [] }]
        ruleStack = previous
      }
      return {
        endState: new TextMateState(ruleStack),
        tokens: tokens.map((token) => ({
          startIndex: token.startIndex,
          scopes: tokenTypeForScopes(token.scopes),
        })),
      }
    },
  }
}

class TextMateState implements Monaco.languages.IState {
  constructor(readonly stack: vsctm.StateStack) {}

  clone(): Monaco.languages.IState {
    return new TextMateState(this.stack)
  }

  equals(other: Monaco.languages.IState): boolean {
    return other instanceof TextMateState && other.stack === this.stack
  }
}

/* -------------------------------------------------------------------------- */
/* Scope → Monaco token type mapping                                          */
/* -------------------------------------------------------------------------- */

const SCOPE_RULES: [RegExp, string][] = [
  [/^comment/, 'comment'],
  [/^string\.regexp|^string\.quoted\.regexp/, 'regexp'],
  [/^string\.escape|^constant\.character\.escape/, 'string.escape'],
  [/^string/, 'string'],
  [/^constant\.numeric|^constant\.integer|^constant\.float|^constant\.hex/, 'number'],
  [/^constant\.character/, 'number'],
  [/^constant\.language|^constant\.boolean|^constant\.null/, 'constant'],
  [/^constant\.other|^support\.constant|^variable\.language/, 'constant'],
  [/^keyword\.operator/, 'operator'],
  [/^keyword|^storage/, 'keyword'],
  [/^entity\.name\.function|^support\.function|^variable\.function|^meta\.function/, 'function'],
  [
    /^entity\.name\.(type|class|interface|enum|struct|trait|union)|^support\.(type|class)|^entity\.name\.namespace|^entity\.name\.module/,
    'type',
  ],
  [/^entity\.other\.attribute-name|^entity\.other\.attribute/, 'attribute.name'],
  [/^entity\.name\.tag|^meta\.tag/, 'tag'],
  [/^entity\.name\.label/, 'label'],
  [/^entity\.name/, 'variable'],
  [/^variable|^support\.variable/, 'variable'],
  [/^punctuation|^delimiter|^meta\.brace/, 'delimiter'],
  [/^operator/, 'operator'],
  [/^invalid/, 'invalid'],
  [/^markup\.heading/, 'markdown.heading'],
  [/^markup\.bold/, 'markdown.bold'],
  [/^markup\.italic/, 'markdown.italic'],
  [/^markup\.quote/, 'markdown.quote'],
  [/^markup\.inline\.raw|^markup\.raw/, 'markdown.inline'],
  [/^markup\.underline/, 'markdown.underline'],
  [/^meta\.object-literal\.key|^meta\.object\.key|^meta\.mapping\.key/, 'variable'],
]

function tokenTypeForScopes(scopes: readonly string[]): string {
  // The most specific scope is the last one; walk outwards until a rule hits.
  for (let index = scopes.length - 1; index >= 0; index -= 1) {
    const scope = scopes[index]
    if (!scope) continue
    const normalized = scope.replace(/^(source|text)\.[^.]+$/, '')
    if (!normalized) continue
    for (const [pattern, type] of SCOPE_RULES) {
      if (pattern.test(normalized)) return type
    }
  }
  return ''
}

export function disposeGrammarProviders(): void {
  generation += 1
  for (const disposable of providers.values()) {
    try {
      disposable.dispose()
    } catch {
      /* ignore */
    }
  }
  providers.clear()
}
