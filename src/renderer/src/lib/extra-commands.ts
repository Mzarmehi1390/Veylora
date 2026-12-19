import { registerDynamicCommand } from './commands'
import { toggleBlame } from './git-blame'
import { useLayoutStore } from '../stores/layout'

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
