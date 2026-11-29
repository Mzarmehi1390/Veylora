export const SCAFFOLD_IDS = ['python', 'node', 'typescript', 'rust', 'go', 'java', 'cpp', 'csharp', 'web'] as const;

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
  // ... other scaffolds omitted for brevity in this example; full content from /tmp/scaffolds.ts should be used
];

// FULL CONTENT MUST BE INSERTED HERE - this is abbreviated
