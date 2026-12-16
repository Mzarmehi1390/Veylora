import { useEffect, useRef, useState } from 'react'
import { useAiStore, type AiMessage } from '../stores/ai'
import { useLayoutStore } from '../stores/layout'
import { useSettingsStore } from '../stores/settings'
import { Icon } from './Icon'

export function AiView() {
  const messages = useAiStore((state) => state.messages)
  const streaming = useAiStore((state) => state.streaming)
  const send = useAiStore((state) => state.send)
  const stop = useAiStore((state) => state.stop)
  const clear = useAiStore((state) => state.clear)
  const explain = useAiStore((state) => state.explainSelection)
  const refactor = useAiStore((state) => state.refactorSelection)
  const tests = useAiStore((state) => state.generateTests)
  const applyCode = useAiStore((state) => state.applyCode)
  const settings = useSettingsStore((state) => state.settings)
  const [input, setInput] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const configured = settings.ai.provider !== 'none'

  useEffect(() => {
    const element = listRef.current
    if (!element) return
    element.scrollTop = element.scrollHeight
  }, [messages])

  useEffect(() => {
    const element = inputRef.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(120, element.scrollHeight)}px`
  }, [input])

  const submit = (): void => {
    const text = input.trim()
    if (!text || streaming) return
    send(text)
    setInput('')
  }

  return (
    <div className="ai-view">
      <div className="ai-header">
        <Icon name="codicon-sparkle" style={{ color: 'var(--accent-strong)' }} />
        <span>Veylora AI</span>
        <button
          className="model"
          title="AI settings"
          onClick={() => useLayoutStore.getState().setSidebarView('settings')}
          style={{ background: 'none' }}
        >
          {configured ? `${settings.ai.provider} · ${settings.ai.model}` : 'Not configured'}
        </button>
      </div>

      <div className="ai-messages" ref={listRef}>
        {messages.length === 0 ? (
          <div className="ai-empty">
            <Icon name="codicon-sparkle" />
            {configured ? (
              <>
                Ask about the code you are editing. Select code first, then use a quick action.
                <div style={{ height: 10 }} />
                <div className="ai-quick" style={{ justifyContent: 'center' }}>
                  <button className="ai-chip" onClick={explain}>Explain selection</button>
                  <button className="ai-chip" onClick={refactor}>Refactor selection</button>
                  <button className="ai-chip" onClick={tests}>Generate tests</button>
                </div>
              </>
            ) : (
              <>
                Connect a local Ollama model or any OpenAI-compatible endpoint to unlock Veylora AI.
                <div style={{ height: 12 }} />
                <button
                  className="btn small primary"
                  onClick={() => useLayoutStore.getState().setSidebarView('settings')}
                >
                  <Icon name="codicon-settings-gear" /> Configure AI
                </button>
              </>
            )}
          </div>
        ) : (
          messages.map((message) => (
            <MessageBubble key={message.id} message={message} onApply={() => applyCode(message)} />
          ))
        )}
        {streaming && messages[messages.length - 1]?.content === '' ? (
          <div className="ai-msg assistant faint">Thinking…</div>
        ) : null}
      </div>

      <div className="ai-input-wrap">
        <div className="ai-quick">
          <button className="ai-chip" onClick={explain}>Explain</button>
          <button className="ai-chip" onClick={refactor}>Refactor</button>
          <button className="ai-chip" onClick={tests}>Tests</button>
          <button className="ai-chip" onClick={clear}>Clear</button>
        </div>
        <div className="ai-input-row">
          <textarea
            ref={inputRef}
            className="ai-input"
            placeholder={configured ? 'Ask Veylora about your code…' : 'Configure an AI provider in Settings first'}
            value={input}
            spellCheck={false}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                submit()
              }
            }}
          />
          {streaming ? (
            <button className="ai-send" title="Stop" onClick={stop} style={{ background: 'var(--danger)' }}>
              <Icon name="codicon-debug-stop" />
            </button>
          ) : (
            <button
              className="ai-send"
              title="Send (Enter)"
              disabled={!configured || !input.trim()}
              onClick={submit}
            >
              <Icon name="codicon-send" />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function MessageBubble({ message, onApply }: { message: AiMessage; onApply(): void }) {
  const hasCode = /```[\s\S]*?```/.test(message.content)
  return (
    <div
      className={`ai-msg ${message.role}`}
      style={{
        whiteSpace: 'pre-wrap',
        ...(message.error ? { borderColor: 'var(--danger)' } : {}),
      }}
    >
      <RichText text={message.content} />
      {message.role === 'assistant' && hasCode && !message.streaming ? (
        <div style={{ marginTop: 6 }}>
          <button className="ai-chip" onClick={onApply}>
            Apply last code block
          </button>
        </div>
      ) : null}
    </div>
  )
}

function RichText({ text }: { text: string }) {
  const parts = text.split(/```/)
  return (
    <>
      {parts.map((part, index) => {
        if (index % 2 === 1) {
          const lines = part.split('\n')
          const first = lines[0]?.trim() ?? ''
          const hasLanguage = /^[\w#+.-]+$/.test(first) && lines.length > 1
          const code = hasLanguage ? lines.slice(1).join('\n') : part
          return (
            <pre key={index}>
              <code>{code.replace(/\n$/, '')}</code>
            </pre>
          )
        }
        return <span key={index}>{inline(part)}</span>
      })}
    </>
  )
}

function inline(text: string) {
  const tokens = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g)
  return tokens.map((token, index) => {
    if (token.startsWith('`') && token.endsWith('`') && token.length > 1) {
      return <code key={index}>{token.slice(1, -1)}</code>
    }
    if (token.startsWith('**') && token.endsWith('**') && token.length > 3) {
      return <strong key={index}>{token.slice(2, -2)}</strong>
    }
    return <span key={index}>{token}</span>
  })
}
