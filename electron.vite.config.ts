import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ command }) => {
  // Source maps are for debugging during development; shipping them would add
  // ~10 MB per bundle to the installer.
  const sourcemap = command !== 'build'

  return {
    main: {
      plugins: [externalizeDepsPlugin()],
      resolve: {
        alias: { '@shared': resolve('src/shared'), vs: resolve('vendor/vscode/build') },
      },
      build: {
        sourcemap,
      },
    },
    preload: {
      plugins: [externalizeDepsPlugin()],
      build: {
        sourcemap,
      },
    },
    renderer: {
      resolve: {
        alias: {
          '@renderer': resolve('src/renderer/src'),
          '@shared': resolve('src/shared'),
          vs: resolve('vendor/vscode/build'),
        },
      },
      plugins: [react()],
      build: {
        target: 'chrome142',
        chunkSizeWarningLimit: 12000,
      },
    },
  }
})
