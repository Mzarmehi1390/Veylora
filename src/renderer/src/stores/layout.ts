import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export type BuiltinSidebarView = 'explorer' | 'search' | 'scm' | 'run' | 'remote' | 'extensions' | 'ai' | 'agent' | 'settings'
/** Extension contributed view containers are addressed as `ext:<containerId>`. */
export type SidebarView = BuiltinSidebarView | `ext:${string}`
export type PanelTab = 'terminal' | 'problems' | 'output' | 'debug' | 'tests' | 'timeline' | 'tasks' | 'hierarchy'

interface LayoutState {
  sidebarVisible: boolean
  sidebarView: SidebarView
  sidebarWidth: number
  panelVisible: boolean
  panelTab: PanelTab
  panelHeight: number
  splitDirection: 'horizontal' | 'vertical'
  splitRatio: number
  zenMode: boolean
  showActivity: boolean
  markdownPreview: boolean
  setSidebarView(view: SidebarView): void
  toggleSidebar(view?: SidebarView): void
  setSidebarWidth(width: number): void
  setPanelVisible(visible: boolean): void
  togglePanel(tab?: PanelTab): void
  setPanelTab(tab: PanelTab): void
  setPanelHeight(height: number): void
  setSplitDirection(direction: 'horizontal' | 'vertical'): void
  toggleSplitDirection(): void
  setSplitRatio(ratio: number): void
  toggleZen(): void
  toggleMarkdownPreview(): void
}

export const useLayoutStore = create<LayoutState>()(
  persist(
    (set, get) => ({
      sidebarVisible: true,
      sidebarView: 'explorer',
      sidebarWidth: 268,
      panelVisible: true,
      panelTab: 'terminal',
      panelHeight: 240,
      splitDirection: 'horizontal',
      splitRatio: 0.5,
      zenMode: false,
      showActivity: true,
      markdownPreview: false,
      setSidebarView(view) {
        set({ sidebarView: view, sidebarVisible: true })
      },
      toggleSidebar(view) {
        const state = get()
        if (view && view !== state.sidebarView) {
          set({ sidebarView: view, sidebarVisible: true })
        } else {
          set({ sidebarVisible: !state.sidebarVisible })
        }
      },
      setSidebarWidth(width) {
        set({ sidebarWidth: Math.min(620, Math.max(180, width)) })
      },
      setPanelVisible(visible) {
        set({ panelVisible: visible })
      },
      togglePanel(tab) {
        const state = get()
        if (tab) {
          set({ panelTab: tab, panelVisible: state.panelVisible && state.panelTab === tab ? false : true })
        } else {
          set({ panelVisible: !state.panelVisible })
        }
      },
      setPanelTab(tab) {
        set({ panelTab: tab, panelVisible: true })
      },
      setPanelHeight(height) {
        set({ panelHeight: Math.min(window.innerHeight - 240, Math.max(100, height)) })
      },
      setSplitDirection(direction) {
        set({ splitDirection: direction })
      },
      toggleSplitDirection() {
        set({ splitDirection: get().splitDirection === 'horizontal' ? 'vertical' : 'horizontal' })
      },
      setSplitRatio(ratio) {
        set({ splitRatio: Math.min(0.8, Math.max(0.2, ratio)) })
      },
      toggleZen() {
        set({ zenMode: !get().zenMode })
      },
      toggleMarkdownPreview() {
        set({ markdownPreview: !get().markdownPreview })
      },
    }),
    { name: 'veylora-layout' },
  ),
)
