import { create } from 'zustand'
import { DEFAULT_SETTINGS } from '@shared/defaults'
import type { Settings, ThemeId } from '@shared/types'
import { monaco } from '../monaco/runtime'
import { applyExtensionTheme, clearExtensionWorkbenchColors } from '../monaco/theme-registry'

interface SettingsState {
  settings: Settings
  loaded: boolean
  hydrate(settings: Settings): void
  load(): Promise<void>
  update(patch: Partial<Settings>, target?: 'user' | 'workspace'): Promise<void>
  setTheme(theme: ThemeId): Promise<void>
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  settings: DEFAULT_SETTINGS,
  loaded: false,
  hydrate(settings) {
    applySettings(settings)
    set({ settings, loaded: true })
  },
  async load() {
    const settings = await window.veylora.settings.get()
    applySettings(settings)
    set({ settings, loaded: true })
  },
  async update(patch, target = 'user') {
    const optimistic = { ...get().settings, ...patch, ai: { ...get().settings.ai, ...(patch.ai ?? {}) } }
    applySettings(optimistic)
    set({ settings: optimistic })
    const settings = await window.veylora.settings.update(patch, target)
    applySettings(settings)
    set({ settings })
  },
  async setTheme(theme) {
    await get().update({ theme, extensionTheme: '' })
  },
}))

/** Re-applies the active theme once Monaco has finished loading. */
export function syncMonacoTheme(): void {
  try {
    applySettings(useSettingsStore.getState().settings)
  } catch {
    /* Ignore: Monaco is still not ready. */
  }
}

function applySettings(settings: Settings): void {
  const root = document.documentElement
  root.dataset.theme = settings.theme
  root.style.setProperty('--editor-ligatures', settings.fontLigatures ? 'normal' : 'none')
  try {
    if (settings.extensionTheme && applyExtensionTheme(settings.extensionTheme)) {
      // The extension theme defines both the Monaco theme and the workbench colors.
      return
    }
    clearExtensionWorkbenchColors()
    monaco.editor.setTheme(settings.theme)
  } catch {
    /* Monaco is not ready yet; setupMonaco applies the persisted theme on mount. */
  }
}

window.veylora.settings.onChanged((settings) => {
  applySettings(settings)
  useSettingsStore.setState({ settings, loaded: true })
})
