import type { WebContents } from 'electron'
import type { AiRequest, Settings } from '../../shared/types'

export class AiService {
  private controllers = new Map<string, AbortController>()

  start(request: AiRequest, settings: Settings, sender: WebContents): void {
    const controller = new AbortController()
    this.controllers.set(request.id, controller)

    void this.run(request, settings, sender, controller.signal)
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        const message = error instanceof Error ? error.message : String(error)
        if (!sender.isDestroyed()) sender.send('ai:error', request.id, message)
      })
      .finally(() => {
        this.controllers.delete(request.id)
      })
  }

  abort(id: string): void {
    this.controllers.get(id)?.abort()
    this.controllers.delete(id)
  }

  private async run(
    request: AiRequest,
    settings: Settings,
    sender: WebContents,
    signal: AbortSignal,
  ): Promise<void> {
    const { provider, endpoint, model, apiKey, temperature } = settings.ai
    if (provider === 'none') {
      throw new Error('AI is not configured. Open Settings to choose Ollama or an OpenAI-compatible endpoint.')
    }

    const send = (text: string): void => {
      if (!text || sender.isDestroyed()) return
      sender.send('ai:chunk', request.id, text)
    }

    if (provider === 'ollama') {
      const base = endpoint.replace(/\/+$/, '')
      const response = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: request.messages,
          stream: true,
          options: { temperature },
        }),
        signal,
      })
      if (!response.ok || !response.body) {
        throw new Error(`Ollama request failed (${response.status}): ${await response.text()}`)
      }
      await readNdjson(response.body, (obj) => {
        const content = (obj as { message?: { content?: string } }).message?.content
        if (content) send(content)
      }, signal)
    } else {
      const base = endpoint.replace(/\/+$/, '')
      const url = /\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          model,
          messages: request.messages,
          stream: true,
          temperature,
        }),
        signal,
      })
      if (!response.ok || !response.body) {
        throw new Error(`AI request failed (${response.status}): ${await response.text()}`)
      }
      await readSse(response.body, (payload) => {
        try {
          const parsed = JSON.parse(payload) as {
            choices?: { delta?: { content?: string } }[]
          }
          const content = parsed.choices?.[0]?.delta?.content
          if (content) send(content)
        } catch {
          /* Ignore malformed keep-alive frames. */
        }
      }, signal)
    }

    if (!sender.isDestroyed()) sender.send('ai:done', request.id)
  }
}

async function readNdjson(
  body: ReadableStream<Uint8Array>,
  onObject: (value: unknown) => void,
  signal: AbortSignal,
): Promise<void> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    if (signal.aborted) {
      await reader.cancel().catch(() => undefined)
      return
    }
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let index: number
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (!line) continue
      try {
        onObject(JSON.parse(line))
      } catch {
        /* Ignore partial frames. */
      }
    }
  }
}

async function readSse(
  body: ReadableStream<Uint8Array>,
  onData: (payload: string) => void,
  signal: AbortSignal,
): Promise<void> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    if (signal.aborted) {
      await reader.cancel().catch(() => undefined)
      return
    }
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let index: number
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (!line.startsWith('data:')) continue
      const payload = line.slice(5).trim()
      if (!payload || payload === '[DONE]') continue
      onData(payload)
    }
  }
}
