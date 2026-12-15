import { app } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'

/**
 * Reads a JSON file, falling back to `fallback` when it is missing or invalid.
 *
 * An unreadable file is moved aside (`.corrupt-<time>`) instead of silently
 * discarding the user's data: the app keeps working with defaults and the old
 * file is still there to look at.
 */
export async function readJsonFile<T>(file: string, fallback: T): Promise<T> {
  let raw: string
  try {
    raw = await fs.readFile(file, 'utf8')
  } catch {
    return fallback
  }
  try {
    return JSON.parse(raw) as T
  } catch (error) {
    const backup = `${file}.corrupt-${Date.now()}`
    await fs.rename(file, backup).catch(() => undefined)
    console.error(`[storage] ${file} is not valid JSON (${(error as Error).message}); moved to ${backup}`)
    return fallback
  }
}

export async function writeJsonFile(file: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8')
  await fs.rename(tmp, file)
}

export function userDataFile(name: string): string {
  return path.join(app.getPath('userData'), name)
}
