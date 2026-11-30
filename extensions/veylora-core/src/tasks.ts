import * as vscode from 'vscode';

export interface SuggestedTask {
  label: string;
  command: string;
  args?: string[];
}

export interface TaskSuggestion {
  label: string;
  tasks: SuggestedTask[];
}

export async function detectProjectKind(folder: vscode.WorkspaceFolder): Promise<string> {
  const fs = vscode.workspace.fs;
  const root = folder.uri;

  const checks: Array<[string, string]> = [
    ['package.json', 'Node'],
    ['pyproject.toml', 'Python'],
    ['requirements.txt', 'Python'],
    ['Cargo.toml', 'Rust'],
    ['go.mod', 'Go'],
    ['pom.xml', 'Java'],
    ['CMakeLists.txt', 'C++'],
    ['VeyloraApp.csproj', 'C#'],
    ['composer.json', 'PHP'],
    ['index.html', 'Web']
  ];

  const found: string[] = [];
  for (const [file, kind] of checks) {
    try {
      await fs.stat(vscode.Uri.joinPath(root, file));
      if (!found.includes(kind)) found.push(kind);
    } catch {
      // missing
    }
  }

  if (found.length === 0) return 'generic';
  return found.join(' + ');
}

export function suggestTasks(kind: string): TaskSuggestion {
  const lower = kind.toLowerCase();
  const tasks: SuggestedTask[] = [];

  if (lower.includes('node') || lower.includes('typescript')) {
    tasks.push({ label: 'npm start', command: 'npm', args: ['start'] });
  }
  if (lower.includes('python')) {
    tasks.push({ label: 'Run Python', command: 'python', args: ['src/main.py'] });
  }
  if (lower.includes('rust')) {
    tasks.push({ label: 'cargo run', command: 'cargo', args: ['run'] });
  }
  if (lower.includes('go')) {
    tasks.push({ label: 'go run', command: 'go', args: ['run', '.'] });
  }
  if (lower.includes('java')) {
    tasks.push({ label: 'mvn compile', command: 'mvn', args: ['-q', 'compile'] });
  }
  if (lower.includes('c++') || lower.includes('cpp')) {
    tasks.push({ label: 'cmake build', command: 'cmake', args: ['--build', 'build'] });
  }
  if (lower.includes('c#')) {
    tasks.push({ label: 'dotnet run', command: 'dotnet', args: ['run'] });
  }
  if (lower.includes('php')) {
    tasks.push({ label: 'php index.php', command: 'php', args: ['index.php'] });
  }
  if (lower.includes('web')) {
    tasks.push({ label: 'Serve static', command: 'python', args: ['-m', 'http.server', '4173'] });
  }

  return {
    label: tasks.length ? 'Suggested tasks' : 'No tasks',
    tasks
  };
}

export async function configureTasks(output: vscode.OutputChannel): Promise<void> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    void vscode.window.showWarningMessage('Open a project folder before configuring tasks.');
    return;
  }

  const folder = folders[0];
  const kind = await detectProjectKind(folder);
  const suggestion = suggestTasks(kind);

  if (suggestion.tasks.length === 0) {
    void vscode.window.showInformationMessage('No automatic tasks suggested for this project kind.');
    return;
  }

  const vscodeDir = vscode.Uri.joinPath(folder.uri, '.vscode');
  const tasksUri = vscode.Uri.joinPath(vscodeDir, 'tasks.json');

  let existing: { version?: string; tasks?: unknown[] } = { version: '2.0.0', tasks: [] };
  try {
    const raw = await vscode.workspace.fs.readFile(tasksUri);
    const parsed = JSON.parse(new TextDecoder().decode(raw));
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.tasks)) {
      existing = parsed;
    }
  } catch {
    // create new
  }

  const labels = new Set(
    (existing.tasks ?? [])
      .map((t) => (t && typeof t === 'object' && 'label' in t ? String((t as { label: unknown }).label) : ''))
      .filter(Boolean)
  );

  const added: string[] = [];
  for (const task of suggestion.tasks) {
    if (labels.has(task.label)) continue;
    (existing.tasks ??= []).push({
      label: task.label,
      type: 'shell',
      command: task.command,
      args: task.args ?? [],
      problemMatcher: []
    });
    added.push(task.label);
  }

  if (added.length === 0) {
    void vscode.window.showInformationMessage('Suggested tasks are already present.');
    return;
  }

  await vscode.workspace.fs.createDirectory(vscodeDir);
  await vscode.workspace.fs.writeFile(
    tasksUri,
    new TextEncoder().encode(JSON.stringify(existing, null, 2) + '\n')
  );

  output.appendLine('Added tasks: ' + added.join(', '));
  void vscode.window.showInformationMessage('Configured tasks: ' + added.join(', '));
}
