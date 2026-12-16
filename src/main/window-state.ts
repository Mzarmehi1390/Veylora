import { screen, type BrowserWindow } from 'electron'
import { readJsonFile, userDataFile, writeJsonFile } from './services/json-store'

interface WindowState {
  width: number
  height: number
  x?: number
  y?: number
  maximized: boolean
}

const DEFAULT_STATE: WindowState = { width: 1440, height: 900, maximized: false }
const STATE_FILE = () => userDataFile('window-state.json')

export async function loadWindowState(): Promise<WindowState> {
  const stored = await readJsonFile<WindowState>(STATE_FILE(), DEFAULT_STATE)
  const state = { ...DEFAULT_STATE, ...stored }
  if (state.x !== undefined && state.y !== undefined) {
    const visible = screen.getAllDisplays().some((display) => {
      const area = display.workArea
      return (
        state.x! >= area.x - 80 &&
        state.y! >= area.y - 40 &&
        state.x! < area.x + area.width - 80 &&
        state.y! < area.y + area.height - 40
      )
    })
    if (!visible) {
      state.x = undefined
      state.y = undefined
      state.maximized = false
    }
  }
  return state
}

export function trackWindowState(win: BrowserWindow): void {
  let timer: NodeJS.Timeout | null = null
  const save = (): void => {
    if (win.isDestroyed()) return
    let state: WindowState
    if (win.isMaximized() || win.isFullScreen()) {
      const previous = (win as unknown as { _veyloraState?: WindowState })._veyloraState
      state =
        previous && previous.width > 0 && previous.height > 0
          ? { ...previous, maximized: true }
          : { ...DEFAULT_STATE, maximized: true }
    } else {
      const bounds = win.getBounds()
      state = { ...bounds, maximized: false }
      ;(win as unknown as { _veyloraState?: WindowState })._veyloraState = state
    }
    void writeJsonFile(STATE_FILE(), state)
  }
  const schedule = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(save, 400)
  }
  win.on('resize', schedule)
  win.on('move', schedule)
  win.on('maximize', () => {
    schedule()
    win.webContents.send('window:maximize-changed', true)
  })
  win.on('unmaximize', () => {
    schedule()
    win.webContents.send('window:maximize-changed', false)
  })
  win.on('close', save)
  win.on('focus', () => win.webContents.send('window:focus-changed', true))
  win.on('blur', () => win.webContents.send('window:focus-changed', false))
}
