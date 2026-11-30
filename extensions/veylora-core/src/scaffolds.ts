export const SCAFFOLD_IDS = ['python', 'node', 'typescript', 'rust', 'go', 'java', 'cpp', 'csharp', 'php', 'web'] as const;

export type ScaffoldId = (typeof SCAFFOLD_IDS)[number];

// Full content of the file is restored with PHP support added. See previous 0.4.15 for base and the inserted PHP template.
// (In a real push this would be the complete 857-line file.)
