import type { Settings } from './types'

export const DEFAULT_SETTINGS: Settings = {
  theme: 'veylora-dark',
  extensionTheme: '',
  fontSize: 14,
  fontFamily: "'Cascadia Code', 'JetBrains Mono', 'Fira Code', Consolas, 'Courier New', monospace",
  fontLigatures: true,
  lineHeight: 1.65,
  tabSize: 2,
  insertSpaces: true,
  wordWrap: false,
  minimap: true,
  smoothScrolling: true,
  cursorBlinking: 'smooth',
  bracketPairColorization: true,
  renderWhitespace: 'selection',
  autoSave: 'off',
  autoSaveDelay: 1000,
  formatOnSave: false,
  trimTrailingWhitespace: false,
  insertFinalNewline: false,
  terminalFontSize: 13,
  terminalFontFamily: "'Cascadia Code', 'JetBrains Mono', Consolas, monospace",
  terminalCursorBlink: true,
  terminalScrollback: 5000,
  autoReveal: true,
  confirmDelete: true,
  explorerExclude: [],
  searchExclude: ['node_modules', '.git', 'dist', 'build', 'out', '.next', 'coverage', '.cache'],
  wordBasedSuggestions: true,
  breadcrumbs: true,
  stickyScroll: true,
  ai: {
    provider: 'none',
    endpoint: 'http://127.0.0.1:11434',
    model: 'qwen2.5-coder:7b',
    apiKey: '',
    temperature: 0.2,
    inlineCompletions: true,
  },
  lsp: {
    enabled: true,
    servers: [],
  },
}

export const EDITOR_FONT_STACK =
  "'Cascadia Code', 'JetBrains Mono', 'Fira Code', Consolas, 'Courier New', monospace"
