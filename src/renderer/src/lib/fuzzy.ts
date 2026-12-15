/**
 * Fuzzy matching for Quick Open, the command palette, symbols and workspace
 * search.
 *
 * This is VS Code's own quick-open scorer (`vs/base/common/fuzzyScorer`),
 * vendored from upstream in `vendor/vscode` — word-boundary and camelCase
 * ranking, multi-word queries (space-separated AND pieces quoted for contiguous
 * matches) and path-aware scoring where the basename outweighs directories all
 * behave exactly like VS Code.
 */
import {
  prepareQuery,
  scoreItemFuzzy,
  type IItemAccessor,
  type IPreparedQuery,
} from 'vs/base/common/fuzzyScorer'

export interface FuzzyMatch {
  score: number
  positions: number[]
}

function isPathLike(text: string): boolean {
  return text.includes('/') || text.includes('\\')
}

function baseNameStart(text: string): number {
  return Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\')) + 1
}

/** Plain text (command labels, symbols): score the whole string as the label. */
const TEXT_ACCESSOR: IItemAccessor<string> = {
  getItemLabel: (text) => text,
  getItemDescription: () => undefined,
  getItemPath: () => undefined,
}

/**
 * File paths: label = basename, description = directory (VS Code's quick open
 * model). A description is required for the path branch to run: queries without
 * a separator score only the basename, queries like `src/main` score the whole
 * path.
 */
const PATH_ACCESSOR: IItemAccessor<string> = {
  getItemLabel: (text) => text.slice(baseNameStart(text)),
  getItemDescription: (text) => text.slice(0, Math.max(0, baseNameStart(text) - 1)),
  getItemPath: (text) => text,
}

function accessorFor(text: string): IItemAccessor<string> {
  return isPathLike(text) ? PATH_ACCESSOR : TEXT_ACCESSOR
}

function labelOffset(text: string, accessor: IItemAccessor<string>): number {
  return accessor === PATH_ACCESSOR ? baseNameStart(text) : 0
}

function matchPositions(
  text: string,
  accessor: IItemAccessor<string>,
  result: { labelMatch?: { start: number; end: number }[]; descriptionMatch?: { start: number; end: number }[] },
): number[] {
  const labelStart = labelOffset(text, accessor)
  const positions: number[] = []
  const push = (matches: { start: number; end: number }[] | undefined, offset: number): void => {
    for (const match of matches ?? []) {
      for (let index = match.start; index < match.end; index += 1) positions.push(offset + index)
    }
  }
  push(result.labelMatch, labelStart)
  push(result.descriptionMatch, 0)
  return positions.sort((a, b) => a - b)
}

export function fuzzyMatch(query: string, target: string): FuzzyMatch | null {
  if (!query) return { score: 0, positions: [] }
  const prepared = prepareQuery(query)
  const accessor = accessorFor(target)
  const result = scoreItemFuzzy(target, prepared, true, accessor)
  if (result.score <= 0) return null
  return { score: result.score, positions: matchPositions(target, accessor, result) }
}

export function fuzzyFilter<T>(
  items: T[],
  query: string,
  getText: (item: T) => string,
  limit = 100,
): T[] {
  if (!query.trim()) return items.slice(0, limit)
  const prepared: IPreparedQuery = prepareQuery(query)
  const scored: { item: T; score: number }[] = []
  for (const item of items) {
    const text = getText(item)
    const result = scoreItemFuzzy(text, prepared, true, accessorFor(text))
    if (result.score > 0) scored.push({ item, score: result.score })
  }
  // Stable sort keeps the original order for equal scores, matching VS Code's
  // quick open behaviour.
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, limit).map((entry) => entry.item)
}
