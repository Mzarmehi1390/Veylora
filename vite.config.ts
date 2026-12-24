import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  root: resolve('src/renderer'),
  plugins: [react()],
  clearScreen: false,
  resolve: {
    alias: {
      '@renderer': resolve('src/renderer/src'),
      '@shared': resolve('src/shared'),
      vs: resolve('vendor/vscode/build'),
    },
  },
  server: {
    port: 1420,
    strictPort: true,
  },
  build: {
    // Tauri loads the bundle from its custom protocol in the system WebView
    // (WebView2 on Windows), so the output has to stay broadly compatible.
    outDir: resolve('out/renderer'),
    emptyOutDir: true,
    target: 'es2022',
    chunkSizeWarningLimit: 12000,
  },
})
