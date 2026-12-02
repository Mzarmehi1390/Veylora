import * as vscode from 'vscode';
import { selectWorkspaceFolder } from './workspace';

export type ProjectKind =
  | 'node'
  | 'python'
  | 'web'
  | 'rust'
  | 'go'
  | 'typescript'
  | 'java'
  | 'cpp'
  | 'csharp'
  | 'php'
  | 'ruby'
  | 'kotlin'
  | 'swift'
  | 'dart'
  | 'zig'
  | 'elixir'
  | 'lua'
  | 'julia'
  | 'scala'
  | 'haskell'
  | 'nim'
  | 'crystal'
  | 'r'
  | 'perl'
  | 'clojure'
  | 'ocaml'
  | 'fsharp'
  | 'unknown';

export interface TaskSuggestion {
  kind: ProjectKind;
  label: string;
  tasks: Array<{ label: string; command: string; args?: string[] }>;
}

const MARKERS: Array<{ kind: ProjectKind; files: string[] }> = [
  { kind: 'typescript', files: ['tsconfig.json'] },
  { kind: 'node', files: ['package.json'] },
  { kind: 'python', files: ['pyproject.toml', 'requirements.txt', 'setup.py'] },
  { kind: 'web', files: ['index.html', 'public/index.html'] },
  { kind: 'rust', files: ['Cargo.toml'] },
  { kind: 'go', files: ['go.mod'] },
  { kind: 'java', files: ['pom.xml', 'build.gradle', 'build.gradle.kts'] },
  { kind: 'cpp', files: ['CMakeLists.txt'] },
  { kind: 'csharp', files: ['*.csproj', 'Program.cs'] },
  { kind: 'php', files: ['composer.json', 'index.php'] },
  { kind: 'ruby', files: ['Gemfile', 'Rakefile', 'app.rb'] },
  { kind: 'kotlin', files: ['build.gradle.kts', 'src/main/kotlin/Main.kt'] },
  { kind: 'swift', files: ['Package.swift', 'Sources/main.swift'] },
  { kind: 'dart', files: ['pubspec.yaml', 'bin/main.dart'] },
  { kind: 'zig', files: ['build.zig', 'src/main.zig'] },
  { kind: 'elixir', files: ['mix.exs', 'lib/app.ex'] },
  { kind: 'lua', files: ['main.lua'] },
  { kind: 'julia', files: ['Project.toml', 'main.jl'] },
  { kind: 'scala', files: ['build.sbt', 'src/main/scala/Main.scala'] },
  { kind: 'haskell', files: ['Main.hs', '*.cabal'] },
  { kind: 'nim', files: ['main.nim', 'nim.cfg'] },
  { kind: 'crystal', files: ['shard.yml', 'src/main.cr'] },
  { kind: 'r', files: ['main.R', 'DESCRIPTION'] },
  { kind: 'perl', files: ['main.pl', 'cpanfile'] },
  { kind: 'clojure', files: ['deps.edn', 'src/main.clj'] },
  { kind: 'ocaml', files: ['dune-project', 'bin/main.ml', 'dune'] },
  { kind: 'fsharp', files: ['*.fsproj', 'Program.fs'] }
];

export async function detectProjectKind(folder: vscode.WorkspaceFolder): Promise<ProjectKind> {
  for (const marker of MARKERS) {
    for (const rel of marker.files) {
      if (rel.includes('*')) {
        try {
          const entries = await vscode.workspace.fs.readDirectory(folder.uri);
          if (entries.some(([name]) => name.endsWith('.csproj') || name.endsWith('.cabal') || name.endsWith('.fsproj'))) return marker.kind;
        } catch {
          // ignore
        }
        continue;
      }
      const uri = vscode.Uri.joinPath(folder.uri, rel);
      try {
        await vscode.workspace.fs.stat(uri);
        return marker.kind;
      } catch {
        // continue
      }
    }
  }
  return 'unknown';
}

export function suggestTasks(kind: ProjectKind): TaskSuggestion {
  switch (kind) {
    case 'typescript':
      return {
        kind,
        label: 'TypeScript',
        tasks: [
          { label: 'npm: install', command: 'npm', args: ['install'] },
          { label: 'npm: build', command: 'npm', args: ['run', 'build'] },
          { label: 'npm: test', command: 'npm', args: ['test'] },
          { label: 'npm: start', command: 'npm', args: ['start'] }
        ]
      };
    case 'node':
      return {
        kind,
        label: 'Node / npm',
        tasks: [
          { label: 'npm: install', command: 'npm', args: ['install'] },
          { label: 'npm: test', command: 'npm', args: ['test'] },
          { label: 'npm: start', command: 'npm', args: ['start'] }
        ]
      };
    case 'python':
      return {
        kind,
        label: 'Python',
        tasks: [
          { label: 'python: install', command: 'python', args: ['-m', 'pip', 'install', '-r', 'requirements.txt'] },
          { label: 'python: test', command: 'python', args: ['-m', 'pytest'] },
          { label: 'python: run', command: 'python', args: ['main.py'] }
        ]
      };
    case 'web':
      return {
        kind,
        label: 'Static web',
        tasks: [{ label: 'serve', command: 'npx', args: ['--yes', 'serve', '.'] }]
      };
    case 'rust':
      return {
        kind,
        label: 'Rust / Cargo',
        tasks: [
          { label: 'cargo: build', command: 'cargo', args: ['build'] },
          { label: 'cargo: test', command: 'cargo', args: ['test'] },
          { label: 'cargo: run', command: 'cargo', args: ['run'] }
        ]
      };
    case 'go':
      return {
        kind,
        label: 'Go',
        tasks: [
          { label: 'go: build', command: 'go', args: ['build', '.'] },
          { label: 'go: test', command: 'go', args: ['test', './...'] },
          { label: 'go: run', command: 'go', args: ['run', '.'] }
        ]
      };
    case 'java':
      return {
        kind,
        label: 'Java / Maven',
        tasks: [
          { label: 'mvn: compile', command: 'mvn', args: ['compile'] },
          { label: 'mvn: test', command: 'mvn', args: ['test'] },
          { label: 'mvn: package', command: 'mvn', args: ['package'] },
          { label: 'mvn: exec', command: 'mvn', args: ['exec:java'] }
        ]
      };
    case 'cpp':
      return {
        kind,
        label: 'C++ / CMake',
        tasks: [
          { label: 'cmake: configure', command: 'cmake', args: ['-S', '.', '-B', 'build'] },
          { label: 'cmake: build', command: 'cmake', args: ['--build', 'build'] },
          { label: 'cmake: clean', command: 'cmake', args: ['--build', 'build', '--target', 'clean'] }
        ]
      };
    case 'csharp':
      return {
        kind,
        label: 'C# / .NET',
        tasks: [
          { label: 'dotnet: build', command: 'dotnet', args: ['build'] },
          { label: 'dotnet: test', command: 'dotnet', args: ['test'] },
          { label: 'dotnet: run', command: 'dotnet', args: ['run'] }
        ]
      };
    case 'php':
      return {
        kind,
        label: 'PHP',
        tasks: [
          { label: 'php: serve', command: 'php', args: ['-S', '127.0.0.1:8080'] },
          { label: 'php: lint', command: 'php', args: ['-l', 'index.php'] },
          { label: 'composer: install', command: 'composer', args: ['install'] }
        ]
      };
    case 'ruby':
      return {
        kind,
        label: 'Ruby',
        tasks: [
          { label: 'bundle: install', command: 'bundle', args: ['install'] },
          { label: 'ruby: run', command: 'ruby', args: ['app.rb'] },
          { label: 'rake: test', command: 'bundle', args: ['exec', 'rake'] }
        ]
      };
    case 'kotlin':
      return {
        kind,
        label: 'Kotlin / Gradle',
        tasks: [
          { label: 'gradle: build', command: './gradlew', args: ['build'] },
          { label: 'gradle: run', command: './gradlew', args: ['run'] },
          { label: 'gradle: test', command: './gradlew', args: ['test'] }
        ]
      };
    case 'swift':
      return {
        kind,
        label: 'Swift / SPM',
        tasks: [
          { label: 'swift: build', command: 'swift', args: ['build'] },
          { label: 'swift: test', command: 'swift', args: ['test'] },
          { label: 'swift: run', command: 'swift', args: ['run'] }
        ]
      };
    case 'dart':
      return {
        kind,
        label: 'Dart',
        tasks: [
          { label: 'dart: pub get', command: 'dart', args: ['pub', 'get'] },
          { label: 'dart: run', command: 'dart', args: ['run'] },
          { label: 'dart: test', command: 'dart', args: ['test'] }
        ]
      };
    case 'elixir':
      return {
        kind,
        label: 'Elixir / Mix',
        tasks: [
          { label: 'mix: deps.get', command: 'mix', args: ['deps.get'] },
          { label: 'mix: compile', command: 'mix', args: ['compile'] },
          { label: 'mix: test', command: 'mix', args: ['test'] },
          { label: 'mix: run', command: 'mix', args: ['run'] }
        ]
      };
    case 'lua':
      return {
        kind,
        label: 'Lua',
        tasks: [
          { label: 'lua: run', command: 'lua', args: ['main.lua'] },
          { label: 'lua: syntax-check', command: 'luac', args: ['-p', 'main.lua'] }
        ]
      };
    case 'julia':
      return {
        kind,
        label: 'Julia',
        tasks: [
          { label: 'julia: run', command: 'julia', args: ['--project=.', 'main.jl'] },
          { label: 'julia: test', command: 'julia', args: ['--project=.', '-e', 'using Pkg; Pkg.test()'] },
          { label: 'julia: instantiate', command: 'julia', args: ['--project=.', '-e', 'using Pkg; Pkg.instantiate()'] }
        ]
      };
    case 'scala':
      return {
        kind,
        label: 'Scala / sbt',
        tasks: [
          { label: 'sbt: compile', command: 'sbt', args: ['compile'] },
          { label: 'sbt: run', command: 'sbt', args: ['run'] },
          { label: 'sbt: test', command: 'sbt', args: ['test'] }
        ]
      };
    case 'haskell':
      return {
        kind,
        label: 'Haskell / Cabal',
        tasks: [
          { label: 'cabal: build', command: 'cabal', args: ['build'] },
          { label: 'cabal: run', command: 'cabal', args: ['run'] },
          { label: 'ghc: compile', command: 'ghc', args: ['Main.hs'] }
        ]
      };
    case 'nim':
      return {
        kind,
        label: 'Nim',
        tasks: [
          { label: 'nim: compile', command: 'nim', args: ['c', 'main.nim'] },
          { label: 'nim: run', command: 'nim', args: ['r', 'main.nim'] },
          { label: 'nim: clean', command: 'nim', args: ['clean'] }
        ]
      };
    case 'r':
      return {
        kind,
        label: 'R',
        tasks: [
          { label: 'Rscript: run', command: 'Rscript', args: ['main.R'] },
          { label: 'R: check', command: 'R', args: ['CMD', 'check'] }
        ]
      };
    case 'perl':
      return {
        kind,
        label: 'Perl',
        tasks: [
          { label: 'perl: run', command: 'perl', args: ['main.pl'] },
          { label: 'perl: syntax-check', command: 'perl', args: ['-c', 'main.pl'] }
        ]
      };
    case 'clojure':
      return {
        kind,
        label: 'Clojure',
        tasks: [
          { label: 'clj: run', command: 'clj', args: ['-M', '-m', 'main'] },
          { label: 'clj: repl', command: 'clj', args: [] }
        ]
      };
    case 'ocaml':
      return {
        kind,
        label: 'OCaml / Dune',
        tasks: [
          { label: 'dune: build', command: 'dune', args: ['build'] },
          { label: 'dune: run', command: 'dune', args: ['exec', './bin/main.exe'] },
          { label: 'dune: clean', command: 'dune', args: ['clean'] }
        ]
      };
    case 'crystal':
      return {
        kind,
        label: 'Crystal',
        tasks: [
          { label: 'shards: install', command: 'shards', args: ['install'] },
          { label: 'crystal: build', command: 'crystal', args: ['build', 'src/main.cr'] },
          { label: 'crystal: run', command: 'crystal', args: ['run', 'src/main.cr'] }
        ]
      };
    case 'zig':
      return {
        kind,
        label: 'Zig',
        tasks: [
          { label: 'zig: build', command: 'zig', args: ['build'] },
          { label: 'zig: run', command: 'zig', args: ['build', 'run'] },
          { label: 'zig: test', command: 'zig', args: ['build', 'test'] }
        ]
      };
    case 'fsharp':
      return {
        kind,
        label: 'F# / .NET',
        tasks: [
          { label: 'dotnet: build', command: 'dotnet', args: ['build'] },
          { label: 'dotnet: test', command: 'dotnet', args: ['test'] },
          { label: 'dotnet: run', command: 'dotnet', args: ['run'] }
        ]
      };
    default:
      return {
        kind: 'unknown',
        label: 'Generic',
        tasks: []
      };
  }
}

export function buildTasksJson(suggestion: TaskSuggestion): Record<string, unknown> {
  const tasks = suggestion.tasks.map((t) => ({
    label: t.label,
    type: 'shell',
    command: t.command,
    args: t.args ?? [],
    group: 'build',
    problemMatcher: []
  }));
  return {
    version: '2.0.0',
    tasks
  };
}

export async function ensureTasksConfig(
  folder: vscode.WorkspaceFolder,
  output: vscode.OutputChannel
): Promise<boolean> {
  const tasksUri = vscode.Uri.joinPath(folder.uri, '.vscode/tasks.json');
  try {
    await vscode.workspace.fs.stat(tasksUri);
    output.appendLine('.vscode/tasks.json already present — leaving it unchanged.');
    return false;
  } catch {
    // create
  }

  const kind = await detectProjectKind(folder);
  const suggestion = suggestTasks(kind);
  if (suggestion.tasks.length === 0) {
    output.appendLine('No automatic task suggestions for this folder kind.');
    return false;
  }

  const content = JSON.stringify(buildTasksJson(suggestion), null, 2) + '\n';
  const dir = vscode.Uri.joinPath(folder.uri, '.vscode');
  try {
    await vscode.workspace.fs.createDirectory(dir);
  } catch {
    // exists
  }
  await vscode.workspace.fs.writeFile(tasksUri, new TextEncoder().encode(content));
  output.appendLine(`Wrote .vscode/tasks.json (${suggestion.label}) for ${folder.name}.`);
  return true;
}

export async function configureTasks(output: vscode.OutputChannel): Promise<void> {
  const folder = await selectWorkspaceFolder('Configure tasks for which folder?');
  if (!folder) {
    void vscode.window.showWarningMessage('Open a project folder first.');
    return;
  }

  const created = await ensureTasksConfig(folder, output);
  void vscode.window.showInformationMessage(
    created
      ? 'Veylora wrote a starter .vscode/tasks.json for this folder.'
      : 'Tasks configuration already present or no automatic suggestions available.'
  );
}
