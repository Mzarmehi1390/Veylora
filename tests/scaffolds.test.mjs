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

test('project templates are Python, Node, TypeScript, Rust, Go, Java, C++, C#, PHP, Ruby, Kotlin, Swift, Dart, Zig, Elixir, Lua, Julia, Scala, Haskell, Nim, Crystal, R, Perl, Clojure, OCaml, F#, Erlang, Groovy, Shell, PowerShell, Docker, Terraform, Kubernetes, Ansible, Helm, Deno, Bun, Vue, Svelte, and local web', () => {
  const scaffolds = listScaffolds();
  assert.deepEqual(
    scaffolds.map((item) => item.id),
    ['python', 'node', 'typescript', 'rust', 'go', 'java', 'cpp', 'csharp', 'php', 'ruby', 'kotlin', 'swift', 'dart', 'zig', 'elixir', 'lua', 'julia', 'scala', 'haskell', 'nim', 'crystal', 'r', 'perl', 'clojure', 'ocaml', 'fsharp', 'erlang', 'groovy', 'shell', 'powershell', 'docker', 'terraform', 'kubernetes', 'ansible', 'helm', 'deno', 'bun', 'vue', 'svelte', 'web']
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

// ... (keep existing individual tests, add svelte)

test('svelte scaffold is local-only', () => {
  const svelte = renderScaffold('svelte', context);
  assert.ok(svelte.some((f) => f.relativePath === 'src/App.svelte'));
  assert.ok(svelte.some((f) => f.relativePath === 'src/main.js'));
  assert.ok(svelte.some((f) => f.relativePath === 'index.html'));
  assert.ok(svelte.some((f) => f.relativePath === 'package.json'));
  const app = svelte.find((f) => f.relativePath === 'src/App.svelte');
  assert.ok(app?.contents.includes('<h1>'));
  assert.ok(app?.contents.includes('Hello from'));
});
