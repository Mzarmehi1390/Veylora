/**
 * Vendor script: copies real VS Code source files into `vendor/vscode`.
 *
 * Veylora does not re-implement what VS Code already publishes under MIT. Files
 * reachable from the roots in WHITELIST are downloaded verbatim from the pinned
 * VS Code tag, compiled by `npm run vendor:build`, and imported by Veylora as
 * normal modules (`import ... from 'vs/...'`). Only code that does not exist in
 * VS Code (Veylora-specific features) is written by hand inside `src/`.
 *
 * How it works:
 *  1. List the tag's repository tree through the GitHub API (cached).
 *  2. Start from WHITELIST roots and follow relative `import`/`export ... from`
 *     specifiers transitively (dependency closure), so we never hand-maintain
 *     which internal VS Code files are needed.
 *  3. Download every file once into a temp cache, then copy them into
 *     `vendor/vscode/src` with the `src/vs/` prefix stripped.
 *
 * Usage:
 *   npm run vendor:sync              # sync the pinned tag
 *   npm run vendor:sync -- 1.151.0   # sync another tag
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const REPO = 'microsoft/vscode'
const DEFAULT_TAG = '1.150.0'
const tag = process.argv[2] ?? DEFAULT_TAG

const root = path.resolve(import.meta.dirname, '..')
const vendorRoot = path.join(root, 'vendor', 'vscode')
const sourceRoot = path.join(vendorRoot, 'src')
const cacheRoot = path.join(os.tmpdir(), 'veylora-vscode-src')
const filesRoot = path.join(cacheRoot, `${tag}.files`)

/**
 * Root directories and files copied from VS Code. Transitive relative imports
 * are pulled in automatically; this list only names the entry points Veylora
 * consumes directly.
 */
const WHITELIST = [
  // Foundation: URI, Event/Emitter, Disposable, async helpers, paths, strings,
  // maps, comparers, ternary logic, cancellation, VSBuffer, fuzzy scoring, ...
  'src/vs/base/common',
  // Localization entry point used by base/common and platform/common.
  'src/vs/nls.ts',
  // Ambient declarations that VS Code itself relies on (`Timeout`, DOM glue,
  // trusted types, ...). Compiled together with the vendored sources.
  'src/typings',
  // The public `vscode` API surface (ambient `declare module 'vscode'`) that the
  // extension host implementation is typed against.
  'src/vscode-dts',
  // Platform services: platform-agnostic halves only (no UI, no Electron).
  'src/vs/platform/actions/common',
  'src/vs/platform/commands/common',
  'src/vs/platform/configuration/common',
  'src/vs/platform/contextkey/common',
  'src/vs/platform/editor/common',
  'src/vs/platform/extensions/common',
  'src/vs/platform/files/common',
  'src/vs/platform/instantiation/common',
  'src/vs/platform/keybinding/common',
  'src/vs/platform/label/common',
  'src/vs/platform/log/common',
  'src/vs/platform/notification/common',
  'src/vs/platform/progress/common',
  'src/vs/platform/quickinput/common',
  'src/vs/platform/registry/common',
  'src/vs/platform/request/common',
  'src/vs/platform/storage/common',
  'src/vs/platform/telemetry/common',
  'src/vs/platform/theme/common',
  'src/vs/platform/uriIdentity/common',
  'src/vs/platform/userDataProfile/common',
  'src/vs/platform/workspace/common',
  // Extension host: the real `vscode` API implementation (`extHost.*`) and the
  // RPC protocol extensions run against, replacing Veylora's hand-written shim.
  'src/vs/workbench/api/common',
  // Node side of the extension host: services that only exist in a Node
  // process (file system provider, terminal, task, debug, search, storage),
  // plus `extensionHostProcess.ts` which bootstraps everything.
  'src/vs/workbench/api/node',
  // The wire protocol both sides speak: `rpcProtocol`, `extensionHostProtocol`,
  // `proxyIdentifier`, extension descriptions/registry.
  'src/vs/workbench/services/extensions/common',
]

const EXTRA_FILES = [
  'LICENSE.txt',
  // Ambient global `DebugProtocol` namespace. VS Code ships this declaration
  // file next to its debugger code; nothing imports it (it is ambient) so the
  // import closure would miss it. Upstream sources reference
  // `DebugProtocol.Request` etc. without an import because of this file.
  'src/vs/workbench/contrib/debug/common/debugProtocol.d.ts',
]

/**
 * Asserted one-line transforms for upstream code that does not typecheck
 * against the npm typings Veylora resolves (upstream pins its own lockfile).
 * Each patch must find its exact snippet, so re-pinning fails loudly instead
 * of silently dropping the fix.
 */
const PATCHES = [
  {
    file: 'platform/tunnel/node/tunnelProxy.ts',
    find: '\t\tagent.createConnection = (options, oncreate) => {',
    replace:
      '\t\t// @ts-expect-error -- @types/node only allows a synchronous return value;\n' +
      '\t\t// Node also supports passing the socket to `oncreate` asynchronously.\n' +
      '\t\tagent.createConnection = (options, oncreate) => {',
  },
]

function applyPatches(relative, source) {
  for (const patch of PATCHES) {
    if (patch.file !== relative) continue
    if (!source.includes(patch.find)) {
      throw new Error(`vendor patch no longer applies: ${patch.file}`)
    }
    return source.replace(patch.find, patch.replace)
  }
  return source
}

function readCacheFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

async function fetchWithRetry(url, { as = 'text', attempts = 4, headers = {} } = {}) {
  let lastError
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { 'user-agent': 'veylora-vendor', accept: 'application/vnd.github+json', ...headers },
      })
      if (response.status === 404) return null
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`)
      return as === 'json' ? await response.json() : await response.text()
    } catch (error) {
      lastError = error
      await new Promise((resolve) => setTimeout(resolve, 400 * attempt * attempt))
    }
  }
  throw lastError
}

async function resolveCommit() {
  const cached = readCacheFile(path.join(cacheRoot, `${tag}.commit.json`))
  if (cached?.sha) return cached.sha
  const data = await fetchWithRetry(`https://api.github.com/repos/${REPO}/commits/${tag}`, { as: 'json' })
  if (!data?.sha) throw new Error(`unable to resolve ${tag} to a commit`)
  fs.mkdirSync(cacheRoot, { recursive: true })
  fs.writeFileSync(path.join(cacheRoot, `${tag}.commit.json`), JSON.stringify({ sha: data.sha }))
  return data.sha
}

async function resolveTree(commit) {
  const cached = readCacheFile(path.join(cacheRoot, `${tag}.tree.json`))
  if (cached?.entries) return cached
  const data = await fetchWithRetry(`https://api.github.com/repos/${REPO}/git/trees/${commit}?recursive=1`, {
    as: 'json',
  })
  if (!data?.tree) throw new Error('unable to read the repository tree')
  if (data.truncated) throw new Error('repository tree was truncated; lower the whitelist scope')
  const entries = data.tree.filter((entry) => entry.type === 'blob').map((entry) => entry.path)
  fs.mkdirSync(cacheRoot, { recursive: true })
  fs.writeFileSync(path.join(cacheRoot, `${tag}.tree.json`), JSON.stringify({ entries }))
  return { entries }
}

function isSelected(relative, whitelist) {
  if (EXTRA_FILES.includes(relative)) return true
  // `.js` files are prebuilt upstream dependencies vendored inside VS Code
  // (semver, marked); their `.d.ts` next to them provides the types.
  if (!relative.endsWith('.ts') && !relative.endsWith('.json') && !relative.endsWith('.js')) return false
  if (relative.endsWith('.test.ts')) return false
  return whitelist.some(
    (entry) =>
      relative === entry ||
      relative.startsWith(`${entry}/`) ||
      relative.startsWith(`${entry.replace(/\.ts$/, '')}/`),
  )
}

function cachedPath(filePath) {
  return path.join(filesRoot, filePath)
}

/** Downloads a single upstream file into the temp cache (no-op when cached). */
async function ensureFile(filePath) {
  const target = cachedPath(filePath)
  if (fs.existsSync(target)) return fs.readFileSync(target, 'utf8')
  if (fs.existsSync(`${target}.missing`)) return null
  const body = await fetchWithRetry(`https://raw.githubusercontent.com/${REPO}/${tag}/${encodeURI(filePath)}`)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  if (body === null) {
    fs.writeFileSync(`${target}.missing`, '')
    return null
  }
  fs.writeFileSync(target, body)
  return body
}

const IMPORT_PATTERN =
  /(?:^|[^\w$.])(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\sfrom\s+)?['"](\.{1,2}\/[^'"]+)['"]|import\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g

/** Relative specifiers inside a source file, as candidate repo paths. */
function relativeImports(filePath, source) {
  const results = []
  const baseDir = path.posix.dirname(filePath)
  for (const match of source.matchAll(IMPORT_PATTERN)) {
    const specifier = match[1] ?? match[2]
    if (!specifier) continue
    const resolved = path.posix.normalize(path.posix.join(baseDir, specifier))
    if (!resolved.startsWith('src/vs/')) continue
    // `./foo.js` is emitted for `foo.ts`, but prebuilt vendored dependencies
    // (semver, marked) really are `.js` next to a `.d.ts`, so try both.
    const candidates = []
    if (specifier.endsWith('.js')) candidates.push(resolved.replace(/\.js$/, '.ts'))
    candidates.push(resolved)
    results.push(candidates)
  }
  return results
}

async function main() {
  const commit = await resolveCommit()
  const { entries } = await resolveTree(commit)
  const known = new Set(entries)
  fs.mkdirSync(filesRoot, { recursive: true })

  const selected = new Set(entries.filter((entry) => isSelected(entry, WHITELIST)))
  const rootCount = selected.size

  // Transitive relative-import closure, processed in waves so downloads run in
  // parallel while new files are discovered.
  let frontier = [...selected]
  let missingModules = new Set()
  while (frontier.length > 0) {
    const discovered = []
    let cursor = 0
    async function worker() {
      while (cursor < frontier.length) {
        const current = frontier[cursor]
        cursor += 1
        if (!current.endsWith('.ts')) continue
        const source = await ensureFile(current)
        if (!source) continue
        for (const candidates of relativeImports(current, source)) {
          const dependency = candidates.find((candidate) => known.has(candidate))
          if (!dependency) {
            // Import of a file that does not exist in the repository (for
            // example generated `vs/nls.messages` or platform-specific stubs).
            const report = candidates[candidates.length - 1]
            if (!/\/nls\.messages(\.js)?$/.test(report)) missingModules.add(report)
            continue
          }
          if (!selected.has(dependency)) {
            selected.add(dependency)
            discovered.push(dependency)
          }
        }
      }
    }
    await Promise.all(Array.from({ length: 10 }, worker))
    frontier = discovered
  }

  // Download (or read from cache) every selected file.
  const files = new Map()
  let downloadCursor = 0
  const list = [...selected]
  async function downloadWorker() {
    while (downloadCursor < list.length) {
      const current = list[downloadCursor]
      downloadCursor += 1
      const body = await ensureFile(current)
      if (body === null) {
        console.log(`missing upstream file: ${current}`)
        continue
      }
      files.set(current, body)
    }
  }
  await Promise.all(Array.from({ length: 10 }, downloadWorker))

  fs.rmSync(sourceRoot, { recursive: true, force: true })
  let written = 0
  let bytes = 0
  for (const [filePath, body] of files) {
    const relative = filePath.replace(/^src\/vs\//, '').replace(/^src\//, '')
    const target = path.join(sourceRoot, relative)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, applyPatches(relative, body))
    written += 1
    bytes += Buffer.byteLength(body)
  }

  fs.writeFileSync(
    path.join(vendorRoot, 'VENDOR.json'),
    `${JSON.stringify(
      {
        repository: `https://github.com/${REPO}`,
        tag,
        commit,
        license: 'MIT',
        whitelist: WHITELIST,
        extraFiles: EXTRA_FILES,
        roots: rootCount,
        files: written,
        bytes,
        generatedBy: 'scripts/vendor-vscode.mjs',
      },
      null,
      2,
    )}\n`,
  )
  console.log(
    `vendored ${written} files (${rootCount} roots -> ${written - rootCount} pulled in by import closure), ` +
      `${(bytes / 1024 / 1024).toFixed(1)} MB from ${REPO}@${tag} (${commit.slice(0, 8)})`,
  )
  if (missingModules.size > 0) {
    console.log(`unresolved relative imports (expected: generated or platform files): ${missingModules.size}`)
    for (const item of [...missingModules].slice(0, 10)) console.log(`  - ${item}`)
  }
}

main().catch((error) => {
  console.error('vendor sync failed:', error?.message ?? error)
  process.exit(1)
})
