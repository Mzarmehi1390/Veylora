export const SCAFFOLD_IDS = [
  'python', 'node', 'typescript', 'rust', 'go', 'java', 'cpp', 'csharp',
  'php', 'ruby', 'kotlin', 'swift', 'dart', 'zig', 'elixir', 'lua',
  'julia', 'scala', 'haskell', 'nim', 'crystal', 'r', 'perl', 'clojure', 'ocaml', 'fsharp', 'erlang', 'groovy', 'shell', 'powershell', 'docker', 'terraform', 'kubernetes', 'ansible', 'helm', 'deno', 'bun', 'vue', 'svelte', 'react', 'angular', 'solid', 'preact', 'astro', 'lit', 'qwik', 'nextjs', 'remix', 'nuxt', 'sveltekit', 'web'
] as const;

export type ScaffoldId = typeof SCAFFOLD_IDS[number];

export interface ScaffoldFile {
  relativePath: string;
  contents: string;
}

export interface ScaffoldMeta {
  id: ScaffoldId;
  label: string;
  detail: string;
  openPath: string;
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
  java: { id: 'java', label: 'Java (Maven)', detail: 'src/main/java/... + pom.xml', openPath: 'src/main/java/App.java' },
  cpp: { id: 'cpp', label: 'C++ (CMake)', detail: 'src/main.cpp + CMakeLists.txt', openPath: 'src/main.cpp' },
  csharp: { id: 'csharp', label: 'C# (.NET)', detail: 'Program.cs + *.csproj', openPath: 'Program.cs' },
  php: { id: 'php', label: 'PHP', detail: 'index.php + composer.json', openPath: 'index.php' },
  ruby: { id: 'ruby', label: 'Ruby', detail: 'app.rb + Gemfile', openPath: 'app.rb' },
  kotlin: { id: 'kotlin', label: 'Kotlin', detail: 'src/main/kotlin/... + build.gradle.kts', openPath: 'src/main/kotlin/Main.kt' },
  swift: { id: 'swift', label: 'Swift', detail: 'Sources/... + Package.swift', openPath: 'Sources/App/main.swift' },
  dart: { id: 'dart', label: 'Dart', detail: 'bin/main.dart + pubspec.yaml', openPath: 'bin/main.dart' },
  zig: { id: 'zig', label: 'Zig', detail: 'src/main.zig + build.zig', openPath: 'src/main.zig' },
  elixir: { id: 'elixir', label: 'Elixir', detail: 'lib/... + mix.exs', openPath: 'lib/app.ex' },
  lua: { id: 'lua', label: 'Lua', detail: 'main.lua', openPath: 'main.lua' },
  julia: { id: 'julia', label: 'Julia', detail: 'src/main.jl + Project.toml', openPath: 'src/main.jl' },
  scala: { id: 'scala', label: 'Scala', detail: 'src/main/scala/... + build.sbt', openPath: 'src/main/scala/Main.scala' },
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
  terraform: { id: 'terraform', label: 'Terraform', detail: 'main.tf + .gitignore', openPath: 'main.tf' },
  kubernetes: { id: 'kubernetes', label: 'Kubernetes', detail: 'deployment.yaml + service.yaml', openPath: 'deployment.yaml' },
  ansible: { id: 'ansible', label: 'Ansible', detail: 'playbook.yml + inventory.ini', openPath: 'playbook.yml' },
  helm: { id: 'helm', label: 'Helm', detail: 'Chart.yaml + values.yaml + templates/', openPath: 'Chart.yaml' },
  deno: { id: 'deno', label: 'Deno', detail: 'main.ts + deno.json', openPath: 'main.ts' },
  bun: { id: 'bun', label: 'Bun', detail: 'index.ts + package.json + bunfig.toml', openPath: 'index.ts' },
  vue: { id: 'vue', label: 'Vue', detail: 'index.html + src/App.vue + package.json', openPath: 'src/App.vue' },
  svelte: { id: 'svelte', label: 'Svelte', detail: 'index.html + src/App.svelte + package.json', openPath: 'src/App.svelte' },
  react: { id: 'react', label: 'React', detail: 'index.html + src/App.jsx + package.json', openPath: 'src/App.jsx' },
  angular: { id: 'angular', label: 'Angular', detail: 'src/app/app.component.ts + package.json', openPath: 'src/app/app.component.ts' },
  solid: { id: 'solid', label: 'Solid', detail: 'src/App.jsx + package.json', openPath: 'src/App.jsx' },
  preact: { id: 'preact', label: 'Preact', detail: 'src/App.jsx + package.json', openPath: 'src/App.jsx' },
  astro: { id: 'astro', label: 'Astro', detail: 'src/pages/index.astro + package.json', openPath: 'src/pages/index.astro' },
  lit: { id: 'lit', label: 'Lit', detail: 'src/my-element.js + package.json', openPath: 'src/my-element.js' },
  qwik: { id: 'qwik', label: 'Qwik', detail: 'src/routes/index.tsx + package.json', openPath: 'src/routes/index.tsx' },
  nextjs: { id: 'nextjs', label: 'Next.js', detail: 'app/page.tsx + package.json + next.config.js', openPath: 'app/page.tsx' },
  remix: { id: 'remix', label: 'Remix', detail: 'app/routes/_index.tsx + package.json + remix.config.js', openPath: 'app/routes/_index.tsx' },
  nuxt: { id: 'nuxt', label: 'Nuxt', detail: 'app.vue + nuxt.config.ts + package.json', openPath: 'app.vue' },
  sveltekit: { id: 'sveltekit', label: 'SvelteKit', detail: 'src/routes/+page.svelte + svelte.config.js + package.json', openPath: 'src/routes/+page.svelte' },
  web: { id: 'web', label: 'Static Web', detail: 'index.html + style.css', openPath: 'index.html' }
};

export function listScaffolds(): ScaffoldMeta[] {
  return SCAFFOLD_IDS.map((id) => META[id]);
}

export function sanitizeProjectName(raw: string): string {
  return raw.trim().replace(/[^a-zA-Z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'project';
}

export function displayProjectName(raw: string): string {
  return raw.trim() || 'Project';
}

export function isSafeRelativePath(p: string): boolean {
  if (!p || p.startsWith('/') || p.startsWith('\\') || p.includes('..') || p.includes('\0')) return false;
  return true;
}

function file(relativePath: string, contents: string): ScaffoldFile {
  const normalized = contents.endsWith('\n') ? contents : contents + '\n';
  return { relativePath, contents: normalized };
}

export function renderScaffold(id: ScaffoldId, ctx: ScaffoldContext): ScaffoldFile[] {
  const name = ctx.projectName;
  const display = ctx.displayName;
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
        file('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022' } }, null, 2) + '\n'),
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
        file('pom.xml', `<project><modelVersion>4.0.0</modelVersion><groupId>veylora</groupId><artifactId>${name}</artifactId><version>0.1.0</version></project>\n`)
      ];
    case 'cpp':
      return [
        file('src/main.cpp', `#include <iostream>\nint main() { std::cout << "Hello from ${display}\n"; }\n`),
        file('CMakeLists.txt', `cmake_minimum_required(VERSION 3.16)\nproject(${name})\nadd_executable(${name} src/main.cpp)\n`)
      ];
    case 'csharp':
      return [
        file('Program.cs', `Console.WriteLine("Hello from ${display}");\n`),
        file(`${name}.csproj`, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>\n`)
      ];
    case 'php':
      return [
        file('index.php', `<?php echo "Hello from ${display}\n";\n`),
        file('composer.json', JSON.stringify({ name: `veylora/${name}`, require: {} }, null, 2) + '\n')
      ];
    case 'ruby':
      return [
        file('app.rb', `puts "Hello from ${display}"\n`),
        file('Gemfile', `source "https://rubygems.org"\n`)
      ];
    case 'kotlin':
      return [
        file('src/main/kotlin/Main.kt', `fun main() { println("Hello from ${display}") }\n`),
        file('build.gradle.kts', `plugins { kotlin("jvm") version "2.0.0" }\n`)
      ];
    case 'swift':
      return [
        file('Sources/App/main.swift', `print("Hello from ${display}")\n`),
        file('Package.swift', `// swift-tools-version:5.9\nimport PackageDescription\nlet package = Package(name: "${name}")\n`)
      ];
    case 'dart':
      return [
        file('bin/main.dart', `void main() { print("Hello from ${display}"); }\n`),
        file('pubspec.yaml', `name: ${name}\nversion: 0.1.0\n`)
      ];
    case 'zig':
      return [
        file('src/main.zig', `const std = @import("std");\npub fn main() void { std.debug.print("Hello from ${display}\n", .{}); }\n`),
        file('build.zig', `const std = @import("std");\npub fn build(b: *std.Build) void {}\n`)
      ];
    case 'elixir':
      return [
        file('lib/app.ex', `defmodule App do\n  def hello, do: "Hello from ${display}"\nend\n`),
        file('mix.exs', `defmodule ${display.replace(/\s+/g, '')}.MixProject do\n  use Mix.Project\n  def project, do: [app: :${name}, version: "0.1.0"]\nend\n`)
      ];
    case 'lua':
      return [file('main.lua', `print("Hello from ${display}")\n`)];
    case 'julia':
      return [
        file('src/main.jl', `println("Hello from ${display}")\n`),
        file('Project.toml', `name = "${name}"\nversion = "0.1.0"\n`)
      ];
    case 'scala':
      return [
        file('src/main/scala/Main.scala', `object Main extends App { println("Hello from ${display}") }\n`),
        file('build.sbt', `name := "${name}"\nversion := "0.1.0"\n`)
      ];
    case 'haskell':
      return [
        file('Main.hs', `main :: IO ()\nmain = putStrLn "Hello from ${display}"\n`),
        file(`${name}.cabal`, `name: ${name}\nversion: 0.1.0\nexecutable ${name}\n  main-is: Main.hs\n`)
      ];
    case 'nim':
      return [
        file('src/main.nim', `echo "Hello from ${display}"\n`),
        file(`${name}.nimble`, `version = "0.1.0"\nauthor = "Veylora"\n`)
      ];
    case 'crystal':
      return [
        file('src/main.cr', `puts "Hello from ${display}"\n`),
        file('shard.yml', `name: ${name}\nversion: 0.1.0\n`)
      ];
    case 'r':
      return [file('main.R', `cat("Hello from ${display}\n")\n`)];
    case 'perl':
      return [
        file('main.pl', `#!/usr/bin/env perl\nprint "Hello from ${display}\n";\n`),
        file('cpanfile', '')
      ];
    case 'clojure':
      return [
        file('src/main.clj', `(ns main)\n(defn -main [] (println "Hello from ${display}"))\n`),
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
        file('VeyloraApp.fsproj', `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net8.0</TargetFramework></PropertyGroup><ItemGroup><Compile Include="Program.fs" /></ItemGroup></Project>\n`)
      ];
    case 'erlang':
      return [
        file('src/main.erl', `-module(main).\n-export([start/0]).\nstart() -> io:format("Hello from ${display}~n").\n`),
        file('rebar.config', `{erl_opts, [debug_info]}.\n`)
      ];
    case 'groovy':
      return [
        file('src/main/groovy/App.groovy', `class App {\n    static void main(String[] args) {\n        println "Hello from ${display}"\n    }\n}\n`),
        file('build.gradle', `plugins { id 'groovy' }\nrepositories { mavenCentral() }\n`)
      ];
    case 'shell':
      return [
        file('main.sh', `#!/usr/bin/env bash\nset -euo pipefail\necho "Hello from ${display}"\n`)
      ];
    case 'powershell':
      return [
        file('main.ps1', `Write-Host "Hello from ${display}"\n`)
      ];
    case 'docker':
      return [
        file('Dockerfile', `FROM ubuntu:22.04\nWORKDIR /app\nCOPY . .\nCMD ["echo", "Hello from ${display}"]\n`),
        file('docker-compose.yml', `services:\n  app:\n    build: .\n    command: echo "Hello from ${display}"\n`)
      ];
    case 'terraform':
      return [
        file('main.tf', `output "greeting" {\n  value = "Hello from ${display}"\n}\n`),
        file('.gitignore', `.terraform/\n*.tfstate\n*.tfstate.backup\n`)
      ];
    case 'kubernetes':
      return [
        file('deployment.yaml', `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: ${name}\nspec:\n  replicas: 1\n  selector:\n    matchLabels:\n      app: ${name}\n  template:\n    metadata:\n      labels:\n        app: ${name}\n    spec:\n      containers:\n      - name: app\n        image: nginx:alpine\n        ports:\n        - containerPort: 80\n`),
        file('service.yaml', `apiVersion: v1\nkind: Service\nmetadata:\n  name: ${name}\nspec:\n  selector:\n    app: ${name}\n  ports:\n  - port: 80\n    targetPort: 80\n`)
      ];
    case 'ansible':
      return [
        file('playbook.yml', `- name: Hello from ${display}\n  hosts: all\n  tasks:\n    - name: Print greeting\n      debug:\n        msg: "Hello from ${display}"\n`),
        file('inventory.ini', `[all]\nlocalhost ansible_connection=local\n`)
      ];
    case 'helm':
      return [
        file('Chart.yaml', `apiVersion: v2\nname: ${name}\ndescription: A Helm chart for ${display}\ntype: application\nversion: 0.1.0\nappVersion: "1.0"\n`),
        file('values.yaml', `replicaCount: 1\nimage:\n  repository: nginx\n  tag: alpine\n  pullPolicy: IfNotPresent\nservice:\n  type: ClusterIP\n  port: 80\n`),
        file('templates/deployment.yaml', `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: {{ include "${name}.fullname" . }}\nspec:\n  replicas: {{ .Values.replicaCount }}\n  selector:\n    matchLabels:\n      app: {{ include "${name}.name" . }}\n  template:\n    metadata:\n      labels:\n        app: {{ include "${name}.name" . }}\n    spec:\n      containers:\n      - name: {{ .Chart.Name }}\n        image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"\n        ports:\n        - containerPort: {{ .Values.service.port }}\n`)
      ];
    case 'deno':
      return [
        file('main.ts', `console.log("Hello from ${display}");\n`),
        file('deno.json', JSON.stringify({ name, version: '0.1.0', tasks: { start: 'deno run --allow-net main.ts' } }, null, 2) + '\n')
      ];
    case 'bun':
      return [
        file('index.ts', `console.log("Hello from ${display}");\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0', scripts: { start: 'bun run index.ts' } }, null, 2) + '\n'),
        file('bunfig.toml', `# Bun configuration\n`)
      ];
    case 'vue':
      return [
        file('index.html', `<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1.0">\n  <title>${display}</title>\n</head>\n<body>\n  <div id="app"></div>\n  <script type="module" src="/src/main.js"></script>\n</body>\n</html>\n`),
        file('src/App.vue', `<template>\n  <div>\n    <h1>{{ message }}</h1>\n  </div>\n</template>\n\n<script setup>\nimport { ref } from 'vue';\nconst message = ref('Hello from ${display}');\n</script>\n`),
        file('src/main.js', `import { createApp } from 'vue';\nimport App from './App.vue';\n\ncreateApp(App).mount('#app');\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0', type: 'module', scripts: { dev: 'vite', build: 'vite build' }, dependencies: { vue: '^3.5.0' }, devDependencies: { '@vitejs/plugin-vue': '^5.0.0', vite: '^5.0.0' } }, null, 2) + '\n')
      ];
    case 'svelte':
      return [
        file('index.html', `<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1.0">\n  <title>${display}</title>\n</head>\n<body>\n  <div id="app"></div>\n  <script type="module" src="/src/main.js"></script>\n</body>\n</html>\n`),
        file('src/App.svelte', `<script>\n  let message = 'Hello from ${display}';\n</script>\n\n<h1>{message}</h1>\n`),
        file('src/main.js', `import App from './App.svelte';\n\nconst app = new App({\n  target: document.getElementById('app')\n});\n\nexport default app;\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0', type: 'module', scripts: { dev: 'vite', build: 'vite build' }, dependencies: { svelte: '^5.0.0' }, devDependencies: { '@sveltejs/vite-plugin-svelte': '^4.0.0', vite: '^5.0.0' } }, null, 2) + '\n')
      ];
    case 'react':
      return [
        file('index.html', `<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1.0">\n  <title>${display}</title>\n</head>\n<body>\n  <div id="app"></div>\n  <script type="module" src="/src/main.jsx"></script>\n</body>\n</html>\n`),
        file('src/App.jsx', `export default function App() {\n  return <h1>Hello from ${display}</h1>;\n}\n`),
        file('src/main.jsx', `import React from 'react';\nimport { createRoot } from 'react-dom/client';\nimport App from './App';\n\ncreateRoot(document.getElementById('app')).render(<App />);\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0', type: 'module', scripts: { dev: 'vite', build: 'vite build' }, dependencies: { react: '^18.0.0', 'react-dom': '^18.0.0' }, devDependencies: { '@vitejs/plugin-react': '^4.0.0', vite: '^5.0.0' } }, null, 2) + '\n')
      ];
    case 'angular':
      return [
        file('src/app/app.component.ts', `import { Component } from '@angular/core';\n\n@Component({\n  selector: 'app-root',\n  template: '<h1>Hello from ${display}</h1>'\n})\nexport class AppComponent {}\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0', scripts: { start: 'ng serve', build: 'ng build' }, dependencies: { '@angular/core': '^18.0.0' } }, null, 2) + '\n')
      ];
    case 'solid':
      return [
        file('src/App.jsx', `export default function App() {\n  return <h1>Hello from ${display}</h1>;\n}\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0', type: 'module', scripts: { dev: 'vite', build: 'vite build' }, dependencies: { 'solid-js': '^1.0.0' }, devDependencies: { 'vite-plugin-solid': '^2.0.0', vite: '^5.0.0' } }, null, 2) + '\n')
      ];
    case 'preact':
      return [
        file('src/App.jsx', `export default function App() {\n  return <h1>Hello from ${display}</h1>;\n}\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0', type: 'module', scripts: { dev: 'vite', build: 'vite build' }, dependencies: { preact: '^10.0.0' }, devDependencies: { '@preact/preset-vite': '^2.0.0', vite: '^5.0.0' } }, null, 2) + '\n')
      ];
    case 'astro':
      return [
        file('src/pages/index.astro', `---\nconst message = 'Hello from ${display}';\n---\n<html><body><h1>{message}</h1></body></html>\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0', type: 'module', scripts: { dev: 'astro dev', build: 'astro build' }, dependencies: { astro: '^4.0.0' } }, null, 2) + '\n')
      ];
    case 'lit':
      return [
        file('src/my-element.js', `import { LitElement, html } from 'lit';\n\nclass MyElement extends LitElement {\n  render() {\n    return html\`<h1>Hello from ${display}</h1>\`;\n  }\n}\ncustomElements.define('my-element', MyElement);\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0', type: 'module', dependencies: { lit: '^3.0.0' } }, null, 2) + '\n')
      ];
    case 'qwik':
      return [
        file('src/routes/index.tsx', `import { component$ } from '@builder.io/qwik';\n\nexport default component$(() => {\n  return <h1>Hello from ${display}</h1>;\n});\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0', private: true, scripts: { dev: 'vite', build: 'vite build' }, dependencies: { '@builder.io/qwik': '^1.0.0' } }, null, 2) + '\n')
      ];
    case 'nextjs':
      return [
        file('app/page.tsx', `export default function Page() {\n  return <h1>Hello from ${display}</h1>;\n}\n`),
        file('next.config.js', `/** @type {import('next').NextConfig} */\nconst nextConfig = {};\nmodule.exports = nextConfig;\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0', private: true, scripts: { dev: 'next dev', build: 'next build', start: 'next start' }, dependencies: { next: '^14.0.0', react: '^18.0.0', 'react-dom': '^18.0.0' } }, null, 2) + '\n')
      ];
    case 'remix':
      return [
        file('app/routes/_index.tsx', `export default function Index() {\n  return <h1>Hello from ${display}</h1>;\n}\n`),
        file('remix.config.js', `/** @type {import('@remix-run/dev').AppConfig} */\nmodule.exports = {\n  ignoredRouteFiles: ["**/.*"]\n};\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0', private: true, sideEffects: false, scripts: { dev: 'remix dev', build: 'remix build', start: 'remix-serve build' }, dependencies: { '@remix-run/node': '^2.0.0', '@remix-run/react': '^2.0.0', '@remix-run/serve': '^2.0.0', react: '^18.0.0', 'react-dom': '^18.0.0' }, devDependencies: { '@remix-run/dev': '^2.0.0' } }, null, 2) + '\n')
      ];
    case 'nuxt':
      return [
        file('app.vue', `<template>\n  <div>\n    <h1>{{ message }}</h1>\n  </div>\n</template>\n\n<script setup>\nconst message = 'Hello from ${display}';\n</script>\n`),
        file('nuxt.config.ts', `export default defineNuxtConfig({\n  compatibilityDate: '2024-11-01',\n  devtools: { enabled: true }\n});\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0', private: true, scripts: { dev: 'nuxt dev', build: 'nuxt build', start: 'nuxt start', preview: 'nuxt preview' }, dependencies: { nuxt: '^3.14.0', vue: '^3.5.0' } }, null, 2) + '\n')
      ];
    case 'sveltekit':
      return [
        file('src/routes/+page.svelte', `<script>\n  let message = 'Hello from ${display}';\n</script>\n\n<h1>{message}</h1>\n`),
        file('src/app.html', `<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="utf-8" />\n  <link rel="icon" href="%sveltekit.assets%/favicon.png" />\n  <meta name="viewport" content="width=device-width" />\n  %sveltekit.head%\n</head>\n<body data-sveltekit-preload-data="hover">\n  <div style="display: contents">%sveltekit.body%</div>\n</body>\n</html>\n`),
        file('svelte.config.js', `import adapter from '@sveltejs/adapter-auto';\nimport { vitePreprocess } from '@sveltejs/kit/vite';\n\n/** @type {import('@sveltejs/kit').Config} */\nconst config = {\n  preprocess: vitePreprocess(),\n  kit: {\n    adapter: adapter()\n  }\n};\n\nexport default config;\n`),
        file('vite.config.js', `import { sveltekit } from '@sveltejs/kit/vite';\nimport { defineConfig } from 'vite';\n\nexport default defineConfig({\n  plugins: [sveltekit()]\n});\n`),
        file('package.json', JSON.stringify({ name, version: '0.1.0', private: true, type: 'module', scripts: { dev: 'vite dev', build: 'vite build', preview: 'vite preview' }, devDependencies: { '@sveltejs/adapter-auto': '^3.0.0', '@sveltejs/kit': '^2.0.0', '@sveltejs/vite-plugin-svelte': '^4.0.0', svelte: '^5.0.0', vite: '^5.0.0' } }, null, 2) + '\n')
      ];
    case 'web':
      return [
        file('index.html', `<!DOCTYPE html>\n<html><head><title>${display}</title></head><body><h1>${display}</h1></body></html>\n`),
        file('style.css', `body { font-family: system-ui, sans-serif; }\n`)
      ];
    default:
      return [];
  }
}

export function planScaffold(files: ScaffoldFile[], existing: string[]): { create: ScaffoldFile[]; skip: ScaffoldFile[] } {
  const existingSet = new Set(existing);
  const create: ScaffoldFile[] = [];
  const skip: ScaffoldFile[] = [];
  for (const f of files) {
    if (existingSet.has(f.relativePath)) skip.push(f);
    else create.push(f);
  }
  return { create, skip };
}

export function applyScaffoldMarker(
  doc: Record<string, unknown>,
  id: ScaffoldId,
  timestamp: string
): Record<string, unknown> {
  return {
    ...doc,
    veylora: {
      ...(doc.veylora as object || {}),
      scaffold: id,
      scaffoldedAt: timestamp
    }
  };
}

export function buildWorkspaceConfig(id: ScaffoldId, timestamp: string): string {
  const config = {
    schemaVersion: 2,
    scaffold: id,
    createdAt: timestamp,
    modernDefaults: true
  };
  return JSON.stringify(config, null, 2) + '\n';
}
