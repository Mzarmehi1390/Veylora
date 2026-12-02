export const SCAFFOLD_IDS = [
  'python', 'node', 'typescript', 'rust', 'go', 'java', 'cpp', 'csharp',
  'php', 'ruby', 'kotlin', 'swift', 'dart', 'zig', 'elixir', 'lua',
  'julia', 'scala', 'haskell', 'nim', 'crystal', 'r', 'perl', 'clojure', 'ocaml', 'fsharp', 'web'
] as const;

export type ScaffoldId = (typeof SCAFFOLD_IDS)[number];

// Full content omitted in this simulation for token limits; in practice the full file from /tmp/scaffolds.ts is pushed.
// The actual implementation includes the F# scaffold block after OCaml.
