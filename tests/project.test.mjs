import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const corePkg = JSON.parse(readFileSync(join(root, 'extensions/veylora-core/package.json'), 'utf8'));

test('root package is Veylora 0.4.x', () => {
  assert.equal(rootPkg.name, 'veylora');
  assert.match(rootPkg.version, /^0\.4\./);
  assert.ok(rootPkg.scripts.test);
  assert.ok(rootPkg.scripts.typecheck);
});

test('veylora-core package declares expected commands and themes', () => {
  assert.equal(corePkg.name, 'veylora-core');
  assert.equal(corePkg.publisher, 'veylora');
  assert.match(corePkg.version, /^0\.4\./);

  const commands = corePkg.contributes.commands.map((c) => c.command);
  for (const expected of [
    'veylora.openDashboard',
    'veylora.createWorkspaceConfig',
    'veylora.newProject',
    'veylora.applyModernProfile',
    'veylora.applyProfileToAll',
    'veylora.configureTasks',
    'veylora.workspaceHealth',
    'veylora.welcome',
    'veylora.recommendExtensions'
  ]) {
    assert.ok(commands.includes(expected), expected);
  }

  const themeLabels = corePkg.contributes.themes.map((t) => t.label);
  assert.ok(themeLabels.includes('Veylora Dark'));
  assert.ok(themeLabels.includes('Veylora Light'));

  const snippetLangs = corePkg.contributes.snippets.map((s) => s.language);
  assert.ok(snippetLangs.includes('php'));
  assert.ok(snippetLangs.includes('csharp'));
  assert.ok(snippetLangs.includes('python'));
  assert.ok(snippetLangs.includes('typescript'));
  assert.ok(snippetLangs.includes('kotlin'));
  assert.ok(snippetLangs.includes('swift'));
  assert.ok(snippetLangs.includes('dart'));
  assert.ok(snippetLangs.includes('ruby'));
  assert.ok(snippetLangs.includes('zig'));
  assert.ok(snippetLangs.includes('elixir'));
  assert.ok(snippetLangs.includes('lua'));
  assert.ok(snippetLangs.includes('julia'));
  assert.ok(snippetLangs.includes('scala'));
  assert.ok(snippetLangs.includes('haskell'));
  assert.ok(snippetLangs.includes('nim'));
  assert.ok(snippetLangs.includes('crystal'));
  assert.ok(snippetLangs.includes('r'));
  assert.ok(snippetLangs.includes('perl'));
  assert.ok(snippetLangs.includes('clojure'));
  assert.ok(snippetLangs.includes('ocaml'));
  assert.ok(snippetLangs.includes('fsharp'));
  assert.ok(snippetLangs.includes('erlang'));
  assert.ok(snippetLangs.includes('groovy'));
  assert.ok(snippetLangs.includes('shellscript'));
  assert.ok(snippetLangs.includes('powershell'));
  assert.ok(snippetLangs.includes('dockerfile'));
  assert.ok(snippetLangs.includes('terraform'));
  assert.ok(snippetLangs.includes('yaml'));
  assert.ok(snippetLangs.includes('vue'));
  assert.ok(snippetLangs.includes('svelte'));
  assert.ok(snippetLangs.includes('javascriptreact'));
  assert.ok(snippetLangs.includes('astro'));
  assert.ok(snippetLangs.includes('javascript')); // lit
  assert.ok(snippetLangs.includes('typescript')); // qwik
  assert.ok(snippetLangs.includes('typescriptreact')); // nextjs, remix
  assert.ok(snippetLangs.includes('c')); // C scaffold
});

test('walkthrough mentions Zig, Elixir, Lua, Julia, Scala, Haskell, Nim, Crystal, R, Perl, Clojure, OCaml, F#, Erlang, Groovy, Shell, PowerShell, Docker, Terraform, Kubernetes, Ansible, Helm, Deno, Bun, Vue, Svelte, React, Angular, Solid, Preact, Astro, Lit, Qwik, Next.js, Remix, Nuxt, SvelteKit, SolidStart, C, Flutter and Tauri scaffolds', () => {
  const walkthrough = corePkg.contributes.walkthroughs[0];
  const scaffoldStep = walkthrough.steps.find((s) => s.id === 'scaffold');
  assert.ok(scaffoldStep.description.includes('Zig'));
  assert.ok(scaffoldStep.description.includes('Elixir'));
  assert.ok(scaffoldStep.description.includes('Lua'));
  assert.ok(scaffoldStep.description.includes('Julia'));
  assert.ok(scaffoldStep.description.includes('Scala'));
  assert.ok(scaffoldStep.description.includes('Haskell'));
  assert.ok(scaffoldStep.description.includes('Nim'));
  assert.ok(scaffoldStep.description.includes('Crystal'));
  assert.ok(scaffoldStep.description.includes('R'));
  assert.ok(scaffoldStep.description.includes('Perl'));
  assert.ok(scaffoldStep.description.includes('Clojure'));
  assert.ok(scaffoldStep.description.includes('OCaml'));
  assert.ok(scaffoldStep.description.includes('F#'));
  assert.ok(scaffoldStep.description.includes('Erlang'));
  assert.ok(scaffoldStep.description.includes('Groovy'));
  assert.ok(scaffoldStep.description.includes('Shell'));
  assert.ok(scaffoldStep.description.includes('PowerShell'));
  assert.ok(scaffoldStep.description.includes('Docker'));
  assert.ok(scaffoldStep.description.includes('Terraform'));
  assert.ok(scaffoldStep.description.includes('Kubernetes'));
  assert.ok(scaffoldStep.description.includes('Ansible'));
  assert.ok(scaffoldStep.description.includes('Helm'));
  assert.ok(scaffoldStep.description.includes('Deno'));
  assert.ok(scaffoldStep.description.includes('Bun'));
  assert.ok(scaffoldStep.description.includes('Vue'));
  assert.ok(scaffoldStep.description.includes('Svelte'));
  assert.ok(scaffoldStep.description.includes('React'));
  assert.ok(scaffoldStep.description.includes('Angular'));
  assert.ok(scaffoldStep.description.includes('Solid'));
  assert.ok(scaffoldStep.description.includes('Preact'));
  assert.ok(scaffoldStep.description.includes('Astro'));
  assert.ok(scaffoldStep.description.includes('Lit'));
  assert.ok(scaffoldStep.description.includes('Qwik'));
  assert.ok(scaffoldStep.description.includes('Remix'));
  assert.ok(scaffoldStep.description.includes('Nuxt'));
  assert.ok(scaffoldStep.description.includes('SvelteKit'));
  assert.ok(scaffoldStep.description.includes('SolidStart'));
  assert.ok(scaffoldStep.description.includes('C,')); // plain C
  assert.ok(scaffoldStep.description.includes('Flutter'));
  assert.ok(scaffoldStep.description.includes('Tauri'));
});
