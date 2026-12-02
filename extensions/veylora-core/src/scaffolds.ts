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
  {
    id: 'node',
    label: 'Node',
    detail: 'ESM package with start script and node:test',
    openPath: 'src/index.js',
    files: (context) => [
      { relativePath: 'package.json', contents: nodePackage(context.projectName) },
      { relativePath: 'src/index.js', contents: nodeIndex(context.displayName) },
      { relativePath: 'src/index.test.js', contents: nodeTest() },
      { relativePath: '.gitignore', contents: ensureNewline('node_modules/\ndist/\n.DS_Store') },
      { relativePath: '.vscode/tasks.json', contents: tasksJson([{ label: 'Start Node app', type: 'shell', command: 'npm', args: ['start'], group: { kind: 'build', isDefault: true }, problemMatcher: [] }]) },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Node app created with Veylora.', 'npm start', 'Requires Node.js 22+.') }
    ]
  },
  {
    id: 'typescript',
    label: 'TypeScript',
    detail: 'strict tsconfig and src/index.ts',
    openPath: 'src/index.ts',
    files: (context) => [
      { relativePath: 'package.json', contents: ensureNewline(JSON.stringify({ name: context.projectName, version: '0.1.0', scripts: { build: 'tsc', start: 'node dist/index.js' } }, null, 2)) },
      { relativePath: 'tsconfig.json', contents: ensureNewline(JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'NodeNext', outDir: 'dist', rootDir: 'src' }, include: ['src'] }, null, 2)) },
      { relativePath: 'src/index.ts', contents: ensureNewline(`console.log("Hello from ${context.displayName}");\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('node_modules/\ndist/\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local TypeScript app created with Veylora.', 'npm start', 'Requires Node.js 22+ and TypeScript.') }
    ]
  },
  {
    id: 'rust',
    label: 'Rust',
    detail: 'Cargo.toml and src/main.rs',
    openPath: 'src/main.rs',
    files: (context) => [
      { relativePath: 'Cargo.toml', contents: ensureNewline(`[package]\nname = "${context.projectName}"\nversion = "0.1.0"\nedition = "2021"\n`) },
      { relativePath: 'src/main.rs', contents: ensureNewline(`fn main() {\n    println!("Hello from ${context.displayName}");\n}\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('/target\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Rust app created with Veylora.', 'cargo run', 'Requires Rust and Cargo.') }
    ]
  },
  {
    id: 'go',
    label: 'Go',
    detail: 'go.mod and main.go',
    openPath: 'main.go',
    files: (context) => [
      { relativePath: 'go.mod', contents: ensureNewline(`module ${context.projectName}\n\ngo 1.22\n`) },
      { relativePath: 'main.go', contents: ensureNewline(`package main\n\nimport "fmt"\n\nfunc main() {\n    fmt.Println("Hello from ${context.displayName}")\n}\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('bin/\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Go app created with Veylora.', 'go run .', 'Requires Go 1.22+.') }
    ]
  },
  {
    id: 'java',
    label: 'Java',
    detail: 'Maven pom.xml and App.java',
    openPath: 'src/main/java/App.java',
    files: (context) => [
      { relativePath: 'pom.xml', contents: ensureNewline(`<?xml version="1.0" encoding="UTF-8"?>\n<project xmlns="http://maven.apache.org/POM/4.0.0">\n  <modelVersion>4.0.0</modelVersion>\n  <groupId>com.veylora</groupId>\n  <artifactId>${context.projectName}</artifactId>\n  <version>0.1.0</version>\n  <properties>\n    <maven.compiler.source>21</maven.compiler.source>\n    <maven.compiler.target>21</maven.compiler.target>\n  </properties>\n</project>\n`) },
      { relativePath: 'src/main/java/App.java', contents: ensureNewline(`public class App {\n    public static void main(String[] args) {\n        System.out.println("Hello from ${context.displayName}");\n    }\n}\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('target/\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Java Maven app created with Veylora.', 'mvn exec:java', 'Requires JDK 21+ and Maven.') }
    ]
  },
  {
    id: 'cpp',
    label: 'C++',
    detail: 'CMakeLists.txt and src/main.cpp',
    openPath: 'src/main.cpp',
    files: (context) => [
      { relativePath: 'CMakeLists.txt', contents: ensureNewline(`cmake_minimum_required(VERSION 3.16)\nproject(${context.projectName})\nadd_executable(app src/main.cpp)\n`) },
      { relativePath: 'src/main.cpp', contents: ensureNewline(`#include <iostream>\n\nint main() {\n    std::cout << "Hello from ${context.displayName}" << std::endl;\n    return 0;\n}\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('build/\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local C++ CMake app created with Veylora.', 'cmake -S . -B build && cmake --build build', 'Requires CMake and a C++ compiler.') }
    ]
  },
  {
    id: 'csharp',
    label: 'C#',
    detail: '.NET console with Program.cs',
    openPath: 'Program.cs',
    files: (context) => [
      { relativePath: 'VeyloraApp.csproj', contents: ensureNewline(`<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <OutputType>Exe</OutputType>\n    <TargetFramework>net8.0</TargetFramework>\n    <ImplicitUsings>enable</ImplicitUsings>\n    <Nullable>enable</Nullable>\n  </PropertyGroup>\n</Project>\n`) },
      { relativePath: 'Program.cs', contents: ensureNewline(`Console.WriteLine("Hello from ${context.displayName}");\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('bin/\nobj/\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local C# console app created with Veylora.', 'dotnet run', 'Requires .NET 8 SDK.') }
    ]
  },
  {
    id: 'php',
    label: 'PHP',
    detail: 'index.php and composer.json',
    openPath: 'index.php',
    files: (context) => [
      { relativePath: 'index.php', contents: ensureNewline(`<?php\necho "Hello from ${context.displayName}\n";\n`) },
      { relativePath: 'composer.json', contents: ensureNewline(JSON.stringify({ name: context.projectName, type: 'project', require: { php: '>=8.2' } }, null, 2)) },
      { relativePath: '.gitignore', contents: ensureNewline('vendor/\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local PHP app created with Veylora.', 'php index.php', 'Requires PHP 8.2+.') }
    ]
  },
  {
    id: 'ruby',
    label: 'Ruby',
    detail: 'app.rb and Gemfile',
    openPath: 'app.rb',
    files: (context) => [
      { relativePath: 'app.rb', contents: ensureNewline(`puts "Hello from ${context.displayName}"\n`) },
      { relativePath: 'Gemfile', contents: ensureNewline(`# Local Gemfile created by Veylora (no remote source)\ngem "rake"\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('.bundle/\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Ruby app created with Veylora.', 'ruby app.rb', 'Requires Ruby 3.2+.') }
    ]
  },
  {
    id: 'kotlin',
    label: 'Kotlin',
    detail: 'Gradle Kotlin DSL and Main.kt',
    openPath: 'src/main/kotlin/Main.kt',
    files: (context) => [
      { relativePath: 'build.gradle.kts', contents: ensureNewline(`plugins {\n    kotlin("jvm") version "2.0.0"\n}\nrepositories { mavenCentral() }\n`) },
      { relativePath: 'src/main/kotlin/Main.kt', contents: ensureNewline(`fun main() {\n    println("Hello from ${context.displayName}")\n}\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('.gradle/\nbuild/\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Kotlin app created with Veylora.', './gradlew run', 'Requires JDK and Gradle.') }
    ]
  },
  {
    id: 'swift',
    label: 'Swift',
    detail: 'Package.swift and Sources/main.swift',
    openPath: 'Sources/main.swift',
    files: (context) => [
      { relativePath: 'Package.swift', contents: ensureNewline(`// swift-tools-version: 5.10\nimport PackageDescription\nlet package = Package(name: "${context.projectName}")\n`) },
      { relativePath: 'Sources/main.swift', contents: ensureNewline(`print("Hello from ${context.displayName}")\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('.build/\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Swift package created with Veylora.', 'swift run', 'Requires Swift 5.10+.') }
    ]
  },
  {
    id: 'dart',
    label: 'Dart',
    detail: 'pubspec.yaml and bin/main.dart',
    openPath: 'bin/main.dart',
    files: (context) => [
      { relativePath: 'pubspec.yaml', contents: ensureNewline(`name: ${context.projectName}\nenvironment:\n  sdk: ^3.5.0\n`) },
      { relativePath: 'bin/main.dart', contents: ensureNewline(`void main() {\n  print('Hello from ${context.displayName}');\n}\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('.dart_tool/\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Dart app created with Veylora.', 'dart run', 'Requires Dart 3.5+.') }
    ]
  },
  {
    id: 'zig',
    label: 'Zig',
    detail: 'build.zig and src/main.zig',
    openPath: 'src/main.zig',
    files: (context) => [
      { relativePath: 'build.zig', contents: ensureNewline(`const std = @import("std");\npub fn build(b: *std.Build) void {\n    _ = b;\n}\n`) },
      { relativePath: 'src/main.zig', contents: ensureNewline(`const std = @import("std");\npub fn main() void {\n    std.debug.print("Hello from ${context.displayName}\\n", .{});\n}\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('zig-cache/\nzig-out/\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Zig app created with Veylora.', 'zig build run', 'Requires Zig 0.13+.') }
    ]
  },
  {
    id: 'elixir',
    label: 'Elixir',
    detail: 'mix.exs and lib/app.ex',
    openPath: 'lib/app.ex',
    files: (context) => [
      { relativePath: 'mix.exs', contents: ensureNewline(`defmodule ${context.projectName.replace(/-/g, '').replace(/^./, c => c.toUpperCase())}.MixProject do\n  use Mix.Project\n  def project do\n    [app: :${context.projectName}, version: "0.1.0"]\n  end\nend\n`) },
      { relativePath: 'lib/app.ex', contents: ensureNewline(`defmodule App do\n  def hello do\n    IO.puts("Hello from ${context.displayName}")\n  end\nend\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('_build/\ndeps/\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Elixir app created with Veylora.', 'mix run', 'Requires Elixir 1.17+.') }
    ]
  },
  {
    id: 'lua',
    label: 'Lua',
    detail: 'main.lua',
    openPath: 'main.lua',
    files: (context) => [
      { relativePath: 'main.lua', contents: ensureNewline(`print("Hello from ${context.displayName}")\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('*.luac\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Lua script created with Veylora.', 'lua main.lua', 'Requires Lua 5.4+.') }
    ]
  },
  {
    id: 'julia',
    label: 'Julia',
    detail: 'Project.toml and main.jl',
    openPath: 'main.jl',
    files: (context) => [
      { relativePath: 'Project.toml', contents: ensureNewline(`name = "${context.projectName}"\nversion = "0.1.0"\n`) },
      { relativePath: 'main.jl', contents: ensureNewline(`println("Hello from ${context.displayName}")\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('Manifest.toml\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Julia app created with Veylora.', 'julia --project=. main.jl', 'Requires Julia 1.10+.') }
    ]
  },
  {
    id: 'scala',
    label: 'Scala',
    detail: 'build.sbt and Main.scala',
    openPath: 'src/main/scala/Main.scala',
    files: (context) => [
      { relativePath: 'build.sbt', contents: ensureNewline(`name := "${context.projectName}"\nversion := "0.1.0"\nscalaVersion := "3.5.0"\n`) },
      { relativePath: 'src/main/scala/Main.scala', contents: ensureNewline(`object Main {\n  def main(args: Array[String]): Unit = {\n    println("Hello from ${context.displayName}")\n  }\n}\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('target/\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Scala app created with Veylora.', 'sbt run', 'Requires Scala 3 and sbt.') }
    ]
  },
  {
    id: 'haskell',
    label: 'Haskell',
    detail: 'Main.hs and cabal file',
    openPath: 'Main.hs',
    files: (context) => [
      { relativePath: 'Main.hs', contents: ensureNewline(`main :: IO ()\nmain = putStrLn "Hello from ${context.displayName}"\n`) },
      { relativePath: `${context.projectName}.cabal`, contents: ensureNewline(`name: ${context.projectName}\nversion: 0.1.0\nexecutable app\n  main-is: Main.hs\n  build-depends: base\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('dist-newstyle/\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Haskell app created with Veylora.', 'cabal run', 'Requires GHC and Cabal.') }
    ]
  },
  {
    id: 'nim',
    label: 'Nim',
    detail: 'main.nim',
    openPath: 'main.nim',
    files: (context) => [
      { relativePath: 'main.nim', contents: ensureNewline(`echo "Hello from ${context.displayName}"\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('nimcache/\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Nim app created with Veylora.', 'nim r main.nim', 'Requires Nim 2.0+.') }
    ]
  },
  {
    id: 'crystal',
    label: 'Crystal',
    detail: 'shard.yml and src/main.cr',
    openPath: 'src/main.cr',
    files: (context) => [
      { relativePath: 'shard.yml', contents: ensureNewline(`name: ${context.projectName}\nversion: 0.1.0\n`) },
      { relativePath: 'src/main.cr', contents: ensureNewline(`puts "Hello from ${context.displayName}"\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('shard.lock\nlib/\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Crystal app created with Veylora.', 'crystal run src/main.cr', 'Requires Crystal 1.14+.') }
    ]
  },
  {
    id: 'r',
    label: 'R',
    detail: 'main.R',
    openPath: 'main.R',
    files: (context) => [
      { relativePath: 'main.R', contents: ensureNewline(`print("Hello from ${context.displayName}")\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('.Rhistory\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local R script created with Veylora.', 'Rscript main.R', 'Requires R 4.4+.') }
    ]
  },
  {
    id: 'perl',
    label: 'Perl',
    detail: 'main.pl',
    openPath: 'main.pl',
    files: (context) => [
      { relativePath: 'main.pl', contents: ensureNewline(`print "Hello from ${context.displayName}\\n";\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('*.bak\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Perl script created with Veylora.', 'perl main.pl', 'Requires Perl 5.38+.') }
    ]
  },
  {
    id: 'clojure',
    label: 'Clojure',
    detail: 'deps.edn and src/main.clj',
    openPath: 'src/main.clj',
    files: (context) => [
      { relativePath: 'deps.edn', contents: ensureNewline(`{:paths ["src"]}\n`) },
      { relativePath: 'src/main.clj', contents: ensureNewline(`(ns main)\n(defn -main [& args]\n  (println "Hello from ${context.displayName}"))\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('.cpcache/\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local Clojure app created with Veylora.', 'clj -M -m main', 'Requires Clojure and the clj CLI.') }
    ]
  },
  {
    id: 'ocaml',
    label: 'OCaml',
    detail: 'dune-project and bin/main.ml',
    openPath: 'bin/main.ml',
    files: (context) => [
      { relativePath: 'dune-project', contents: ensureNewline(`(lang dune 3.16)\n(name ${context.projectName})\n`) },
      { relativePath: 'bin/main.ml', contents: ensureNewline(`let () =\n  print_endline "Hello from ${context.displayName}"\n`) },
      { relativePath: '.gitignore', contents: ensureNewline('_build/\n*.install\n') },
      { relativePath: 'README.md', contents: readme(context.displayName, 'Local OCaml app created with Veylora.', 'dune exec bin/main.exe', 'Requires OCaml and Dune.') }
    ]
  },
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
