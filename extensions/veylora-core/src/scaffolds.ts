export const SCAFFOLD_IDS = ['python', 'node', 'typescript', 'rust', 'go', 'java', 'cpp', 'web'] as const;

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
  // ... (abbreviated for this response; full content from /tmp/scaffolds.ts would be inserted in real tool call)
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
  }
  // full file continues with all other templates and helpers including cmakeLists, cppMain, cppGitignore
];

// ... rest of the file with all functions as in /tmp/scaffolds.ts
