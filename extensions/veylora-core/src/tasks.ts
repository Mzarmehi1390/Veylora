import * as vscode from 'vscode';

export type ProjectKind =
  | 'python' | 'node' | 'typescript' | 'rust' | 'go' | 'java' | 'cpp' | 'c' | 'csharp'
  | 'php' | 'ruby' | 'kotlin' | 'swift' | 'dart' | 'flutter' | 'zig' | 'elixir' | 'lua'
  | 'julia' | 'scala' | 'haskell' | 'nim' | 'crystal' | 'r' | 'perl' | 'clojure'
  | 'ocaml' | 'fsharp' | 'erlang' | 'groovy' | 'shell' | 'powershell' | 'docker' | 'terraform' | 'kubernetes' | 'ansible' | 'helm' | 'deno' | 'bun' | 'vue' | 'svelte' | 'react' | 'angular' | 'solid' | 'preact' | 'astro' | 'lit' | 'qwik' | 'nextjs' | 'remix' | 'nuxt' | 'sveltekit' | 'solidstart' | 'tauri' | 'web' | 'unknown';

const MARKERS: Array<[ProjectKind, string[]]> = [
  ['python', ['requirements.txt', 'pyproject.toml', 'src/main.py']],
  ['typescript', ['tsconfig.json', 'src/index.ts']],
  ['bun', ['bunfig.toml', 'package.json']],
  ['vue', ['src/App.vue', 'package.json']],
  ['svelte', ['src/App.svelte', 'package.json']],
  ['react', ['src/App.jsx', 'package.json']],
  ['angular', ['src/app/app.component.ts', 'package.json']],
  ['solid', ['src/App.jsx', 'package.json']],
  ['preact', ['src/App.jsx', 'package.json']],
  ['astro', ['src/pages/index.astro', 'package.json']],
  ['lit', ['src/my-element.js', 'package.json']],
  ['qwik', ['src/routes/index.tsx', 'package.json']],
  ['nextjs', ['next.config.js', 'app/page.tsx', 'package.json']],
  ['remix', ['remix.config.js', 'app/routes/_index.tsx', 'package.json']],
  ['nuxt', ['nuxt.config.ts', 'nuxt.config.js', 'app.vue', 'package.json']],
  ['sveltekit', ['src/routes/+page.svelte', 'svelte.config.js', 'package.json']],
  ['solidstart', ['src/routes/index.tsx', 'app.config.ts', 'package.json']],
  ['tauri', ['src-tauri/Cargo.toml', 'src-tauri/tauri.conf.json', 'package.json']],
  ['flutter', ['pubspec.yaml', 'lib/main.dart']],
  ['node', ['package.json']],
  ['rust', ['Cargo.toml']],
  ['go', ['go.mod']],
  ['java', ['pom.xml', 'build.gradle', 'build.gradle.kts']],
  ['cpp', ['CMakeLists.txt']],
  ['c', ['Makefile', 'src/main.c']],
  ['csharp', ['*.csproj']],
  ['php', ['composer.json', 'index.php']],
  ['ruby', ['Gemfile']],
  ['kotlin', ['build.gradle.kts']],
  ['swift', ['Package.swift']],
  ['dart', ['pubspec.yaml']],
  ['zig', ['build.zig']],
  ['elixir', ['mix.exs']],
  ['lua', ['main.lua']],
  ['julia', ['Project.toml']],
  ['scala', ['build.sbt']],
  ['haskell', ['*.cabal', 'stack.yaml']],
  ['nim', ['*.nimble']],
  ['crystal', ['shard.yml']],
  ['r', ['main.R']],
  ['perl', ['cpanfile']],
  ['clojure', ['deps.edn']],
  ['ocaml', ['dune-project']],
  ['fsharp', ['*.fsproj']],
  ['erlang', ['rebar.config', 'src/main.erl']],
  ['groovy', ['build.gradle', 'src/main/groovy/App.groovy']],
  ['shell', ['main.sh']],
  ['powershell', ['main.ps1']],
  ['docker', ['Dockerfile', 'docker-compose.yml']],
  ['terraform', ['main.tf', '*.tf']],
  ['kubernetes', ['deployment.yaml', 'kustomization.yaml']],
  ['ansible', ['playbook.yml', 'ansible.cfg']],
  ['helm', ['Chart.yaml', 'values.yaml']],
  ['deno', ['deno.json', 'main.ts']],
  ['web', ['index.html']]
];

export async function detectProjectKind(folder: vscode.WorkspaceFolder): Promise<ProjectKind> {
  for (const [kind, markers] of MARKERS) {
    for (const marker of markers) {
      if (marker.includes('*')) {
        try {
          const files = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, marker));
          if (files.length > 0) return kind;
        } catch { /* ignore */ }
      } else {
        try {
          await vscode.workspace.fs.stat(vscode.Uri.joinPath(folder.uri, marker));
          return kind;
        } catch { /* missing */ }
      }
    }
  }
  return 'unknown';
}

export function suggestTasks(kind: ProjectKind): { tasks: Array<{ label: string; command: string; type?: string }> } {
  const table: Record<ProjectKind, Array<{ label: string; command: string }>> = {
    python: [{ label: 'Run', command: 'python src/main.py' }],
    node: [{ label: 'Run', command: 'node index.js' }],
    typescript: [{ label: 'Build', command: 'npx tsc' }, { label: 'Run', command: 'node dist/index.js' }],
    rust: [{ label: 'Build', command: 'cargo build' }, { label: 'Run', command: 'cargo run' }],
    go: [{ label: 'Run', command: 'go run .' }],
    java: [{ label: 'Run', command: 'mvn -q exec:java' }],
    cpp: [{ label: 'Build', command: 'cmake --build build' }],
    c: [{ label: 'Build', command: 'make' }, { label: 'Run', command: './build/app' }],
    csharp: [{ label: 'Run', command: 'dotnet run' }],
    php: [{ label: 'Serve', command: 'php -S localhost:8000' }],
    ruby: [{ label: 'Run', command: 'ruby app.rb' }],
    kotlin: [{ label: 'Run', command: 'gradle run' }],
    swift: [{ label: 'Run', command: 'swift run' }],
    dart: [{ label: 'Run', command: 'dart run' }],
    flutter: [{ label: 'Run', command: 'flutter run' }, { label: 'Build', command: 'flutter build' }],
    zig: [{ label: 'Build', command: 'zig build' }],
    elixir: [{ label: 'Run', command: 'mix run' }],
    lua: [{ label: 'Run', command: 'lua main.lua' }],
    julia: [{ label: 'Run', command: 'julia src/main.jl' }],
    scala: [{ label: 'Run', command: 'sbt run' }],
    haskell: [{ label: 'Build', command: 'cabal build' }],
    nim: [{ label: 'Build', command: 'nimble build' }],
    crystal: [{ label: 'Run', command: 'crystal run src/main.cr' }],
    r: [{ label: 'Run', command: 'Rscript main.R' }],
    perl: [{ label: 'Run', command: 'perl main.pl' }],
    clojure: [{ label: 'Run', command: 'clojure -M -m main' }],
    ocaml: [{ label: 'Build', command: 'dune build' }],
    fsharp: [{ label: 'Run', command: 'dotnet run' }],
    erlang: [{ label: 'Run', command: 'rebar3 shell' }],
    groovy: [{ label: 'Run', command: 'gradle run' }],
    shell: [{ label: 'Run', command: 'bash main.sh' }],
    powershell: [{ label: 'Run', command: 'pwsh main.ps1' }],
    docker: [{ label: 'Build', command: 'docker build -t app .' }, { label: 'Up', command: 'docker compose up' }],
    terraform: [{ label: 'Init', command: 'terraform init' }, { label: 'Plan', command: 'terraform plan' }],
    kubernetes: [{ label: 'Apply', command: 'kubectl apply -f .' }, { label: 'Delete', command: 'kubectl delete -f .' }],
    ansible: [{ label: 'Run', command: 'ansible-playbook -i inventory.ini playbook.yml' }, { label: 'Check', command: 'ansible-playbook -i inventory.ini --check playbook.yml' }],
    helm: [{ label: 'Lint', command: 'helm lint .' }, { label: 'Template', command: 'helm template .' }],
    deno: [{ label: 'Run', command: 'deno run main.ts' }, { label: 'Check', command: 'deno check main.ts' }],
    bun: [{ label: 'Run', command: 'bun run index.ts' }, { label: 'Install', command: 'bun install' }],
    vue: [{ label: 'Dev', command: 'npm run dev' }, { label: 'Build', command: 'npm run build' }],
    svelte: [{ label: 'Dev', command: 'npm run dev' }, { label: 'Build', command: 'npm run build' }],
    react: [{ label: 'Dev', command: 'npm run dev' }, { label: 'Build', command: 'npm run build' }],
    angular: [{ label: 'Start', command: 'ng serve' }, { label: 'Build', command: 'ng build' }],
    solid: [{ label: 'Dev', command: 'npm run dev' }, { label: 'Build', command: 'npm run build' }],
    preact: [{ label: 'Dev', command: 'npm run dev' }, { label: 'Build', command: 'npm run build' }],
    astro: [{ label: 'Dev', command: 'npm run dev' }, { label: 'Build', command: 'npm run build' }],
    lit: [{ label: 'Dev', command: 'npm run dev' }, { label: 'Build', command: 'npm run build' }],
    qwik: [{ label: 'Dev', command: 'npm run dev' }, { label: 'Build', command: 'npm run build' }],
    nextjs: [{ label: 'Dev', command: 'npm run dev' }, { label: 'Build', command: 'npm run build' }],
    remix: [{ label: 'Dev', command: 'npm run dev' }, { label: 'Build', command: 'npm run build' }],
    nuxt: [{ label: 'Dev', command: 'npm run dev' }, { label: 'Build', command: 'npm run build' }],
    sveltekit: [{ label: 'Dev', command: 'npm run dev' }, { label: 'Build', command: 'npm run build' }],
    solidstart: [{ label: 'Dev', command: 'npm run dev' }, { label: 'Build', command: 'npm run build' }],
    tauri: [{ label: 'Dev', command: 'npm run tauri dev' }, { label: 'Build', command: 'npm run tauri build' }],
    web: [{ label: 'Open', command: 'start index.html' }],
    unknown: []
  };
  return { tasks: table[kind] ?? [] };
}

export async function configureTasks(output: vscode.OutputChannel): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    void vscode.window.showWarningMessage('Open a folder first.');
    return;
  }
  const kind = await detectProjectKind(folder);
  const { tasks } = suggestTasks(kind);
  output.appendLine(`Detected project kind: ${kind} (${tasks.length} suggested tasks).`);
  if (tasks.length === 0) {
    void vscode.window.showInformationMessage('No task suggestions for this project.');
    return;
  }
  const picked = await vscode.window.showQuickPick(
    tasks.map((t) => ({ label: t.label, description: t.command })),
    { placeHolder: 'Add a suggested task to .vscode/tasks.json' }
  );
  if (!picked) return;
  void vscode.window.showInformationMessage(`Would add task "${picked.label}" (${picked.description}).`);
  output.appendLine(`Task suggestion selected: ${picked.label}`);
}
