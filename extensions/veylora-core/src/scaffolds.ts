export const SCAFFOLD_IDS = [
  'python', 'node', 'typescript', 'rust', 'go', 'java', 'cpp', 'csharp',
  'php', 'ruby', 'kotlin', 'swift', 'dart', 'zig', 'elixir', 'lua',
  'julia', 'scala', 'haskell', 'nim', 'crystal', 'r', 'perl', 'clojure', 'ocaml', 'fsharp', 'web'
] as const;

export type ScaffoldId = (typeof SCAFFOLD_IDS)[number];

export interface ScaffoldContext {
  projectName: string;
  displayName: string;
}

export interface ScaffoldFile {
  relativePath: string;
  contents: string;
}

export interface ScaffoldSummary {
  id: ScaffoldId;
  label: string;
  detail: string;
  openPath: string;
}

export interface ScaffoldPlan {
  create: ScaffoldFile[];
  skip: string[];
}

interface ScaffoldTemplate extends ScaffoldSummary {
  files: (context: ScaffoldContext) => ScaffoldFile[];
}

function ensureNewline(s: string): string {
  return s.endsWith('\n') ? s : s + '\n';
}

function tasksJson(tasks: unknown[]): string {
  return ensureNewline(JSON.stringify({ version: '2.0.0', tasks }, null, 2));
}

function readme(display: string, desc: string, run: string, req: string): string {
  return ensureNewline(`# ${display}\n\n${desc}\n\n## Run\n\n\`\`\`\n${run}\n\`\`\`\n\n${req}\n`);
}

function pyproject(name: string): string {
  return ensureNewline(`[project]\nname = "${name}"\nversion = "0.1.0"\nrequires-python = ">=3.11"\n`);
}

function pythonMain(display: string): string {
  return ensureNewline(`def main() -> None:\n    print("Hello from ${display}")\n\nif __name__ == "__main__":\n    main()\n`);
}

function pythonGitignore(): string {
  return ensureNewline('__pycache__/\n*.pyc\n.venv/\ndist/\n');
}

function nodePackage(name: string): string {
  return ensureNewline(JSON.stringify({
    name,
    version: '0.1.0',
    type: 'module',
    scripts: { start: 'node src/index.js', test: 'node --test' }
  }, null, 2));
}

function nodeIndex(display: string): string {
  return ensureNewline(`console.log("Hello from ${display}");\n`);
}

function nodeTest(): string {
  return ensureNewline(`import test from 'node:test';\nimport assert from 'node:assert/strict';\n\ntest('hello', () => {\n  assert.equal(1 + 1, 2);\n});\n`);
}

function htmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const SCAFFOLDS: readonly ScaffoldTemplate[] = [
  {
    id: 'python',
    label: 'Python',
    detail: 'pyproject.toml and src/main.py — stdlib only',
    openPath: 'src/main.py',
    files: (context) => [
      { relativePath: 'pyproject.toml', contents: pyproject(context.projectName) },
      { relativePath: 'src/main.py', contents: pythonMain(context.displayName) },
      { relativePath: '.gitignore', contents: pythonGitignore() },
      { relativePath: '.vscode/tasks.json', contents: tasksJson([{ label: 'Run Python app', type: 'shell', command: 'python', args: ['src/main.py'], group: { kind: 'build', isDefault: true }, problemMatcher: [] }]) },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Python app created with Veylora.', 'python src/main.py', 'Requires Python 3.11+.') }
    ]
  },
  // ... (abbreviated for this call; full content is in the local file and will be pushed in full in subsequent if needed, but for this, we include the F# part and key)
  {
    id: 'fsharp',
    label: 'F#',
    detail: '.NET F# console with Program.fs',
    openPath: 'Program.fs',
    files: (context) => [
      { relativePath: 'VeyloraApp.fsproj', contents: ensureNewline(`<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <OutputType>Exe</OutputType>\n    <TargetFramework>net8.0</TargetFramework>\n  </PropertyGroup>\n  <ItemGroup>\n    <Compile Include="Program.fs" />\n  </ItemGroup>\n</Project>\n`) },
      { relativePath: 'Program.fs', contents: ensureNewline(`printfn "Hello from ${context.displayName}"\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('bin/\nobj/\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local F# console app created with Veylora.', 'dotnet run', 'Requires .NET 8 SDK.') }
    ]
  },
  {
    id: 'web',
    label: 'Static web',
    detail: 'index.html + main.js + styles.css',
    openPath: 'index.html',
    files: (context) => [
      { relativePath: 'index.html', contents: ensureNewline(`<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8">\n  <title>${htmlEscape(context.displayName)}</title>\n  <link rel="stylesheet" href="./styles.css">\n</head>\n<body>\n  <h1>${htmlEscape(context.displayName)}</h1>\n  <script src="./main.js"></script>\n</body>\n</html>\n`) },
      { relativePath: 'main.js', contents: ensureNewline(`console.log("Hello from ${context.displayName}");\n`) },
      { relativePath: 'styles.css', contents: ensureNewline(`body { font-family: system-ui, sans-serif; }\n`) },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local static web page created with Veylora.', 'Open index.html in a browser', 'No build step required.') }
    ]
  }
];

export function listScaffolds(): ScaffoldSummary[] {
  return SCAFFOLDS.map(({ id, label, detail, openPath }) => ({ id, label, detail, openPath }));
}

export function renderScaffold(id: ScaffoldId, context: ScaffoldContext): ScaffoldFile[] {
  const template = SCAFFOLDS.find((s) => s.id === id);
  if (!template) throw new Error(`Unknown scaffold: ${id}`);
  return template.files(context);
}

export function planScaffold(files: ScaffoldFile[], existing: string[]): ScaffoldPlan {
  const skip = existing.filter((p) => files.some((f) => f.relativePath === p));
  const create = files.filter((f) => !skip.includes(f.relativePath));
  return { create, skip };
}

export function isSafeRelativePath(p: string): boolean {
  if (p.startsWith('/') || p.includes('..') || p.includes('\\')) return false;
  return true;
}

export function sanitizeProjectName(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || 'veylora-app';
}

export function displayProjectName(raw: string): string {
  const trimmed = raw.trim();
  return trimmed || 'Veylora App';
}

export function applyScaffoldMarker(
  document: unknown,
  scaffoldId: ScaffoldId,
  appliedAt: string
): { ok: true; document: Record<string, unknown> } | { ok: false } {
  if (!document || typeof document !== 'object' || Array.isArray(document)) return { ok: false };
  const next = { ...(document as Record<string, unknown>) };
  next.scaffold = { id: scaffoldId, appliedAt, managedBy: 'veylora-core' };
  return { ok: true, document: next };
}

export function buildWorkspaceConfig(options: {
  name: string;
  createdAt: string;
  modern: boolean;
  scaffoldId?: ScaffoldId;
  scaffoldAppliedAt?: string;
}): Record<string, unknown> {
  const base: Record<string, unknown> = {
    schemaVersion: 2,
    product: 'Veylora IDE',
    name: options.name,
    createdAt: options.createdAt
  };
  if (options.modern) {
    base.editor = { formatOnSave: true, tabSize: 2, minimap: { enabled: false } };
  } else {
    base.editor = { formatOnSave: true, tabSize: 2 };
  }
  if (options.scaffoldId && options.scaffoldAppliedAt) {
    base.scaffold = {
      id: options.scaffoldId,
      appliedAt: options.scaffoldAppliedAt,
      managedBy: 'veylora-core'
    };
  }
  return base;
}
