/**
 * Compiles the vendored VS Code sources into `vendor/vscode/build`.
 *
 * Why a separate project instead of adding the files to the app tsconfig:
 *  - upstream code is compiled with relaxed settings, and Veylora runs `tsc`
 *    under `strict`; mixing both would either fail or force `any` everywhere;
 *  - the build emits `.js` + `.d.ts`, so app code consumes typed declarations
 *    and `skipLibCheck` applies instead of typechecking ~200 upstream files on
 *    every run.
 *
 * Run with `npm run vendor:build` (automatically part of `typecheck`/`build`).
 */
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const vendorRoot = path.join(root, 'vendor', 'vscode')
const outDir = path.join(vendorRoot, 'build')
const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')
const stampPath = path.join(outDir, '.stamp.json')
const force = process.argv.includes('--force') || process.env.VENDOR_FORCE === '1'

if (!fs.existsSync(path.join(vendorRoot, 'src'))) {
  console.error('vendor/vscode/src is missing - run `npm run vendor:sync` first')
  process.exit(1)
}

/**
 * Fingerprint of everything the compile depends on. Comparing it lets an
 * unchanged tree skip the ~1 minute compile that `typecheck` and `build` would
 * otherwise pay on every run.
 */
function fingerprint() {
  const hash = crypto.createHash('sha256')
  const typescript = path.join(root, 'node_modules', 'typescript', 'package.json')
  hash.update(`node=${process.versions.node}\n`)
  if (fs.existsSync(typescript)) {
    hash.update(fs.readFileSync(typescript, 'utf8').replace(/\s+/g, ''))
  }
  for (const file of ['tsconfig.json', 'VENDOR.json']) {
    const full = path.join(vendorRoot, file)
    if (fs.existsSync(full)) hash.update(fs.readFileSync(full))
  }
  const walk = (directory) => {
    const entries = fs.readdirSync(directory, { withFileTypes: true })
    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
    for (const entry of entries) {
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      const stat = fs.statSync(full)
      hash.update(`${path.relative(vendorRoot, full)}|${stat.size}|${Math.trunc(stat.mtimeMs)}\n`)
    }
  }
  walk(path.join(vendorRoot, 'src'))
  return hash.digest('hex')
}

const fingerprintNow = fingerprint()

if (!force && fs.existsSync(stampPath) && fs.existsSync(path.join(outDir, 'package.json'))) {
  try {
    const stamp = JSON.parse(fs.readFileSync(stampPath, 'utf8'))
    if (stamp.fingerprint === fingerprintNow) {
      console.log('vendor build: up to date')
      process.exit(0)
    }
  } catch {
    /* Unreadable stamp: fall through and rebuild. */
  }
}

const args = [
  tsc,
  '--project',
  path.join(vendorRoot, 'tsconfig.json'),
  '--outDir',
  outDir,
  '--declaration',
  '--declarationDir',
  outDir,
  '--incremental',
  '--tsBuildInfoFile',
  path.join(vendorRoot, '.tsbuildinfo'),
]

// `vendor:sync` prunes sources it no longer needs, so stale outputs must go too:
// otherwise an emitted `.js`/`.d.ts` from a removed upstream file could satisfy
// an import that no longer has a source (and the incremental cache would keep
// believing it is up to date).
fs.rmSync(outDir, { recursive: true, force: true })
fs.rmSync(path.join(vendorRoot, '.tsbuildinfo'), { force: true })

try {
  execFileSync(process.execPath, args, { stdio: 'inherit', cwd: vendorRoot })
} catch (error) {
  // `noEmitOnError` is false on purpose: emitted `.d.ts` files are useful even
  // when upstream has a diagnostic under Veylora's compiler version.
  console.error('vendor build reported errors (output was still emitted)')
  process.exitCode = 1
  void error
}

const manifest = path.join(vendorRoot, 'VENDOR.json')
if (fs.existsSync(manifest)) {
  const data = JSON.parse(fs.readFileSync(manifest, 'utf8'))
  console.log(`vendor build: VS Code ${data.tag} -> ${path.relative(root, outDir)}`)
}

// Prebuilt upstream `.js` files (semver, marked) are not compiled by tsc, only
// type-resolved through their sibling `.d.ts`, so copy them verbatim.
let copied = 0
function copyJs(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const from = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      copyJs(from)
      continue
    }
    if (!entry.name.endsWith('.js')) continue
    const to = path.join(outDir, path.relative(path.join(vendorRoot, 'src'), from))
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.copyFileSync(from, to)
    copied += 1
  }
}
copyJs(path.join(vendorRoot, 'src'))
if (copied > 0) console.log(`vendor build: copied ${copied} prebuilt .js files`)

// The emitted files are ES modules; declaring that next to them lets Node and
// Electron import the build directly (the project itself stays CommonJS for the
// electron-vite main bundle).
fs.writeFileSync(path.join(outDir, 'package.json'), `${JSON.stringify({ type: 'module' }, null, 2)}\n`)
fs.writeFileSync(stampPath, `${JSON.stringify({ fingerprint: fingerprintNow, at: new Date().toISOString() }, null, 2)}\n`)
