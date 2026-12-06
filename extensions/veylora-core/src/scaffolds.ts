export type ScaffoldId =
  | 'python' | 'node' | 'typescript' | 'rust' | 'go' | 'java' | 'cpp' | 'c' | 'csharp'
  | 'php' | 'ruby' | 'kotlin' | 'swift' | 'dart' | 'flutter' | 'zig' | 'elixir' | 'lua'
  | 'julia' | 'scala' | 'haskell' | 'nim' | 'crystal' | 'r' | 'perl' | 'clojure'
  | 'ocaml' | 'fsharp' | 'erlang' | 'groovy' | 'shell' | 'powershell' | 'docker'
  | 'terraform' | 'kubernetes' | 'ansible' | 'helm' | 'deno' | 'bun' | 'vue'
  | 'svelte' | 'react' | 'angular' | 'solid' | 'preact' | 'astro' | 'lit' | 'qwik'
  | 'nextjs' | 'remix' | 'nuxt' | 'sveltekit' | 'solidstart' | 'tauri' | 'web';

export interface ScaffoldFile {
  relativePath: string;
  contents: string;
}

export interface ScaffoldMeta {
  id: ScaffoldId;
  label: string;
  detail: string;
  openPath?: string;
}

export interface ScaffoldContext {
  projectName: string;
  displayName: string;
}

const META: Record<ScaffoldId, ScaffoldMeta> = {
  python: { id: 'python', label: 'Python', detail: 'src/main.py + requirements.txt', openPath: 'src/main.py' },
  node: { id: 'node', label: 'Node.js', detail: 'index.js + package.json', openPath: 'index.js' },
  typescript: { id: 'typescript', label: 'TypeScript', detail: 'src/index.ts + tsconfig.json', openPath: 'src/index.ts' },
  rust: { id: 'rust', label: 'Rust', detail: 'src/main.rs + Cargo.toml', openPath: 'src/main.rs' },
  go: { id: 'go', label: 'Go', detail: 'main.go + go.mod', openPath: 'main.go' },
  java: { id: 'java', label: 'Java (Maven)', detail: 'src/main/java/App.java + pom.xml', openPath: 'src/main/java/App.java' },
  cpp: { id: 'cpp', label: 'C++ (CMake)', detail: 'src/main.cpp + CMakeLists.txt', openPath: 'src/main.cpp' },
  c: { id: 'c', label: 'C', detail: 'src/main.c + Makefile', openPath: 'src/main.c' },
  csharp: { id: 'csharp', label: 'C# (.NET)', detail: 'Program.cs + *.csproj', openPath: 'Program.cs' },
  php: { id: 'php', label: 'PHP', detail: 'index.php + composer.json', openPath: 'index.php' },
  ruby: { id: 'ruby', label: 'Ruby', detail: 'app.rb + Gemfile', openPath: 'app.rb' },
  kotlin: { id: 'kotlin', label: 'Kotlin', detail: 'src/main/kotlin/Main.kt + build.gradle.kts', openPath: 'src/main/kotlin/Main.kt' },
  swift: { id: 'swift', label: 'Swift', detail: 'Sources/App/main.swift + Package.swift', openPath: 'Sources/App/main.swift' },
  dart: { id: 'dart', label: 'Dart', detail: 'bin/main.dart + pubspec.yaml', openPath: 'bin/main.dart' },
  flutter: { id: 'flutter', label: 'Flutter', detail: 'lib/main.dart + pubspec.yaml', openPath: 'lib/main.dart' },
  zig: { id: 'zig', label: 'Zig', detail: 'src/main.zig + build.zig', openPath: 'src/main.zig' },
  elixir: { id: 'elixir', label: 'Elixir', detail: 'lib/app.ex + mix.exs', openPath: 'lib/app.ex' },
  lua: { id: 'lua', label: 'Lua', detail: 'main.lua', openPath: 'main.lua' },
  julia: { id: 'julia', label: 'Julia', detail: 'src/main.jl + Project.toml', openPath: 'src/main.jl' },
  scala: { id: 'scala', label: 'Scala', detail: 'src/main/scala/Main.scala + build.sbt', openPath: 'src/main/scala/Main.scala' },
  haskell: { id: 'haskell', label: 'Haskell', detail: 'Main.hs + *.cabal', openPath: 'Main.hs' },
  nim: { id: 'nim', label: 'Nim', detail: 'src/main.nim + *.nimble', openPath: 'src/main.nim' },
  crystal: { id: 'crystal', label: 'Crystal', detail: 'src/main.cr + shard.yml', openPath: 'src/main.cr' },
  r: { id: 'r', label: 'R', detail: 'main.R', openPath: 'main.R' },
  perl: { id: 'perl', label: 'Perl', detail: 'main.pl + cpanfile', openPath: 'main.pl' },
  clojure: { id: 'clojure', label: 'Clojure', detail: 'src/main.clj + deps.edn', openPath: 'src/main.clj' },
  ocaml: { id: 'ocaml', label: 'OCaml', detail: 'bin/main.ml + dune-project', openPath: 'bin/main.ml' },
  fsharp: { id: 'fsharp', label: 'F#', detail: 'Program.fs + *.fsproj', openPath: 'Program.fs' },
  erlang: { id: 'erlang', label: 'Erlang', detail: 'src/main.erl + rebar.config', openPath: 'src/main.erl' },
  groovy: { id: 'groovy', label: 'Groovy', detail: 'src/main/groovy/App.groovy + build.gradle', openPath: 'src/main/groovy/App.groovy' },
  shell: { id: 'shell', label: 'Shell (Bash)', detail: 'main.sh', openPath: 'main.sh' },
  powershell: { id: 'powershell', label: 'PowerShell', detail: 'main.ps1', openPath: 'main.ps1' },
  docker: { id: 'docker', label: 'Docker', detail: 'Dockerfile + docker-compose.yml', openPath: 'Dockerfile' },
  terraform: { id: 'terraform', label: 'Terraform', detail: 'main.tf', openPath: 'main.tf' },
  kubernetes: { id: 'kubernetes', label: 'Kubernetes', detail: 'deployment.yaml + service.yaml', openPath: 'deployment.yaml' },
  ansible: { id: 'ansible', label: 'Ansible', detail: 'playbook.yml + inventory.ini', openPath: 'playbook.yml' },
  helm: { id: 'helm', label: 'Helm', detail: 'Chart.yaml + values.yaml', openPath: 'Chart.yaml' },
  deno: { id: 'deno', label: 'Deno', detail: 'main.ts + deno.json', openPath: 'main.ts' },
  bun: { id: 'bun', label: 'Bun', detail: 'index.ts + package.json + bunfig.toml', openPath: 'index.ts' },
  vue: { id: 'vue', label: 'Vue', detail: 'src/App.vue + package.json', openPath: 'src/App.vue' },
  svelte: { id: 'svelte', label: 'Svelte', detail: 'src/App.svelte + package.json', openPath: 'src/App.svelte' },
  react: { id: 'react', label: 'React', detail: 'src/App.jsx + package.json', openPath: 'src/App.jsx' },
  angular: { id: 'angular', label: 'Angular', detail: 'src/app/app.component.ts + package.json', openPath: 'src/app/app.component.ts' },
  solid: { id: 'solid', label: 'Solid', detail: 'src/App.jsx + package.json', openPath: 'src/App.jsx' },
  preact: { id: 'preact', label: 'Preact', detail: 'src/App.jsx + package.json', openPath: 'src/App.jsx' },
  astro: { id: 'astro', label: 'Astro', detail: 'src/pages/index.astro + package.json', openPath: 'src/pages/index.astro' },
  lit: { id: 'lit', label: 'Lit', detail: 'src/my-element.js + package.json', openPath: 'src/my-element.js' },
  qwik: { id: 'qwik', label: 'Qwik', detail: 'src/routes/index.tsx + package.json', openPath: 'src/routes/index.tsx' },
  nextjs: { id: 'nextjs', label: 'Next.js', detail: 'app/page.tsx + next.config.js', openPath: 'app/page.tsx' },
  remix: { id: 'remix', label: 'Remix', detail: 'app/routes/_index.tsx + remix.config.js', openPath: 'app/routes/_index.tsx' },
  nuxt: { id: 'nuxt', label: 'Nuxt', detail: 'app.vue + nuxt.config.ts', openPath: 'app.vue' },
  sveltekit: { id: 'sveltekit', label: 'SvelteKit', detail: 'src/routes/+page.svelte + svelte.config.js', openPath: 'src/routes/+page.svelte' },
  solidstart: { id: 'solidstart', label: 'SolidStart', detail: 'src/routes/index.tsx + app.config.ts', openPath: 'src/routes/index.tsx' },
  tauri: { id: 'tauri', label: 'Tauri', detail: 'src-tauri/Cargo.toml + package.json', openPath: 'src-tauri/src/main.rs' },
  web: { id: 'web', label: 'Static Web', detail: 'index.html + style.css', openPath: 'index.html' }
};

export function listScaffolds(): ScaffoldMeta[] {
  return Object.values(META);
}

export function sanitizeProjectName(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return cleaned || 'project';
}

export function displayProjectName(raw: string): string {
  return raw.trim() || 'Project';
}

export function isSafeRelativePath(p: string): boolean {
  if (!p || p.startsWith('/') || p.startsWith('\\') || p.includes('..') || p.includes('\0')) return false;
  return true;
}

function file(relativePath: string, contents: string): ScaffoldFile {
  return { relativePath, contents: contents.endsWith('\n') ? contents : contents + '\n' };
}

export function renderScaffold(id: ScaffoldId, ctx: ScaffoldContext): ScaffoldFile[] {
  const { projectName: name, displayName: display } = ctx;
  switch (id) {
    case 'python':
      return [
        file('src/main.py', `def main() -> None:\n    print("Hello from ${display}")\n\nif __name__ == "__main__":\n    main()\n`),
        file('requirements.txt', ''),
        file('README.md', `# ${display}\n\nPython starter.\n`)
      ];
    case 'node':
      return [
        file('index.js', `console.log("Hello from ${display}");\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0', main: 'index.js' }, null, 2) + '\n')
      ];
    case 'typescript':
      return [
        file('src/index.ts', `console.log("Hello from ${display}");\n`),
        file('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'NodeNext' } }, null, 2) + '\n'),
        file('package.json', JSON.stringify({ name, version: '0.1.0', scripts: { build: 'tsc' } }, null, 2) + '\n')
      ];
    case 'rust':
      return [
        file('src/main.rs', `fn main() {\n    println!("Hello from ${display}");\n}\n`),
        file('Cargo.toml', `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n`)
      ];
    case 'go':
      return [
        file('main.go', `package main\n\nimport "fmt"\n\nfunc main() {\n    fmt.Println("Hello from ${display}")\n}\n`),
        file('go.mod', `module ${name}\n\ngo 1.22\n`)
      ];
    case 'java':
      return [
        file('src/main/java/App.java', `public class App {\n    public static void main(String[] args) {\n        System.out.println("Hello from ${display}");\n    }\n}\n`),
        file('pom.xml', `<project><modelVersion>4.0.0</modelVersion><groupId>com.example</groupId><artifactId>${name}</artifactId><version>0.1.0</version></project>\n`)
      ];
    case 'cpp':
      return [
        file('src/main.cpp', `#include <iostream>\nint main() { std::cout << "Hello from ${display}" << std::endl; }\n`),
        file('CMakeLists.txt', `cmake_minimum_required(VERSION 3.10)\nproject(${name})\nadd_executable(${name} src/main.cpp)\n`)
      ];
    case 'c':
      return [
        file('src/main.c', `#include <stdio.h>\nint main(void) {\n    printf("Hello from ${display}\\n");\n    return 0;\n}\n`),
        file('Makefile', `CC=gcc\nCFLAGS=-Wall -Wextra -std=c11\n\nbuild/app: src/main.c\n\tmkdir -p build\n\t$(CC) $(CFLAGS) -o $@ $<\n\nclean:\n\trm -rf build\n`)
      ];
    case 'csharp':
      return [
        file('Program.cs', `Console.WriteLine("Hello from ${display}");\n`),
        file(`${name}.csproj`, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>\n`)
      ];
    case 'php':
      return [
        file('index.php', `<?php echo "Hello from ${display}";\n`),
        file('composer.json', JSON.stringify({ name: `example/${name}`, require: {} }, null, 2) + '\n')
      ];
    case 'ruby':
      return [
        file('app.rb', `puts "Hello from ${display}"\n`),
        file('Gemfile', `source 'https://rubygems.org'\n`) 
      ];
    case 'kotlin':
      return [
        file('src/main/kotlin/Main.kt', `fun main() { println("Hello from ${display}") }\n`),
        file('build.gradle.kts', `plugins { kotlin("jvm") version "1.9.0" }\n`)
      ];
    case 'swift':
      return [
        file('Sources/App/main.swift', `print("Hello from ${display}")\n`),
        file('Package.swift', `// swift-tools-version:5.9\nimport PackageDescription\nlet package = Package(name: "${name}")\n`)
      ];
    case 'dart':
      return [
        file('bin/main.dart', `void main() { print("Hello from ${display}"); }\n`),
        file('pubspec.yaml', `name: ${name}\n`)
      ];
    case 'flutter':
      return [
        file('lib/main.dart', `import 'package:flutter/material.dart';\n\nvoid main() {\n  runApp(const MyApp());\n}\n\nclass MyApp extends StatelessWidget {\n  const MyApp({super.key});\n  @override\n  Widget build(BuildContext context) {\n    return MaterialApp(home: Scaffold(body: Center(child: Text('Hello from ${display}'))));\n  }\n}\n`),
        file('pubspec.yaml', `name: ${name}\ndescription: Flutter app created with Veylora.\n\nenvironment:\n  sdk: '>=3.0.0 <4.0.0'\n\ndependencies:\n  flutter:\n    sdk: flutter\n`)
      ];
    case 'zig':
      return [
        file('src/main.zig', `const std = @import("std");\npub fn main() void { std.debug.print("Hello from ${display}\\n", .{}); }\n`),
        file('build.zig', `const std = @import("std");\npub fn build(b: *std.Build) void {}\n`)
      ];
    case 'elixir':
      return [
        file('lib/app.ex', `defmodule App do\n  def hello, do: "Hello from ${display}"\nend\n`),
        file('mix.exs', `defmodule ${display.replace(/\s/g, '')}.MixProject do\n  use Mix.Project\n  def project, do: [app: :${name}, version: "0.1.0"]\nend\n`)
      ];
    case 'lua':
      return [file('main.lua', `print("Hello from ${display}")\n`)];
    case 'julia':
      return [
        file('src/main.jl', `println("Hello from ${display}")\n`),
        file('Project.toml', `name = "${name}"\n`)
      ];
    case 'scala':
      return [
        file('src/main/scala/Main.scala', `object Main extends App { println("Hello from ${display}") }\n`),
        file('build.sbt', `name := "${name}"\nversion := "0.1.0"\n`)
      ];
    case 'haskell':
      return [
        file('Main.hs', `main :: IO ()\nmain = putStrLn "Hello from ${display}"\n`),
        file(`${name}.cabal`, `name: ${name}\nversion: 0.1.0\n`)
      ];
    case 'nim':
      return [
        file('src/main.nim', `echo "Hello from ${display}"\n`),
        file(`${name}.nimble`, `version = "0.1.0"\n`)
      ];
    case 'crystal':
      return [
        file('src/main.cr', `puts "Hello from ${display}"\n`),
        file('shard.yml', `name: ${name}\nversion: 0.1.0\n`)
      ];
    case 'r':
      return [file('main.R', `cat("Hello from ${display}\\n")\n`)];
    case 'perl':
      return [
        file('main.pl', `print "Hello from ${display}\\n";\n`),
        file('cpanfile', '')
      ];
    case 'clojure':
      return [
        file('src/main.clj', `(defn -main [] (println "Hello from ${display}"))\n`),
        file('deps.edn', `{:deps {}}\n`)
      ];
    case 'ocaml':
      return [
        file('bin/main.ml', `print_endline "Hello from ${display}"\n`),
        file('dune-project', `(lang dune 3.0)\n(name ${name})\n`)
      ];
    case 'fsharp':
      return [
        file('Program.fs', `printfn "Hello from ${display}"\n`),
        file(`${name}.fsproj`, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType></PropertyGroup></Project>\n`)
      ];
    case 'erlang':
      return [
        file('src/main.erl', `-module(main).\n-export([start/0]).\nstart() -> io:format("Hello from ${display}~n").\n`),
        file('rebar.config', `{}.\n`)
      ];
    case 'groovy':
      return [
        file('src/main/groovy/App.groovy', `println "Hello from ${display}"\n`),
        file('build.gradle', `apply plugin: 'application'\nmainClassName = 'App'\n`)
      ];
    case 'shell':
      return [file('main.sh', `#!/bin/bash\necho "Hello from ${display}"\n`)];
    case 'powershell':
      return [file('main.ps1', `Write-Host "Hello from ${display}"\n`)];
    case 'docker':
      return [
        file('Dockerfile', `FROM alpine\nCMD ["echo", "Hello from ${display}"]\n`),
        file('docker-compose.yml', `services:\n  app:\n    build: .\n`)
      ];
    case 'terraform':
      return [file('main.tf', `# ${display}\n`)];
    case 'kubernetes':
      return [
        file('deployment.yaml', `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: ${name}\n`),
        file('service.yaml', `apiVersion: v1\nkind: Service\nmetadata:\n  name: ${name}\n`)
      ];
    case 'ansible':
      return [
        file('playbook.yml', `- hosts: all\n  tasks:\n    - debug: msg="Hello from ${display}"\n`),
        file('inventory.ini', `[all]\nlocalhost\n`)
      ];
    case 'helm':
      return [
        file('Chart.yaml', `apiVersion: v2\nname: ${name}\nversion: 0.1.0\n`),
        file('values.yaml', '')
      ];
    case 'deno':
      return [
        file('main.ts', `console.log("Hello from ${display}");\n`),
        file('deno.json', JSON.stringify({ tasks: { start: "deno run main.ts" } }, null, 2) + '\n')
      ];
    case 'bun':
      return [
        file('index.ts', `console.log("Hello from ${display}");\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0' }, null, 2) + '\n'),
        file('bunfig.toml', '')
      ];
    case 'vue':
      return [
        file('src/App.vue', `<template><h1>Hello from ${display}</h1></template>\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0', scripts: { dev: 'vite' } }, null, 2) + '\n')
      ];
    case 'svelte':
      return [
        file('src/App.svelte', `<h1>Hello from ${display}</h1>\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0' }, null, 2) + '\n')
      ];
    case 'react':
      return [
        file('src/App.jsx', `export default function App() { return <h1>Hello from ${display}</h1>; }\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0' }, null, 2) + '\n')
      ];
    case 'angular':
      return [
        file('src/app/app.component.ts', `import { Component } from '@angular/core';\n@Component({ selector: 'app-root', template: '<h1>Hello from ${display}</h1>' })\nexport class AppComponent {}\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0' }, null, 2) + '\n')
      ];
    case 'solid':
      return [
        file('src/App.jsx', `export default function App() { return <h1>Hello from ${display}</h1>; }\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0' }, null, 2) + '\n')
      ];
    case 'preact':
      return [
        file('src/App.jsx', `export default function App() { return <h1>Hello from ${display}</h1>; }\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0' }, null, 2) + '\n')
      ];
    case 'astro':
      return [
        file('src/pages/index.astro', `---\n---\n<h1>Hello from ${display}</h1>\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0' }, null, 2) + '\n')
      ];
    case 'lit':
      return [
        file('src/my-element.js', `import { LitElement, html } from 'lit';\nclass MyElement extends LitElement { render() { return html\`<h1>Hello from ${display}</h1>\`; } }\ncustomElements.define('my-element', MyElement);\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0' }, null, 2) + '\n')
      ];
    case 'qwik':
      return [
        file('src/routes/index.tsx', `export default () => <h1>Hello from ${display}</h1>;\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0' }, null, 2) + '\n')
      ];
    case 'nextjs':
      return [
        file('app/page.tsx', `export default function Page() { return <h1>Hello from ${display}</h1>; }\n`),
        file('next.config.js', `module.exports = {};\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0' }, null, 2) + '\n')
      ];
    case 'remix':
      return [
        file('app/routes/_index.tsx', `export default function Index() { return <h1>Hello from ${display}</h1>; }\n`),
        file('remix.config.js', `module.exports = {};\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0' }, null, 2) + '\n')
      ];
    case 'nuxt':
      return [
        file('app.vue', `<template><h1>Hello from ${display}</h1></template>\n`),
        file('nuxt.config.ts', `export default defineNuxtConfig({});\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0' }, null, 2) + '\n')
      ];
    case 'sveltekit':
      return [
        file('src/routes/+page.svelte', `<h1>Hello from ${display}</h1>\n`),
        file('svelte.config.js', `export default {};\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0' }, null, 2) + '\n')
      ];
    case 'solidstart':
      return [
        file('src/routes/index.tsx', `import { Title } from '@solidjs/meta';\nexport default function Home() { return <><Title>Hello</Title><h1>Hello from ${display}</h1></>; }\n`),
        file('app.config.ts', `import { defineConfig } from '@solidjs/start/config';\nexport default defineConfig({});\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0', scripts: { dev: 'vinxi dev', build: 'vinxi build' } }, null, 2) + '\n')
      ];
    case 'tauri':
      return [
        file('package.json', JSON.stringify({ name, version: '0.1.0', scripts: { 'tauri': 'tauri', 'tauri:dev': 'tauri dev', 'tauri:build': 'tauri build' } }, null, 2) + '\n'),
        file('src-tauri/Cargo.toml', `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\ntauri = { version = "1", features = ["api-all"] }\n`),
        file('src-tauri/src/main.rs', `fn main() {\n    tauri::Builder::default()\n        .run(tauri::generate_context!())\n        .expect("error while running tauri application");\n}\n`),
        file('src-tauri/tauri.conf.json', JSON.stringify({ package: { productName: display }, tauri: { allowlist: { all: true } } }, null, 2) + '\n')
      ];
    case 'web':
      return [
        file('index.html', `<!DOCTYPE html>\n<html><head><title>${display}</title></head><body><h1>Hello from ${display}</h1></body></html>\n`),
        file('style.css', `body { font-family: system-ui, sans-serif; }\n`)
      ];
    default:
      return [];
  }
}

export function planScaffold(files: ScaffoldFile[], existing: string[]): { create: ScaffoldFile[]; skip: string[] } {
  const create = files.filter((f) => !existing.includes(f.relativePath));
  const skip = existing.filter((p) => files.some((f) => f.relativePath === p));
  return { create, skip };
}

export function buildWorkspaceConfig(kind: string, createdAt: string): string {
  return JSON.stringify({ schemaVersion: 2, kind, createdAt, veylora: true }, null, 2) + '\n';
}

export function applyScaffoldMarker(doc: Record<string, unknown>, kind: string, at: string): Record<string, unknown> {
  return { ...doc, kind, lastScaffoldAt: at };
}
