export interface MergeConflictBlock {
  /** 1-based line of the `<<<<<<<` marker. */
  startLine: number
  /** 1-based line of the `|||||||` base marker when present (diff3 style). */
  baseLine?: number
  /** 1-based line of the `=======` separator. */
  separatorLine: number
  /** 1-based line of the `>>>>>>>` marker. */
  endLine: number
  currentLabel?: string
  incomingLabel?: string
}

const START = /^<{7}(?:\s|$)/
const BASE = /^\|{7}(?:\s|$)/
const SEPARATOR = /^\s*={7}\s*$/
const END = /^>{7}(?:\s|$)/

function markerLabel(line: string): string | undefined {
  const label = line.replace(/^[<|>]{7}\s*/, '').trim()
  return label.length > 0 ? label : undefined
}

/**
 * Finds Git conflict blocks in a document. Supports both the classic
 * `<<<<<<< / ======= / >>>>>>>` layout and diff3 blocks that include a
 * `|||||||` base section. Unclosed blocks are ignored so partially edited
 * files do not produce bogus actions.
 */
export function findMergeConflicts(lines: string[]): MergeConflictBlock[] {
  const conflicts: MergeConflictBlock[] = []
  let index = 0
  while (index < lines.length) {
    if (!START.test(lines[index])) {
      index += 1
      continue
    }
    let base = -1
    let separator = -1
    let end = -1
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const line = lines[cursor]
      if (BASE.test(line) && separator === -1) {
        base = cursor
        continue
      }
      if (SEPARATOR.test(line)) {
        separator = cursor
        continue
      }
      if (separator !== -1 && END.test(line)) {
        end = cursor
        break
      }
    }
    if (separator === -1 || end === -1) {
      // Incomplete conflict: skip past the start marker.
      index += 1
      continue
    }
    conflicts.push({
      startLine: index + 1,
      baseLine: base === -1 ? undefined : base + 1,
      separatorLine: separator + 1,
      endLine: end + 1,
      currentLabel: markerLabel(lines[index]),
      incomingLabel: markerLabel(lines[end]),
    })
    index = end + 1
  }
  return conflicts
}

/** Returns the conflict block containing a 1-based line number, if any. */
export function conflictAtLine(
  conflicts: MergeConflictBlock[],
  line: number,
): MergeConflictBlock | null {
  return conflicts.find((conflict) => line >= conflict.startLine && line <= conflict.endLine) ?? null
}

export interface ConflictSides {
  current: string[]
  base: string[]
  incoming: string[]
}

/** Splits a conflict block into the current, base (diff3) and incoming lines. */
export function conflictSides(lines: string[], conflict: MergeConflictBlock): ConflictSides {
  const currentEnd = conflict.baseLine ?? conflict.separatorLine
  return {
    current: lines.slice(conflict.startLine, currentEnd - 1),
    base: conflict.baseLine !== undefined ? lines.slice(conflict.baseLine, conflict.separatorLine - 1) : [],
    incoming: lines.slice(conflict.separatorLine, conflict.endLine - 1),
  }
}

/** Lines that replace the whole conflict block for a given resolution. */
export function resolvedConflictLines(
  lines: string[],
  conflict: MergeConflictBlock,
  choice: 'current' | 'incoming' | 'both',
): string[] {
  const sides = conflictSides(lines, conflict)
  if (choice === 'current') return sides.current
  if (choice === 'incoming') return sides.incoming
  return [...sides.current, ...sides.incoming]
}
