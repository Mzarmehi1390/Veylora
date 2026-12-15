export const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescript',
  json: 'json',
  jsonc: 'json',
  json5: 'json',
  html: 'html',
  htm: 'html',
  vue: 'html',
  svelte: 'html',
  css: 'css',
  scss: 'scss',
  less: 'less',
  md: 'markdown',
  markdown: 'markdown',
  mdx: 'markdown',
  py: 'python',
  rb: 'ruby',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  php: 'php',
  swift: 'swift',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  ps1: 'powershell',
  psm1: 'powershell',
  bat: 'bat',
  cmd: 'bat',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  conf: 'ini',
  xml: 'xml',
  svg: 'xml',
  sql: 'sql',
  graphql: 'graphql',
  gql: 'graphql',
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  r: 'r',
  lua: 'lua',
  dart: 'dart',
  ex: 'elixir',
  exs: 'elixir',
  erl: 'erlang',
  hs: 'haskell',
  scala: 'scala',
  clj: 'clojure',
  tex: 'latex',
  txt: 'plaintext',
  log: 'plaintext',
  env: 'ini',
  gitignore: 'plaintext',
  editorconfig: 'ini',
  sol: 'solidity',
  zig: 'zig',
  nim: 'nim',
  tf: 'hcl',
  hcl: 'hcl',
  proto: 'proto',
  cmake: 'cmake',
  gradle: 'groovy',
  groovy: 'groovy',
  pl: 'perl',
  v: 'verilog',
  asm: 'asm',
  s: 'asm',
}

const EXTENSION_EXTENSION_MAP = new Map<string, string>()
const EXTENSION_FILENAME_MAP = new Map<string, string>()

export function registerExtensionLanguages(
  languages: { id: string; aliases?: string[]; extensions?: string[]; filenames?: string[] }[],
): void {
  for (const language of languages) {
    const id = language.id
    if (language.aliases?.[0]) LANGUAGE_NAMES[id] = language.aliases[0]
    else if (!LANGUAGE_NAMES[id]) LANGUAGE_NAMES[id] = id
    for (const extension of language.extensions ?? []) {
      EXTENSION_EXTENSION_MAP.set(extension.replace(/^\./, '').toLowerCase(), id)
    }
    for (const filename of language.filenames ?? []) {
      EXTENSION_FILENAME_MAP.set(filename.toLowerCase(), id)
    }
  }
}

export function languageForPath(path: string): string {
  const name = path.replace(/\\/g, '/').split('/').pop() ?? path
  const lower = name.toLowerCase()
  const byFilename = EXTENSION_FILENAME_MAP.get(lower)
  if (byFilename) return byFilename
  if (lower === 'dockerfile' || lower === 'containerfile') return 'dockerfile'
  if (lower === 'makefile' || lower === 'gnumakefile') return 'makefile'
  if (lower === '.gitignore' || lower === '.gitattributes' || lower === '.npmignore') return 'plaintext'
  if (lower === '.env' || lower.startsWith('.env.')) return 'ini'
  const dot = lower.lastIndexOf('.')
  if (dot === -1) return 'plaintext'
  const ext = lower.slice(dot + 1)
  return EXTENSION_EXTENSION_MAP.get(ext) ?? LANGUAGE_BY_EXTENSION[ext] ?? 'plaintext'
}

export const LANGUAGE_NAMES: Record<string, string> = {
  plaintext: 'Plain Text',
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  json: 'JSON',
  html: 'HTML',
  css: 'CSS',
  scss: 'SCSS',
  less: 'Less',
  markdown: 'Markdown',
  python: 'Python',
  ruby: 'Ruby',
  go: 'Go',
  rust: 'Rust',
  java: 'Java',
  kotlin: 'Kotlin',
  c: 'C',
  cpp: 'C++',
  csharp: 'C#',
  php: 'PHP',
  swift: 'Swift',
  shell: 'Shell Script',
  powershell: 'PowerShell',
  bat: 'Batch',
  yaml: 'YAML',
  ini: 'INI',
  xml: 'XML',
  sql: 'SQL',
  graphql: 'GraphQL',
  dockerfile: 'Dockerfile',
  makefile: 'Makefile',
  dockercompose: 'Docker Compose',
  r: 'R',
  lua: 'Lua',
  dart: 'Dart',
  elixir: 'Elixir',
  erlang: 'Erlang',
  haskell: 'Haskell',
  scala: 'Scala',
  clojure: 'Clojure',
  latex: 'LaTeX',
  solidity: 'Solidity',
  zig: 'Zig',
  nim: 'Nim',
  hcl: 'HCL',
  proto: 'Protocol Buffers',
  cmake: 'CMake',
  groovy: 'Groovy',
  perl: 'Perl',
  verilog: 'Verilog',
  asm: 'Assembly',
}
