/** Document change notifications forwarded to the extension host. */
export function notifyDocument(
  type: 'save' | 'change' | 'active' | 'close',
  path: string | null | undefined,
  languageId?: string,
  text?: string,
): void {
  if (!path) return
  if (text !== undefined && text.length > 600_000) {
    window.veylora.extensions.notify({ type, path, languageId })
    return
  }
  window.veylora.extensions.notify({ type, path, languageId, text })
}
