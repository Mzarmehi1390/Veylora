import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { WebContents } from 'electron'
import * as pty from 'node-pty'
import type { TerminalCreateOptions, TerminalInfo, TerminalProfile } from '../../shared/types'

interface TerminalSession {
  id: string
  name: string
  shell: string
  cwd: string
  process: pty.IPty
  sender: WebContents
}

interface ShellSpec {
  file: string
  args: string[]
  name: string
}

export class TerminalService {
  private sessions = new Map<string, TerminalSession>()
  private counter = 0
  private shellSpec: ShellSpec | null = null

  create(options: TerminalCreateOptions, sender: WebContents): TerminalInfo {
    const spec = options.shell
      ? {
          file: options.shell,
          args: Array.isArray(options.args) ? options.args : [],
          name: options.name ?? path.basename(options.shell),
        }
      : this.detectShell()
    const id = `term_${Date.now()}_${++this.counter}`
    const cols = Math.max(2, Math.floor(options.cols || 80))
    const rows = Math.max(2, Math.floor(options.rows || 24))
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (typeof value === 'string') env[key] = value
    }
    delete env.ELECTRON_RUN_AS_NODE
    env.TERM = 'xterm-256color'
    env.COLORTERM = 'truecolor'
    env.TERM_PROGRAM = 'NovaCode'
    env.TERM_PROGRAM_VERSION = '0.1.0'

    const child = pty.spawn(spec.file, spec.args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd: options.cwd,
      env,
      useConpty: true,
    })

    const info: TerminalInfo = {
      id,
      name: spec.name,
      shell: spec.file,
      cwd: options.cwd,
      ...(options.profileId ? { profileId: options.profileId } : {}),
    }
    this.sessions.set(id, { ...info, process: child, sender })

    child.onData((data) => {
      if (!sender.isDestroyed()) sender.send('terminal:data', id, data)
    })
    child.onExit(({ exitCode }) => {
      if (!sender.isDestroyed()) sender.send('terminal:exit', id, exitCode)
      this.sessions.delete(id)
    })

    return info
  }

  write(id: string, data: string): void {
    this.sessions.get(id)?.process.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    const session = this.sessions.get(id)
    if (!session) return
    try {
      session.process.resize(Math.max(2, Math.floor(cols)), Math.max(2, Math.floor(rows)))
    } catch {
      /* The process may have exited between the resize request and now. */
    }
  }

  kill(id: string): void {
    const session = this.sessions.get(id)
    if (!session) return
    this.sessions.delete(id)
    try {
      session.process.kill()
    } catch {
      /* Already gone. */
    }
  }

  killAll(): void {
    for (const id of [...this.sessions.keys()]) this.kill(id)
  }

  /** Available shells for the terminal profile picker. */
  getProfiles(): TerminalProfile[] {
    const defaultShell = this.detectShell()
    const profiles: TerminalProfile[] = []
    const seen = new Set<string>()
    const add = (profile: TerminalProfile): void => {
      const key = `${profile.shell.toLowerCase()}|${(profile.args ?? []).join(' ')}`
      if (seen.has(key)) return
      seen.add(key)
      profiles.push(profile)
    }

    if (process.platform === 'win32') {
      if (isOnPath('pwsh.exe')) {
        add({ id: 'pwsh', label: 'PowerShell 7', shell: 'pwsh.exe', args: ['-NoLogo'] })
      }
      if (isOnPath('powershell.exe')) {
        add({ id: 'powershell', label: 'Windows PowerShell', shell: 'powershell.exe', args: ['-NoLogo'] })
      }
      add({ id: 'cmd', label: 'Command Prompt', shell: process.env.ComSpec || 'cmd.exe' })
      const gitBash = [
        'C:\\Program Files\\Git\\bin\\bash.exe',
        'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
      ].find((candidate) => fs.existsSync(candidate))
      if (gitBash) add({ id: 'git-bash', label: 'Git Bash', shell: gitBash, args: ['--login', '-i'] })
      if (isOnPath('wsl.exe')) add({ id: 'wsl', label: 'WSL', shell: 'wsl.exe' })
    } else {
      const shells = [process.env.SHELL, '/bin/bash', '/bin/zsh', '/bin/fish', '/bin/sh']
      for (const shell of shells) {
        if (!shell) continue
        if (shell === process.env.SHELL || fs.existsSync(shell)) {
          add({ id: path.basename(shell), label: path.basename(shell), shell, args: ['-l'] })
        }
      }
    }

    for (const profile of profiles) {
      if (profile.shell === defaultShell.file && (profile.args ?? []).join(' ') === defaultShell.args.join(' ')) {
        profile.isDefault = true
        break
      }
    }
    if (!profiles.some((profile) => profile.isDefault) && profiles.length > 0) profiles[0].isDefault = true
    return profiles
  }

  private detectShell(): ShellSpec {
    if (this.shellSpec) return this.shellSpec
    if (process.platform !== 'win32') {
      const file = process.env.SHELL || '/bin/bash'
      this.shellSpec = { file, args: ['-l'], name: path.basename(file) }
      return this.shellSpec
    }

    const candidates: { file: string; args: string[]; name: string }[] = [
      { file: 'pwsh.exe', args: ['-NoLogo'], name: 'PowerShell 7' },
      { file: 'powershell.exe', args: ['-NoLogo'], name: 'PowerShell' },
      { file: process.env.ComSpec || 'cmd.exe', args: [], name: 'Command Prompt' },
    ]
    for (const candidate of candidates) {
      if (isOnPath(candidate.file)) {
        this.shellSpec = candidate
        return candidate
      }
    }
    this.shellSpec = { file: 'cmd.exe', args: [], name: 'Command Prompt' }
    return this.shellSpec
  }
}

function isOnPath(command: string): boolean {
  if (path.isAbsolute(command) && fs.existsSync(command)) return true
  if (path.isAbsolute(command)) return false
  try {
    execFileSync('where.exe', [command], { stdio: 'ignore', windowsHide: true })
    return true
  } catch {
    return false
  }
}
