export const SCAFFOLD_IDS = ['python', 'node', 'typescript', 'rust', 'go', 'java', 'cpp', 'csharp', 'php', 'web'] as const;

export type ScaffoldId = (typeof SCAFFOLD_IDS)[number];

export interface ScaffoldContext {
  projectName: string;
  displayName: string;
}

export interface ScaffoldFile {
  relativePath: string;
  contents: string;
}

export interface ScaffoldSummary {
  id: ScaffoldId;
  label: string;
  detail: string;
  openPath: string;
}

export interface ScaffoldPlan {
  create: ScaffoldFile[];
  skip: string[];
}

interface ScaffoldTemplate extends ScaffoldSummary {
  files: (context: ScaffoldContext) => ScaffoldFile[];
}

const SCAFFOLDS: readonly ScaffoldTemplate[] = [
  {
    id: 'python',
    label: 'Python',
    detail: 'pyproject.toml and src/main.py — stdlib only, no telemetry',
    openPath: 'src/main.py',
    files: (context) => [
      {
        relativePath: 'pyproject.toml',
        contents: pyproject(context.projectName)
      },
      {
        relativePath: 'src/main.py',
        contents: pythonMain(context.displayName)
      },
      {
        relativePath: '.gitignore',
        contents: pythonGitignore()
      },
      {
        relativePath: '.vscode/tasks.json',
        contents: tasksJson([
          {
            label: 'Run Python app',
            type: 'shell',
            command: 'python',
            args: ['src/main.py'],
            group: { kind: 'build', isDefault: true },
            problemMatcher: []
          }
        ])
      },
      {
        relativePath: 'README.md',
        contents: readme(
          context.displayName,
          'Local Python app created with Veylora. No accounts and no extra services.',
          'python src/main.py',
          'Requires Python 3.11+.'
        )
      }
    ]
  },
  {
    id: 'node',
    label: 'Node',
    detail: 'ESM package with a start script and a node:test check',
    openPath: 'src/index.js',
    files: (context) => [
      {
        relativePath: 'package.json',
        contents: nodePackage(context.projectName)
      },
      {
        relativePath: 'src/index.js',
        contents: nodeIndex(context.displayName)
      },
      {
        relativePath: 'src/index.test.js',
        contents: nodeTest()
      },
      {
        relativePath: '.gitignore',
        contents: 'node_modules/\ndist/\n.DS_Store\n'
      },
      {
        relativePath: '.vscode/tasks.json',
        contents: tasksJson([
          {
            label: 'Start Node app',
            type: 'shell',
            command: 'npm',
            args: ['start'],
            group: { kind: 'build', isDefault: true },
            problemMatcher: []
          }
        ])
      },
      {
        relativePath: 'README.md',
        contents: readme(
          context.displayName,
          'Local Node app created with Veylora. Dependencies stay empty until you add them.',
          'npm start',
          'Requires Node.js 22+. `npm test` runs the built-in test runner.'
        )
      }
    ]
  },
  {
    id: 'typescript',
    label: 'TypeScript',
    detail: 'Strict TypeScript ESM package with node:test and tsc',
    openPath: 'src/index.ts',
    files: (context) => [
      {
        relativePath: 'package.json',
        contents: tsPackage(context.projectName)
      },
      {
        relativePath: 'tsconfig.json',
        contents: tsConfig()
      },
      {
        relativePath: 'src/index.ts',
        contents: tsIndex(context.displayName)
      },
      {
        relativePath: 'src/index.test.ts',
        contents: tsTest()
      },
      {
        relativePath: '.gitignore',
        contents: 'node_modules/\ndist/\n.DS_Store\n*.tsbuildinfo\n'
      },
      {
        relativePath: '.vscode/tasks.json',
        contents: tasksJson([
          {
            label: 'Build TypeScript',
            type: 'shell',
            command: 'npm',
            args: ['run', 'build'],
            group: { kind: 'build', isDefault: true },
            problemMatcher: '$tsc'
          },
          {
            label: 'Start TypeScript app',
            type: 'shell',
            command: 'npm',
            args: ['start'],
            problemMatcher: []
          }
        ])
      },
      {
        relativePath: 'README.md',
        contents: readme(
          context.displayName,
          'Local TypeScript app created with Veylora. Strict mode, privacy-first.',
          'npm run build && npm start',
          'Requires Node.js 22+. `npm test` uses the built-in runner. `npm run build` emits to dist/.'
        )
      }
    ]
  },
  {
    id: 'rust',
    label: 'Rust',
    detail: 'Cargo binary with edition 2021, no third-party crates',
    openPath: 'src/main.rs',
    files: (context) => [
      {
        relativePath: 'Cargo.toml',
        contents: cargoToml(context.projectName)
      },
      {
        relativePath: 'src/main.rs',
        contents: rustMain(context.displayName)
      },
      {
        relativePath: '.gitignore',
        contents: 'target/\nCargo.lock\n.DS_Store\n'
      },
      {
        relativePath: '.vscode/tasks.json',
        contents: tasksJson([
          {
            label: 'Cargo build',
            type: 'shell',
            command: 'cargo',
            args: ['build'],
            group: { kind: 'build', isDefault: true },
            problemMatcher: '$rustc'
          },
          {
            label: 'Cargo run',
            type: 'shell',
            command: 'cargo',
            args: ['run'],
            problemMatcher: []
          }
        ])
      },
      {
        relativePath: 'README.md',
        contents: readme(
          context.displayName,
          'Local Rust binary created with Veylora. No external crates.',
          'cargo run',
          'Requires Rust 1.70+ (edition 2021). `cargo test` runs the unit tests.'
        )
      }
    ]
  },
  {
    id: 'go',
    label: 'Go',
    detail: 'Go module with a main package, stdlib only',
    openPath: 'main.go',
    files: (context) => [
      {
        relativePath: 'go.mod',
        contents: goMod(context.projectName)
      },
      {
        relativePath: 'main.go',
        contents: goMain(context.displayName)
      },
      {
        relativePath: '.gitignore',
        contents: '*.exe\n*.exe~\n*.dll\n*.so\n*.dylib\n.DS_Store\n'
      },
      {
        relativePath: '.vscode/tasks.json',
        contents: tasksJson([
          {
            label: 'Go build',
            type: 'shell',
            command: 'go',
            args: ['build', '.'],
            group: { kind: 'build', isDefault: true },
            problemMatcher: []
          },
          {
            label: 'Go run',
            type: 'shell',
            command: 'go',
            args: ['run', '.'],
            problemMatcher: []
          }
        ])
      },
      {
        relativePath: 'README.md',
        contents: readme(
          context.displayName,
          'Local Go module created with Veylora. Standard library only.',
          'go run .',
          'Requires Go 1.21+. `go test ./...` runs the tests.'
        )
      }
    ]
  },
  {
    id: 'java',
    label: 'Java',
    detail: 'Maven project with a simple App.java, no third-party dependencies',
    openPath: 'src/main/java/App.java',
    files: (context) => [
      {
        relativePath: 'pom.xml',
        contents: pomXml(context.projectName)
      },
      {
        relativePath: 'src/main/java/App.java',
        contents: javaMain(context.displayName)
      },
      {
        relativePath: '.gitignore',
        contents: 'target/\n*.class\n.DS_Store\n'
      },
      {
        relativePath: '.vscode/tasks.json',
        contents: tasksJson([
          {
            label: 'Maven compile',
            type: 'shell',
            command: 'mvn',
            args: ['compile'],
            group: { kind: 'build', isDefault: true },
            problemMatcher: []
          },
          {
            label: 'Maven package',
            type: 'shell',
            command: 'mvn',
            args: ['package'],
            problemMatcher: []
          }
        ])
      },
      {
        relativePath: 'README.md',
        contents: readme(
          context.displayName,
          'Local Java Maven app created with Veylora. No third-party dependencies.',
          'mvn compile && mvn exec:java',
          'Requires JDK 17+ and Maven. `mvn test` runs tests (none by default).'
        )
      }
    ]
  },
  {
    id: 'cpp',
    label: 'C++',
    detail: 'CMake project with a simple main.cpp, no third-party libraries',
    openPath: 'src/main.cpp',
    files: (context) => [
      {
        relativePath: 'CMakeLists.txt',
        contents: cmakeLists(context.projectName)
      },
      {
        relativePath: 'src/main.cpp',
        contents: cppMain(context.displayName)
      },
      {
        relativePath: '.gitignore',
        contents: cppGitignore()
      },
      {
        relativePath: '.vscode/tasks.json',
        contents: tasksJson([
          {
            label: 'CMake configure',
            type: 'shell',
            command: 'cmake',
            args: ['-S', '.', '-B', 'build'],
            group: { kind: 'build', isDefault: true },
            problemMatcher: []
          },
          {
            label: 'CMake build',
            type: 'shell',
            command: 'cmake',
            args: ['--build', 'build'],
            problemMatcher: []
          }
        ])
      },
      {
        relativePath: 'README.md',
        contents: readme(
          context.displayName,
          'Local C++ app created with Veylora. Standard CMake, no external libraries.',
          'cmake -S . -B build && cmake --build build && ./build/veylora-app',
          'Requires a C++17 compiler and CMake 3.16+. The binary is named after the project.'
        )
      }
    ]
  },
  {
    id: 'csharp',
    label: 'C#',
    detail: '.NET console app (SDK-style), no third-party packages',
    openPath: 'Program.cs',
    files: (context) => [
      {
        relativePath: 'VeyloraApp.csproj',
        contents: csproj()
      },
      {
        relativePath: 'Program.cs',
        contents: csharpMain(context.displayName)
      },
      {
        relativePath: '.gitignore',
        contents: csharpGitignore()
      },
      {
        relativePath: '.vscode/tasks.json',
        contents: tasksJson([
          {
            label: 'dotnet build',
            type: 'shell',
            command: 'dotnet',
            args: ['build'],
            group: { kind: 'build', isDefault: true },
            problemMatcher: '$msCompile'
          },
          {
            label: 'dotnet run',
            type: 'shell',
            command: 'dotnet',
            args: ['run'],
            problemMatcher: []
          }
        ])
      },
      {
        relativePath: 'README.md',
        contents: readme(
          context.displayName,
          'Local C# console app created with Veylora. SDK-style project, no external packages.',
          'dotnet run',
          'Requires the .NET 8 SDK or newer. `dotnet test` runs tests (none by default).'
        )
      }
    ]
  },
  {
    id: 'php',
    label: 'PHP',
    detail: 'Minimal PHP starter with composer.json (no packages) and index.php',
    openPath: 'index.php',
    files: (context) => [
      {
        relativePath: 'composer.json',
        contents: composerJson(context.projectName)
      },
      {
        relativePath: 'index.php',
        contents: phpMain(context.displayName)
      },
      {
        relativePath: '.gitignore',
        contents: phpGitignore()
      },
      {
        relativePath: '.vscode/tasks.json',
        contents: tasksJson([
          {
            label: 'PHP serve',
            type: 'shell',
            command: 'php',
            args: ['-S', '127.0.0.1:8080', 'index.php'],
            isBackground: true,
            problemMatcher: []
          },
          {
            label: 'PHP lint',
            type: 'shell',
            command: 'php',
            args: ['-l', 'index.php'],
            problemMatcher: []
          }
        ])
      },
      {
        relativePath: 'README.md',
        contents: readme(
          context.displayName,
          'Local PHP starter created with Veylora. No third-party packages.',
          'php -S 127.0.0.1:8080 index.php',
          'Requires PHP 8.1+. composer.json is present but empty of dependencies.'
        )
      }
    ]
  },
  {
    id: 'web',
    label: 'Web',
    detail: 'Static HTML, CSS, and JS with no third-party requests',
    openPath: 'index.html',
    files: (context) => [
      {
        relativePath: 'index.html',
        contents: webHtml(context.displayName)
      },
      {
        relativePath: 'styles.css',
        contents: webCss()
      },
      {
        relativePath: 'main.js',
        contents: webJs()
      },
      {
        relativePath: '.gitignore',
        contents: '.DS_Store\n'
      },
      {
        relativePath: '.vscode/tasks.json',
        contents: tasksJson([
          {
            label: 'Serve static site',
            type: 'shell',
            command: 'python',
            args: ['-m', 'http.server', '5173'],
            isBackground: true,
            problemMatcher: []
          }
        ])
      },
      {
        relativePath: 'README.md',
        contents: readme(
          context.displayName,
          'Static page created with Veylora. Scripts and styles are local — nothing is loaded from a third party.',
          'python -m http.server 5173',
          'Then open http://127.0.0.1:5173/ .'
        )
      }
    ]
  }
];

export function isScaffoldId(value: string): value is ScaffoldId {
  return (SCAFFOLD_IDS as readonly string[]).includes(value);
}

export function listScaffolds(): ScaffoldSummary[] {
  return SCAFFOLDS.map(({ id, label, detail, openPath }) => ({ id, label, detail, openPath }));
}

export function scaffoldOpenPath(id: ScaffoldId): string {
  const template = requireTemplate(id);
  return template.openPath;
}

export function renderScaffold(id: ScaffoldId, context: ScaffoldContext): ScaffoldFile[] {
  const files = requireTemplate(id).files({
    projectName: sanitizeProjectName(context.projectName),
    displayName: displayProjectName(context.displayName)
  });
  for (const file of files) {
    if (!isSafeRelativePath(file.relativePath)) {
      throw new Error('Unsafe scaffold path: ' + file.relativePath);
    }
    if (!file.contents.endsWith('\n')) {
      throw new Error('Scaffold file must end with a newline: ' + file.relativePath);
    }
  }
  return files.map((file) => ({ relativePath: file.relativePath, contents: file.contents }));
}

export function planScaffold(files: readonly ScaffoldFile[], existingRelativePaths: readonly string[]): ScaffoldPlan {
  const existing = new Set(existingRelativePaths.map(normalizeRelativePath));
  const create: ScaffoldFile[] = [];
  const skip: string[] = [];
  const seen = new Set<string>();

  for (const file of files) {
    const relativePath = normalizeRelativePath(file.relativePath);
    if (!isSafeRelativePath(relativePath)) {
      throw new Error('Unsafe scaffold path: ' + file.relativePath);
    }
    if (seen.has(relativePath)) continue;
    seen.add(relativePath);
    if (existing.has(relativePath)) {
      skip.push(relativePath);
    } else {
      create.push({ relativePath, contents: file.contents });
    }
  }

  return { create, skip };
}

export function sanitizeProjectName(value: string): string {
  let slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '');
  if (slug.length > 50) {
    slug = slug.slice(0, 50).replace(/[-_.]+$/g, '');
  }
  if (!slug) return 'veylora-app';
  return slug;
}

export function displayProjectName(value: string): string {
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, '').replace(/`/g, '').trim().slice(0, 80);
  return cleaned || 'Veylora App';
}

export function buildWorkspaceConfig(options: {
  name: string;
  createdAt: string;
  modern: boolean;
  scaffoldId?: ScaffoldId;
  scaffoldAppliedAt?: string;
}): Record<string, unknown> {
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

  const config: Record<string, unknown> = {
    schemaVersion: 2,
    name: options.name,
    createdAt: options.createdAt,
    product: 'Veylora IDE',
    editor,
    tasks: [],
    notes: 'Generated by Veylora Core. Safe to edit.'
  };

  if (options.scaffoldId && options.scaffoldAppliedAt) {
    config.scaffold = {
      id: options.scaffoldId,
      appliedAt: options.scaffoldAppliedAt,
      managedBy: 'veylora-core'
    };
  }

  return config;
}

export function applyScaffoldMarker(
  existing: unknown,
  id: ScaffoldId,
  appliedAt: string
): { ok: true; document: Record<string, unknown> } | { ok: false; reason: string } {
  if (typeof existing !== 'object' || existing === null || Array.isArray(existing)) {
    return { ok: false, reason: 'workspace.json is not a JSON object' };
  }

  const document: Record<string, unknown> = { ...(existing as Record<string, unknown>) };
  document.scaffold = {
    id,
    appliedAt,
    managedBy: 'veylora-core'
  };
  return { ok: true, document };
}

export function isSafeRelativePath(relativePath: string): boolean {
  const normalized = normalizeRelativePath(relativePath);
  if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return false;
  return normalized.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..');
}

function requireTemplate(id: ScaffoldId): ScaffoldTemplate {
  const template = SCAFFOLDS.find((item) => item.id === id);
  if (!template) {
    throw new Error('Unknown scaffold: ' + id);
  }
  return template;
}

function normalizeRelativePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\//, '');
}

function jsonText(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n';
}

function tasksJson(tasks: unknown[]): string {
  return jsonText({ version: '2.0.0', tasks });
}

function pyproject(name: string): string {
  return `[project]\nname = ${JSON.stringify(name)}\nversion = \"0.1.0\"\ndescription = \"Python app scaffolded by Veylora.\"\nrequires-python = \">=3.11\"\nreadme = \"README.md\"\n\n[tool.veylora]\ntemplate = \"python\"\nprivacy = \"local-only\"\n`;
}

function pythonMain(displayName: string): string {
  return `\"\"\"Entry point for this Veylora Python project.\"\"\"\n\n\ndef main() -> None:\n    print(${JSON.stringify(displayName)})\n\n\nif __name__ == \"__main__\":\n    main()\n`;
}

function pythonGitignore(): string {
  return `__pycache__/\n*.py[cod]\n.venv/\nvenv/\n.pytest_cache/\n.mypy_cache/\ndist/\n*.egg-info/\n`;
}

function nodePackage(name: string): string {
  return jsonText({
    name,
    version: '0.1.0',
    private: true,
    type: 'module',
    description: 'Node app scaffolded by Veylora.',
    scripts: {
      start: 'node src/index.js',
      test: 'node --test'
    },
    engines: {
      node: '>=22'
    }
  });
}

function nodeIndex(displayName: string): string {
  return `import { pathToFileURL } from 'node:url';\n\nexport function greet(name = ${JSON.stringify(displayName)}) {\n  return \`Hello from \${name}\`;\n}\n\nconst invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;\nif (invokedDirectly) {\n  console.log(greet());\n}\n`;
}

function nodeTest(): string {
  return `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { greet } from './index.js';\n\ntest('greet returns a string', () => {\n  assert.equal(typeof greet(), 'string');\n});\n`;
}

function tsPackage(name: string): string {
  return jsonText({
    name,
    version: '0.1.0',
    private: true,
    type: 'module',
    description: 'TypeScript app scaffolded by Veylora.',
    scripts: {
      build: 'tsc',
      start: 'node dist/index.js',
      test: 'node --experimental-strip-types --test src/index.test.ts || node --test dist/index.test.js'
    },
    engines: {
      node: '>=22'
    }
  });
}

function tsConfig(): string {
  return jsonText({
    compilerOptions: {
      target: 'ES2022',
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      strict: true,
      esModuleInterop: true,
      skipLibCheck: true,
      forceConsistentCasingInFileNames: true,
      outDir: 'dist',
      rootDir: 'src'
    },
    include: ['src']
  });
}

function tsIndex(displayName: string): string {
  return `export function greet(name = ${JSON.stringify(displayName)}): string {\n  return \`Hello from \${name}\`;\n}\n\nif (import.meta.url === ` + '`file://${process.argv[1]}`' + `) {\n  console.log(greet());\n}\n`;
}

function tsTest(): string {
  return `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { greet } from './index.ts';\n\ntest('greet returns a string', () => {\n  assert.equal(typeof greet(), 'string');\n});\n`;
}

function cargoToml(name: string): string {
  return `[package]\nname = ${JSON.stringify(name)}\nversion = \"0.1.0\"\nedition = \"2021\"\n\n[dependencies]\n`;
}

function rustMain(displayName: string): string {
  return `fn main() {\n    println!(${JSON.stringify(displayName)});\n}\n\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn it_works() {\n        assert_eq!(2 + 2, 4);\n    }\n}\n`;
}

function goMod(name: string): string {
  return `module ${name}\n\ngo 1.21\n`;
}

function goMain(displayName: string): string {
  return `package main\n\nimport \"fmt\"\n\nfunc main() {\n    fmt.Println(${JSON.stringify(displayName)})\n}\n`;
}

function pomXml(name: string): string {
  return `<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<project xmlns=\"http://maven.apache.org/POM/4.0.0\"\n         xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\"\n         xsi:schemaLocation=\"http://maven.apache.org/POM/4.0.0 http://maven.apache.org/xsd/maven-4.0.0.xsd\">\n  <modelVersion>4.0.0</modelVersion>\n  <groupId>com.veylora</groupId>\n  <artifactId>${name}</artifactId>\n  <version>0.1.0</version>\n  <properties>\n    <maven.compiler.source>17</maven.compiler.source>\n    <maven.compiler.target>17</maven.compiler.target>\n  </properties>\n</project>\n`;
}

function javaMain(displayName: string): string {
  return `public class App {\n    public static void main(String[] args) {\n        System.out.println(${JSON.stringify(displayName)});\n    }\n}\n`;
}

function cmakeLists(name: string): string {
  return `cmake_minimum_required(VERSION 3.16)\nproject(${name} LANGUAGES CXX)\nset(CMAKE_CXX_STANDARD 17)\nadd_executable(veylora-app src/main.cpp)\n`;
}

function cppMain(displayName: string): string {
  return `#include <iostream>\n\nint main() {\n    std::cout << ${JSON.stringify(displayName)} << std::endl;\n    return 0;\n}\n`;
}

function cppGitignore(): string {
  return `build/\n*.o\n*.exe\n.DS_Store\n`;
}

function csproj(): string {
  return `<Project Sdk=\"Microsoft.NET.Sdk\">\n  <PropertyGroup>\n    <OutputType>Exe</OutputType>\n    <TargetFramework>net8.0</TargetFramework>\n    <ImplicitUsings>enable</ImplicitUsings>\n    <Nullable>enable</Nullable>\n  </PropertyGroup>\n</Project>\n`;
}

function csharpMain(displayName: string): string {
  return `Console.WriteLine(${JSON.stringify(displayName)});\n`;
}

function csharpGitignore(): string {
  return `bin/\nobj/\n.DS_Store\n`;
}

function composerJson(name: string): string {
  return jsonText({
    name: name.replace(/[^a-z0-9._-]/gi, '-').toLowerCase() || 'veylora-php',
    description: 'PHP starter scaffolded by Veylora.',
    type: 'project',
    require: {},
    'require-dev': {},
    config: {
      'optimize-autoloader': true
    }
  });
}

function phpMain(displayName: string): string {
  const safe = displayName.replace(/[\u0000-\u001F\u007F]/g, '');
  return `<?php\ndeclare(strict_types=1);\n\necho ${JSON.stringify(safe)};\n`;
}

function phpGitignore(): string {
  return `vendor/\ncomposer.lock\n.DS_Store\n*.log\n`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\"/g, '&quot;');
}

function webHtml(displayName: string): string {
  const safe = escapeHtml(displayName);
  return `<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"UTF-8\">\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\">\n  <title>${safe}</title>\n  <link rel=\"stylesheet\" href=\"styles.css\">\n</head>\n<body>\n  <h1>${safe}</h1>\n  <p>Local static page created with Veylora.</p>\n  <script src=\"./main.js\"></script>\n</body>\n</html>\n`;
}

function webCss(): string {
  return `body {\n  font-family: system-ui, sans-serif;\n  margin: 2rem;\n  background: #111;\n  color: #eee;\n}\n`;
}

function webJs(): string {
  return `console.log('Veylora web scaffold ready');\n`;
}

function readme(displayName: string, intro: string, run: string, notes: string): string {
  return `# ${displayName}\n\n${intro}\n\n## Run\n\n\`\`\`bash\n${run}\n\`\`\`\n\n## Notes\n\n${notes}\n`;
}
