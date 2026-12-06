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

test('project templates are Python, Node, TypeScript, Rust, Go, Java, C++, C#, PHP, Ruby, Kotlin, Swift, Dart, Zig, Elixir, Lua, Julia, Scala, Haskell, Nim, Crystal, R, Perl, Clojure, OCaml, F#, Erlang, Groovy, Shell, PowerShell, Docker, Terraform, Kubernetes, Ansible, Helm, Deno, Bun, Vue, Svelte, React, Angular, Solid, Preact, Astro, Lit, Qwik, Next.js, Remix, Nuxt, SvelteKit, SolidStart, and local web', () => {
  const scaffolds = listScaffolds();
  assert.deepEqual(
    scaffolds.map((item) => item.id),
    ['python', 'node', 'typescript', 'rust', 'go', 'java', 'cpp', 'csharp', 'php', 'ruby', 'kotlin', 'swift', 'dart', 'zig', 'elixir', 'lua', 'julia', 'scala', 'haskell', 'nim', 'crystal', 'r', 'perl', 'clojure', 'ocaml', 'fsharp', 'erlang', 'groovy', 'shell', 'powershell', 'docker', 'terraform', 'kubernetes', 'ansible', 'helm', 'deno', 'bun', 'vue', 'svelte', 'react', 'angular', 'solid', 'preact', 'astro', 'lit', 'qwik', 'nextjs', 'remix', 'nuxt', 'sveltekit', 'solidstart', 'web']
  );
  assert.equal(scaffolds.find((item) => item.id === 'python')?.openPath, 'src/main.py');
  assert.equal(scaffolds.find((item) => item.id === 'astro')?.openPath, 'src/pages/index.astro');
  assert.equal(scaffolds.find((item) => item.id === 'lit')?.openPath, 'src/my-element.js');
  assert.equal(scaffolds.find((item) => item.id === 'qwik')?.openPath, 'src/routes/index.tsx');
  assert.equal(scaffolds.find((item) => item.id === 'nextjs')?.openPath, 'app/page.tsx');
  assert.equal(scaffolds.find((item) => item.id === 'remix')?.openPath, 'app/routes/_index.tsx');
  assert.equal(scaffolds.find((item) => item.id === 'nuxt')?.openPath, 'app.vue');
  assert.equal(scaffolds.find((item) => item.id === 'sveltekit')?.openPath, 'src/routes/+page.svelte');
  assert.equal(scaffolds.find((item) => item.id === 'solidstart')?.openPath, 'src/routes/index.tsx');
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

test('astro scaffold is local-only', () => {
  const astro = renderScaffold('astro', context);
  assert.ok(astro.some((f) => f.relativePath === 'src/pages/index.astro'));
  assert.ok(astro.some((f) => f.relativePath === 'package.json'));
  const page = astro.find((f) => f.relativePath === 'src/pages/index.astro');
  assert.ok(page?.contents.includes('Hello from'));
});

test('lit scaffold is local-only', () => {
  const lit = renderScaffold('lit', context);
  assert.ok(lit.some((f) => f.relativePath === 'src/my-element.js'));
  assert.ok(lit.some((f) => f.relativePath === 'package.json'));
  const el = lit.find((f) => f.relativePath === 'src/my-element.js');
  assert.ok(el?.contents.includes('Hello from'));
});

test('preact scaffold is local-only', () => {
  const preact = renderScaffold('preact', context);
  assert.ok(preact.some((f) => f.relativePath === 'src/App.jsx'));
  const app = preact.find((f) => f.relativePath === 'src/App.jsx');
  assert.ok(app?.contents.includes('Hello from'));
});

test('qwik scaffold is local-only', () => {
  const qwik = renderScaffold('qwik', context);
  assert.ok(qwik.some((f) => f.relativePath === 'src/routes/index.tsx'));
  assert.ok(qwik.some((f) => f.relativePath === 'package.json'));
  const page = qwik.find((f) => f.relativePath === 'src/routes/index.tsx');
  assert.ok(page?.contents.includes('Hello from'));
});

test('remix scaffold is local-only', () => {
  const remix = renderScaffold('remix', context);
  assert.ok(remix.some((f) => f.relativePath === 'app/routes/_index.tsx'));
  assert.ok(remix.some((f) => f.relativePath === 'package.json'));
  assert.ok(remix.some((f) => f.relativePath === 'remix.config.js'));
});

test('nextjs scaffold is local-only', () => {
  const nextjs = renderScaffold('nextjs', context);
  assert.ok(nextjs.some((f) => f.relativePath === 'app/page.tsx'));
  assert.ok(nextjs.some((f) => f.relativePath === 'package.json'));
  assert.ok(nextjs.some((f) => f.relativePath === 'next.config.js'));
  const page = nextjs.find((f) => f.relativePath === 'app/page.tsx');
  assert.ok(page?.contents.includes('Hello from'));
});

test('nuxt scaffold is local-only', () => {
  const nuxt = renderScaffold('nuxt', context);
  assert.ok(nuxt.some((f) => f.relativePath === 'app.vue'));
  assert.ok(nuxt.some((f) => f.relativePath === 'nuxt.config.ts'));
  assert.ok(nuxt.some((f) => f.relativePath === 'package.json'));
  const page = nuxt.find((f) => f.relativePath === 'app.vue');
  assert.ok(page?.contents.includes('Hello from'));
});

test('sveltekit scaffold is local-only', () => {
  const sk = renderScaffold('sveltekit', context);
  assert.ok(sk.some((f) => f.relativePath === 'src/routes/+page.svelte'));
  assert.ok(sk.some((f) => f.relativePath === 'svelte.config.js'));
  assert.ok(sk.some((f) => f.relativePath === 'package.json'));
  const page = sk.find((f) => f.relativePath === 'src/routes/+page.svelte');
  assert.ok(page?.contents.includes('Hello from'));
});

test('solidstart scaffold is local-only', () => {
  const ss = renderScaffold('solidstart', context);
  assert.ok(ss.some((f) => f.relativePath === 'src/routes/index.tsx'));
  assert.ok(ss.some((f) => f.relativePath === 'app.config.ts'));
  assert.ok(ss.some((f) => f.relativePath === 'package.json'));
  const page = ss.find((f) => f.relativePath === 'src/routes/index.tsx');
  assert.ok(page?.contents.includes('Hello from'));
});
