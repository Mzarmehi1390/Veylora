import * as vscode from 'vscode';
import { readAiStatus } from './ai';
import { applyModernProfile, applyModernProfileToAll } from './profile';
import {
  applyScaffoldMarker,
  buildWorkspaceConfig,
  displayProjectName,
  listScaffolds,
  planScaffold,
  renderScaffold,
  sanitizeProjectName,
  type ScaffoldId
} from './scaffolds';
import { configureTasks, detectProjectKind, suggestTasks } from './tasks';
import { primaryFolderLabel, selectWorkspaceFolder } from './workspace';

const OUTPUT_CHANNEL = 'Veylora';
let output: vscode.OutputChannel;
let dashboardPanel: vscode.WebviewPanel | undefined;

export function activate(context: vscode.ExtensionContext): void {
  output = vscode.window.createOutputChannel(OUTPUT_CHANNEL);
  context.subscriptions.push(output);

  context.subscriptions.push(
    vscode.commands.registerCommand('veylora.openDashboard', () => openDashboard(context)),
    vscode.commands.registerCommand('veylora.createWorkspaceConfig', () => createWorkspaceConfig()),
    vscode.commands.registerCommand('veylora.showDiagnostics', () => showDiagnostics()),
    vscode.commands.registerCommand('veylora.openSettings', () => vscode.commands.executeCommand('workbench.action.openSettings', 'veylora')),
    vscode.commands.registerCommand('veylora.welcome', () => vscode.commands.executeCommand('workbench.action.openWalkthrough', 'veylora.veylora-core#veylora.gettingStarted')),
    vscode.commands.registerCommand('veylora.workspaceHealth', () => workspaceHealth()),
    vscode.commands.registerCommand('veylora.newProject', () => newProject()),
    vscode.commands.registerCommand('veylora.applyModernProfile', () => applyModernProfile(output)),
    vscode.commands.registerCommand('veylora.applyProfileToAll', () => applyModernProfileToAll(output)),
    vscode.commands.registerCommand('veylora.configureAI', () => vscode.commands.executeCommand('workbench.action.openSettings', 'veylora.ai')),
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

  output.appendLine('Veylora Core 0.4.59 activated.');
}

export function deactivate(): void {
  dashboardPanel?.dispose();
}

function openDashboard(context: vscode.ExtensionContext): void {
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

  const nonce = getNonce();
  dashboardPanel.webview.html = getDashboardHtml(nonce);
  dashboardPanel.webview.onDidReceiveMessage(
    async (msg) => {
      switch (msg.command) {
        case 'newProject':
          await newProject();
          break;
        case 'applyProfile':
          await applyModernProfile(output);
          break;
        case 'init':
          await createWorkspaceConfig();
          break;
        case 'health':
          await workspaceHealth();
          break;
        case 'tasks':
          await configureTasks(output);
          break;
      }
    },
    undefined,
    context.subscriptions
  );

  dashboardPanel.onDidDispose(() => {
    dashboardPanel = undefined;
  }, null, context.subscriptions);
}

function getNonce(): string {
  return Array.from({ length: 32 }, () => Math.random().toString(36)[2]).join('');
}

function getDashboardHtml(nonce: string): string {
  const ai = readAiStatus();
  const folder = primaryFolderLabel();
  const csp = [
    "default-src 'none'",
    `style-src 'nonce-${nonce}'`,
    `script-src 'nonce-${nonce}'`,
    "img-src data:",
    "base-uri 'none'",
    "form-action 'none'"
  ].join('; ');

  return `<!DOCTYPE html>
<html lang="en">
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
  <h1>Veylora <span class="badge">0.4.59</span></h1>
  <div class="card">
    <p><strong>Workspace:</strong> ${escapeHtml(folder)}</p>
    <p><strong>AI:</strong> ${escapeHtml(ai.summary)}</p>
  </div>
  <div class="card">
    <button id="newProject">New Project</button>
    <button id="applyProfile">Apply Modern Profile</button>
    <button id="init">Initialize Workspace</button>
    <button id="health">Health Check</button>
    <button id="tasks">Configure Tasks</button>
  </div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    document.getElementById('newProject').onclick = () => vscode.postMessage({ command: 'newProject' });
    document.getElementById('applyProfile').onclick = () => vscode.postMessage({ command: 'applyProfile' });
    document.getElementById('init').onclick = () => vscode.postMessage({ command: 'init' });
    document.getElementById('health').onclick = () => vscode.postMessage({ command: 'health' });
    document.getElementById('tasks').onclick = () => vscode.postMessage({ command: 'tasks' });
  </script>
</body>
</html>`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

async function createWorkspaceConfig(): Promise<void> {
  const folder = await selectWorkspaceFolder('Initialize workspace for which folder?');
  if (!folder) {
    void vscode.window.showWarningMessage('Open a folder first.');
    return;
  }

  const uri = vscode.Uri.joinPath(folder.uri, '.veylora', 'workspace.json');
  const modern = vscode.workspace.getConfiguration('veylora.modernDefaults').get('enabled', true);
  const config = buildWorkspaceConfig({
    name: folder.name,
    createdAt: new Date().toISOString(),
    modern
  });

  try {
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(folder.uri, '.veylora'));
  } catch { /* exists */ }

  await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(JSON.stringify(config, null, 2) + '\n'));
  output.appendLine(`Wrote .veylora/workspace.json for ${folder.name}.`);
  void vscode.window.showInformationMessage('Veylora workspace initialized.');
}

async function newProject(): Promise<void> {
  const folder = await selectWorkspaceFolder('Create project in which folder?');
  if (!folder) {
    void vscode.window.showWarningMessage('Open a folder first.');
    return;
  }

  const scaffolds = listScaffolds();
  const picked = await vscode.window.showQuickPick(
    scaffolds.map((s) => ({ label: s.label, description: s.detail, id: s.id })),
    { placeHolder: 'Choose a project template' }
  );
  if (!picked) return;

  const rawName = await vscode.window.showInputBox({
    prompt: 'Project name',
    value: folder.name,
    validateInput: (v) => (v.trim() ? null : 'Name required')
  });
  if (!rawName) return;

  const projectName = sanitizeProjectName(rawName);
  const displayName = displayProjectName(rawName);
  const files = renderScaffold(picked.id as ScaffoldId, { projectName, displayName });

  const existing: string[] = [];
  for (const f of files) {
    try {
      await vscode.workspace.fs.stat(vscode.Uri.joinPath(folder.uri, f.relativePath));
      existing.push(f.relativePath);
    } catch { /* missing */ }
  }

  const plan = planScaffold(files, existing);
  for (const file of plan.create) {
    const uri = vscode.Uri.joinPath(folder.uri, file.relativePath);
    const dir = vscode.Uri.joinPath(uri, '..');
    try {
      await vscode.workspace.fs.createDirectory(dir);
    } catch { /* exists */ }
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(file.contents));
  }

  const wsUri = vscode.Uri.joinPath(folder.uri, '.veylora', 'workspace.json');
  let doc: Record<string, unknown> = {};
  try {
    const data = await vscode.workspace.fs.readFile(wsUri);
    doc = JSON.parse(new TextDecoder().decode(data));
  } catch { /* new */ }
  const stamped = applyScaffoldMarker(doc, picked.id as ScaffoldId, new Date().toISOString());
  if (stamped.ok) {
    try {
      await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(folder.uri, '.veylora'));
    } catch { /* */ }
    await vscode.workspace.fs.writeFile(wsUri, new TextEncoder().encode(JSON.stringify(stamped.document, null, 2) + '\n'));
  }

  output.appendLine(`Scaffolded ${picked.id} (${plan.create.length} created, ${plan.skip.length} skipped).`);
  void vscode.window.showInformationMessage(`Created ${picked.label} project (${plan.create.length} files).`);
}

async function workspaceHealth(): Promise<void> {
  const folder = await selectWorkspaceFolder('Health check for which folder?');
  if (!folder) {
    void vscode.window.showWarningMessage('Open a folder first.');
    return;
  }

  const kind = await detectProjectKind(folder);
  const suggestion = suggestTasks(kind);
  const wsUri = vscode.Uri.joinPath(folder.uri, '.veylora', 'workspace.json');
  let hasConfig = false;
  try {
    await vscode.workspace.fs.stat(wsUri);
    hasConfig = true;
  } catch { /* */ }

  const lines = [
    `Folder: ${folder.name}`,
    `Project kind: ${kind}`,
    `Workspace config: ${hasConfig ? 'present' : 'missing'}`,
    `Suggested tasks: ${suggestion.tasks.length}`
  ];
  output.appendLine(lines.join('\n'));
  void vscode.window.showInformationMessage(lines.join(' · '));
}

async function recommendExtensions(): Promise<void> {
  const folder = await selectWorkspaceFolder('Recommend extensions for which folder?');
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
    php: ['bmewburn.vscode-intelephense-client'],
    ruby: ['rebornix.Ruby'],
    kotlin: ['fwcd.kotlin'],
    swift: ['sswg.swift-lang'],
    dart: ['Dart-Code.dart-code'],
    elixir: ['JakeBecker.elixir-ls'],
    clojure: ['betterthantomorrow.calva'],
    ocaml: ['ocamllabs.ocaml-platform'],
    fsharp: ['Ionide.Ionide-fsharp'],
    erlang: ['erlang-ls.erlang-ls'],
    groovy: ['ric-v.groovy'],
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
  };

  const ids = recommendations[kind] ?? [];
  if (ids.length === 0) {
    void vscode.window.showInformationMessage('No specific extension recommendations for this project kind.');
    return;
  }

  void vscode.window.showInformationMessage(`Recommended for ${kind}: ${ids.join(', ')} (search Open VSX).`);
}

async function showDiagnostics(): Promise<void> {
  output.show();
  output.appendLine(`--- Diagnostics ${new Date().toISOString()} ---`);
  output.appendLine(`Version: 0.4.59`);
  output.appendLine(`Folders: ${vscode.workspace.workspaceFolders?.length ?? 0}`);
  output.appendLine(`AI: ${readAiStatus().summary}`);
}

async function checkAndHintInit(): Promise<void> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) return;
  for (const folder of folders) {
    const uri = vscode.Uri.joinPath(folder.uri, '.veylora', 'workspace.json');
    try {
      await vscode.workspace.fs.stat(uri);
    } catch {
      void vscode.window.showInformationMessage(
        'Initialize a Veylora workspace for this folder?',
        'Initialize'
      ).then((choice) => {
        if (choice === 'Initialize') void createWorkspaceConfig();
      });
      break;
    }
  }
}
