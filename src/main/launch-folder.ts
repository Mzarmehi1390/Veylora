/**
 * The folder an invocation asked for (`veylora .`, `veylora C:\src`).
 *
 * It cannot be delivered as an event: the window loads before React subscribes
 * to IPC, so the renderer pulls it once on startup instead.
 */
let launchFolder: string | null = null

export function setLaunchFolder(folder: string | null): void {
  launchFolder = folder
}

export function takeLaunchFolder(): string | null {
  const folder = launchFolder
  launchFolder = null
  return folder
}
