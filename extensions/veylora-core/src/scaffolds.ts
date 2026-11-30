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
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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
          contents: ensureNewline(`def main() -> None:
    print("Hello from Veylora.")


if __name__ == "__main__":
    main()
`)
        },
        {
          relativePath: 'pyproject.toml',
          contents: ensureNewline(`[project]
name = "${slug}"
version = "0.1.0"
description = "Python project scaffolded by Veylora."
requires-python = ">=3.11"
`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline(`__pycache__/
*.py[cod]
.venv/
venv/
.pytest_cache/
.mypy_cache/
`)
        }
      );
      break;

    case 'node':
      files.push(
        {
          relativePath: 'src/index.js',
          contents: ensureNewline(`console.log("Hello from Veylora.");
`)
        },
        {
          relativePath: 'package.json',
          contents: ensureNewline(`{
  "name": "${slug}",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "start": "node src/index.js"
  }
}
`)
        },
        {
          relativePath: 'README.md',
          contents: ensureNewline(`# ${display}

Node scaffold created by Veylora.
`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline(`node_modules/
dist/
.npm/
`)
        }
      );
      break;

    case 'typescript':
      files.push(
        {
          relativePath: 'src/index.ts',
          contents: ensureNewline(`console.log("Hello from Veylora.");
`)
        },
        {
          relativePath: 'package.json',
          contents: ensureNewline(`{
  "name": "${slug}",
  "version": "0.1.0",
  "private": true,
  "scripts": {
    "start": "node --experimental-strip-types src/index.ts"
  }
}
`)
        },
        {
          relativePath: 'tsconfig.json',
          contents: ensureNewline(`{
  "compilerOptions": {
    "target": "ES2022",
    "module": "commonjs",
    "strict": true,
    "outDir": "dist"
  },
  "include": ["src"]
}
`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline(`node_modules/
dist/
`)
        }
      );
      break;

    case 'rust':
      files.push(
        {
          relativePath: 'src/main.rs',
          contents: ensureNewline(`fn main() {
    println!("Hello from Veylora.");
}
`)
        },
        {
          relativePath: 'Cargo.toml',
          contents: ensureNewline(`[package]
name = "${slug}"
version = "0.1.0"
edition = "2021"
`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline(`/target
Cargo.lock
`)
        }
      );
      break;

    case 'go':
      files.push(
        {
          relativePath: 'main.go',
          contents: ensureNewline(`package main

import "fmt"

func main() {
    fmt.Println("Hello from Veylora.")
}
`)
        },
        {
          relativePath: 'go.mod',
          contents: ensureNewline(`module ${slug}

go 1.22
`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline(`*.exe
*.test
`)
        }
      );
      break;

    case 'java':
      files.push(
        {
          relativePath: 'src/main/java/App.java',
          contents: ensureNewline(`public class App {
    public static void main(String[] args) {
        System.out.println("Hello from Veylora.");
    }
}
`)
        },
        {
          relativePath: 'pom.xml',
          contents: ensureNewline(`<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.veylora</groupId>
  <artifactId>${slug}</artifactId>
  <version>0.1.0</version>
  <properties>
    <maven.compiler.source>21</maven.compiler.source>
    <maven.compiler.target>21</maven.compiler.target>
  </properties>
</project>
`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline(`target/
.idea/
`)
        }
      );
      break;

    case 'cpp':
      files.push(
        {
          relativePath: 'src/main.cpp',
          contents: ensureNewline(`#include <iostream>

int main() {
    std::cout << "Hello from Veylora.\n";
    return 0;
}
`)
        },
        {
          relativePath: 'CMakeLists.txt',
          contents: ensureNewline(`cmake_minimum_required(VERSION 3.16)
project(${slug} CXX)
set(CMAKE_CXX_STANDARD 20)
add_executable(${slug} src/main.cpp)
`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline(`build/
CMakeCache.txt
`)
        }
      );
      break;

    case 'csharp':
      files.push(
        {
          relativePath: 'Program.cs',
          contents: ensureNewline(`Console.WriteLine("Hello from Veylora.");
`)
        },
        {
          relativePath: 'VeyloraApp.csproj',
          contents: ensureNewline(`<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <OutputType>Exe</OutputType>
    <TargetFramework>net8.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
  </PropertyGroup>
</Project>
`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline(`bin/
obj/
`)
        }
      );
      break;

    case 'php':
      files.push(
        {
          relativePath: 'index.php',
          contents: ensureNewline(`<?php
declare(strict_types=1);

echo "Hello from Veylora.\n";
`)
        },
        {
          relativePath: 'composer.json',
          contents: ensureNewline(`{
  "name": "veylora/${slug}",
  "description": "PHP project scaffolded by Veylora.",
  "require": {
    "php": ">=8.2"
  }
}
`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline(`vendor/
composer.lock
`)
        }
      );
      break;

    case 'ruby':
      files.push(
        {
          relativePath: 'app.rb',
          contents: ensureNewline(`puts "Hello from Veylora."
`)
        },
        {
          relativePath: 'Gemfile',
          contents: ensureNewline(`# Local Ruby project scaffolded by Veylora.
# Add gems as needed; no remote source is declared by default.
ruby ">= 3.2"
`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline(`*.gem
.bundle/
vendor/bundle/
`)
        }
      );
      break;

    case 'kotlin':
      files.push(
        {
          relativePath: 'src/main/kotlin/Main.kt',
          contents: ensureNewline(`fun main() {
    println("Hello from Veylora.")
}
`)
        },
        {
          relativePath: 'build.gradle.kts',
          contents: ensureNewline(`plugins {
    kotlin("jvm") version "2.0.21"
}

repositories {
    mavenCentral()
}

dependencies {
    // Add dependencies as needed
}

tasks.withType<org.jetbrains.kotlin.gradle.tasks.KotlinCompile> {
    kotlinOptions.jvmTarget = "21"
}
`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline(`.gradle/
build/
`)
        }
      );
      break;

    case 'swift':
      files.push(
        {
          relativePath: 'Sources/main.swift',
          contents: ensureNewline(`print("Hello from Veylora.")
`)
        },
        {
          relativePath: 'Package.swift',
          contents: ensureNewline(`// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "${slug}",
    targets: [
        .executableTarget(name: "${slug}", path: "Sources")
    ]
)
`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline(`.build/
.swiftpm/
`)
        }
      );
      break;

    case 'dart':
      files.push(
        {
          relativePath: 'bin/main.dart',
          contents: ensureNewline(`void main() {
  print('Hello from Veylora.');
}
`)
        },
        {
          relativePath: 'pubspec.yaml',
          contents: ensureNewline(`name: ${slug}
description: Dart project scaffolded by Veylora.
version: 0.1.0
environment:
  sdk: '>=3.5.0 <4.0.0'
`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline(`.dart_tool/
.packages
build/
`)
        }
      );
      break;

    case 'web':
      files.push(
        {
          relativePath: 'index.html',
          contents: ensureNewline(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>${escapeHtml(display)}</title>
</head>
<body>
  <h1>${escapeHtml(display)}</h1>
  <script src="./main.js"></script>
</body>
</html>
`)
        },
        {
          relativePath: 'main.js',
          contents: ensureNewline(`console.log("Hello from Veylora.");
`)
        },
        {
          relativePath: 'styles.css',
          contents: ensureNewline(`body { font-family: system-ui, sans-serif; }
`)
        },
        {
          relativePath: '.gitignore',
          contents: ensureNewline(`.DS_Store
`)
        }
      );
      break;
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
        wordWrap: 'on',
        minimap: { enabled: false },
        stickyScroll: { enabled: true },
        bracketPairColorization: { enabled: true }
      }
    : {
        formatOnSave: true,
        tabSize: 2
      };

  const doc: WorkspaceDocument = {
    schemaVersion: 2,
    name: options.name,
    createdAt: options.createdAt,
    product: 'Veylora IDE',
    editor,
    notes: 'Generated by Veylora Core. Safe to edit.'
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
  const next: WorkspaceDocument = {
    schemaVersion: typeof base.schemaVersion === 'number' ? base.schemaVersion : 2,
    name: typeof base.name === 'string' ? base.name : 'Veylora App',
    createdAt: typeof base.createdAt === 'string' ? base.createdAt : appliedAt,
    product: typeof base.product === 'string' ? base.product : 'Veylora IDE',
    editor: (typeof base.editor === 'object' && base.editor !== null ? base.editor : {}) as Record<string, unknown>,
    notes: typeof base.notes === 'string' ? base.notes : undefined,
    scaffold: {
      id,
      appliedAt,
      managedBy: 'veylora-core'
    }
  };
  // Preserve other keys
  for (const [key, value] of Object.entries(base)) {
    if (!(key in next)) {
      (next as Record<string, unknown>)[key] = value;
    }
  }
  return { ok: true, document: next };
}
