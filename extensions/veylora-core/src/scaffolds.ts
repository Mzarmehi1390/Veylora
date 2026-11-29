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
  // ... (keep the same array as before, only the helper functions at the end change)
];

// [For brevity in this call, the full SCAFFOLDS array and other functions remain identical to the previous commit.
// The only change is in webHtml and a small escape helper.]

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&')
    .replace(/</g, '<')
    .replace(/>/g, '>')
    .replace(/"/g, '"');
}

function webHtml(displayName: string): string {
  const safe = escapeHtml(displayName);
  return `<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"UTF-8\">\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\">\n  <title>${safe}</title>\n  <link rel=\"stylesheet\" href=\"styles.css\">\n</head>\n<body>\n  <h1>${safe}</h1>\n  <p>Local static page created with Veylora.</p>\n  <script src=\"main.js\"></script>\n</body>\n</html>\n`;
}

// rest of helpers identical
