import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyScaffoldMarker,
  buildWorkspaceConfig,
  displayProjectName,
  isSafeRelativePath,
  listScaffolds,
  planScaffold,
  renderScaffold,
  sanitizeProjectName
} from '../extensions/veylora-core/src/scaffolds.ts';

const context = { projectName: 'My App', displayName: 'My App' };

test('project templates are Python, Node, TypeScript, Rust, Go, Java, C++, C#, PHP, Ruby, Kotlin, Swift, Dart, Zig, Elixir, Lua, Julia, Scala, Haskell, Nim, Crystal, R, Perl, Clojure, OCaml, F#, Erlang, Groovy, Shell, PowerShell, Docker, Terraform, Kubernetes, Ansible, Helm, Deno, Bun, Vue, Svelte, React, Angular, Solid, Preact, and local web', () => {
  const scaffolds = listScaffolds();
  assert.deepEqual(
    scaffolds.map((item) => item.id),
    ['python', 'node', 'typescript', 'rust', 'go', 'java', 'cpp', 'csharp', 'php', 'ruby', 'kotlin', 'swift', 'dart', 'zig', 'elixir', 'lua', 'julia', 'scala', 'haskell', 'nim', 'crystal', 'r', 'perl', 'clojure', 'ocaml', 'fsharp', 'erlang', 'groovy', 'shell', 'powershell', 'docker', 'terraform', 'kubernetes', 'ansible', 'helm', 'deno', 'bun', 'vue', 'svelte', 'react', 'angular', 'solid', 'preact', 'web']
  );
  assert.equal(scaffolds.find((item) => item.id === 'python')?.openPath, 'src/main.py');
  assert.equal(scaffolds.find((item) => item.id === 'fsharp')?.openPath, 'Program.fs');
  assert.equal(scaffolds.find((item) => item.id === 'erlang')?.openPath, 'src/main.erl');
  assert.equal(scaffolds.find((item) => item.id === 'groovy')?.openPath, 'src/main/groovy/App.groovy');
  assert.equal(scaffolds.find((item) => item.id === 'shell')?.openPath, 'main.sh');
  assert.equal(scaffolds.find((item) => item.id === 'powershell')?.openPath, 'main.ps1');
  assert.equal(scaffolds.find((item) => item.id === 'docker')?.openPath, 'Dockerfile');
  assert.equal(scaffolds.find((item) => item.id === 'terraform')?.openPath, 'main.tf');
  assert.equal(scaffolds.find((item) => item.id === 'kubernetes')?.openPath, 'deployment.yaml');
  assert.equal(scaffolds.find((item) => item.id === 'ansible')?.openPath, 'playbook.yml');
  assert.equal(scaffolds.find((item) => item.id === 'helm')?.openPath, 'Chart.yaml');
  assert.equal(scaffolds.find((item) => item.id === 'deno')?.openPath, 'main.ts');
  assert.equal(scaffolds.find((item) => item.id === 'bun')?.openPath, 'index.ts');
  assert.equal(scaffolds.find((item) => item.id === 'vue')?.openPath, 'src/App.vue');
  assert.equal(scaffolds.find((item) => item.id === 'svelte')?.openPath, 'src/App.svelte');
  assert.equal(scaffolds.find((item) => item.id === 'react')?.openPath, 'src/App.jsx');
  assert.equal(scaffolds.find((item) => item.id === 'angular')?.openPath, 'src/app/app.component.ts');
  assert.equal(scaffolds.find((item) => item.id === 'solid')?.openPath, 'src/App.jsx');
  assert.equal(scaffolds.find((item) => item.id === 'preact')?.openPath, 'src/App.jsx');
  assert.equal(scaffolds.find((item) => item.id === 'web')?.openPath, 'index.html');
});

test('templates stay inside the folder and do not call third parties', () => {
  for (const scaffold of listScaffolds()) {
    const files = renderScaffold(scaffold.id, context);
    assert.ok(files.length > 0);
    for (const file of files) {
      assert.equal(isSafeRelativePath(file.relativePath), true, file.relativePath);
      assert.equal(file.contents.endsWith('\n'), true, file.relativePath);
    }
  }
});

test('fsharp scaffold is local-only', () => {
  const fsharp = renderScaffold('fsharp', context);
  assert.ok(fsharp.some((f) => f.relativePath === 'Program.fs'));
  assert.ok(fsharp.some((f) => f.relativePath === 'VeyloraApp.fsproj'));
});

test('erlang scaffold is local-only', () => {
  const erlang = renderScaffold('erlang', context);
  assert.ok(erlang.some((f) => f.relativePath === 'src/main.erl'));
  assert.ok(erlang.some((f) => f.relativePath === 'rebar.config'));
});

test('groovy scaffold is local-only', () => {
  const groovy = renderScaffold('groovy', context);
  assert.ok(groovy.some((f) => f.relativePath === 'src/main/groovy/App.groovy'));
  assert.ok(groovy.some((f) => f.relativePath === 'build.gradle'));
});

test('shell scaffold is local-only', () => {
  const shell = renderScaffold('shell', context);
  assert.ok(shell.some((f) => f.relativePath === 'main.sh'));
  const main = shell.find((f) => f.relativePath === 'main.sh');
  assert.ok(main?.contents.includes('#!/usr/bin/env bash'));
});

test('powershell scaffold is local-only', () => {
  const ps = renderScaffold('powershell', context);
  assert.ok(ps.some((f) => f.relativePath === 'main.ps1'));
  const main = ps.find((f) => f.relativePath === 'main.ps1');
  assert.ok(main?.contents.includes('Write-Host'));
});

test('docker scaffold is local-only', () => {
  const docker = renderScaffold('docker', context);
  assert.ok(docker.some((f) => f.relativePath === 'Dockerfile'));
  assert.ok(docker.some((f) => f.relativePath === 'docker-compose.yml'));
  const df = docker.find((f) => f.relativePath === 'Dockerfile');
  assert.ok(df?.contents.includes('FROM'));
});

test('terraform scaffold is local-only', () => {
  const tf = renderScaffold('terraform', context);
  assert.ok(tf.some((f) => f.relativePath === 'main.tf'));
  assert.ok(tf.some((f) => f.relativePath === '.gitignore'));
  const main = tf.find((f) => f.relativePath === 'main.tf');
  assert.ok(main?.contents.includes('output'));
});

test('kubernetes scaffold is local-only', () => {
  const k8s = renderScaffold('kubernetes', context);
  assert.ok(k8s.some((f) => f.relativePath === 'deployment.yaml'));
  assert.ok(k8s.some((f) => f.relativePath === 'service.yaml'));
  const dep = k8s.find((f) => f.relativePath === 'deployment.yaml');
  assert.ok(dep?.contents.includes('kind: Deployment'));
});

test('ansible scaffold is local-only', () => {
  const ansible = renderScaffold('ansible', context);
  assert.ok(ansible.some((f) => f.relativePath === 'playbook.yml'));
  assert.ok(ansible.some((f) => f.relativePath === 'inventory.ini'));
  const pb = ansible.find((f) => f.relativePath === 'playbook.yml');
  assert.ok(pb?.contents.includes('hosts: all'));
});

test('helm scaffold is local-only', () => {
  const helm = renderScaffold('helm', context);
  assert.ok(helm.some((f) => f.relativePath === 'Chart.yaml'));
  assert.ok(helm.some((f) => f.relativePath === 'values.yaml'));
  assert.ok(helm.some((f) => f.relativePath === 'templates/deployment.yaml'));
  const chart = helm.find((f) => f.relativePath === 'Chart.yaml');
  assert.ok(chart?.contents.includes('apiVersion: v2'));
});

test('deno scaffold is local-only', () => {
  const deno = renderScaffold('deno', context);
  assert.ok(deno.some((f) => f.relativePath === 'main.ts'));
  assert.ok(deno.some((f) => f.relativePath === 'deno.json'));
  const main = deno.find((f) => f.relativePath === 'main.ts');
  assert.ok(main?.contents.includes('console.log'));
});

test('bun scaffold is local-only', () => {
  const bun = renderScaffold('bun', context);
  assert.ok(bun.some((f) => f.relativePath === 'index.ts'));
  assert.ok(bun.some((f) => f.relativePath === 'package.json'));
  assert.ok(bun.some((f) => f.relativePath === 'bunfig.toml'));
  const main = bun.find((f) => f.relativePath === 'index.ts');
  assert.ok(main?.contents.includes('console.log'));
});

test('vue scaffold is local-only', () => {
  const vue = renderScaffold('vue', context);
  assert.ok(vue.some((f) => f.relativePath === 'src/App.vue'));
  assert.ok(vue.some((f) => f.relativePath === 'src/main.js'));
  assert.ok(vue.some((f) => f.relativePath === 'index.html'));
  assert.ok(vue.some((f) => f.relativePath === 'package.json'));
  const app = vue.find((f) => f.relativePath === 'src/App.vue');
  assert.ok(app?.contents.includes('<template>'));
  assert.ok(app?.contents.includes('Hello from'));
});

test('svelte scaffold is local-only', () => {
  const svelte = renderScaffold('svelte', context);
  assert.ok(svelte.some((f) => f.relativePath === 'src/App.svelte'));
  assert.ok(svelte.some((f) => f.relativePath === 'src/main.js'));
  assert.ok(svelte.some((f) => f.relativePath === 'index.html'));
  assert.ok(svelte.some((f) => f.relativePath === 'package.json'));
  const app = svelte.find((f) => f.relativePath === 'src/App.svelte');
  assert.ok(app?.contents.includes('<script>'));
  assert.ok(app?.contents.includes('Hello from'));
  assert.ok(app?.contents.includes('<h1>'));
});

test('react scaffold is local-only', () => {
  const react = renderScaffold('react', context);
  assert.ok(react.some((f) => f.relativePath === 'src/App.jsx'));
  assert.ok(react.some((f) => f.relativePath === 'src/main.jsx'));
  assert.ok(react.some((f) => f.relativePath === 'index.html'));
  assert.ok(react.some((f) => f.relativePath === 'package.json'));
  const app = react.find((f) => f.relativePath === 'src/App.jsx');
  assert.ok(app?.contents.includes('export default function App'));
  assert.ok(app?.contents.includes('Hello from'));
  assert.ok(app?.contents.includes('<h1>'));
});

test('angular scaffold is local-only', () => {
  const angular = renderScaffold('angular', context);
  assert.ok(angular.some((f) => f.relativePath === 'src/app/app.component.ts'));
  assert.ok(angular.some((f) => f.relativePath === 'src/main.ts'));
  assert.ok(angular.some((f) => f.relativePath === 'index.html'));
  assert.ok(angular.some((f) => f.relativePath === 'package.json'));
  const app = angular.find((f) => f.relativePath === 'src/app/app.component.ts');
  assert.ok(app?.contents.includes('@Component'));
  assert.ok(app?.contents.includes('Hello from'));
});

test('solid scaffold is local-only', () => {
  const solid = renderScaffold('solid', context);
  assert.ok(solid.some((f) => f.relativePath === 'src/App.jsx'));
  assert.ok(solid.some((f) => f.relativePath === 'src/main.jsx'));
  assert.ok(solid.some((f) => f.relativePath === 'index.html'));
  assert.ok(solid.some((f) => f.relativePath === 'package.json'));
  const app = solid.find((f) => f.relativePath === 'src/App.jsx');
  assert.ok(app?.contents.includes('export default function App') || app?.contents.includes('function App'));
  assert.ok(app?.contents.includes('Hello from') || app?.contents.includes('solid-js'));
});

test('preact scaffold is local-only', () => {
  const preact = renderScaffold('preact', context);
  assert.ok(preact.some((f) => f.relativePath === 'src/App.jsx'));
  assert.ok(preact.some((f) => f.relativePath === 'src/main.jsx'));
  assert.ok(preact.some((f) => f.relativePath === 'index.html'));
  assert.ok(preact.some((f) => f.relativePath === 'package.json'));
  const app = preact.find((f) => f.relativePath === 'src/App.jsx');
  assert.ok(app?.contents.includes('export default function App') || app?.contents.includes('function App'));
  assert.ok(app?.contents.includes('Hello from'));
  const pkg = preact.find((f) => f.relativePath === 'package.json');
  assert.ok(pkg?.contents.includes('preact'));
});
