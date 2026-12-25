import { monaco } from '../monaco/runtime'
import type * as Monaco from 'monaco-editor'
import { useSettingsStore } from '../stores/settings'

let counter = 0

export function registerAiInlineCompletions(): Monaco.IDisposable {
  return monaco.languages.registerInlineCompletionsProvider('*', {
    async provideInlineCompletions(model, position, _context, token) {
      const settings = useSettingsStore.getState().settings
      if (settings.ai.provider === 'none' || !settings.ai.inlineCompletions) {
        return { items: [] }
      }

      // Short debounce so typing stays responsive; Monaco cancels superseded requests.
      await new Promise((resolve) => setTimeout(resolve, 250))
      if (token.isCancellationRequested) return { items: [] }

      const startLine = Math.max(1, position.lineNumber - 8)
      const endLine = Math.min(model.getLineCount(), position.lineNumber + 4)
      const prefix = model.getValueInRange({
        startLineNumber: startLine,
        startColumn: 1,
        endLineNumber: position.lineNumber,
        endColumn: position.column,
      })
      const suffix = model.getValueInRange({
        startLineNumber: position.lineNumber,
        startColumn: position.column,
        endLineNumber: endLine,
        endColumn: model.getLineMaxColumn(endLine),
      })

      // Skip empty/whitespace-only lines to avoid noise.
      if (!prefix.trim() && !suffix.trim()) return { items: [] }

      const id = `inline_${++counter}`
      let buffer = ''

      return new Promise((resolve) => {
        const unsubChunk = window.veylora.ai.onChunk((rid, chunk) => {
          if (rid !== id) return
          buffer += chunk
        })
        const unsubDone = window.veylora.ai.onDone((rid) => {
          if (rid !== id) return
          cleanup()
          if (token.isCancellationRequested) {
            resolve({ items: [] })
            return
          }
          const text = buffer.replace(/\r/g, '')
          if (!text.trim()) {
            resolve({ items: [] })
            return
          }
          resolve({
            items: [
              {
                insertText: text,
                range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column),
              },
            ],
          })
        })
        const unsubError = window.veylora.ai.onError((rid) => {
          if (rid !== id) return
          cleanup()
          resolve({ items: [] })
        })
        const cleanup = (): void => {
          unsubChunk()
          unsubDone()
          unsubError()
        }
        token.onCancellationRequested(() => {
          window.veylora.ai.abort(id)
          cleanup()
          resolve({ items: [] })
        })
        window.veylora.ai.start({
          id,
          messages: [
            {
              role: 'system',
              content:
                'You are a code completion engine. Given the prefix and suffix, output ONLY the code to insert at the cursor. No explanation, no markdown, no backticks. Complete the current line or a few lines and stop at a natural point.',
            },
            {
              role: 'user',
              content: `Language: ${model.getLanguageId()}\nPrefix:\n${prefix}\nSuffix:\n${suffix}\n\nCompletion:`,
            },
          ],
        })
      })
    },
    disposeInlineCompletions() {
      /* no-op */
    },
  })
}