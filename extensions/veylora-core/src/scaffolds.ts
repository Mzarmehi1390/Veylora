export const SCAFFOLD_IDS = [
  'python', 'node', 'typescript', 'rust', 'go', 'java', 'cpp', 'csharp',
  'php', 'ruby', 'kotlin', 'swift', 'dart', 'zig', 'elixir', 'lua',
  'julia', 'scala', 'haskell', 'nim', 'crystal', 'r', 'perl', 'clojure', 'web'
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
  {
    id: 'node',
    label: 'Node',
    detail: 'ESM package with start script and node:test',
    openPath: 'src/index.js',
    files: (context) => [
      { relativePath: 'package.json', contents: nodePackage(context.projectName) },
      { relativePath: 'src/index.js', contents: nodeIndex(context.displayName) },
      { relativePath: 'src/index.test.js', contents: nodeTest() },
      { relativePath: '.gitignore', contents: 'node_modules/\ndist/\n.DS_Store\n' },
      { relativePath: '.vscode/tasks.json', contents: tasksJson([{ label: 'Start Node app', type: 'shell', command: 'npm', args: ['start'], group: { kind: 'build', isDefault: true }, problemMatcher: [] }]) },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Node app created with Veylora.', 'npm start', 'Requires Node.js 22+.') }
    ]
  },
  {
    id: 'typescript',
    label: 'TypeScript',
    detail: 'Strict TypeScript ESM package',
    openPath: 'src/index.ts',
    files: (context) => [
      { relativePath: 'package.json', contents: tsPackage(context.projectName) },
      { relativePath: 'tsconfig.json', contents: tsConfig() },
      { relativePath: 'src/index.ts', contents: tsIndex(context.displayName) },
      { relativePath: 'src/index.test.ts', contents: tsTest() },
      { relativePath: '.gitignore', contents: 'node_modules/\ndist/\n.DS_Store\n*.tsbuildinfo\n' },
      { relativePath: '.vscode/tasks.json', contents: tasksJson([{ label: 'Build TypeScript', type: 'shell', command: 'npm', args: ['run', 'build'], group: { kind: 'build', isDefault: true }, problemMatcher: '$tsc' }]) },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local TypeScript app created with Veylora.', 'npm run build && npm start', 'Requires Node.js 22+.') }
    ]
  },
  {
    id: 'rust',
    label: 'Rust',
    detail: 'Cargo binary, edition 2021, no third-party crates',
    openPath: 'src/main.rs',
    files: (context) => [
      { relativePath: 'Cargo.toml', contents: cargoToml(context.projectName) },
      { relativePath: 'src/main.rs', contents: rustMain(context.displayName) },
      { relativePath: '.gitignore', contents: 'target/\nCargo.lock\n.DS_Store\n' },
      { relativePath: '.vscode/tasks.json', contents: tasksJson([{ label: 'Cargo build', type: 'shell', command: 'cargo', args: ['build'], group: { kind: 'build', isDefault: true }, problemMatcher: '$rustc' }]) },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Rust binary created with Veylora.', 'cargo run', 'Requires Rust 1.70+.') }
    ]
  },
  {
    id: 'go',
    label: 'Go',
    detail: 'Go module, stdlib only',
    openPath: 'main.go',
    files: (context) => [
      { relativePath: 'go.mod', contents: goMod(context.projectName) },
      { relativePath: 'main.go', contents: goMain(context.displayName) },
      { relativePath: '.gitignore', contents: '*.exe\n*.so\n.DS_Store\n' },
      { relativePath: '.vscode/tasks.json', contents: tasksJson([{ label: 'Go run', type: 'shell', command: 'go', args: ['run', '.'], group: { kind: 'build', isDefault: true }, problemMatcher: [] }]) },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Go module created with Veylora.', 'go run .', 'Requires Go 1.21+.') }
    ]
  },
  {
    id: 'java',
    label: 'Java',
    detail: 'Maven project, no third-party dependencies',
    openPath: 'src/main/java/App.java',
    files: (context) => [
      { relativePath: 'pom.xml', contents: pomXml(context.projectName) },
      { relativePath: 'src/main/java/App.java', contents: javaMain(context.displayName) },
      { relativePath: '.gitignore', contents: 'target/\n*.class\n.DS_Store\n' },
      { relativePath: '.vscode/tasks.json', contents: tasksJson([{ label: 'Maven compile', type: 'shell', command: 'mvn', args: ['compile'], group: { kind: 'build', isDefault: true }, problemMatcher: [] }]) },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Java Maven app created with Veylora.', 'mvn compile && mvn exec:java', 'Requires JDK 17+ and Maven.') }
    ]
  },
  {
    id: 'cpp',
    label: 'C++',
    detail: 'CMake project, C++17',
    openPath: 'src/main.cpp',
    files: (context) => [
      { relativePath: 'CMakeLists.txt', contents: cmakeLists(context.projectName) },
      { relativePath: 'src/main.cpp', contents: cppMain(context.displayName) },
      { relativePath: '.gitignore', contents: cppGitignore() },
      { relativePath: '.vscode/tasks.json', contents: tasksJson([{ label: 'CMake build', type: 'shell', command: 'cmake', args: ['--build', 'build'], group: { kind: 'build', isDefault: true }, problemMatcher: [] }]) },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local C++ app created with Veylora.', 'cmake -S . -B build && cmake --build build', 'Requires C++17 compiler and CMake 3.16+.') }
    ]
  },
  simpleScaffold('csharp', 'C#', 'Program.cs', 'dotnet new console', 'Requires .NET 8+.'),
  simpleScaffold('php', 'PHP', 'index.php', 'php -S 127.0.0.1:8080', 'Requires PHP 8.2+.'),
  simpleScaffold('ruby', 'Ruby', 'app.rb', 'ruby app.rb', 'Requires Ruby 3.2+.'),
  simpleScaffold('kotlin', 'Kotlin', 'src/main/kotlin/Main.kt', './gradlew run', 'Requires JDK 17+ and Gradle.'),
  simpleScaffold('swift', 'Swift', 'Sources/main.swift', 'swift run', 'Requires Swift 5.9+.'),
  simpleScaffold('dart', 'Dart', 'bin/main.dart', 'dart run', 'Requires Dart 3.0+.'),
  simpleScaffold('zig', 'Zig', 'src/main.zig', 'zig build run', 'Requires Zig 0.11+.'),
  simpleScaffold('elixir', 'Elixir', 'lib/app.ex', 'mix run', 'Requires Elixir 1.15+.'),
  simpleScaffold('lua', 'Lua', 'main.lua', 'lua main.lua', 'Requires Lua 5.4+.'),
  simpleScaffold('julia', 'Julia', 'main.jl', 'julia --project=. main.jl', 'Requires Julia 1.9+.'),
  simpleScaffold('scala', 'Scala', 'src/main/scala/Main.scala', 'sbt run', 'Requires Scala 3 and sbt.'),
  simpleScaffold('haskell', 'Haskell', 'Main.hs', 'cabal run', 'Requires GHC 9.4+.'),
  simpleScaffold('nim', 'Nim', 'main.nim', 'nim r main.nim', 'Requires Nim 2.0+.'),
  simpleScaffold('crystal', 'Crystal', 'src/main.cr', 'crystal run src/main.cr', 'Requires Crystal 1.9+.'),
  simpleScaffold('r', 'R', 'main.R', 'Rscript main.R', 'Requires R 4.3+.'),
  simpleScaffold('perl', 'Perl', 'main.pl', 'perl main.pl', 'Requires Perl 5.36+.'),
  simpleScaffold('clojure', 'Clojure', 'src/main.clj', 'clj -M -m app', 'Requires Clojure 1.11+ and the Clojure CLI.'),
  {
    id: 'web',
    label: 'Web',
    detail: 'Static HTML/CSS/JS, no third-party requests',
    openPath: 'index.html',
    files: (context) => [
      { relativePath: 'index.html', contents: webHtml(context.displayName) },
      { relativePath: 'styles.css', contents: webCss() },
      { relativePath: 'main.js', contents: webJs() },
      { relativePath: '.gitignore', contents: '.DS_Store\n' },
      { relativePath: '.vscode/tasks.json', contents: tasksJson([{ label: 'Serve static site', type: 'shell', command: 'python', args: ['-m', 'http.server', '5173'], isBackground: true, problemMatcher: [] }]) },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Static page created with Veylora.', 'python -m http.server 5173', 'Open http://127.0.0.1:5173/') }
    ]
  }
];

function simpleScaffold(id: ScaffoldId, label: string, openPath: string, run: string, notes: string): ScaffoldTemplate {
  return {
    id,
    label,
    detail: `${label} starter — local only`,
    openPath,
    files: (context) => {
      const files: ScaffoldFile[] = [
        { relativePath: openPath, contents: simpleMain(id, context.displayName) },
        { relativePath: '.gitignore', contents: '.DS_Store\n' },
        { relativePath: 'README.md', contents: readme(context.displayName, `Local ${label} app created with Veylora.`, run, notes) }
      ];
      const extras = extraFiles(id, context.projectName);
      return [...files, ...extras];
    }
  };
}

function extraFiles(id: ScaffoldId, projectName: string): ScaffoldFile[] {
  const safe = projectName.replace(/[^a-zA-Z0-9._-]/g, '-');
  switch (id) {
    case 'csharp':
      return [{ relativePath: 'VeyloraApp.csproj', contents: `<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <OutputType>Exe</OutputType>\n    <TargetFramework>net8.0</TargetFramework>\n    <ImplicitUsings>enable</ImplicitUsings>\n    <Nullable>enable</Nullable>\n  </PropertyGroup>\n</Project>\n` }];
    case 'php':
      return [{ relativePath: 'composer.json', contents: jsonText({ name: safe, description: 'PHP app scaffolded by Veylora.', require: { php: '>=8.2' } }) }];
    case 'ruby':
      return [{ relativePath: 'Gemfile', contents: `# Local Gemfile\ngem 'rake'\n` }];
    case 'kotlin':
      return [{ relativePath: 'build.gradle.kts', contents: `plugins {\n  kotlin("jvm") version "1.9.20"\n  application\n}\n\napplication {\n  mainClass.set("MainKt")\n}\n\nrepositories {\n  mavenCentral()\n}\n` }];
    case 'swift':
      return [{ relativePath: 'Package.swift', contents: `// swift-tools-version:5.9\nimport PackageDescription\n\nlet package = Package(\n  name: "${safe}",\n  targets: [\n    .executableTarget(name: "${safe}")\n  ]\n)\n` }];
    case 'dart':
      return [{ relativePath: 'pubspec.yaml', contents: `name: ${safe}\ndescription: Dart app scaffolded by Veylora.\nversion: 0.1.0\nenvironment:\n  sdk: '>=3.0.0 <4.0.0'\n` }];
    case 'zig':
      return [{ relativePath: 'build.zig', contents: `const std = @import("std");\n\npub fn build(b: *std.Build) void {\n  const target = b.standardTargetOptions(.{});\n  const optimize = b.standardOptimizeOption(.{});\n  const exe = b.addExecutable(.{\n    .name = "${safe}",\n    .root_source_file = b.path("src/main.zig"),\n    .target = target,\n    .optimize = optimize,\n  });\n  b.installArtifact(exe);\n}\n` }];
    case 'elixir':
      return [{ relativePath: 'mix.exs', contents: `defmodule App.MixProject do\n  use Mix.Project\n\n  def project do\n    [\n      app: :app,\n      version: "0.1.0",\n      elixir: "~> 1.15",\n      start_permanent: Mix.env() == :prod,\n      deps: deps()\n    ]\n  end\n\n  def application do\n    [extra_applications: [:logger]]\n  end\n\n  defp deps do\n    []\n  end\nend\n` }];
    case 'julia':
      return [{ relativePath: 'Project.toml', contents: `name = "${safe}"\nuuid = "a1b2c3d4-e5f6-7890-abcd-ef1234567890"\nversion = "0.1.0"\n` }];
    case 'scala':
      return [{ relativePath: 'build.sbt', contents: `name := "${safe}"\nversion := "0.1.0"\nscalaVersion := "3.3.1"\n` }];
    case 'haskell':
      return [{ relativePath: 'app.cabal', contents: `cabal-version: 3.0\nname: ${safe}\nversion: 0.1.0.0\nexecutable app\n  main-is: Main.hs\n  build-depends: base\n  default-language: Haskell2010\n` }];
    case 'crystal':
      return [{ relativePath: 'shard.yml', contents: `name: ${safe}\nversion: 0.1.0\ntargets:\n  app:\n    main: src/main.cr\n` }];
    case 'perl':
      return [{ relativePath: 'cpanfile', contents: `# requires 'Some::Module';\n` }];
    case 'clojure':
      return [{ relativePath: 'deps.edn', contents: `{:paths ["src"]\n :deps {}\n :aliases {:run {:main-opts ["-m" "app"]}}}\n` }];
    default:
      return [];
  }
}

export function isScaffoldId(value: string): value is ScaffoldId {
  return (SCAFFOLD_IDS as readonly string[]).includes(value);
}

export function listScaffolds(): ScaffoldSummary[] {
  return SCAFFOLDS.map(({ id, label, detail, openPath }) => ({ id, label, detail, openPath }));
}

export function scaffoldOpenPath(id: ScaffoldId): string {
  return requireTemplate(id).openPath;
}

export function renderScaffold(id: ScaffoldId, context: ScaffoldContext): ScaffoldFile[] {
  const files = requireTemplate(id).files({
    projectName: sanitizeProjectName(context.projectName),
    displayName: displayProjectName(context.displayName)
  });
  for (const file of files) {
    if (!isSafeRelativePath(file.relativePath)) throw new Error('Unsafe scaffold path: ' + file.relativePath);
    if (!file.contents.endsWith('\n')) throw new Error('Scaffold file must end with a newline: ' + file.relativePath);
  }
  return files.map((file) => ({ relativePath: file.relativePath, contents: file.contents }));
}

export function planScaffold(files: readonly ScaffoldFile[], existingRelativePaths: readonly string[]): ScaffoldPlan {
  const existing = new Set(existingRelativePaths.map(normalizeRelativePath));
  const create: ScaffoldFile[] = [];
  const skip: string[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    const relativePath = normalizeRelativePath(file.relativePath);
    if (!isSafeRelativePath(relativePath)) throw new Error('Unsafe scaffold path: ' + file.relativePath);
    if (seen.has(relativePath)) continue;
    seen.add(relativePath);
    if (existing.has(relativePath)) skip.push(relativePath);
    else create.push({ relativePath, contents: file.contents });
  }
  return { create, skip };
}

export function sanitizeProjectName(value: string): string {
  let slug = value.trim().toLowerCase().replace(/[^a-z0-9._]+/g, '-').replace(/-+/g, '-').replace(/^[-_.]+|[-_.]+$/g, '');
  if (slug.length > 50) slug = slug.slice(0, 50).replace(/[-_.]+$/g, '');
  return slug || 'veylora-app';
}

export function displayProjectName(value: string): string {
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, '').replace(/`/g, '').trim().slice(0, 80);
  return cleaned || 'Veylora App';
}

export function buildWorkspaceConfig(options: {
  name: string;
  createdAt: string;
  modern: boolean;
  scaffoldId?: ScaffoldId;
  scaffoldAppliedAt?: string;
}): Record<string, unknown> {
  const editor = options.modern
    ? { formatOnSave: true, tabSize: 2, insertSpaces: true, wordWrap: 'on', minimap: { enabled: false }, stickyScroll: { enabled: true }, bracketPairColorization: { enabled: true } }
    : { formatOnSave: true, tabSize: 2 };
  const config: Record<string, unknown> = {
    schemaVersion: 2,
    name: options.name,
    createdAt: options.createdAt,
    product: 'Veylora IDE',
    editor,
    tasks: [],
    notes: 'Generated by Veylora Core. Safe to edit.'
  };
  if (options.scaffoldId && options.scaffoldAppliedAt) {
    config.scaffold = { id: options.scaffoldId, appliedAt: options.scaffoldAppliedAt, managedBy: 'veylora-core' };
  }
  return config;
}

export function applyScaffoldMarker(
  existing: unknown,
  id: ScaffoldId,
  appliedAt: string
): { ok: true; document: Record<string, unknown> } | { ok: false; reason: string } {
  if (typeof existing !== 'object' || existing === null || Array.isArray(existing)) {
    return { ok: false, reason: 'workspace.json is not a JSON object' };
  }
  const document: Record<string, unknown> = { ...(existing as Record<string, unknown>) };
  document.scaffold = { id, appliedAt, managedBy: 'veylora-core' };
  return { ok: true, document };
}

export function isSafeRelativePath(relativePath: string): boolean {
  const normalized = normalizeRelativePath(relativePath);
  if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return false;
  return normalized.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..');
}

function requireTemplate(id: ScaffoldId): ScaffoldTemplate {
  const template = SCAFFOLDS.find((item) => item.id === id);
  if (!template) throw new Error('Unknown scaffold: ' + id);
  return template;
}

function normalizeRelativePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\//, '');
}

function jsonText(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n';
}

function tasksJson(tasks: unknown[]): string {
  return jsonText({ version: '2.0.0', tasks });
}

function pyproject(name: string): string {
  return `[project]\nname = ${JSON.stringify(name)}\nversion = \"0.1.0\"\ndescription = \"Python app scaffolded by Veylora.\"\nrequires-python = \">=3.11\"\nreadme = \"README.md\"\n\n[tool.veylora]\ntemplate = \"python\"\nprivacy = \"local-only\"\n`;
}

function pythonMain(displayName: string): string {
  return `\"\"\"Entry point for this Veylora Python project.\"\"\"\n\ndef main() -> None:\n    print(${JSON.stringify(displayName)})\n\nif __name__ == \"__main__\":\n    main()\n`;
}

function pythonGitignore(): string {
  return `__pycache__/\n*.py[cod]\n.venv/\nvenv/\n.pytest_cache/\n.mypy_cache/\ndist/\n*.egg-info/\n`;
}

function nodePackage(name: string): string {
  return jsonText({ name, version: '0.1.0', private: true, type: 'module', description: 'Node app scaffolded by Veylora.', scripts: { start: 'node src/index.js', test: 'node --test' }, engines: { node: '>=22' } });
}

function nodeIndex(displayName: string): string {
  return `import { pathToFileURL } from 'node:url';\n\nexport function greet(name = ${JSON.stringify(displayName)}) {\n  return \`Hello from \${name}\`;\n}\n\nconst invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;\nif (invokedDirectly) {\n  console.log(greet());\n}\n`;
}

function nodeTest(): string {
  return `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { greet } from './index.js';\n\ntest('greet names the caller', () => {\n  assert.match(greet('demo'), /demo/);\n});\n`;
}

function tsPackage(name: string): string {
  return jsonText({ name, version: '0.1.0', private: true, type: 'module', description: 'TypeScript app scaffolded by Veylora.', scripts: { build: 'tsc', start: 'node dist/index.js', test: 'node --experimental-strip-types --test src/index.test.ts' }, engines: { node: '>=22' }, devDependencies: { typescript: '^5.9.0', '@types/node': '^22.0.0' } });
}

function tsConfig(): string {
  return jsonText({ compilerOptions: { target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', outDir: 'dist', rootDir: 'src', strict: true, esModuleInterop: true, skipLibCheck: true, forceConsistentCasingInFileNames: true, declaration: true, sourceMap: true }, include: ['src/**/*'], exclude: ['node_modules', 'dist'] });
}

function tsIndex(displayName: string): string {
  return `export function greet(name = ${JSON.stringify(displayName)}): string {\n  return \`Hello from \${name}\`;\n}\n\nif (import.meta.url === \`file://\${process.argv[1]}\` || process.argv[1]?.endsWith('index.js')) {\n  console.log(greet());\n}\n`;
}

function tsTest(): string {
  return `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { greet } from './index.ts';\n\ntest('greet names the caller', () => {\n  assert.match(greet('demo'), /demo/);\n});\n`;
}

function cargoToml(name: string): string {
  return `[package]\nname = ${JSON.stringify(name)}\nversion = \"0.1.0\"\nedition = \"2021\"\ndescription = \"Rust binary scaffolded by Veylora.\"\n\n[dependencies]\n`;
}

function rustMain(displayName: string): string {
  return `fn main() {\n    println!(\"${displayName.replace(/\"/g, '\\\\\"')}\");\n}\n\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn it_works() {\n        assert!(true);\n    }\n}\n`;
}

function goMod(name: string): string {
  return `module ${name}\n\ngo 1.21\n`;
}

function goMain(displayName: string): string {
  return `package main\n\nimport \"fmt\"\n\nfunc main() {\n\tfmt.Println(${JSON.stringify(displayName)})\n}\n`;
}

function pomXml(name: string): string {
  const safe = name.replace(/[^a-zA-Z0-9._-]/g, '-');
  return `<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<project xmlns=\"http://maven.apache.org/POM/4.0.0\"\n         xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\"\n         xsi:schemaLocation=\"http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd\">\n  <modelVersion>4.0.0</modelVersion>\n  <groupId>com.veylora</groupId>\n  <artifactId>${safe}</artifactId>\n  <version>0.1.0</version>\n  <properties>\n    <maven.compiler.source>17</maven.compiler.source>\n    <maven.compiler.target>17</maven.compiler.target>\n    <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>\n  </properties>\n  <build>\n    <plugins>\n      <plugin>\n        <groupId>org.codehaus.mojo</groupId>\n        <artifactId>exec-maven-plugin</artifactId>\n        <version>3.1.0</version>\n        <configuration>\n          <mainClass>App</mainClass>\n        </configuration>\n      </plugin>\n    </plugins>\n  </build>\n</project>\n`;
}

function javaMain(displayName: string): string {
  return `public class App {\n    public static void main(String[] args) {\n        System.out.println(${JSON.stringify(displayName)});\n    }\n}\n`;
}

function cmakeLists(name: string): string {
  const safe = name.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `cmake_minimum_required(VERSION 3.16)\nproject(${safe} LANGUAGES CXX)\n\nset(CMAKE_CXX_STANDARD 17)\nset(CMAKE_CXX_STANDARD_REQUIRED ON)\n\nadd_executable(${safe} src/main.cpp)\n`;
}

function cppMain(displayName: string): string {
  return `#include <iostream>\n\nint main() {\n    std::cout << ${JSON.stringify(displayName)} << std::endl;\n    return 0;\n}\n`;
}

function cppGitignore(): string {
  return `build/\n*.o\n*.obj\n*.exe\n.DS_Store\n`;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\"/g, '&quot;');
}

function webHtml(displayName: string): string {
  const safe = escapeHtml(displayName);
  return `<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"UTF-8\">\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\">\n  <title>${safe}</title>\n  <link rel=\"stylesheet\" href=\"styles.css\">\n</head>\n<body>\n  <h1>${safe}</h1>\n  <p>Local static page created with Veylora.</p>\n  <script src=\"./main.js\"></script>\n</body>\n</html>\n`;
}

function webCss(): string {
  return `body {\n  font-family: system-ui, sans-serif;\n  margin: 2rem;\n  background: #111;\n  color: #eee;\n}\n`;
}

function webJs(): string {
  return `console.log('Veylora web scaffold ready');\n`;
}

function simpleMain(id: ScaffoldId, displayName: string): string {
  const msg = JSON.stringify(displayName);
  switch (id) {
    case 'csharp': return `using System;\n\nConsole.WriteLine(${msg});\n`;
    case 'php': return `<?php\necho ${msg} . \"\\n\";\n`;
    case 'ruby': return `puts ${msg}\n`;
    case 'kotlin': return `fun main() {\n    println(${msg})\n}\n`;
    case 'swift': return `print(${msg})\n`;
    case 'dart': return `void main() {\n  print(${msg});\n}\n`;
    case 'zig': return `const std = @import(\"std\");\n\npub fn main() void {\n    std.debug.print(\"${displayName.replace(/\"/g, '\\\\\"')}\\n\", .{});\n}\n`;
    case 'elixir': return `defmodule App do\n  def start do\n    IO.puts(${msg})\n  end\nend\n\nApp.start()\n`;
    case 'lua': return `print(${msg})\n`;
    case 'julia': return `println(${msg})\n`;
    case 'scala': return `object Main {\n  def main(args: Array[String]): Unit = {\n    println(${msg})\n  }\n}\n`;
    case 'haskell': return `main :: IO ()\nmain = putStrLn ${msg}\n`;
    case 'nim': return `echo ${msg}\n`;
    case 'crystal': return `puts ${msg}\n`;
    case 'r': return `cat(${msg}, \"\\n\")\n`;
    case 'perl': return `print ${msg}, \"\\n\";\n`;
    case 'clojure': return `(ns app)\n\n(defn -main [& args]\n  (println ${msg}))\n`;
    default: return `// ${displayName}\n`;
  }
}

function readme(displayName: string, intro: string, run: string, notes: string): string {
  return `# ${displayName}\n\n${intro}\n\n## Run\n\n\`\`\`bash\n${run}\n\`\`\`\n\n## Notes\n\n${notes}\n`;
}
