/**
 * Main-process logging and crash capture.
 *
 * Everything the main process prints (and every uncaught error) is appended to
 * `<userData>/logs/main.log`, rotated at 2 MB. Without this a crash on a user's
 * machine leaves nothing to look at.
 */
import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import util from 'node:util'

const MAX_LOG_BYTES = 2 * 1024 * 1024
let stream: fs.WriteStream | null = null

export function initMainLogging(): void {
  const logFile = openLogFile()
  const append = (level: string, args: unknown[]): void => {
    if (!stream) return
    try {
      stream.write(`${new Date().toISOString()} [${level}] ${util.format(...args)}\n`)
    } catch {
      /* Logging must never throw. */
    }
  }

  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    const original = console[level].bind(console)
    console[level] = (...args: unknown[]) => {
      original(...args)
      append(level, args)
    }
  }

  process.on('uncaughtException', (error) => {
    console.error('uncaught exception', error)
  })
  process.on('unhandledRejection', (reason) => {
    console.error('unhandled rejection', reason)
  })

  console.log(`log file: ${logFile ?? 'unavailable'}`)
}

/** Flushes and closes the log file so the last lines survive quit. */
export function closeMainLogging(): void {
  stream?.end()
  stream = null
}

function openLogFile(): string | null {
  try {
    const directory = path.join(app.getPath('userData'), 'logs')
    fs.mkdirSync(directory, { recursive: true })
    const file = path.join(directory, 'main.log')
    try {
      if (fs.statSync(file).size > MAX_LOG_BYTES) {
        fs.renameSync(file, path.join(directory, 'main.old.log'))
      }
    } catch {
      /* No previous log. */
    }
    stream = fs.createWriteStream(file, { flags: 'a' })
    stream.on('error', () => {
      stream = null
    })
    return file
  } catch {
    stream = null
    return null
  }
}
