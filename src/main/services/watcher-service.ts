import chokidar, { type FSWatcher } from 'chokidar'
import path from 'node:path'

export type WatchListener = (paths: string[]) => void

export class WatcherService {
  private watcher: FSWatcher | null = null
  private listener: WatchListener | null = null
  private pending = new Set<string>()
  private timer: NodeJS.Timeout | null = null

  watch(root: string, listener: WatchListener): void {
    this.close()
    this.listener = listener
    this.watcher = chokidar.watch(root, {
      ignoreInitial: true,
      persistent: true,
      depth: 24,
      awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 40 },
      ignored: (candidate: string) => {
        const parts = candidate.split(path.sep)
        return parts.includes('node_modules') || parts.includes('.git')
      },
    })
    this.watcher.on('all', (_event, changed) => {
      this.pending.add(path.resolve(changed))
      if (this.timer) clearTimeout(this.timer)
      this.timer = setTimeout(() => this.flush(), 140)
    })
    this.watcher.on('error', () => {
      /* Ignore transient watch errors (permissions, deleted roots). */
    })
  }

  private flush(): void {
    this.timer = null
    if (this.pending.size === 0) return
    const paths = [...this.pending]
    this.pending.clear()
    this.listener?.(paths)
  }

  close(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.pending.clear()
    this.listener = null
    if (this.watcher) {
      void this.watcher.close()
      this.watcher = null
    }
  }
}
