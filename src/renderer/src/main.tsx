import { createRoot } from 'react-dom/client'
import '@vscode/codicons/dist/codicon.css'
import './styles/global.css'
import './styles/workbench.css'
// Installs `window.veylora` before any store or view module evaluates.
import './lib/veylora-api'
import { setupMonaco } from './monaco/setup'
import { App } from './App'

setupMonaco()

const container = document.getElementById('root')
if (!container) throw new Error('Root element was not found')

createRoot(container).render(<App />)
