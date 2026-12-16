import * as monaco from 'monaco-editor'
import editorWorker from 'monaco-editor/editor/editor.worker?worker'
import jsonWorker from 'monaco-editor/language/json/json.worker?worker'
import cssWorker from 'monaco-editor/language/css/css.worker?worker'
import htmlWorker from 'monaco-editor/language/html/html.worker?worker'
import tsWorker from 'monaco-editor/language/typescript/ts.worker?worker'

;(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker(_workerId: string, label: string) {
    if (label === 'json') return new jsonWorker()
    if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker()
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker()
    if (label === 'typescript' || label === 'javascript') return new tsWorker()
    return new editorWorker()
  },
}

export { monaco }

export function setupMonaco(): void {
  defineThemes()
  configureTypeScript()
  configureJson()
}

function defineThemes(): void {
  monaco.editor.defineTheme('veylora-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '6b7385', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'c792ea' },
      { token: 'keyword.control', foreground: 'c792ea' },
      { token: 'string', foreground: '9ece6a' },
      { token: 'string.escape', foreground: 'f78c6c' },
      { token: 'number', foreground: 'f78c6c' },
      { token: 'regexp', foreground: '89ddff' },
      { token: 'type', foreground: '82aaff' },
      { token: 'type.identifier', foreground: '82aaff' },
      { token: 'function', foreground: '82aaff' },
      { token: 'variable', foreground: 'd7dce5' },
      { token: 'variable.parameter', foreground: 'e0af68' },
      { token: 'operator', foreground: '89ddff' },
      { token: 'delimiter', foreground: '8b93a5' },
      { token: 'tag', foreground: 'f07178' },
      { token: 'attribute.name', foreground: 'c792ea' },
      { token: 'attribute.value', foreground: '9ece6a' },
      { token: 'constant', foreground: 'ff9e64' },
      { token: 'namespace', foreground: '82aaff' },
      { token: 'class', foreground: 'ffcb6b' },
      { token: 'interface', foreground: 'ffcb6b' },
      { token: 'enum', foreground: 'ffcb6b' },
      { token: 'typeParameter', foreground: 'ffcb6b' },
      { token: 'decorator', foreground: 'ffcb6b' },
      { token: 'invalid', foreground: 'f87171' },
      { token: 'markdown.heading', foreground: 'a78bfa', fontStyle: 'bold' },
      { token: 'markdown.bold', fontStyle: 'bold' },
      { token: 'markdown.italic', fontStyle: 'italic' },
    ],
    colors: {
      'editor.background': '#13161f',
      'editor.foreground': '#d7dce5',
      'editorLineNumber.foreground': '#454d5f',
      'editorLineNumber.activeForeground': '#c3cad8',
      'editorCursor.foreground': '#a78bfa',
      'editor.selectionBackground': '#3b3a63',
      'editor.inactiveSelectionBackground': '#2a2945',
      'editor.selectionHighlightBackground': '#3b3a6355',
      'editor.wordHighlightBackground': '#8b5cf633',
      'editor.wordHighlightStrongBackground': '#22d3ee33',
      'editor.findMatchBackground': '#8b5cf655',
      'editor.findMatchHighlightBackground': '#22d3ee33',
      'editor.lineHighlightBackground': '#1a1e2a',
      'editor.lineHighlightBorder': '#00000000',
      'editorIndentGuide.background1': '#232a38',
      'editorIndentGuide.activeBackground1': '#3a4356',
      'editorBracketMatch.background': '#8b5cf633',
      'editorBracketMatch.border': '#8b5cf6',
      'editorGutter.background': '#13161f',
      'editorGutter.modifiedBackground': '#22d3ee88',
      'editorGutter.addedBackground': '#34d39988',
      'editorGutter.deletedBackground': '#f8717188',
      'editorWidget.background': '#0f1219',
      'editorWidget.border': '#2b3243',
      'editorWidget.foreground': '#d7dce5',
      'editorSuggestWidget.background': '#0f1219',
      'editorSuggestWidget.border': '#2b3243',
      'editorSuggestWidget.selectedBackground': '#222836',
      'editorSuggestWidget.highlightForeground': '#a78bfa',
      'editorHoverWidget.background': '#0f1219',
      'editorHoverWidget.border': '#2b3243',
      'editorLightBulb.foreground': '#fbbf24',
      'editorError.foreground': '#f87171',
      'editorWarning.foreground': '#fbbf24',
      'editorInfo.foreground': '#60a5fa',
      'editorOverviewRuler.border': '#00000000',
      'minimap.background': '#13161f',
      'minimapSlider.background': '#ffffff0a',
      'minimapSlider.hoverBackground': '#ffffff12',
      'scrollbarSlider.background': '#ffffff10',
      'scrollbarSlider.hoverBackground': '#ffffff1c',
      'scrollbarSlider.activeBackground': '#ffffff26',
      'editorStickyScroll.background': '#171b25',
      'editorStickyScrollHover.background': '#1f2532',
      'breadcrumb.foreground': '#8b93a5',
      'breadcrumb.focusForeground': '#d7dce5',
      'breadcrumb.activeSelectionForeground': '#a78bfa',
      'editorLink.activeForeground': '#22d3ee',
      'editorCodeLens.foreground': '#626b80',
      'editorInlayHint.foreground': '#626b80',
      'editorInlayHint.background': '#00000000',
      'editorGhostText.foreground': '#4b5263',
      'editorWhitespace.foreground': '#2b3243',
      'editorRuler.foreground': '#232a38',
    },
  })

  monaco.editor.defineTheme('veylora-midnight', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '5f7d8c', fontStyle: 'italic' },
      { token: 'keyword', foreground: '7dd3fc' },
      { token: 'string', foreground: '6ee7b7' },
      { token: 'number', foreground: 'fbbf24' },
      { token: 'type', foreground: '93c5fd' },
      { token: 'function', foreground: '7dd3fc' },
      { token: 'operator', foreground: '67e8f9' },
      { token: 'tag', foreground: 'fb7185' },
      { token: 'variable.parameter', foreground: 'fcd34d' },
      { token: 'constant', foreground: 'fbbf24' },
    ],
    colors: {
      'editor.background': '#0b1a26',
      'editor.foreground': '#d3e4ef',
      'editorLineNumber.foreground': '#3b5a6b',
      'editorLineNumber.activeForeground': '#b6d4e4',
      'editorCursor.foreground': '#38bdf8',
      'editor.selectionBackground': '#144a63',
      'editor.inactiveSelectionBackground': '#0f3547',
      'editor.lineHighlightBackground': '#102433',
      'editorIndentGuide.background1': '#143142',
      'editorIndentGuide.activeBackground1': '#1f4a63',
      'editorWidget.background': '#08141e',
      'editorWidget.border': '#1f435a',
      'editorSuggestWidget.selectedBackground': '#143142',
      'editorHoverWidget.background': '#08141e',
      'minimap.background': '#0b1a26',
      'editorGutter.background': '#0b1a26',
      'scrollbarSlider.background': '#ffffff10',
      'scrollbarSlider.hoverBackground': '#ffffff1c',
    },
  })

  monaco.editor.defineTheme('veylora-light', {
    base: 'vs',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '8a94a6', fontStyle: 'italic' },
      { token: 'keyword', foreground: '7c3aed' },
      { token: 'string', foreground: '047857' },
      { token: 'number', foreground: 'b45309' },
      { token: 'type', foreground: '1d4ed8' },
      { token: 'function', foreground: '1d4ed8' },
      { token: 'tag', foreground: 'be123c' },
      { token: 'variable.parameter', foreground: 'b45309' },
      { token: 'operator', foreground: '0891b2' },
      { token: 'constant', foreground: 'c2410c' },
    ],
    colors: {
      'editor.background': '#ffffff',
      'editor.foreground': '#202733',
      'editorLineNumber.foreground': '#b3bbc8',
      'editorLineNumber.activeForeground': '#4b5563',
      'editorCursor.foreground': '#6d28d9',
      'editor.selectionBackground': '#c4b5fd66',
      'editor.inactiveSelectionBackground': '#ddd6fe55',
      'editor.lineHighlightBackground': '#f6f5fb',
      'editorIndentGuide.background1': '#e5e7eb',
      'editorIndentGuide.activeBackground1': '#c7cbd4',
      'editorWidget.background': '#ffffff',
      'editorWidget.border': '#c3cad5',
      'editorSuggestWidget.selectedBackground': '#ede9fe',
      'editorHoverWidget.background': '#ffffff',
      'minimap.background': '#ffffff',
      'editorGutter.background': '#ffffff',
      'scrollbarSlider.background': '#1f29371c',
      'scrollbarSlider.hoverBackground': '#1f293730',
      'editorStickyScroll.background': '#f7f8fa',
    },
  })

  monaco.editor.defineTheme('veylora-contrast', {
    base: 'hc-black',
    inherit: true,
    rules: [
      { token: 'comment', foreground: 'b0b0b0', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'f2c744' },
      { token: 'string', foreground: '7ee787' },
      { token: 'number', foreground: 'ffa657' },
      { token: 'type', foreground: '79c0ff' },
      { token: 'function', foreground: '79c0ff' },
    ],
    colors: {
      'editor.background': '#000000',
      'editor.foreground': '#ffffff',
      'editorLineNumber.foreground': '#7a7a7a',
      'editorLineNumber.activeForeground': '#ffffff',
      'editorCursor.foreground': '#f2c744',
      'editor.selectionBackground': '#f2c74444',
      'editor.lineHighlightBackground': '#111111',
      'editorIndentGuide.background1': '#333333',
      'editorIndentGuide.activeBackground1': '#666666',
      'editorWidget.background': '#000000',
      'editorWidget.border': '#7a7a7a',
      'editorSuggestWidget.selectedBackground': '#2a2a2a',
      'editorHoverWidget.background': '#000000',
      'minimap.background': '#000000',
      'editorGutter.background': '#000000',
    },
  })
}

function configureTypeScript(): void {
  const shared = {
    target: monaco.typescript.ScriptTarget.ESNext,
    module: monaco.typescript.ModuleKind.ESNext,
    moduleResolution: monaco.typescript.ModuleResolutionKind.NodeJs,
    allowNonTsExtensions: true,
    allowJs: true,
    checkJs: false,
    esModuleInterop: true,
    allowSyntheticDefaultImports: true,
    resolveJsonModule: true,
    jsx: monaco.typescript.JsxEmit.ReactJSX,
    strict: false,
    noEmit: true,
    skipLibCheck: true,
  }
  monaco.typescript.typescriptDefaults.setCompilerOptions({
    ...shared,
    allowJs: false,
    checkJs: false,
  })
  monaco.typescript.javascriptDefaults.setCompilerOptions(shared)
  monaco.typescript.typescriptDefaults.setEagerModelSync(true)
  monaco.typescript.javascriptDefaults.setEagerModelSync(true)
  monaco.typescript.typescriptDefaults.setDiagnosticsOptions({
    noSemanticValidation: false,
    noSyntaxValidation: false,
    noSuggestionDiagnostics: false,
  })
  monaco.typescript.javascriptDefaults.setDiagnosticsOptions({
    noSemanticValidation: false,
    noSyntaxValidation: false,
    noSuggestionDiagnostics: false,
  })
}

function configureJson(): void {
  monaco.json.jsonDefaults.setDiagnosticsOptions({
    validate: true,
    allowComments: true,
    trailingCommas: 'ignore',
    schemas: [],
    enableSchemaRequest: false,
  })
}
