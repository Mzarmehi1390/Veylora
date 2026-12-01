export type ScaffoldId =
  | 'python'
  | 'node'
  | 'typescript'
  | 'rust'
  | 'go'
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
  | 'web';

export interface ScaffoldMeta {
  id: ScaffoldId;
  label: string;
  detail: string;
  openPath: string;
}

export interface ScaffoldFile {
  relativePath: string;
  contents: string;
}

export interface ScaffoldContext {
  projectName: string;
  displayName: string;
}

export interface WritePlan {
  create: ScaffoldFile[];
  skip: string[];
}

const SCAFFOLDS: readonly ScaffoldMeta[] = [
  { id: 'python', label: 'Python', detail: 'pyproject.toml + src/main.py', openPath: 'src/main.py' },
  { id: 'node', label: 'Node', detail: 'package.json + src/index.js', openPath: 'src/index.js' },
  { id: 'typescript', label: 'TypeScript', detail: 'package.json + src/index.ts', openPath: 'src/index.ts' },
  { id: 'rust', label: 'Rust', detail: 'Cargo.toml + src/main.rs', openPath: 'src/main.rs' },
  { id: 'go', label: 'Go', detail: 'go.mod + main.go', openPath: 'main.go' },
  { id: 'java', label: 'Java', detail: 'pom.xml + App.java', openPath: 'src/main/java/App.java' },
  { id: 'cpp', label: 'C++', detail: 'CMakeLists.txt + src/main.cpp', openPath: 'src/main.cpp' },
  { id: 'csharp', label: 'C#', detail: 'VeyloraApp.csproj + Program.cs', openPath: 'Program.cs' },
  { id: 'php', label: 'PHP', detail: 'composer.json + index.php', openPath: 'index.php' },
  { id: 'ruby', label: 'Ruby', detail: 'Gemfile + app.rb', openPath: 'app.rb' },
  { id: 'kotlin', label: 'Kotlin', detail: 'build.gradle.kts + Main.kt', openPath: 'src/main/kotlin/Main.kt' },
  { id: 'swift', label: 'Swift', detail: 'Package.swift + Sources/main.swift', openPath: 'Sources/main.swift' },
  { id: 'dart', label: 'Dart', detail: 'pubspec.yaml + bin/main.dart', openPath: 'bin/main.dart' },
  { id: 'zig', label: 'Zig', detail: 'build.zig + src/main.zig', openPath: 'src/main.zig' },
  { id: 'elixir', label: 'Elixir', detail: 'mix.exs + lib/app.ex', openPath: 'lib/app.ex' },
  { id: 'lua', label: 'Lua', detail: 'main.lua', openPath: 'main.lua' },
  { id: 'julia', label: 'Julia', detail: 'Project.toml + main.jl', openPath: 'main.jl' },
  { id: 'scala', label: 'Scala', detail: 'build.sbt + Main.scala', openPath: 'src/main/scala/Main.scala' },
  { id: 'haskell', label: 'Haskell', detail: 'Main.hs + package.cabal', openPath: 'Main.hs' },
  { id: 'nim', label: 'Nim', detail: 'main.nim', openPath: 'main.nim' },
  { id: 'crystal', label: 'Crystal', detail: 'shard.yml + src/main.cr', openPath: 'src/main.cr' },
  { id: 'web', label: 'Web', detail: 'Static HTML/CSS/JS', openPath: 'index.html' }
];

export function listScaffolds(): readonly ScaffoldMeta[] {
  return SCAFFOLDS;
}

export function isScaffoldId(value: string): value is ScaffoldId {
  return SCAFFOLDS.some((s) => s.id === value);
}

export function scaffoldOpenPath(id: ScaffoldId): string {
  const meta = SCAFFOLDS.find((s) => s.id === id);
  return meta?.openPath ?? 'README.md';
}

export function isSafeRelativePath(relativePath: string): boolean {
  if (!relativePath || relativePath.startsWith('/') || relativePath.includes('\\')) return false;
  const parts = relativePath.split('/');
  return !parts.some((part) => part === '' || part === '.' || part === '..');
}

export function sanitizeProjectName(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/\.{2,}/g, '');
  const slug = cleaned || 'veylora-app';
  return slug.replace(/^\.+/, '');
}

export function displayProjectName(raw: string): string {
  const trimmed = raw.trim();
  return trimmed || 'Veylora App';
}

function ensureNewline(text: string): string {
  return text.endsWith('\n') ? text : text + '\n';
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, String.fromCharCode(38) + 'amp;')
    .replace(/</g, String.fromCharCode(38) + 'lt;')
    .replace(/>/g, String.fromCharCode(38) + 'gt;')
    .replace(/"/g, String.fromCharCode(38) + 'quot;');
}

export function renderScaffold(id: ScaffoldId, context: ScaffoldContext): ScaffoldFile[] {
  const slug = sanitizeProjectName(context.projectName);
  const display = displayProjectName(context.displayName);
  const files: ScaffoldFile[] = [];

  switch (id) {
    case 'python':
      files.push(
        {
          relativePath: 'src/main.py',
          contents: ensureNewline('def main() -> None:\n    print("Hello from Veylora.")\n\n\nif __name__ == "__main__":\n    main()\n')
        },
        {
          relativePath: 'pyproject.toml',
          contents: ensureNewline(`[project]\nname = "${slug}"\nversion = "0.1.0"\ndescription = "Python project scaffolded by Veylora."\nrequires-python = ">=3.11"\n`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('__pycache__/\n*.py[cod]\n.venv/\nvenv/\n.pytest_cache/\n.mypy_cache/\n')
        }
      );
      break;

    case 'node':
      files.push(
        {
          relativePath: 'src/index.js',
          contents: ensureNewline('console.log("Hello from Veylora.");\n')
        },
        {
          relativePath: 'package.json',
          contents: ensureNewline(`{\n  "name": "${slug}",\n  "version": "0.1.0",\n  "private": true,\n  "type": "module",\n  "scripts": {\n    "start": "node src/index.js"\n  }\n}\n`)
        },
        {
          relativePath: 'README.md',
          contents: ensureNewline(`# ${display}\n\nNode scaffold created by Veylora.\n`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('node_modules/\ndist/\n.npm/\n')
        }
      );
      break;

    case 'typescript':
      files.push(
        {
          relativePath: 'src/index.ts',
          contents: ensureNewline('console.log("Hello from Veylora.");\n')
        },
        {
          relativePath: 'package.json',
          contents: ensureNewline(`{\n  "name": "${slug}",\n  "version": "0.1.0",\n  "private": true,\n  "scripts": {\n    "start": "node --experimental-strip-types src/index.ts"\n  }\n}\n`)
        },
        {
          relativePath: 'tsconfig.json',
          contents: ensureNewline('{\n  "compilerOptions": {\n    "target": "ES2022",\n    "module": "commonjs",\n    "strict": true,\n    "outDir": "dist"\n  },\n  "include": ["src"]\n}\n')
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('node_modules/\ndist/\n')
        }
      );
      break;

    case 'rust':
      files.push(
        {
          relativePath: 'src/main.rs',
          contents: ensureNewline('fn main() {\n    println!("Hello from Veylora.");\n}\n')
        },
        {
          relativePath: 'Cargo.toml',
          contents: ensureNewline(`[package]\nname = "${slug}"\nversion = "0.1.0"\nedition = "2021"\n`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('/target\nCargo.lock\n')
        }
      );
      break;

    case 'go':
      files.push(
        {
          relativePath: 'main.go',
          contents: ensureNewline('package main\n\nimport "fmt"\n\nfunc main() {\n    fmt.Println("Hello from Veylora.")\n}\n')
        },
        {
          relativePath: 'go.mod',
          contents: ensureNewline(`module ${slug}\n\ngo 1.22\n`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('*.exe\n*.test\n')
        }
      );
      break;

    case 'java':
      files.push(
        {
          relativePath: 'src/main/java/App.java',
          contents: ensureNewline('public class App {\n    public static void main(String[] args) {\n        System.out.println("Hello from Veylora.");\n    }\n}\n')
        },
        {
          relativePath: 'pom.xml',
          contents: ensureNewline(`<?xml version="1.0" encoding="UTF-8"?>\n<project xmlns="http://maven.apache.org/POM/4.0.0">\n  <modelVersion>4.0.0</modelVersion>\n  <groupId>com.veylora</groupId>\n  <artifactId>${slug}</artifactId>\n  <version>0.1.0</version>\n  <properties>\n    <maven.compiler.source>21</maven.compiler.source>\n    <maven.compiler.target>21</maven.compiler.target>\n  </properties>\n</project>\n`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('target/\n.idea/\n')
        }
      );
      break;

    case 'cpp':
      files.push(
        {
          relativePath: 'src/main.cpp',
          contents: ensureNewline('#include <iostream>\n\nint main() {\n    std::cout << "Hello from Veylora.\\n";\n    return 0;\n}\n')
        },
        {
          relativePath: 'CMakeLists.txt',
          contents: ensureNewline(`cmake_minimum_required(VERSION 3.16)\nproject(${slug} CXX)\nset(CMAKE_CXX_STANDARD 20)\nadd_executable(${slug} src/main.cpp)\n`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('build/\nCMakeCache.txt\n')
        }
      );
      break;

    case 'csharp':
      files.push(
        {
          relativePath: 'Program.cs',
          contents: ensureNewline('Console.WriteLine("Hello from Veylora.");\n')
        },
        {
          relativePath: 'VeyloraApp.csproj',
          contents: ensureNewline('<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <OutputType>Exe</OutputType>\n    <TargetFramework>net8.0</TargetFramework>\n    <ImplicitUsings>enable</ImplicitUsings>\n    <Nullable>enable</Nullable>\n  </PropertyGroup>\n</Project>\n')
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('bin/\nobj/\n')
        }
      );
      break;

    case 'php':
      files.push(
        {
          relativePath: 'index.php',
          contents: ensureNewline('<?php\ndeclare(strict_types=1);\n\necho "Hello from Veylora.\\n";\n')
        },
        {
          relativePath: 'composer.json',
          contents: ensureNewline(`{\n  "name": "veylora/${slug}",\n  "description": "PHP project scaffolded by Veylora.",\n  "require": {\n    "php": ">=8.2"\n  }\n}\n`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('vendor/\ncomposer.lock\n')
        }
      );
      break;

    case 'ruby':
      files.push(
        {
          relativePath: 'app.rb',
          contents: ensureNewline('puts "Hello from Veylora."\n')
        },
        {
          relativePath: 'Gemfile',
          contents: ensureNewline('# Local Ruby project scaffolded by Veylora.\n# Add gems as needed; no remote source is declared by default.\nruby ">= 3.2"\n')
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('*.gem\n.bundle/\nvendor/bundle/\n')
        }
      );
      break;

    case 'kotlin':
      files.push(
        {
          relativePath: 'src/main/kotlin/Main.kt',
          contents: ensureNewline('fun main() {\n    println("Hello from Veylora.")\n}\n')
        },
        {
          relativePath: 'build.gradle.kts',
          contents: ensureNewline('plugins {\n    kotlin("jvm") version "2.0.21"\n}\n\nrepositories {\n    mavenCentral()\n}\n\ndependencies {\n    // Add dependencies as needed\n}\n\ntasks.withType<org.jetbrains.kotlin.gradle.tasks.KotlinCompile> {\n    kotlinOptions.jvmTarget = "21"\n}\n')
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('.gradle/\nbuild/\n')
        }
      );
      break;

    case 'swift':
      files.push(
        {
          relativePath: 'Sources/main.swift',
          contents: ensureNewline('print("Hello from Veylora.")\n')
        },
        {
          relativePath: 'Package.swift',
          contents: ensureNewline(`// swift-tools-version: 5.9\nimport PackageDescription\n\nlet package = Package(\n    name: "${slug}",\n    targets: [\n        .executableTarget(name: "${slug}", path: "Sources")\n    ]\n)\n`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('.build/\n.swiftpm/\n')
        }
      );
      break;

    case 'dart':
      files.push(
        {
          relativePath: 'bin/main.dart',
          contents: ensureNewline("void main() {\n  print('Hello from Veylora.');\n}\n")
        },
        {
          relativePath: 'pubspec.yaml',
          contents: ensureNewline(`name: ${slug}\ndescription: Dart project scaffolded by Veylora.\nversion: 0.1.0\nenvironment:\n  sdk: '>=3.5.0 <4.0.0'\n`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('.dart_tool/\n.packages\nbuild/\n')
        }
      );
      break;

    case 'elixir':
      files.push(
        {
          relativePath: 'lib/app.ex',
          contents: ensureNewline('defmodule App do\n  def hello do\n    "Hello from Veylora."\n  end\nend\n')
        },
        {
          relativePath: 'mix.exs',
          contents: ensureNewline(`defmodule App.MixProject do\n  use Mix.Project\n\n  def project do\n    [\n      app: :${slug.replace(/-/g, '_')},\n      version: "0.1.0",\n      elixir: "~> 1.16",\n      start_permanent: Mix.env() == :prod,\n      deps: deps()\n    ]\n  end\n\n  def application do\n    [extra_applications: [:logger]]\n  end\n\n  defp deps do\n    []\n  end\nend\n`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('/_build/\n/cover/\n/deps/\n/doc/\n/.fetch\n/.elixir_ls/\n')
        }
      );
      break;

    case 'lua':
      files.push(
        {
          relativePath: 'main.lua',
          contents: ensureNewline('print("Hello from Veylora.")\n')
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('*.luac\n')
        }
      );
      break;

    case 'julia':
      files.push(
        {
          relativePath: 'main.jl',
          contents: ensureNewline('println("Hello from Veylora.")\n')
        },
        {
          relativePath: 'Project.toml',
          contents: ensureNewline(`name = "${slug}"\nversion = "0.1.0"\n`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('Manifest.toml\n*.jl.cov\n*.jl.*.cov\n*.jl.mem\n')
        }
      );
      break;

    case 'scala':
      files.push(
        {
          relativePath: 'src/main/scala/Main.scala',
          contents: ensureNewline('object Main {\n  def main(args: Array[String]): Unit = {\n    println("Hello from Veylora.")\n  }\n}\n')
        },
        {
          relativePath: 'build.sbt',
          contents: ensureNewline(`ThisBuild / scalaVersion := "3.4.2"\nThisBuild / organization := "com.veylora"\nThisBuild / version := "0.1.0"\n\nlazy val root = (project in file("."))\n  .settings(\n    name := "${slug}"\n  )\n`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('target/\n.bsp/\n.metals/\n')
        }
      );
      break;

    case 'haskell':
      files.push(
        {
          relativePath: 'Main.hs',
          contents: ensureNewline('module Main where\n\nmain :: IO ()\nmain = putStrLn "Hello from Veylora."\n')
        },
        {
          relativePath: `${slug}.cabal`,
          contents: ensureNewline(`cabal-version: 3.0\nname:          ${slug}\nversion:       0.1.0.0\n\nexecutable ${slug}\n  main-is: Main.hs\n  build-depends: base\n  default-language: Haskell2010\n`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('dist-newstyle/\n*.hi\n*.o\n')
        }
      );
      break;

    case 'zig':
      files.push(
        {
          relativePath: 'src/main.zig',
          contents: ensureNewline('const std = @import("std");\n\npub fn main() void {\n    std.debug.print("Hello from Veylora.\\n", .{});\n}\n')
        },
        {
          relativePath: 'build.zig',
          contents: ensureNewline(`const std = @import("std");\n\npub fn build(b: *std.Build) void {\n    const target = b.standardTargetOptions(.{});\n    const optimize = b.standardOptimizeOption(.{});\n\n    const exe = b.addExecutable(.{\n        .name = "${slug}",\n        .root_source_file = b.path("src/main.zig"),\n        .target = target,\n        .optimize = optimize,\n    });\n\n    b.installArtifact(exe);\n\n    const run_cmd = b.addRunArtifact(exe);\n    run_cmd.step.dependOn(b.getInstallStep());\n    const run_step = b.step("run", "Run the app");\n    run_step.dependOn(&run_cmd.step);\n}\n`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('zig-out/\n.zig-cache/\n')
        }
      );
      break;

    case 'nim':
      files.push(
        {
          relativePath: 'main.nim',
          contents: ensureNewline('echo "Hello from Veylora."\n')
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('nimcache/\n*.exe\n')
        }
      );
      break;

    case 'crystal':
      files.push(
        {
          relativePath: 'src/main.cr',
          contents: ensureNewline('puts "Hello from Veylora."\n')
        },
        {
          relativePath: 'shard.yml',
          contents: ensureNewline(`name: ${slug}\nversion: 0.1.0\ndescription: Crystal project scaffolded by Veylora.\n`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('bin/\nlib/\n.crystal/\n')
        }
      );
      break;

    case 'web': {
      const title = escapeHtml(display);
      files.push(
        {
          relativePath: 'index.html',
          contents: ensureNewline(
            '<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8">\n  <title>' +
              title +
              '</title>\n</head>\n<body>\n  <h1>' +
              title +
              '</h1>\n  <script src="./main.js"></script>\n</body>\n</html>\n'
          )
        },
        {
          relativePath: 'main.js',
          contents: ensureNewline('console.log("Hello from Veylora.");\n')
        },
        {
          relativePath: 'styles.css',
          contents: ensureNewline('body { font-family: system-ui, sans-serif; }\n')
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline('.DS_Store\n')
        }
      );
      break;
    }
  }

  for (const file of files) {
    if (!isSafeRelativePath(file.relativePath)) {
      throw new Error('Unsafe scaffold path: ' + file.relativePath);
    }
  }
  return files;
}

export function planScaffold(files: readonly ScaffoldFile[], existing: readonly string[]): WritePlan {
  const existingSet = new Set(existing);
  const create: ScaffoldFile[] = [];
  const skip: string[] = [];
  for (const file of files) {
    if (existingSet.has(file.relativePath)) skip.push(file.relativePath);
    else create.push(file);
  }
  return { create, skip };
}

export interface WorkspaceDocument {
  schemaVersion: number;
  name: string;
  createdAt: string;
  product: string;
  editor: Record<string, unknown>;
  notes?: string;
  scaffold?: {
    id: ScaffoldId;
    appliedAt: string;
    managedBy: 'veylora-core';
  };
  [key: string]: unknown;
}

export function buildWorkspaceConfig(options: {
  name: string;
  createdAt: string;
  modern: boolean;
  scaffoldId?: ScaffoldId;
  scaffoldAppliedAt?: string;
}): WorkspaceDocument {
  const editor = options.modern
    ? {
        formatOnSave: true,
        tabSize: 2,
        insertSpaces: true,
        minimap: { enabled: false },
        wordWrap: 'on',
        renderWhitespace: 'boundary',
        cursorBlinking: 'smooth',
        cursorSmoothCaretAnimation: 'on',
        smoothScrolling: true,
        fontLigatures: true,
        bracketPairColorization: { enabled: true },
        guides: { bracketPairs: true },
        unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: true },
        revealIfOpen: true,
        terminal: { integrated: { cursorBlinking: true, cursorStyle: 'line' } }
      }
    : { formatOnSave: true, tabSize: 2 };

  const doc: WorkspaceDocument = {
    schemaVersion: 2,
    name: options.name,
    createdAt: options.createdAt,
    product: 'Veylora IDE',
    editor
  };
  if (options.scaffoldId && options.scaffoldAppliedAt) {
    doc.scaffold = {
      id: options.scaffoldId,
      appliedAt: options.scaffoldAppliedAt,
      managedBy: 'veylora-core'
    };
  }
  return doc;
}

export function applyScaffoldMarker(
  document: unknown,
  id: ScaffoldId,
  appliedAt: string
): { ok: true; document: WorkspaceDocument } | { ok: false } {
  if (typeof document !== 'object' || document === null || Array.isArray(document)) {
    return { ok: false };
  }
  const base = document as Record<string, unknown>;
  const next = { ...base, scaffold: { id, appliedAt, managedBy: 'veylora-core' as const } };
  return { ok: true, document: next as WorkspaceDocument };
}
