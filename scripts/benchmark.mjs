/**
 * Benchmarks Veylora against Visual Studio Code.
 *
 * Veylora runs its built-in benchmark mode (isolated profile via
 * VEYLORA_USER_DATA) and reports cold start to interactive window, idle
 * memory (core + UI), installer size, large-file open and workspace search.
 * VS Code is measured from the outside with a clean profile (startup, idle
 * memory, install size, large-file open via window title, and its bundled
 * ripgrep for the same search workload) when it is installed.
 *
 * Usage:
 *   node scripts/benchmark.mjs [--check] [--json] [--skip-vscode]
 *                              [--veylora <exe>] [--timeout <ms>]
 */
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const budgets = JSON.parse(
  fs.readFileSync(path.join(root, 'src', 'shared', 'perf-budgets.json'), 'utf8'),
)
const argv = process.argv.slice(2)
const flags = new Set(argv.filter((arg) => arg.startsWith('--')))
const getOption = (name) => {
  const index = argv.indexOf(name)
  return index >= 0 ? argv[index + 1] : undefined
}
const checkMode = flags.has('--check')
const jsonMode = flags.has('--json')
const skipVsCode = flags.has('--skip-vscode')
const timeoutMs = Number(getOption('--timeout') ?? 90000)

const isWindows = process.platform === 'win32'
const isMac = process.platform === 'darwin'

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function round(value, digits = 1) {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function findVeyloraExecutable() {
  const explicit = getOption('--veylora') ?? process.env.VEYLORA_EXE
  const exeName = isWindows ? 'veylora.exe' : 'veylora'
  const candidates = [
    explicit,
    path.join(root, 'src-tauri', 'target', 'release', exeName),
    path.join(root, 'src-tauri', 'target', 'release', 'Veylora.exe'),
    path.join(root, 'src-tauri', 'target', 'debug', exeName),
  ]
  if (isWindows) {
    const local = process.env.LOCALAPPDATA
    if (local) {
      candidates.push(path.join(local, 'Programs', 'Veylora', 'Veylora.exe'))
      candidates.push(path.join(local, 'Veylora', 'Veylora.exe'))
    }
  } else if (isMac) {
    candidates.push('/Applications/Veylora.app/Contents/MacOS/veylora')
  } else {
    candidates.push('/usr/bin/veylora', '/usr/local/bin/veylora')
  }
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
  }
  return null
}

function findInstaller() {
  if (process.env.VEYLORA_INSTALLER && fs.existsSync(process.env.VEYLORA_INSTALLER)) {
    return process.env.VEYLORA_INSTALLER
  }
  const nsisDir = path.join(root, 'src-tauri', 'target', 'release', 'bundle', 'nsis')
  if (!fs.existsSync(nsisDir)) return null
  const files = fs
    .readdirSync(nsisDir)
    .filter((name) => name.toLowerCase().endsWith('.exe'))
    .map((name) => path.join(nsisDir, name))
  files.sort((left, right) => fs.statSync(right).size - fs.statSync(left).size)
  return files[0] ?? null
}

async function runVeyloraBenchmark(exe, installerPath) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'veylora-bench-'))
  const userData = path.join(tempRoot, 'user-data')
  const reportPath = path.join(tempRoot, 'report.json')
  fs.mkdirSync(userData, { recursive: true })
  const env = { ...process.env, VEYLORA_USER_DATA: userData }
  if (installerPath) env.VEYLORA_INSTALLER = installerPath
  const started = Date.now()
  const child = spawn(exe, ['--benchmark-report', reportPath], {
    env,
    stdio: 'ignore',
    windowsHide: false,
  })
  let exited = false
  let exitCode = null
  child.on('exit', (code) => {
    exited = true
    exitCode = code
  })
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (fs.existsSync(reportPath)) {
      await sleep(200)
      if (!exited) {
        // Give the app a moment to exit; kill it if it lingers after writing.
        await sleep(1500)
        if (!exited) child.kill()
      }
      break
    }
    if (exited) break
    await sleep(150)
  }
  if (!exited) {
    try {
      child.kill()
    } catch {
      /* ignore */
    }
  }
  if (!fs.existsSync(reportPath)) {
    throw new Error(
      `Veylora benchmark did not write a report within ${Math.round(timeoutMs / 1000)}s (exit code ${exitCode}).`,
    )
  }
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'))
  report.wallClockMs = Date.now() - started
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
  return report
}

function findVsCodeExecutable() {
  const explicit = process.env.VSCODE_EXE
  const candidates = []
  if (explicit) candidates.push(explicit)
  if (isWindows) {
    try {
      const output = execFileSync('where', ['code'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      for (const line of output.split(/\r?\n/)) {
        const shim = line.trim()
        if (!shim) continue
        const dir = path.dirname(shim)
        candidates.push(path.join(dir, '..', 'Code.exe'))
        candidates.push(path.join(dir, '..', '..', 'Code.exe'))
      }
    } catch {
      /* not on PATH */
    }
    if (process.env.LOCALAPPDATA) {
      candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe'))
    }
    candidates.push('C:\\Program Files\\Microsoft VS Code\\Code.exe')
    candidates.push('C:\\Program Files (x86)\\Microsoft VS Code\\Code.exe')
  } else if (isMac) {
    candidates.push('/Applications/Visual Studio Code.app/Contents/MacOS/Electron')
    candidates.push('/Applications/Visual Studio Code.app/Contents/MacOS/Code')
    candidates.push(path.join(os.homedir(), 'Applications', 'Visual Studio Code.app', 'Contents', 'MacOS', 'Electron'))
  } else {
    candidates.push('/usr/share/code/code', '/usr/bin/code', '/snap/bin/code', '/opt/visual-studio-code/code')
    try {
      const output = execFileSync('which', ['code'], { encoding: 'utf8' }).trim()
      if (output) candidates.push(output)
    } catch {
      /* not on PATH */
    }
  }
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
  }
  return null
}

function directorySize(target) {
  let total = 0
  const stack = [target]
  while (stack.length > 0) {
    const current = stack.pop()
    let entries = []
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        stack.push(full)
      } else if (entry.isFile()) {
        try {
          total += fs.statSync(full).size
        } catch {
          /* ignore */
        }
      }
    }
  }
  return total
}

function installRootForExecutable(exe) {
  const appMatch = exe.match(/^(.*?\.app)[\\/]/i)
  if (appMatch) return appMatch[1]
  return path.dirname(exe)
}

async function measureVsCodeWindows(exe) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-bench-'))
  const profileDir = path.join(tempRoot, 'user-data')
  const extensionsDir = path.join(tempRoot, 'extensions')
  fs.mkdirSync(profileDir, { recursive: true })
  fs.mkdirSync(extensionsDir, { recursive: true })
  const scriptPath = path.join(tempRoot, 'measure.ps1')
  const profilePattern = profileDir.replace(/'/g, "''")
  fs.writeFileSync(
    scriptPath,
    `param([string]$Exe, [string]$UserDataDir, [string]$ExtensionsDir)
$ErrorActionPreference = 'SilentlyContinue'
$q = [char]34
$start = Get-Date
$arguments = "$q--user-data-dir=$UserDataDir$q $q--extensions-dir=$ExtensionsDir$q --disable-extensions --skip-welcome --skip-release-notes --new-window"
Start-Process -FilePath $Exe -ArgumentList $arguments | Out-Null
function Get-BenchProcesses {
  $all = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'Code.exe' }
  $matched = @{}
  foreach ($p in $all) {
    if ($p.CommandLine -and $p.CommandLine.Contains($UserDataDir)) { $matched[[int]$p.ProcessId] = $true }
  }
  $changed = $true
  while ($changed) {
    $changed = $false
    foreach ($p in $all) {
      $parent = [int]$p.ParentProcessId
      $id = [int]$p.ProcessId
      if ($matched.ContainsKey($parent) -and -not $matched.ContainsKey($id)) {
        $matched[$id] = $true
        $changed = $true
      }
    }
  }
  return @($all | Where-Object { $matched.ContainsKey([int]$_.ProcessId) })
}
$readyMs = $null
$deadline = (Get-Date).AddSeconds(45)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 100
  $procs = Get-BenchProcesses
  $ids = @($procs | ForEach-Object { [int]$_.ProcessId })
  $windows = Get-Process -Name Code -ErrorAction SilentlyContinue | Where-Object { $ids -contains $_.Id -and $_.MainWindowTitle }
  if ($windows) {
    $readyMs = [math]::Round(((Get-Date) - $start).TotalMilliseconds, 1)
    break
  }
}
Start-Sleep -Milliseconds 2500
$procs = Get-BenchProcesses
$memory = 0
foreach ($p in $procs) { $memory += [int64]$p.WorkingSetSize }
$result = @{
  coldStartMs = $readyMs
  idleMemoryMb = [math]::Round($memory / 1048576, 1)
  processCount = @($procs).Count
}
$result | ConvertTo-Json -Compress
`,
    'utf8',
  )
  try {
    const output = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Exe', exe, '-UserDataDir', profileDir, '-ExtensionsDir', extensionsDir],
      { encoding: 'utf8', timeout: timeoutMs + 30000, windowsHide: true },
    )
    const line = output
      .split(/\r?\n/)
      .map((entry) => entry.trim())
      .filter(Boolean)
      .pop()
    const result = JSON.parse(line)
    return { ...result, tempRoot, profileDir, extensionsDir }
  } catch (error) {
    cleanupVsCodeWindows(profileDir)
    throw error
  }
}

function cleanupVsCodeWindows(profileDir) {
  if (!profileDir) return
  const profilePattern = profileDir.replace(/'/g, "''")
  try {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'Code.exe' -and $_.CommandLine -like '*${profilePattern}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
      ],
      { stdio: 'ignore', windowsHide: true },
    )
  } catch {
    /* ignore */
  }
}

async function measureVsCodeWindowsLargeFile(exe, profileDir, extensionsDir) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-large-'))
  const largePath = path.join(tempRoot, 'large.txt')
  const workload = budgets.workload
  const targetBytes = workload.largeFileMb * 1024 * 1024
  const lineLength = Math.min(400, Math.max(24, Math.floor(targetBytes / workload.largeFileLines)))
  const padding = 'x'.repeat(Math.max(0, lineLength - 17))
  const chunks = []
  const linesPerChunk = 5000
  for (let start = 0; start < workload.largeFileLines; start += linesPerChunk) {
    let chunk = ''
    const end = Math.min(workload.largeFileLines, start + linesPerChunk)
    for (let index = start; index < end; index += 1) {
      chunk += `line ${String(index).padStart(6, '0')} ${padding} end\n`
    }
    chunks.push(chunk)
  }
  fs.writeFileSync(largePath, chunks.join(''))
  const scriptPath = path.join(tempRoot, 'largefile.ps1')
  fs.writeFileSync(
    scriptPath,
    `param([string]$Exe, [string]$UserDataDir, [string]$ExtensionsDir, [string]$File)
$ErrorActionPreference = 'SilentlyContinue'
$q = [char]34
$start = Get-Date
$arguments = "$q--user-data-dir=$UserDataDir$q $q--extensions-dir=$ExtensionsDir$q --disable-extensions --reuse-window --goto $q$File$q"
Start-Process -FilePath $Exe -ArgumentList $arguments | Out-Null
$name = [System.IO.Path]::GetFileName($File)
$deadline = (Get-Date).AddSeconds(20)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 100
  $window = Get-Process -Name Code -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle.Contains($name) }
  if ($window) {
    [math]::Round(((Get-Date) - $start).TotalMilliseconds, 1)
    exit 0
  }
}
'null'
`,
    'utf8',
  )
  try {
    const output = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Exe', exe, '-UserDataDir', profileDir, '-ExtensionsDir', extensionsDir, '-File', largePath],
      { encoding: 'utf8', timeout: 30000, windowsHide: true },
    )
    const line = output
      .split(/\r?\n/)
      .map((entry) => entry.trim())
      .filter(Boolean)
      .pop()
    const value = JSON.parse(line)
    return typeof value === 'number' ? value : null
  } catch {
    return null
  } finally {
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
}

async function measureVsCodeUnix(exe) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-bench-'))
  const profileDir = path.join(tempRoot, 'user-data')
  const extensionsDir = path.join(tempRoot, 'extensions')
  fs.mkdirSync(profileDir, { recursive: true })
  fs.mkdirSync(extensionsDir, { recursive: true })
  const started = Date.now()
  const child = spawn(
    exe,
    [
      `--user-data-dir=${profileDir}`,
      `--extensions-dir=${extensionsDir}`,
      '--disable-extensions',
      '--skip-welcome',
      '--skip-release-notes',
      '--new-window',
    ],
    { stdio: 'ignore' },
  )
  const readTree = () => {
    try {
      const output = execFileSync('ps', ['-eo', 'pid=,ppid=,rss=,command='], { encoding: 'utf8' })
      const all = output
        .split(/\r?\n/)
        .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/))
        .filter(Boolean)
        .map((match) => ({
          pid: Number(match[1]),
          ppid: Number(match[2]),
          rss: Number(match[3]),
          command: match[4],
        }))
      const matched = new Set()
      for (const entry of all) {
        if (entry.command.includes(profileDir)) matched.add(entry.pid)
      }
      let changed = true
      while (changed) {
        changed = false
        for (const entry of all) {
          if (matched.has(entry.ppid) && !matched.has(entry.pid)) {
            matched.add(entry.pid)
            changed = true
          }
        }
      }
      return all.filter((entry) => matched.has(entry.pid) || entry.pid === child.pid)
    } catch {
      return []
    }
  }
  let coldStartMs = null
  const deadline = Date.now() + 45000
  while (Date.now() < deadline) {
    await sleep(100)
    const tree = readTree()
    if (tree.length >= 3) {
      coldStartMs = round(Date.now() - started)
      break
    }
  }
  await sleep(2500)
  const tree = readTree()
  const memoryKb = tree.reduce((sum, entry) => sum + entry.rss, 0)
  try {
    for (const entry of tree) {
      if (entry.pid !== child.pid) {
        try {
          process.kill(entry.pid)
        } catch {
          /* ignore */
        }
      }
    }
    child.kill()
  } catch {
    /* ignore */
  }
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
  return {
    coldStartMs,
    idleMemoryMb: round(memoryKb / 1024),
    processCount: tree.length,
  }
}

function findBundledRipgrep(codeExe) {
  const installRoot = installRootForExecutable(codeExe)
  const candidates = isWindows
    ? [
        path.join(installRoot, 'resources', 'app', 'node_modules.asar.unpacked', '@vscode', 'ripgrep', 'bin', 'rg.exe'),
        path.join(installRoot, 'resources', 'app', 'node_modules', '@vscode', 'ripgrep', 'bin', 'rg.exe'),
      ]
    : [
        path.join(installRoot, 'resources', 'app', 'node_modules.asar.unpacked', '@vscode', 'ripgrep', 'bin', 'rg'),
        path.join(installRoot, 'resources', 'app', 'node_modules', '@vscode', 'ripgrep', 'bin', 'rg'),
      ]
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }
  // Fall back to a shallow search for the ripgrep binary.
  const stack = [{ dir: path.join(installRoot, 'resources'), depth: 0 }]
  while (stack.length > 0) {
    const { dir, depth } = stack.pop()
    if (depth > 6) continue
    let entries = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        stack.push({ dir: full, depth: depth + 1 })
      } else if (entry.name === (isWindows ? 'rg.exe' : 'rg')) {
        return full
      }
    }
  }
  return null
}

function measureRipgrepSearch(rgPath) {
  const workload = budgets.workload
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rg-bench-'))
  const filesDir = path.join(tempRoot, 'files')
  fs.mkdirSync(filesDir, { recursive: true })
  for (let index = 0; index < workload.workspaceFiles; index += 1) {
    const lines = []
    for (let line = 0; line < workload.workspaceFileLines; line += 1) {
      if (index % 120 === 0 && line === Math.floor(workload.workspaceFileLines / 2)) {
        lines.push(`export const value${index} = '${workload.searchQuery}:${index}'`)
      } else {
        lines.push(`export const value${line} = 'placeholder text for search workload ${index}'`)
      }
    }
    fs.writeFileSync(path.join(filesDir, `file-${String(index).padStart(4, '0')}.ts`), `${lines.join('\n')}\n`)
  }
  try {
    const started = process.hrtime.bigint()
    execFileSync(rgPath, ['--fixed-strings', '--glob', '**/*.ts', workload.searchQuery, filesDir], {
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30000,
    })
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6
    return round(elapsedMs)
  } catch (error) {
    if (error && error.status === 1) {
      // ripgrep exits with 1 when there are no matches; treat as a completed run.
      return null
    }
    return null
  } finally {
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
}

async function main() {
  const veyloraExe = findVeyloraExecutable()
  if (!veyloraExe) {
    console.error(
      'Veylora executable not found. Build it first (npm run build or npm run dist) or pass --veylora <path>.',
    )
    process.exit(checkMode ? 1 : 2)
  }
  const installerPath = findInstaller()
  const veylora = await runVeyloraBenchmark(veyloraExe, installerPath)
  if (!veylora.installerSizeMb && installerPath) {
    veylora.installerSizeMb = round(fs.statSync(installerPath).size / 1024 / 1024, 2)
  }
  const veyloraMetrics = {
    coldStartMs: veylora.coldStartMs ?? veylora.startup?.interactiveMs ?? null,
    idleMemoryMb: veylora.idleMemoryMb ?? null,
    installerSizeMb: veylora.installerSizeMb ?? null,
    largeFileOpenMs: veylora.largeFileOpenMs ?? null,
    workspaceSearchMs: veylora.workspaceSearchMs ?? null,
  }

  const comparison = {
    coldStartMs: null,
    idleMemoryMb: null,
    installerSizeMb: null,
    largeFileOpenMs: null,
    workspaceSearchMs: null,
    searchTool: null,
    notes: [],
  }

  if (!skipVsCode) {
    const codeExe = findVsCodeExecutable()
    if (!codeExe) {
      comparison.notes.push('Visual Studio Code was not found; showing Veylora measurements only.')
    } else {
      try {
        comparison.installerSizeMb = round(directorySize(installRootForExecutable(codeExe)) / 1024 / 1024, 2)
      } catch {
        /* ignore */
      }
      try {
        if (isWindows) {
          const measured = await measureVsCodeWindows(codeExe)
          comparison.coldStartMs = measured.coldStartMs ?? null
          comparison.idleMemoryMb = measured.idleMemoryMb ?? null
          if (isWindows && measured.profileDir) {
            comparison.largeFileOpenMs = await measureVsCodeWindowsLargeFile(
              codeExe,
              measured.profileDir,
              measured.extensionsDir,
            )
          }
          cleanupVsCodeWindows(measured.profileDir)
          try {
            fs.rmSync(measured.tempRoot, { recursive: true, force: true })
          } catch {
            /* ignore */
          }
        } else {
          const measured = await measureVsCodeUnix(codeExe)
          comparison.coldStartMs = measured.coldStartMs
          comparison.idleMemoryMb = measured.idleMemoryMb
          comparison.notes.push(
            'VS Code startup on this platform is approximated by process-tree readiness (no window-title probe).',
          )
        }
      } catch (error) {
        comparison.notes.push(`VS Code measurement failed: ${error instanceof Error ? error.message : String(error)}`)
      }
      const rgPath = findBundledRipgrep(codeExe)
      if (rgPath) {
        comparison.workspaceSearchMs = measureRipgrepSearch(rgPath)
        comparison.searchTool = 'VS Code bundled ripgrep (search engine)'
      } else {
        comparison.notes.push('VS Code bundled ripgrep was not found; workspace search comparison skipped.')
      }
    }
  }

  const passes = {}
  const evaluate = (key) => {
    const value = veyloraMetrics[key]
    if (value === null || value === undefined) return null
    return value <= budgets[key]
  }
  for (const key of ['coldStartMs', 'idleMemoryMb', 'installerSizeMb', 'largeFileOpenMs', 'workspaceSearchMs']) {
    const result = evaluate(key)
    if (result !== null) passes[key] = result
  }

  const summary = {
    veylora: veyloraMetrics,
    vscode: comparison,
    budgets: {
      coldStartMs: budgets.coldStartMs,
      idleMemoryMb: budgets.idleMemoryMb,
      installerSizeMb: budgets.installerSizeMb,
      largeFileOpenMs: budgets.largeFileOpenMs,
      workspaceSearchMs: budgets.workspaceSearchMs,
    },
    passed: passes,
    benchmark: {
      workload: budgets.workload,
      veyloraExe,
      installer: installerPath,
      veyloraReport: veylora,
    },
  }

  if (jsonMode) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    const rows = [
      ['Metric', 'Veylora', 'VS Code', 'Budget'],
      [
        'Cold start to interactive window',
        fmt(veyloraMetrics.coldStartMs, 'ms'),
        fmt(comparison.coldStartMs, 'ms') ?? 'n/a',
        `<= ${budgets.coldStartMs} ms`,
      ],
      [
        'Idle memory (core + UI)',
        fmt(veyloraMetrics.idleMemoryMb, 'MB'),
        fmt(comparison.idleMemoryMb, 'MB') ?? 'n/a',
        `<= ${budgets.idleMemoryMb} MB`,
      ],
      [
        'Installer / installation size',
        fmt(veyloraMetrics.installerSizeMb, 'MB'),
        fmt(comparison.installerSizeMb, 'MB') ?? 'n/a',
        `<= ${budgets.installerSizeMb} MB`,
      ],
      [
        'Large-file open',
        fmt(veyloraMetrics.largeFileOpenMs, 'ms'),
        fmt(comparison.largeFileOpenMs, 'ms') ?? 'n/a',
        `<= ${budgets.largeFileOpenMs} ms`,
      ],
      [
        'Workspace search',
        fmt(veyloraMetrics.workspaceSearchMs, 'ms'),
        fmt(comparison.workspaceSearchMs, 'ms') ?? 'n/a',
        `<= ${budgets.workspaceSearchMs} ms`,
      ],
    ]
    printTable(rows)
    if (comparison.searchTool) console.log(`VS Code search column: ${comparison.searchTool}.`)
    for (const note of comparison.notes) console.log(`Note: ${note}`)
    console.log('')
    for (const [key, pass] of Object.entries(passes)) {
      console.log(`${pass ? 'PASS' : 'FAIL'}  ${key} within budget`)
    }
  }

  const failed = Object.values(passes).some((pass) => pass === false)
  if (checkMode && failed) process.exit(1)
}

function fmt(value, unit) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null
  return `${round(value)} ${unit}`
}

function printTable(rows) {
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => String(row[column] ?? '').length)))
  for (const row of rows) {
    console.log(row.map((cell, column) => String(cell ?? '').padEnd(widths[column])).join('  '))
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
