import { registerDynamicCommand } from './commands'
import { toggleBlame } from './git-blame'
import { useLayoutStore } from '../stores/layout'
import { useUiStore } from '../stores/ui'

registerDynamicCommand({
  id: 'git.toggleBlame',
  title: 'Toggle Git Blame',
  category: 'Source Control',
  icon: 'codicon-history',
  run: toggleBlame,
})

registerDynamicCommand({
  id: 'markdown.togglePreview',
  title: 'Markdown: Toggle Preview',
  category: 'View',
  icon: 'codicon-markdown',
  keybinding: 'Ctrl+Shift+V',
  run: () => useLayoutStore.getState().toggleMarkdownPreview(),
})

registerDynamicCommand({
  id: 'veylora.showDiagnostics',
  title: 'Developer: Show Performance & Diagnostics',
  category: 'Developer',
  icon: 'codicon-dashboard',
  run: () => useUiStore.getState().openDiagnostics(),
})

registerDynamicCommand({
  id: 'ai.openAgent',
  title: 'AI: Open Agent',
  category: 'AI',
  icon: 'codicon-hubot',
  run: () => useLayoutStore.getState().setSidebarView('agent'),
})

registerDynamicCommand({
  id: 'remote.open',
  title: 'Remote: Manage SSH Connections',
  category: 'Remote',
  icon: 'codicon-remote',
  run: () => useLayoutStore.getState().setSidebarView('remote'),
})
