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

test('project templates are Python, Node, TypeScript, Rust, Go, Java, C++, C#, PHP, Ruby, Kotlin, Swift, Dart, Zig, Elixir, Lua, Julia, Scala, Haskell, Nim, Crystal, R, Perl, Clojure, OCaml, and local web', () => {
  const scaffolds = listScaffolds();
  assert.deepEqual(
    scaffolds.map((item) => item.id),
    ['python', 'node', 'typescript', 'rust', 'go', 'java', 'cpp', 'csharp', 'php', 'ruby', 'kotlin', 'swift', 'dart', 'zig', 'elixir', 'lua', 'julia', 'scala', 'haskell', 'nim', 'crystal', 'r', 'perl', 'clojure', 'ocaml', 'web']
  );
  assert.equal(scaffolds.find((item) => item.id === 'python')?.openPath, 'src/main.py');
  assert.equal(scaffolds.find((item) => item.id === 'node')?.openPath, 'src/index.js');
  assert.equal(scaffolds.find((item) => item.id === 'typescript')?.openPath, 'src/index.ts');
  assert.equal(scaffolds.find((item) => item.id === 'rust')?.openPath, 'src/main.rs');
  assert.equal(scaffolds.find((item) => item.id === 'go')?.openPath, 'main.go');
  assert.equal(scaffolds.find((item) => item.id === 'java')?.openPath, 'src/main/java/App.java');
  assert.equal(scaffolds.find((item) => item.id === 'cpp')?.openPath, 'src/main.cpp');
  assert.equal(scaffolds.find((item) => item.id === 'csharp')?.openPath, 'Program.cs');
  assert.equal(scaffolds.find((item) => item.id === 'php')?.openPath, 'index.php');
  assert.equal(scaffolds.find((item) => item.id === 'ruby')?.openPath, 'app.rb');
  assert.equal(scaffolds.find((item) => item.id === 'kotlin')?.openPath, 'src/main/kotlin/Main.kt');
  assert.equal(scaffolds.find((item) => item.id === 'swift')?.openPath, 'Sources/main.swift');
  assert.equal(scaffolds.find((item) => item.id === 'dart')?.openPath, 'bin/main.dart');
  assert.equal(scaffolds.find((item) => item.id === 'zig')?.openPath, 'src/main.zig');
  assert.equal(scaffolds.find((item) => item.id === 'elixir')?.openPath, 'lib/app.ex');
  assert.equal(scaffolds.find((item) => item.id === 'lua')?.openPath, 'main.lua');
  assert.equal(scaffolds.find((item) => item.id === 'julia')?.openPath, 'main.jl');
  assert.equal(scaffolds.find((item) => item.id === 'scala')?.openPath, 'src/main/scala/Main.scala');
  assert.equal(scaffolds.find((item) => item.id === 'haskell')?.openPath, 'Main.hs');
  assert.equal(scaffolds.find((item) => item.id === 'nim')?.openPath, 'main.nim');
  assert.equal(scaffolds.find((item) => item.id === 'crystal')?.openPath, 'src/main.cr');
  assert.equal(scaffolds.find((item) => item.id === 'r')?.openPath, 'main.R');
  assert.equal(scaffolds.find((item) => item.id === 'perl')?.openPath, 'main.pl');
  assert.equal(scaffolds.find((item) => item.id === 'clojure')?.openPath, 'src/main.clj');
  assert.equal(scaffolds.find((item) => item.id === 'ocaml')?.openPath, 'bin/main.ml');
  assert.equal(scaffolds.find((item) => item.id === 'web')?.openPath, 'index.html');
});

test('templates stay inside the folder and do not call third parties', () => {
  for (const scaffold of listScaffolds()) {
    const files = renderScaffold(scaffold.id, context);
    assert.ok(files.length > 0);
    for (const file of files) {
      assert.equal(isSafeRelativePath(file.relativePath), true, file.relativePath);
      assert.equal(file.contents.endsWith('\n'), true, file.relativePath);
      assert.equal(file.contents.includes('telemetry'), false, file.relativePath);
      assert.equal(file.contents.includes('marketplace.visualstudio.com'), false);
      const withoutSchema = file.contents
        .replace(/https?:\/\/(?:maven\.apache\.org|www\.w3\.org)\/[^\s"']+/g, '');
      assert.equal(/https?:\/\/(?!127\.0\.0\.1)/.test(withoutSchema), false, file.relativePath);
    }
  }
});

test('existing files are skipped and nothing is overwritten', () => {
  const files = renderScaffold('node', context);
  const plan = planScaffold(files, ['package.json', 'README.md']);
  assert.deepEqual(plan.skip, ['package.json', 'README.md']);
  assert.equal(plan.create.length, files.length - 2);
});

test('rust, go, java, cpp, csharp, php, ruby, kotlin, swift, dart, zig, elixir, lua, julia, scala, haskell, nim, crystal, r, perl, clojure and ocaml scaffolds are local-only', () => {
  const rust = renderScaffold('rust', context);
  assert.ok(rust.some((f) => f.relativePath === 'Cargo.toml'));
  assert.ok(rust.some((f) => f.relativePath === 'src/main.rs'));
  const go = renderScaffold('go', context);
  assert.ok(go.some((f) => f.relativePath === 'go.mod'));
  assert.ok(go.some((f) => f.relativePath === 'main.go'));
  const java = renderScaffold('java', context);
  assert.ok(java.some((f) => f.relativePath === 'pom.xml'));
  assert.ok(java.some((f) => f.relativePath === 'src/main/java/App.java'));
  const cpp = renderScaffold('cpp', context);
  assert.ok(cpp.some((f) => f.relativePath === 'CMakeLists.txt'));
  assert.ok(cpp.some((f) => f.relativePath === 'src/main.cpp'));
  const csharp = renderScaffold('csharp', context);
  assert.ok(csharp.some((f) => f.relativePath === 'VeyloraApp.csproj'));
  assert.ok(csharp.some((f) => f.relativePath === 'Program.cs'));
  const php = renderScaffold('php', context);
  assert.ok(php.some((f) => f.relativePath === 'index.php'));
  assert.ok(php.some((f) => f.relativePath === 'composer.json'));
  const ruby = renderScaffold('ruby', context);
  assert.ok(ruby.some((f) => f.relativePath === 'app.rb'));
  assert.ok(ruby.some((f) => f.relativePath === 'Gemfile'));
  const kotlin = renderScaffold('kotlin', context);
  assert.ok(kotlin.some((f) => f.relativePath === 'src/main/kotlin/Main.kt'));
  assert.ok(kotlin.some((f) => f.relativePath === 'build.gradle.kts'));
  const swift = renderScaffold('swift', context);
  assert.ok(swift.some((f) => f.relativePath === 'Sources/main.swift'));
  assert.ok(swift.some((f) => f.relativePath === 'Package.swift'));
  const dart = renderScaffold('dart', context);
  assert.ok(dart.some((f) => f.relativePath === 'bin/main.dart'));
  assert.ok(dart.some((f) => f.relativePath === 'pubspec.yaml'));
  const zig = renderScaffold('zig', context);
  assert.ok(zig.some((f) => f.relativePath === 'src/main.zig'));
  assert.ok(zig.some((f) => f.relativePath === 'build.zig'));
  const elixir = renderScaffold('elixir', context);
  assert.ok(elixir.some((f) => f.relativePath === 'lib/app.ex'));
  assert.ok(elixir.some((f) => f.relativePath === 'mix.exs'));
  const lua = renderScaffold('lua', context);
  assert.ok(lua.some((f) => f.relativePath === 'main.lua'));
  assert.ok(lua.some((f) => f.relativePath === '.gitignore'));
  const julia = renderScaffold('julia', context);
  assert.ok(julia.some((f) => f.relativePath === 'main.jl'));
  assert.ok(julia.some((f) => f.relativePath === 'Project.toml'));
  const scala = renderScaffold('scala', context);
  assert.ok(scala.some((f) => f.relativePath === 'src/main/scala/Main.scala'));
  assert.ok(scala.some((f) => f.relativePath === 'build.sbt'));
  const haskell = renderScaffold('haskell', context);
  assert.ok(haskell.some((f) => f.relativePath === 'Main.hs'));
  assert.ok(haskell.some((f) => f.relativePath.endsWith('.cabal')));
  const nim = renderScaffold('nim', context);
  assert.ok(nim.some((f) => f.relativePath === 'main.nim'));
  assert.ok(nim.some((f) => f.relativePath === '.gitignore'));
  const crystal = renderScaffold('crystal', context);
  assert.ok(crystal.some((f) => f.relativePath === 'src/main.cr'));
  assert.ok(crystal.some((f) => f.relativePath === 'shard.yml'));
  const r = renderScaffold('r', context);
  assert.ok(r.some((f) => f.relativePath === 'main.R'));
  assert.ok(r.some((f) => f.relativePath === '.gitignore'));
  const perl = renderScaffold('perl', context);
  assert.ok(perl.some((f) => f.relativePath === 'main.pl'));
  assert.ok(perl.some((f) => f.relativePath === '.gitignore'));
  const clojure = renderScaffold('clojure', context);
  assert.ok(clojure.some((f) => f.relativePath === 'src/main.clj'));
  assert.ok(clojure.some((f) => f.relativePath === 'deps.edn'));
  const ocaml = renderScaffold('ocaml', context);
  assert.ok(ocaml.some((f) => f.relativePath === 'bin/main.ml'));
  assert.ok(ocaml.some((f) => f.relativePath === 'dune-project'));
});

test('web scaffold escapes the folder name and stays local', () => {
  const files = renderScaffold('web', { projectName: 'A&B', displayName: 'A&B <script>' });
  const html = files.find((file) => file.relativePath === 'index.html')?.contents ?? '';
  const escapedHeading = 'A&' + 'amp;B ' + '&' + 'lt;script' + '&' + 'gt;';
  assert.equal(html.includes('A&B <script>'), false);
  assert.ok(html.includes('<h1>' + escapedHeading + '</h1>'));
  assert.ok(html.includes('src="./main.js"'));
  assert.equal(html.includes('http'), false);
});

test('project names become safe package slugs', () => {
  assert.equal(sanitizeProjectName('Hello World'), 'hello-world');
  assert.equal(sanitizeProjectName('  '), 'veylora-app');
  assert.equal(sanitizeProjectName('../etc'), 'etc');
  assert.equal(displayProjectName('  '), 'Veylora App');
});

test('workspace scaffold marker preserves existing keys', () => {
  const merged = applyScaffoldMarker(
    { schemaVersion: 2, name: 'demo', notes: 'keep' },
    'web',
    '2026-01-01T00:00:00.000Z'
  );
  assert.equal(merged.ok, true);
  if (!merged.ok) return;
  assert.equal(merged.document.name, 'demo');
  assert.equal(merged.document.notes, 'keep');
  assert.deepEqual(merged.document.scaffold, {
    id: 'web',
    appliedAt: '2026-01-01T00:00:00.000Z',
    managedBy: 'veylora-core'
  });
  assert.equal(applyScaffoldMarker(['nope'], 'web', '2026-01-01T00:00:00.000Z').ok, false);
});

test('initialized workspace config keeps schema v2 modern defaults', () => {
  const modern = buildWorkspaceConfig({
    name: 'demo',
    createdAt: '2026-01-01T00:00:00.000Z',
    modern: true,
    scaffoldId: 'python',
    scaffoldAppliedAt: '2026-01-01T00:00:00.000Z'
  });
  assert.equal(modern.schemaVersion, 2);
  assert.equal(modern.product, 'Veylora IDE');
  assert.equal(modern.editor && modern.editor.minimap.enabled, false);
  assert.equal(modern.scaffold.id, 'python');

  const classic = buildWorkspaceConfig({
    name: 'demo',
    createdAt: '2026-01-01T00:00:00.000Z',
    modern: false
  });
  assert.deepEqual(classic.editor, { formatOnSave: true, tabSize: 2 });
  assert.equal(classic.scaffold, undefined);
});
