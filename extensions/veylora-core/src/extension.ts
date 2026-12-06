import * as vscode from 'vscode';
import { readAiStatus } from './ai';
import { applyModernProfile, applyModernProfileToAll } from './profile';
import {
  applyScaffoldMarker,
  buildWorkspaceConfig,
  displayProjectName,
  isSafeRelativePath,
  listScaffolds,
  planScaffold,
  renderScaffold,
  sanitizeProjectName
} from './scaffolds';
import { configureTasks, detectProjectKind } from './tasks';
import { selectWorkspaceFolder } from './workspace';

let dashboardPanel: vscode.WebviewPanel | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Veylora');
  context.subscriptions.push(output);

  context.subscriptions.push(
    vscode.commands.registerCommand('veylora.openDashboard', () => openDashboard(context)),
    vscode.commands.registerCommand('veylora.createWorkspaceConfig', () => initWorkspace(output)),
    vscode.commands.registerCommand('veylora.showDiagnostics', () => showDiagnostics()),
    vscode.commands.registerCommand('veylora.openSettings', () => vscode.commands.executeCommand('workbench.action.openSettings', 'veylora')),
    vscode.commands.registerCommand('veylora.welcome', () => vscode.commands.executeCommand('workbench.action.openWalkthrough', 'veylora.gettingStarted')),
    vscode.commands.registerCommand('veylora.workspaceHealth', () => workspaceHealth(output)),
    vscode.commands.registerCommand('veylora.newProject', () => newProject(output)),
    vscode.commands.registerCommand('veylora.applyModernProfile', () => applyModernProfile(output)),
    vscode.commands.registerCommand('veylora.applyProfileToAll', () => applyModernProfileToAll(output)),
    vscode.commands.registerCommand('veylora.configureAI', () => configureAI()),
    vscode.commands.registerCommand('veylora.configureTasks', () => configureTasks(output)),
    vscode.commands.registerCommand('veylora.recommendExtensions', () => recommendExtensions())
  );

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  status.command = 'veylora.openDashboard';
  status.text = '$(sparkle) Veylora';
  status.tooltip = 'Open Veylora Dashboard';
  status.show();
  context.subscriptions.push(status);

  if (vscode.workspace.getConfiguration('veylora.workspace').get('autoInitHint', true)) {
    void checkAndHintInit();
  }

  output.appendLine('Veylora Core 0.4.62 activated.');
}

export function deactivate(): void {
  dashboardPanel?.dispose();
}

function openDashboard(_context: vscode.ExtensionContext): void {
  if (dashboardPanel) {
    dashboardPanel.reveal(vscode.ViewColumn.One);
    return;
  }
  dashboardPanel = vscode.window.createWebviewPanel(
    'veyloraDashboard',
    'Veylora Dashboard',
    vscode.ViewColumn.One,
    { enableScripts: true, retainContextWhenHidden: true }
  );
  dashboardPanel.onDidDispose(() => { dashboardPanel = undefined; });
  const nonce = getNonce();
  const csp = `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';`;
  const folder = vscode.workspace.workspaceFolders?.[0]?.name ?? 'No folder open';
  const ai = readAiStatus();
  dashboardPanel.webview.html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Veylora Dashboard</title>
  <style nonce="${nonce}">
    body { font-family: system-ui, sans-serif; padding: 1.5rem; background: var(--vscode-editor-background); color: var(--vscode-editor-foreground); }
    h1 { margin-top: 0; }
    .card { border: 1px solid var(--vscode-widget-border); border-radius: 8px; padding: 1rem; margin-bottom: 1rem; }
    button { margin: 0.25rem; padding: 0.5rem 1rem; }
    .badge { display: inline-block; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); padding: 0.2rem 0.5rem; border-radius: 4px; font-size: 0.8rem; }
  </style>
</head>
<body>
  <h1>Veylora <span class="badge">0.4.62</span></h1>
  <div class="card">
    <p><strong>Workspace:</strong> ${escapeHtml(folder)}</p>
    <p><strong>AI:</strong> ${escapeHtml(ai.summary)}</p>
  </div>
  <div class="card">
    <button id="newProject">New Project</button>
    <button id="applyProfile">Apply Modern Profile</button>
    <button id="health">Health Check</button>
    <button id="tasks">Configure Tasks</button>
    <button id="recommend">Recommend Extensions</button>
  </div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    document.getElementById('newProject').onclick = () => vscode.postMessage({ command: 'newProject' });
    document.getElementById('applyProfile').onclick = () => vscode.postMessage({ command: 'applyProfile' });
    document.getElementById('health').onclick = () => vscode.postMessage({ command: 'health' });
    document.getElementById('tasks').onclick = () => vscode.postMessage({ command: 'tasks' });
    document.getElementById('recommend').onclick = () => vscode.postMessage({ command: 'recommend' });
  </script>
</body>
</html>`;
  dashboardPanel.webview.onDidReceiveMessage(async (msg) => {
    if (msg.command === 'newProject') void newProject(vscode.window.createOutputChannel('Veylora'));
    if (msg.command === 'applyProfile') void applyModernProfile(vscode.window.createOutputChannel('Veylora'));
    if (msg.command === 'health') void workspaceHealth(vscode.window.createOutputChannel('Veylora'));
    if (msg.command === 'tasks') void configureTasks(vscode.window.createOutputChannel('Veylora'));
    if (msg.command === 'recommend') void recommendExtensions();
  });
}

function getNonce(): string {
  return Math.random().toString(36).slice(2);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function initWorkspace(output: vscode.OutputChannel): Promise<void> {
  const folder = await selectWorkspaceFolder();
  if (!folder) return;
  const configUri = vscode.Uri.joinPath(folder.uri, '.veylora', 'workspace.json');
  try {
    await vscode.workspace.fs.stat(configUri);
    void vscode.window.showInformationMessage('Workspace config already exists.');
    return;
  } catch { /* create */ }
  const config = buildWorkspaceConfig('web', new Date().toISOString());
  await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(folder.uri, '.veylora'));
  await vscode.workspace.fs.writeFile(configUri, Buffer.from(config));
  output.appendLine('Created .veylora/workspace.json');
  void vscode.window.showInformationMessage('Veylora workspace initialized.');
}

async function newProject(output: vscode.OutputChannel): Promise<void> {
  const scaffolds = listScaffolds();
  const picked = await vscode.window.showQuickPick(
    scaffolds.map((s) => ({ label: s.label, description: s.detail, id: s.id })),
    { placeHolder: 'Choose a project template' }
  );
  if (!picked) return;
  const folder = await selectWorkspaceFolder();
  if (!folder) return;
  const name = await vscode.window.showInputBox({ prompt: 'Project name', value: sanitizeProjectName(folder.name) });
  if (!name) return;
  const ctx = { projectName: sanitizeProjectName(name), displayName: displayProjectName(name) };
  const files = renderScaffold(picked.id, ctx);
  const existing: string[] = [];
  for (const f of files) {
    try {
      await vscode.workspace.fs.stat(vscode.Uri.joinPath(folder.uri, f.relativePath));
      existing.push(f.relativePath);
    } catch { /* new */ }
  }
  const plan = planScaffold(files, existing);
  for (const f of plan.create) {
    if (!isSafeRelativePath(f.relativePath)) continue;
    const uri = vscode.Uri.joinPath(folder.uri, f.relativePath);
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
    await vscode.workspace.fs.writeFile(uri, Buffer.from(f.contents));
  }
  const configUri = vscode.Uri.joinPath(folder.uri, '.veylora', 'workspace.json');
  let doc: Record<string, unknown> = {};
  try {
    const buf = await vscode.workspace.fs.readFile(configUri);
    doc = JSON.parse(Buffer.from(buf).toString());
  } catch { /* new */ }
  const updated = applyScaffoldMarker(doc, picked.id, new Date().toISOString());
  await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(folder.uri, '.veylora'));
  await vscode.workspace.fs.writeFile(configUri, Buffer.from(JSON.stringify(updated, null, 2) + '\n'));
  output.appendLine(`Scaffolded ${picked.id} (${plan.create.length} files created, ${plan.skip.length} skipped).`);
  void vscode.window.showInformationMessage(`Created ${picked.label} project.`);
  const openPath = scaffolds.find((s) => s.id === picked.id)?.openPath;
  if (openPath) {
    const openUri = vscode.Uri.joinPath(folder.uri, openPath);
    try {
      await vscode.window.showTextDocument(openUri);
    } catch { /* ignore */ }
  }
}

async function workspaceHealth(output: vscode.OutputChannel): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    void vscode.window.showWarningMessage('Open a folder first.');
    return;
  }
  const kind = await detectProjectKind(folder);
  output.appendLine(`Project kind: ${kind}`);
  void vscode.window.showInformationMessage(`Workspace health: ${kind}`);
}

async function configureAI(): Promise<void> {
  void vscode.commands.executeCommand('workbench.action.openSettings', 'veylora.ai');
}

async function recommendExtensions(): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    void vscode.window.showWarningMessage('Open a folder first.');
    return;
  }
  const kind = await detectProjectKind(folder);
  const recommendations: Record<string, string[]> = {
    python: ['ms-python.python'],
    typescript: ['ms-vscode.vscode-typescript-next'],
    rust: ['rust-lang.rust-analyzer'],
    go: ['golang.go'],
    java: ['vscjava.vscode-java-pack'],
    cpp: ['ms-vscode.cpptools'],
    c: ['ms-vscode.cpptools'],
    csharp: ['ms-dotnettools.csharp'],
    php: ['bmewburn.vscode-intelephense-client'],
    ruby: ['rebornix.Ruby'],
    kotlin: ['fwcd.kotlin'],
    swift: ['sswg.swift-lang'],
    dart: ['Dart-Code.dart-code'],
    flutter: ['Dart-Code.flutter'],
    zig: ['ziglang.vscode-zig'],
    elixir: ['JakeBecker.elixir-ls'],
    lua: ['sumneko.lua'],
    julia: ['julialang.language-julia'],
    scala: ['scalameta.metals'],
    haskell: ['haskell.haskell'],
    nim: ['nimsaem.nimvscode'],
    crystal: ['crystal-lang-tools.crystal-lang'],
    r: ['REditorSupport.r'],
    perl: ['richterger.Perl'],
    clojure: ['betterthantomorrow.calva'],
    ocaml: ['ocamllabs.ocaml-platform'],
    fsharp: ['Ionide.Ionide-fsharp'],
    erlang: ['erlang-ls.erlang-ls'],
    groovy: ['ric-v.groovy'],
    shell: [],
    powershell: ['ms-vscode.powershell'],
    docker: ['ms-azuretools.vscode-docker'],
    terraform: ['hashicorp.terraform'],
    kubernetes: ['ms-kubernetes-tools.vscode-kubernetes-tools'],
    ansible: ['redhat.ansible'],
    helm: ['ms-kubernetes-tools.vscode-kubernetes-tools'],
    deno: ['denoland.vscode-deno'],
    bun: ['oven-sh.bun-vscode'],
    vue: ['Vue.volar'],
    svelte: ['svelte.svelte-vscode'],
    react: ['dsznajder.es7-react-js-snippets'],
    angular: ['angular.ng-template'],
    solid: ['solidjs-community.solid-snippets'],
    preact: ['preactjs.preact-vscode'],
    astro: ['astro-build.astro-vscode'],
    lit: ['runem.lit-plugin'],
    qwik: ['qwikdev.qwik'],
    nextjs: ['ms-vscode.vscode-typescript-next'],
    remix: ['remix-run.remix-vscode'],
    nuxt: ['Nuxtr.nuxtr-vscode'],
    sveltekit: ['svelte.svelte-vscode'],
    solidstart: ['solidjs-community.solid-snippets'],
    tauri: ['rust-lang.rust-analyzer'],
  };

  const ids = recommendations[kind] ?? [];
  if (ids.length === 0) {
    void vscode.window.showInformationMessage('No specific extension recommendations for this project kind.');
    return;
  }

  void vscode.window.showInformationMessage(`Recommended for ${kind}: ${ids.join(', ')} (search Open VSX).`);
}

async function showDiagnostics(): Promise<void> {
  const output = vscode.window.createOutputChannel('Veylora');
  output.appendLine(`Version: 0.4.62`);
  output.appendLine(`Workspace folders: ${vscode.workspace.workspaceFolders?.length ?? 0}`);
  output.show();
}

async function checkAndHintInit(): Promise<void> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders?.length) return;
  const configUri = vscode.Uri.joinPath(folders[0].uri, '.veylora', 'workspace.json');
  try {
    await vscode.workspace.fs.stat(configUri);
  } catch {
    void vscode.window.showInformationMessage('Initialize Veylora workspace?', 'Yes').then((choice) => {
      if (choice === 'Yes') void vscode.commands.executeCommand('veylora.createWorkspaceConfig');
    });
  }
}
