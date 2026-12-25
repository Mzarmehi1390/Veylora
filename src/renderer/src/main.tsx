import { createRoot } from 'react-dom/client'
import '@vscode/codicons/dist/codicon.css'
import './styles/global.css'
import './styles/workbench.css'
// Installs `window.veylora` before any store or view module evaluates.
import './lib/veylora-api'
import { App } from './App'
import { loadMonaco } from './monaco/runtime'
import { initPerformanceTracking, markRenderer } from './lib/performance'
import { syncMonacoTheme } from './stores/settings'

// Starts the startup clock and marks the shell interactive after its first frame.
initPerformanceTracking()

const container = document.getElementById('root')
if (!container) throw new Error('Root element was not found')

createRoot(container).render(<App />)

// Monaco is its own chunk: load it while the shell is already painted so the
// editor is ready before a restored tab opens without blocking startup.
void loadMonaco()
  .then(async () => {
    markRenderer('monaco:loaded', performance.now())
    const problems = await import('./stores/problems')
    problems.attachMarkerListener()
    syncMonacoTheme()
  })
  .catch((error) => {
    console.error('Monaco failed to load', error)
  })
