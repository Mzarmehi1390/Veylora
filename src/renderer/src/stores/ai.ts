import { create } from 'zustand'
import type { AiChatMessage } from '@shared/types'
import { useSettingsStore } from './settings'
import { getActiveEditor, getSelectedText, replaceSelection } from '../monaco/editor-ref'
import { pathForModel } from '../monaco/model-registry'
import { notify } from './notifications'

export interface AiMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  streaming?: boolean
  error?: boolean
}

interface AiStore {
  messages: AiMessage[]
  streaming: boolean
  activeRequest: string | null
  send(prompt: string): void
  explainSelection(): void
  refactorSelection(): void
  generateTests(): void
  applyCode(message: AiMessage): void
  stop(): void
  clear(): void
}

const SYSTEM_PROMPT =
  'You are Veylora, an expert coding assistant embedded in a desktop code editor. ' +
  'Give precise, production-quality answers. Use fenced code blocks with language tags. ' +
  'When you change code, show the complete replacement in a single code block. ' +
  'Be concise, prefer modern best practices, and avoid unnecessary preamble.'

export const useAiStore = create<AiStore>((set, get) => ({
  messages: [],
  streaming: false,
  activeRequest: null,

  send(prompt) {
    const text = prompt.trim()
    if (!text || get().streaming) return
    const settings = useSettingsStore.getState().settings
    if (settings.ai.provider === 'none') {
      notify.warning('Configure an AI provider in Settings before chatting.', 'Veylora AI')
      return
    }

    const editor = getActiveEditor()
    const model = editor?.getModel()
    const language = model?.getLanguageId()
    const filePath =
      (model ? pathForModel(model) : null) ?? (model?.uri.scheme === 'file' ? model.uri.fsPath : undefined)
    const selection = getSelectedText()
    const contextLines = selection
      ? `Selected code${filePath ? ` from ${filePath}` : ''}:\n\`\`\`${language ?? ''}\n${selection}\n\`\`\``
      : ''

    const userMessage: AiMessage = { id: `m_${Date.now()}_u`, role: 'user', content: text }
    const assistantId = `m_${Date.now()}_a`
    const history: AiChatMessage[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      ...(contextLines ? [{ role: 'user' as const, content: contextLines }] : []),
      ...get().messages.slice(-12).map((message) => ({
        role: message.role,
        content: message.content,
      })),
      { role: 'user', content: text },
    ]

    set({
      messages: [...get().messages, userMessage, { id: assistantId, role: 'assistant', content: '', streaming: true }],
      streaming: true,
      activeRequest: assistantId,
    })

    window.veylora.ai.start({ id: assistantId, messages: history })
  },

  explainSelection() {
    const selected = getSelectedText()
    if (!selected) {
      notify.info('Select some code first, then ask Veylora to explain it.', 'Veylora AI')
      return
    }
    get().send('Explain the following code clearly. Point out important design decisions and any risks.')
  },

  refactorSelection() {
    const selected = getSelectedText()
    if (!selected) {
      notify.info('Select some code first, then ask Veylora to refactor it.', 'Veylora AI')
      return
    }
    get().send(
      'Refactor this code for readability, correctness and performance without changing its behaviour. Return the full replacement in one code block.',
    )
  },

  generateTests() {
    get().send('Generate thorough automated tests for the code in context. Include edge cases.')
  },

  applyCode(message) {
    const blocks = [...message.content.matchAll(/```[\w+#.-]*\n([\s\S]*?)```/g)]
    if (blocks.length === 0) {
      notify.info('No code block found in that response.', 'Veylora AI')
      return
    }
    const code = blocks[blocks.length - 1][1].replace(/\n$/, '')
    replaceSelection(code)
    notify.success('Code applied to the editor.', 'Veylora AI')
  },

  stop() {
    const id = get().activeRequest
    if (id) window.veylora.ai.abort(id)
    set({
      streaming: false,
      activeRequest: null,
      messages: get().messages.map((message) =>
        message.id === id ? { ...message, streaming: false } : message,
      ),
    })
  },

  clear() {
    set({ messages: [], streaming: false, activeRequest: null })
  },
}))

window.veylora.ai.onChunk((id, chunk) => {
  useAiStore.setState({
    messages: useAiStore.getState().messages.map((message) =>
      message.id === id ? { ...message, content: message.content + chunk } : message,
    ),
  })
})

window.veylora.ai.onDone((id) => {
  useAiStore.setState({
    streaming: false,
    activeRequest: null,
    messages: useAiStore.getState().messages.map((message) =>
      message.id === id ? { ...message, streaming: false } : message,
    ),
  })
})

window.veylora.ai.onError((id, message) => {
  useAiStore.setState({
    streaming: false,
    activeRequest: null,
    messages: useAiStore.getState().messages.map((item) =>
      item.id === id
        ? {
            ...item,
            streaming: false,
            error: true,
            content: `${item.content}\n\n**Error:** ${message}`.trim(),
          }
        : item,
    ),
  })
})
