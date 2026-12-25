/**
 * Enforces the static performance budgets: initial renderer JavaScript size,
 * per-feature chunk splitting and the size of the Windows installer.
 *
 * Usage: node scripts/check-budgets.mjs [--require-installer]
 */
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const budgets = JSON.parse(fs.readFileSync(path.join(root, 'src', 'shared', 'perf-budgets.json'), 'utf8'))
const requireInstaller = process.argv.includes('--require-installer')

let failed = false

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`
}

function formatMb(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

function check(label, value, limit, unit) {
  const pass = value <= limit
  if (!pass) failed = true
  console.log(
    `${pass ? 'PASS' : 'FAIL'}  ${label}: ${value.toFixed(2)} ${unit} (budget ${limit} ${unit})`,
  )
}

function rendererReport() {
  const outDir = path.join(root, 'out', 'renderer')
  const indexHtml = path.join(outDir, 'index.html')
  if (!fs.existsSync(indexHtml)) {
    console.error('out/renderer/index.html is missing - run `npm run build:renderer` first.')
    process.exit(1)
  }
  const html = fs.readFileSync(indexHtml, 'utf8')
  const initialAssets = new Set()
  const assetPattern = /(?:src|href)="\.?\/?(assets\/[^"]+\.js)"/g
  let match
  while ((match = assetPattern.exec(html)) !== null) {
    initialAssets.add(match[1])
  }
  if (initialAssets.size === 0) {
    console.error('No entry script was found in out/renderer/index.html.')
    process.exit(1)
  }
  let initialBytes = 0
  for (const asset of initialAssets) {
    const full = path.join(outDir, asset)
    if (fs.existsSync(full)) initialBytes += fs.statSync(full).size
  }
  const assetsDir = path.join(outDir, 'assets')
  const chunks = fs.existsSync(assetsDir)
    ? fs
        .readdirSync(assetsDir)
        .filter((name) => name.endsWith('.js'))
        .map((name) => ({ name, size: fs.statSync(path.join(assetsDir, name)).size }))
        .sort((left, right) => right.size - left.size)
    : []
  const lazyChunks = chunks.filter((chunk) => !initialAssets.has(`assets/${chunk.name}`))

  console.log('Renderer bundle:')
  console.log(`  initial JS: ${formatKb(initialBytes)} in ${initialAssets.size} file(s)`)
  console.log(`  lazy feature chunks: ${lazyChunks.length}`)
  for (const chunk of chunks.slice(0, 8)) {
    const tag = initialAssets.has(`assets/${chunk.name}`) ? 'initial' : 'lazy'
    console.log(`    ${tag.padEnd(7)} ${chunk.name} ${formatKb(chunk.size)}`)
  }
  check('Renderer initial JS', initialBytes / 1024, budgets.rendererInitialJsKb, 'KB')
  if (lazyChunks.length < 4) {
    console.log(`FAIL  Feature splitting: expected at least 4 lazy chunks, found ${lazyChunks.length}`)
    failed = true
  } else {
    console.log(`PASS  Feature splitting: ${lazyChunks.length} lazy chunks`)
  }
}

function installerReport() {
  let installer = null
  if (process.env.VEYLORA_INSTALLER && fs.existsSync(process.env.VEYLORA_INSTALLER)) {
    installer = process.env.VEYLORA_INSTALLER
  } else {
    const nsisDir = path.join(root, 'src-tauri', 'target', 'release', 'bundle', 'nsis')
    if (fs.existsSync(nsisDir)) {
      const candidates = fs
        .readdirSync(nsisDir)
        .filter((name) => name.toLowerCase().endsWith('.exe'))
        .map((name) => path.join(nsisDir, name))
      if (candidates.length > 0) {
        candidates.sort((left, right) => fs.statSync(right).size - fs.statSync(left).size)
        installer = candidates[0]
      }
    }
  }
  console.log('Installer:')
  if (!installer) {
    if (requireInstaller) {
      console.log('FAIL  Installer size: no NSIS installer was found.')
      failed = true
    } else {
      console.log('SKIP  Installer size: no NSIS installer found (pass --require-installer to enforce).')
    }
    return
  }
  const size = fs.statSync(installer).size
  console.log(`  ${path.basename(installer)}: ${formatMb(size)}`)
  check('Installer size', size / 1024 / 1024, budgets.installerSizeMb, 'MB')
}

rendererReport()
installerReport()

if (failed) {
  console.error('Performance budgets failed.')
  process.exit(1)
}
console.log('All static performance budgets passed.')
