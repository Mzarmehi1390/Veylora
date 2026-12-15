import { create } from 'zustand'

interface EditorStatusState {
  line: number
  column: number
  selected: number
  language: string
  eol: 'LF' | 'CRLF'
  indentation: string
  setCursor(line: number, column: number, selected: number): void
  setDocument(language: string, eol: 'LF' | 'CRLF', indentation: string): void
  reset(): void
}

export const useEditorStatusStore = create<EditorStatusState>((set) => ({
  line: 1,
  column: 1,
  selected: 0,
  language: 'Plain Text',
  eol: 'LF',
  indentation: 'Spaces: 2',
  setCursor(line, column, selected) {
    set({ line, column, selected })
  },
  setDocument(language, eol, indentation) {
    set({ language, eol, indentation })
  },
  reset() {
    set({ line: 1, column: 1, selected: 0, language: 'Plain Text', eol: 'LF', indentation: 'Spaces: 2' })
  },
}))
