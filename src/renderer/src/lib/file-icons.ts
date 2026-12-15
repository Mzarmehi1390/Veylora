export interface FileVisual {
  icon: string
  color: string
}

const BY_EXTENSION: Record<string, FileVisual> = {
  ts: { icon: 'codicon-file-code', color: '#3178c6' },
  mts: { icon: 'codicon-file-code', color: '#3178c6' },
  cts: { icon: 'codicon-file-code', color: '#3178c6' },
  tsx: { icon: 'codicon-file-code', color: '#61dafb' },
  js: { icon: 'codicon-file-code', color: '#e2c541' },
  mjs: { icon: 'codicon-file-code', color: '#e2c541' },
  cjs: { icon: 'codicon-file-code', color: '#e2c541' },
  jsx: { icon: 'codicon-file-code', color: '#61dafb' },
  json: { icon: 'codicon-json', color: '#e2c541' },
  jsonc: { icon: 'codicon-json', color: '#e2c541' },
  html: { icon: 'codicon-code', color: '#e44d26' },
  htm: { icon: 'codicon-code', color: '#e44d26' },
  css: { icon: 'codicon-symbol-color', color: '#42a5f5' },
  scss: { icon: 'codicon-symbol-color', color: '#ec407a' },
  less: { icon: 'codicon-symbol-color', color: '#42a5f5' },
  md: { icon: 'codicon-markdown', color: '#8ab4f8' },
  markdown: { icon: 'codicon-markdown', color: '#8ab4f8' },
  mdx: { icon: 'codicon-markdown', color: '#8ab4f8' },
  py: { icon: 'codicon-file-code', color: '#4b8bbe' },
  rb: { icon: 'codicon-file-code', color: '#e11d48' },
  go: { icon: 'codicon-file-code', color: '#00add8' },
  rs: { icon: 'codicon-file-code', color: '#dea584' },
  java: { icon: 'codicon-file-code', color: '#e76f00' },
  kt: { icon: 'codicon-file-code', color: '#a97bff' },
  c: { icon: 'codicon-file-code', color: '#659ad2' },
  h: { icon: 'codicon-file-code', color: '#659ad2' },
  cpp: { icon: 'codicon-file-code', color: '#659ad2' },
  cc: { icon: 'codicon-file-code', color: '#659ad2' },
  cs: { icon: 'codicon-file-code', color: '#68217a' },
  php: { icon: 'codicon-file-code', color: '#777bb4' },
  swift: { icon: 'codicon-file-code', color: '#f05138' },
  sh: { icon: 'codicon-terminal', color: '#89e051' },
  bash: { icon: 'codicon-terminal', color: '#89e051' },
  zsh: { icon: 'codicon-terminal', color: '#89e051' },
  ps1: { icon: 'codicon-terminal', color: '#5391fe' },
  bat: { icon: 'codicon-terminal', color: '#c1f12e' },
  cmd: { icon: 'codicon-terminal', color: '#c1f12e' },
  yml: { icon: 'codicon-settings', color: '#cb171e' },
  yaml: { icon: 'codicon-settings', color: '#cb171e' },
  toml: { icon: 'codicon-settings', color: '#9c4121' },
  xml: { icon: 'codicon-code', color: '#f1662a' },
  svg: { icon: 'codicon-file-media', color: '#ffb13b' },
  png: { icon: 'codicon-file-media', color: '#a855f7' },
  jpg: { icon: 'codicon-file-media', color: '#a855f7' },
  jpeg: { icon: 'codicon-file-media', color: '#a855f7' },
  gif: { icon: 'codicon-file-media', color: '#a855f7' },
  webp: { icon: 'codicon-file-media', color: '#a855f7' },
  ico: { icon: 'codicon-file-media', color: '#a855f7' },
  pdf: { icon: 'codicon-file-pdf', color: '#f87171' },
  zip: { icon: 'codicon-file-zip', color: '#d29922' },
  gz: { icon: 'codicon-file-zip', color: '#d29922' },
  tar: { icon: 'codicon-file-zip', color: '#d29922' },
  lock: { icon: 'codicon-lock', color: '#d29922' },
  sql: { icon: 'codicon-database', color: '#60a5fa' },
  graphql: { icon: 'codicon-symbol-structure', color: '#e535ab' },
  gql: { icon: 'codicon-symbol-structure', color: '#e535ab' },
  txt: { icon: 'codicon-file-text', color: '#8b93a5' },
  log: { icon: 'codicon-file-text', color: '#8b93a5' },
  env: { icon: 'codicon-settings', color: '#e2c541' },
  dockerfile: { icon: 'codicon-server-process', color: '#2496ed' },
  makefile: { icon: 'codicon-tools', color: '#6d8086' },
}

export function fileVisual(name: string, isDirectory = false, expanded = false): FileVisual {
  if (isDirectory) {
    return {
      icon: expanded ? 'codicon-folder-opened' : 'codicon-folder',
      color: expanded ? '#a78bfa' : '#8b9bb4',
    }
  }
  const lower = name.toLowerCase()
  if (lower === 'dockerfile') return BY_EXTENSION.dockerfile
  if (lower === 'makefile') return BY_EXTENSION.makefile
  if (lower.startsWith('.env')) return BY_EXTENSION.env
  if (lower === '.gitignore' || lower === '.gitattributes' || lower === '.npmignore') {
    return { icon: 'codicon-git-branch', color: '#f07178' }
  }
  if (lower === 'package.json' || lower === 'package-lock.json') return { icon: 'codicon-package', color: '#e2c541' }
  if (lower === 'tsconfig.json' || lower.startsWith('tsconfig.')) return { icon: 'codicon-json', color: '#3178c6' }
  const dot = lower.lastIndexOf('.')
  if (dot === -1) return { icon: 'codicon-file', color: '#8b93a5' }
  return BY_EXTENSION[lower.slice(dot + 1)] ?? { icon: 'codicon-file', color: '#8b93a5' }
}
