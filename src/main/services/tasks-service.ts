import { BrowserWindow } from 'electron'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { parse as parseJson, type ParseError } from 'vs/base/common/json'
import type {
  Settings,
  TaskDefinition,
  TaskEvent,
  TaskProblem,
  TaskRunInfo,
} from '../../shared/types'

export interface TasksServiceOptions {
  getWindow(): BrowserWindow | null
  getWorkspaceRoot(): string | null
  getSettings(): Settings
  onLog?(message: string, level?: 'info' | 'error'): void
}

interface RunningTask {
  info: TaskRunInfo
  task: TaskDefinition
  process: ChildProcess | null
  problems: TaskProblem[]
}

interface RawTask {
  label?: string
  type?: string
  command?: string
  args?: unknown
  options?: { cwd?: string; env?: Record<string, string> }
  group?: string | { kind?: string; isDefault?: boolean }
  isBackground?: boolean
  problemMatcher?: string | string[] | { base?: string; owner?: string }
  detail?: string
  dependsOn?: string | string[]
  script?: string
  windows?: { command?: string; args?: unknown }
  linux?: { command?: string; args?: unknown }
  osx?: { command?: string; args?: unknown }
}

/* ------------------------------------------------------------------ */
/* Problem matchers                                                   */
/* ------------------------------------------------------------------ */

interface MatcherPattern {
  regexp: string
  file?: number
  line?: number
  column?: number
  endLine?: number
  endColumn?: number
  severity?: number
  code?: number
  message?: number
  loop?: boolean
}

interface ProblemMatcherSpec {
  name: string
  owner: string
  source?: string
  severity?: 'error' | 'warning' | 'info'
  pattern?: MatcherPattern
  background?: { beginsPattern?: { regexp: string }; endsPattern?: { regexp: string } }
}

/**
 * Built-in problem matchers mirroring the common VS Code `$name` matchers, so
 * `tasks.json` files copied from an existing project keep working unchanged.
 */
const BUILTIN_MATCHERS: Record<string, ProblemMatcherSpec> = {
  $tsc: {
    name: '$tsc',
    owner: 'typescript',
    source: 'tsc',
    pattern: {
      regexp: '^(?:[^\\s].*?)\\(([0-9]+),([0-9]+)\\):\\s+(error|warning|info)\\s+TS([0-9]+):\\s+(.*)$',
      file: 0,
      line: 1,
      column: 2,
      severity: 3,
      code: 4,
      message: 5,
    },
  },
  '$tsc-watch': {
    name: '$tsc-watch',
    owner: 'typescript',
    source: 'tsc',
    pattern: {
      regexp: '^(?:[^\\s].*?)\\(([0-9]+),([0-9]+)\\):\\s+(error|warning|info)\\s+TS([0-9]+):\\s+(.*)$',
      file: 0,
      line: 1,
      column: 2,
      severity: 3,
      code: 4,
      message: 5,
    },
    background: {
      beginsPattern: { regexp: '^\\s*>\\s*tsc\\s+--watch' },
      endsPattern: { regexp: '^\\s*(?:Terminating|Found [0-9]+ error)' },
    },
  },
  $eslint: {
    name: '$eslint',
    owner: 'eslint',
    source: 'eslint',
    severity: 'warning',
    pattern: {
      regexp: '^\\s*([0-9]+):([0-9]+)\\s+(error|warning|info)\\s{2,}(.*?)\\s{2,}(\\S.*?)$',
      file: 0,
      line: 1,
      column: 2,
      severity: 3,
      message: 4,
      code: 5,
    },
  },
  $msCompile: {
    name: '$msCompile',
    owner: 'msCompile',
    pattern: {
      regexp: '^(.*?)\\((\\d+),(\\d+)\\):\\s+(error|warning|info)\\s+([A-Za-z]+\\d+):\\s+(.*)$',
      file: 0,
      line: 1,
      column: 2,
      severity: 3,
      code: 4,
      message: 5,
    },
  },
  $gcc: {
    name: '$gcc',
    owner: 'cpp',
    pattern: {
      regexp: '^(.*?):(\\d+):(\\d+):\\s+(error|warning|note|info):\\s+(.*)$',
      file: 0,
      line: 1,
      column: 2,
      severity: 3,
      message: 4,
    },
  },
  $jshint: {
    name: '$jshint',
    owner: 'jshint',
    pattern: {
      regexp: '^(.*?):\\s+line\\s+(\\d+),\\s+col\\s+(\\d+),\\s+(.*?)\\s+-\\s+(.*)$',
      file: 0,
      line: 1,
      column: 2,
      severity: 3,
      message: 4,
    },
  },
  $node: {
    name: '$node',
    owner: 'node',
    pattern: {
      regexp: '^(.*?):(\\d+)$',
      file: 0,
      line: 1,
      severity: 3,
      message: 0,
    },
  },
  $generic: {
    name: '$generic',
    owner: 'generic',
    pattern: {
      regexp: '^(.*?):(\\d+):(\\d+)?:?\\s*(error|warning|info)?:?\\s+(.*)$',
      file: 0,
      line: 1,
      column: 2,
      severity: 3,
      message: 4,
    },
  },
}

function severityFrom(value: string | undefined, fallback: 'error' | 'warning' | 'info'): 'error' | 'warning' | 'info' {
  if (!value) return fallback
  const normalized = value.toLowerCase()
  if (normalized.startsWith('warn')) return 'warning'
  if (normalized.startsWith('note') || normalized.startsWith('info')) return 'info'
  if (normalized.startsWith('err')) return 'error'
  return fallback
}

/* ------------------------------------------------------------------ */
/* Service                                                            */
/* ------------------------------------------------------------------ */

export class TasksService {
  private options: TasksServiceOptions
  private tasks: TaskDefinition[] = []
  private running = new Map<string, RunningTask>()
  private counter = 0
  private loadedRoot: string | null = null

  constructor(options: TasksServiceOptions) {
    this.options = options
  }

  private log(message: string, level: 'info' | 'error' = 'info'): void {
    this.options.onLog?.(message, level)
  }

  private send(event: TaskEvent): void {
    const win = this.options.getWindow()
    if (win && !win.isDestroyed()) win.webContents.send('tasks:event', event)
  }

  /** Discovers tasks from `tasks.json`, `package.json` and common scripts. */
  async list(force = false): Promise<TaskDefinition[]> {
    const root = this.options.getWorkspaceRoot()
    if (!root) {
      this.tasks = []
      this.loadedRoot = null
      return []
    }
    if (!force && this.loadedRoot === root && this.tasks.length > 0) return this.tasks
    this.loadedRoot = root
    const tasks: TaskDefinition[] = []
    tasks.push(...(await this.readTasksJson(root)))
    tasks.push(...(await this.readPackageScripts(root)))
    tasks.push(...(await this.detectBuiltinTasks(root, tasks)))
    this.tasks = tasks
    return tasks
  }

  private async readTasksJson(root: string): Promise<TaskDefinition[]> {
    const candidates = [path.join(root, '.vscode', 'tasks.json'), path.join(root, 'tasks.json')]
    for (const file of candidates) {
      const raw = await fs.readFile(file, 'utf8').catch(() => null)
      if (!raw) continue
      let parsed: { tasks?: RawTask[]; version?: string } | null = null
      try {
        const errors: ParseError[] = []
        const value = parseJson(raw, errors, { allowTrailingComma: true, allowEmptyContent: true })
        if (errors.length > 0) throw new Error(`JSON parse error at offset ${errors[0].offset}`)
        parsed = (value ?? null) as { tasks?: RawTask[]; version?: string } | null
      } catch (error) {
        this.log(`tasks.json is not valid JSON: ${String(error)}`, 'error')
        continue
      }
      const list = Array.isArray(parsed?.tasks) ? parsed.tasks : []
      const result: TaskDefinition[] = []
      for (let index = 0; index < list.length; index += 1) {
        const task = list[index]
        if (!task || typeof task !== 'object') continue
        const platformOverrides =
          process.platform === 'win32' ? task.windows : process.platform === 'darwin' ? task.osx : task.linux
        const command = platformOverrides?.command ?? task.command ?? task.script ?? ''
        if (!command && !task.label) continue
        const args = normalizeArgs(platformOverrides?.args ?? task.args)
        const groupValue = typeof task.group === 'string' ? task.group : task.group?.kind
        const group = groupValue === 'build' || groupValue === 'test' ? groupValue : undefined
        result.push({
          id: `tasks:${index}:${task.label ?? command}`,
          label: task.label ?? command,
          type: task.type === 'npm' ? 'npm' : task.type === 'process' ? 'process' : 'shell',
          command,
          args,
          cwd: task.options?.cwd ? path.resolve(root, task.options.cwd) : root,
          group,
          isBackground: Boolean(task.isBackground),
          problemMatcher: normalizeMatchers(task.problemMatcher),
          detail: task.detail ?? platformOverrides?.command ?? task.command,
          source: 'tasks.json',
          dependsOn: normalizeArgs(task.dependsOn),
        })
      }
      return result
    }
    return []
  }

  private async readPackageScripts(root: string): Promise<TaskDefinition[]> {
    const raw = await fs.readFile(path.join(root, 'package.json'), 'utf8').catch(() => null)
    if (!raw) return []
    let parsed: { scripts?: Record<string, string> } | null = null
    try {
      parsed = JSON.parse(raw) as { scripts?: Record<string, string> }
    } catch {
      return []
    }
    const packageManager = await detectPackageManager(root)
    const result: TaskDefinition[] = []
    for (const [name, command] of Object.entries(parsed?.scripts ?? {})) {
      const isBuild = /^(build|compile|bundle|package)/.test(name)
      const isTest = /^(test|e2e|spec|lint)/.test(name)
      result.push({
        id: `npm:${name}`,
        label: `${packageManager} ${name}`,
        type: 'npm',
        command: packageManager,
        args: ['run', name],
        cwd: root,
        group: isBuild ? 'build' : isTest ? 'test' : undefined,
        problemMatcher: guessMatchers(name, command),
        detail: command,
        source: 'npm',
      })
    }
    return result
  }

  private async detectBuiltinTasks(root: string, existing: TaskDefinition[]): Promise<TaskDefinition[]> {
    const result: TaskDefinition[] = []
    const has = (label: string): boolean => existing.some((task) => task.label === label)
    const fileExists = async (name: string): Promise<boolean> =>
      fs.access(path.join(root, name)).then(
        () => true,
        () => false,
      )
    if ((await fileExists('tsconfig.json')) && !has('tsc: build')) {
      result.push({
        id: 'builtin:tsc-build',
        label: 'tsc: build',
        type: 'npm',
        command: 'npx',
        args: ['tsc', '--noEmit'],
        cwd: root,
        group: 'build',
        problemMatcher: ['$tsc'],
        detail: 'Type-check the workspace with tsc',
        source: 'builtin',
      })
    }
    if ((await fileExists('Cargo.toml')) && !has('cargo: build')) {
      result.push({
        id: 'builtin:cargo-build',
        label: 'cargo: build',
        type: 'shell',
        command: 'cargo',
        args: ['build'],
        cwd: root,
        group: 'build',
        problemMatcher: ['$msCompile'],
        detail: 'cargo build',
        source: 'builtin',
      })
      result.push({
        id: 'builtin:cargo-test',
        label: 'cargo: test',
        type: 'shell',
        command: 'cargo',
        args: ['test'],
        cwd: root,
        group: 'test',
        problemMatcher: ['$msCompile'],
        detail: 'cargo test',
        source: 'builtin',
      })
    }
    if ((await fileExists('go.mod')) && !has('go: build')) {
      result.push({
        id: 'builtin:go-build',
        label: 'go: build',
        type: 'shell',
        command: 'go',
        args: ['build', './...'],
        cwd: root,
        group: 'build',
        problemMatcher: ['$gcc'],
        detail: 'go build ./...',
        source: 'builtin',
      })
      result.push({
        id: 'builtin:go-test',
        label: 'go: test',
        type: 'shell',
        command: 'go',
        args: ['test', './...'],
        cwd: root,
        group: 'test',
        problemMatcher: ['$gcc'],
        detail: 'go test ./...',
        source: 'builtin',
      })
    }
    if ((await fileExists('Makefile')) && !has('make')) {
      result.push({
        id: 'builtin:make',
        label: 'make',
        type: 'shell',
        command: 'make',
        args: [],
        cwd: root,
        group: 'build',
        problemMatcher: ['$gcc'],
        detail: 'Build using Makefile',
        source: 'builtin',
      })
    }
    if ((await fileExists('CMakeLists.txt')) && !has('cmake: build')) {
      result.push({
        id: 'builtin:cmake',
        label: 'cmake: build',
        type: 'shell',
        command: 'cmake',
        args: ['--build', 'build'],
        cwd: root,
        group: 'build',
        problemMatcher: ['$gcc'],
        detail: 'cmake --build build',
        source: 'builtin',
      })
    }
    if ((await fileExists('pyproject.toml')) && !has('pytest')) {
      result.push({
        id: 'builtin:pytest',
        label: 'pytest',
        type: 'shell',
        command: process.platform === 'win32' ? 'python' : 'python3',
        args: ['-m', 'pytest'],
        cwd: root,
        group: 'test',
        problemMatcher: ['$generic'],
        detail: 'Run pytest',
        source: 'builtin',
      })
    }
    return result
  }

  async run(taskId: string, sender?: BrowserWindow | null): Promise<TaskRunInfo | null> {
    void sender
    await this.list()
    const task = this.tasks.find((item) => item.id === taskId)
    if (!task) return null
    return this.execute(task, new Set())
  }

  async runLabel(label: string): Promise<TaskRunInfo | null> {
    await this.list()
    const task = this.tasks.find((item) => item.label === label)
    if (!task) return null
    return this.execute(task, new Set())
  }

  private execute(task: TaskDefinition, visited: Set<string>): TaskRunInfo | null {
    if (visited.has(task.id)) return null
    visited.add(task.id)
    for (const dependency of task.dependsOn ?? []) {
      const dependencyTask = this.tasks.find((item) => item.label === dependency || item.id === dependency)
      if (dependencyTask) this.execute(dependencyTask, visited)
    }
    const runId = `run_${Date.now()}_${++this.counter}`
    const info: TaskRunInfo = {
      id: runId,
      taskId: task.id,
      label: task.label,
      state: 'running',
      startedAt: Date.now(),
    }
    const record: RunningTask = { info, task, process: null, problems: [] }
    this.running.set(runId, record)
    this.send({ type: 'started', run: info })

    const command = buildCommand(task)
    this.send({
      type: 'output',
      runId,
      taskId: task.id,
      text: `\x1b[36m> Task ${task.label}\x1b[0m\r\n\x1b[90m${task.cwd} · ${command}\x1b[0m\r\n\r\n`,
    })

    let child: ChildProcess
    try {
      child = spawn(task.command, task.args, {
        cwd: task.cwd,
        shell: task.type !== 'process',
        windowsHide: true,
        env: { ...process.env, FORCE_COLOR: '1', VEYLORA_TASK: task.label },
      })
    } catch (error) {
      this.send({ type: 'output', runId, taskId: task.id, text: `${String(error)}\r\n` })
      this.finish(runId, 1)
      return info
    }
    record.process = child

    const matchers = this.resolveMatchers(task)
    const handle = (chunk: Buffer): void => {
      const text = chunk.toString('utf8')
      this.send({ type: 'output', runId, taskId: task.id, text })
      this.collectProblems(record, matchers, text)
    }
    child.stdout?.on('data', handle)
    child.stderr?.on('data', handle)
    child.on('error', (error) => {
      this.send({ type: 'output', runId, taskId: task.id, text: `\r\n\x1b[31m${error.message}\x1b[0m\r\n` })
    })
    child.on('exit', (code) => {
      this.finish(runId, code ?? 0)
    })
    return info
  }

  private resolveMatchers(task: TaskDefinition): ProblemMatcherSpec[] {
    const result: ProblemMatcherSpec[] = []
    for (const name of task.problemMatcher) {
      const builtin = BUILTIN_MATCHERS[name]
      if (builtin) {
        result.push(builtin)
        continue
      }
      if (name.startsWith('$')) continue
      // Custom inline matcher defined in tasks.json is looked up by owner name.
      const custom = BUILTIN_MATCHERS.$generic
      if (custom) result.push({ ...custom, name, owner: name, source: name })
    }
    return result
  }

  private collectProblems(record: RunningTask, matchers: ProblemMatcherSpec[], text: string): void {
    if (matchers.length === 0) return
    let changed = false
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue
      for (const matcher of matchers) {
        const pattern = matcher.pattern
        if (!pattern) continue
        const regexp = new RegExp(pattern.regexp)
        const match = regexp.exec(line)
        if (!match) continue
        const file = pattern.file !== undefined ? match[pattern.file + 1] : undefined
        if (!file) continue
        const problem: TaskProblem = {
          path: path.isAbsolute(file) ? file : path.resolve(record.task.cwd, file),
          line: pattern.line !== undefined ? Number(match[pattern.line + 1] ?? 1) : 1,
          column: pattern.column !== undefined ? Number(match[pattern.column + 1] ?? 1) : 1,
          severity: severityFrom(pattern.severity !== undefined ? match[pattern.severity + 1] : undefined, matcher.severity ?? 'error'),
          message: (pattern.message !== undefined ? match[pattern.message + 1] : undefined) ?? line,
          code: pattern.code !== undefined ? match[pattern.code + 1] : undefined,
          source: matcher.source ?? matcher.owner,
        }
        record.problems.push(problem)
        changed = true
        break
      }
    }
    if (changed) {
      this.send({ type: 'problems', taskId: record.task.id, problems: record.problems })
    }
  }

  private finish(runId: string, exitCode: number): void {
    const record = this.running.get(runId)
    if (!record) return
    this.running.delete(runId)
    const failed = exitCode !== 0
    this.send({ type: 'exited', runId, taskId: record.task.id, exitCode, failed })
    const summary =
      exitCode === 0
        ? `\r\n\x1b[32m✓ Task ${record.task.label} finished successfully.\x1b[0m\r\n`
        : `\r\n\x1b[31m✗ Task ${record.task.label} exited with code ${exitCode}.\x1b[0m\r\n`
    this.send({ type: 'output', runId, taskId: record.task.id, text: summary })
    if (record.problems.length > 0) {
      this.send({ type: 'problems', taskId: record.task.id, problems: record.problems })
    }
  }

  terminate(runId: string): void {
    const record = this.running.get(runId)
    if (!record?.process) return
    try {
      if (process.platform === 'win32' && record.process.pid) {
        spawnSync('taskkill', ['/pid', String(record.process.pid), '/t', '/f'], { windowsHide: true })
      } else {
        record.process.kill('SIGTERM')
      }
    } catch {
      /* Already gone. */
    }
    this.running.delete(runId)
    this.send({ type: 'exited', runId, taskId: record.task.id, exitCode: 130, failed: true })
  }

  runningTasks(): TaskRunInfo[] {
    return [...this.running.values()].map((record) => record.info)
  }

  terminateAll(): void {
    for (const runId of [...this.running.keys()]) this.terminate(runId)
  }
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function normalizeArgs(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item))
  if (typeof value === 'string') return value.split(/\s+/).filter(Boolean)
  return []
}

function normalizeMatchers(value: RawTask['problemMatcher']): string[] {
  if (!value) return []
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) {
    return value.map((item) => String(item ?? '')).filter(Boolean)
  }
  const base = (value as { base?: unknown }).base
  return typeof base === 'string' ? [base] : []
}

function guessMatchers(scriptName: string, command: string): string[] {
  const text = `${scriptName} ${command}`.toLowerCase()
  if (text.includes('tsc') || text.includes('typecheck') || text.includes('type-check')) return ['$tsc']
  if (text.includes('eslint') || text.includes('lint')) return ['$eslint']
  if (text.includes('cargo') || text.includes('rustc')) return ['$msCompile']
  if (text.includes('go build') || text.includes('go test') || text.includes('gcc') || text.includes('clang')) return ['$gcc']
  return ['$generic']
}

function buildCommand(task: TaskDefinition): string {
  if (task.command.includes(' ') && task.args.length === 0) return task.command
  return [task.command, ...task.args.map((arg) => (/[\s"']/.test(arg) ? JSON.stringify(arg) : arg))].join(' ')
}

async function detectPackageManager(root: string): Promise<string> {
  for (const [file, manager] of [
    ['pnpm-lock.yaml', 'pnpm'],
    ['yarn.lock', 'yarn'],
    ['bun.lockb', 'bun'],
  ] as const) {
    if (existsSync(path.join(root, file))) return manager
  }
  return 'npm'
}
