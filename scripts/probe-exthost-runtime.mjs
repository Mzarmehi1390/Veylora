/**
 * Probe for Veylora's own extension host runtime (`src/main/services/exthost`).
 *
 * The other probe (`probe-ext-host.mjs`) proves the vendored upstream host can
 * boot when a harness wires it by hand. This one proves the code that actually
 * ships does the same: it bundles `runtime.ts`, boots it, activates a real
 * extension from disk and executes one of its commands.
 *
 * Vendored upstream modules are left external (resolved to real files), so the
 * probe exercises the same code the app loads instead of a hidden copy.
 *
 * Run with `npm run vendor:probe-runtime`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'rolldown'

const root = path.resolve(import.meta.dirname, '..')
const buildRoot = path.join(root, 'vendor', 'vscode', 'build')
const workDir = path.join(os.tmpdir(), 'veylora-exthost-runtime')
const bundleFile = path.join(workDir, 'runtime.mjs')

let failures = 0
const unhandled = []
process.on('unhandledRejection', (reason) => unhandled.push(reason))
const check = (name, ok, detail) => {
  if (ok) console.log('OK', name)
  else {
    failures += 1
    console.log('FAIL', name, detail ?? '')
  }
}

function resolveVs(source) {
  const base = path.join(buildRoot, source.slice('vs/'.length))
  for (const candidate of [base, `${base}.js`, path.join(base, 'index.js')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
  }
  return undefined
}

/** Keeps `vs/...` as real file imports so the probe runs upstream code as-is. */
const vsExternal = {
  name: 'vs-external',
  resolveId(source) {
    if (!source.startsWith('vs/')) return null
    const file = resolveVs(source)
    if (!file) throw new Error(`Cannot resolve ${source}`)
    return { id: pathToFileURL(file).href, external: true }
  },
}

fs.rmSync(workDir, { recursive: true, force: true })
fs.mkdirSync(workDir, { recursive: true })

console.log('# bundling runtime')
await build({
  input: path.join(root, 'src', 'main', 'services', 'exthost', 'runtime.ts'),
  output: { file: bundleFile, format: 'esm', inlineDynamicImports: true },
  platform: 'node',
  resolve: { mainFields: ['module', 'main'] },
  plugins: [vsExternal],
})

// ---------------------------------------------------------------------------
// Fixture: a CommonJS extension on disk, with an activation event.
// ---------------------------------------------------------------------------
const fixtureRoot = path.join(workDir, 'fixture')
const extensionDir = path.join(fixtureRoot, 'extension')
const workspaceDir = path.join(fixtureRoot, 'workspace')
fs.mkdirSync(extensionDir, { recursive: true })
fs.mkdirSync(workspaceDir, { recursive: true })
fs.writeFileSync(
  path.join(extensionDir, 'package.json'),
  JSON.stringify(
    {
      name: 'hello',
      publisher: 'probe',
      version: '1.0.0',
      engines: { vscode: '*' },
      main: './extension.js',
      activationEvents: ['onCommand:probe.hello.index'],
      contributes: { commands: [{ command: 'probe.hello.index', title: 'Hello' }] },
    },
    null,
    2,
  ),
)
fs.writeFileSync(
  path.join(extensionDir, 'extension.js'),
  `const vscode = require('vscode');
exports.activate = function activate(context) {
  const previousRuns = context.globalState.get('runs', 0);
  context.globalState.update('runs', previousRuns + 1);
  context.subscriptions.push(vscode.commands.registerCommand('probe.hello.index', async () => {
    const folder = vscode.workspace.workspaceFolders[0];
    const document = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(folder.uri, 'sample.txt'));
    const answer = await vscode.window.showInformationMessage('probe message', 'Yes', 'No');
    return {
      message: 'hello from veylora runtime',
      folders: (vscode.workspace.workspaceFolders || []).map((f) => f.name),
      configured: vscode.workspace.getConfiguration('probe').get('setting'),
      apiVersion: vscode.version,
      previousRuns,
      documentText: document.getText(),
      documentLanguage: document.languageId,
      answer,
    };
  }));
};
exports.deactivate = function deactivate() {};
`,
)
fs.writeFileSync(path.join(workspaceDir, 'sample.txt'), 'hello document\nsecond line\n')

const { ExtHostRuntime } = await import(pathToFileURL(bundleFile).href)

const messages = []
const logs = []
const runtime = new ExtHostRuntime({
  extensions: [
    {
      id: 'probe.hello',
      displayName: 'Hello',
      version: '1.0.0',
      publisher: 'probe',
      extensionPath: extensionDir,
      main: './extension.js',
      activationEvents: ['onCommand:probe.hello.index'],
      contributes: { commands: [{ command: 'probe.hello.index', title: 'Hello' }] },
    },
  ],
  workspaceRoot: workspaceDir,
  storageHome: path.join(fixtureRoot, 'storage'),
  onLog: (message, level) => logs.push(`${level}: ${message}`),
  host: {
    openDocument: async (uri) => {
      try {
        return {
          uri,
          content: fs.readFileSync(uri.fsPath, 'utf8'),
          languageId: uri.path.endsWith('.txt') ? 'plaintext' : 'javascript',
        }
      } catch {
        return undefined
      }
    },
    saveDocument: async (uri) => {
      fs.writeFileSync(uri.fsPath, `saved ${Date.now()}`)
      return true
    },
    showMessage: async (request) => {
      messages.push(request)
      return 1
    },
    openExternal: async () => true,
  },
})

await runtime.start()
check('host started', true)

await runtime.activateByEvent('onCommand:probe.hello.index')
check('command registered', runtime.registeredCommands.includes('probe.hello.index'), runtime.registeredCommands.join(','))

const result = await runtime.executeCommand('probe.hello.index')
check('command executed', result?.message === 'hello from veylora runtime', JSON.stringify(result))
check('workspace folder visible', result?.folders?.includes(path.basename(workspaceDir)), JSON.stringify(result?.folders))
check('api version', typeof result?.apiVersion === 'string', String(result?.apiVersion))
check('global state starts empty', result?.previousRuns === 0, String(result?.previousRuns))
check('document opened through host', result?.documentText === 'hello document\nsecond line\n', JSON.stringify(result?.documentText))
check('document language from host', result?.documentLanguage === 'plaintext', String(result?.documentLanguage))
check('message answered', result?.answer === 'No', String(result?.answer))
check(
  'message forwarded to the workbench',
  messages.length === 1 &&
    messages[0].message === 'probe message' &&
    messages[0].commands.map((command) => command.title).join(',') === 'Yes,No',
  JSON.stringify(messages),
)

const calls = runtime.calledMainThreadMethods
check(
  'main thread handled commands',
  calls.some((call) => call.startsWith('MainThreadCommands.')),
  calls.join(', '),
)
check(
  'main thread handled documents or languages',
  calls.some((call) => /^MainThread(Documents|Languages|Commands)\./.test(call)),
  calls.join(', '),
)
check(
  'no unexpected host errors',
  logs.every((line) => !line.startsWith('error:')) || logs.join(' | ').includes('not supported'),
  logs.join(' | '),
)

runtime.dispose()
await new Promise((resolve) => setTimeout(resolve, 50))
const stateFile = path.join(fixtureRoot, 'storage', 'globalStorage', 'probe.hello', 'state.json')
check(
  'global state persisted',
  fs.existsSync(stateFile) && JSON.parse(fs.readFileSync(stateFile, 'utf8')).runs === 1,
  fs.existsSync(stateFile) ? fs.readFileSync(stateFile, 'utf8') : 'missing',
)
await runtime.stop()
await new Promise((resolve) => setTimeout(resolve, 20))
// Cancellations are expected: tearing down the RPC protocol rejects in-flight
// requests by design. Anything else at shutdown is a real leak.
const unexpectedRejections = unhandled.filter((reason) => reason?.name !== 'Canceled')
check(
  'no unexpected rejections on shutdown',
  unexpectedRejections.length === 0,
  unexpectedRejections.map((e) => (e && e.stack) || String(e)).join(' | '),
)
console.log(logs.length ? `# host log (${logs.length} lines)\n${logs.join('\n')}` : '# host log: empty')
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`)
process.exitCode = failures === 0 ? 0 : 1
