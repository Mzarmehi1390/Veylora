/**
 * Bundles the extension host sidecar into a single Node script that Tauri
 * packages as a resource. The app starts it lazily only when extensions are
 * enabled and installed, so no Node process runs otherwise.
 *
 * Run with `npm run build:sidecar` (part of `typecheck`/`build`).
 */
import fs from 'node:fs'
import path from 'node:path'
import { build } from 'vite'

const root = path.resolve(import.meta.dirname, '..')
const outDir = path.join(root, 'out', 'sidecar')
const resources = path.join(root, 'src-tauri', 'resources')
const entry = path.join(root, 'src', 'sidecar', 'index.ts')

await build({
  configFile: false,
  root,
  logLevel: 'info',
  ssr: {
    noExternal: true,
    target: 'node',
  },
  build: {
    ssr: entry,
    outDir,
    emptyOutDir: true,
    target: 'node20',
    minify: false,
    reportCompressedSize: false,
    rollupOptions: {
      output: {
        format: 'es',
        entryFileNames: 'extension-host.mjs',
      },
    },
  },
})

const bundle = path.join(outDir, 'extension-host.mjs')
if (!fs.existsSync(bundle)) {
  console.error(`sidecar build: ${path.relative(root, bundle)} was not produced`)
  process.exit(1)
}
const target = path.join(resources, 'sidecar', 'extension-host.mjs')
fs.mkdirSync(path.dirname(target), { recursive: true })
fs.copyFileSync(bundle, target)
console.log(`sidecar build: ${path.relative(root, target)} (${Math.round(fs.statSync(target).size / 1024)} KB)`)

if (process.platform === 'win32') {
  const nodeExe = path.join(resources, 'node.exe')
  if (!fs.existsSync(nodeExe)) {
    fs.copyFileSync(process.execPath, nodeExe)
    console.log(`sidecar build: bundled node.exe (${Math.round(fs.statSync(nodeExe).size / 1024 / 1024)} MB)`)
  }
}
