import { useRef } from 'react'

import { MOST_EASED } from './Expanding'

/**
 * Counts the reads that gave more than `MOST_EASED` rows other words at once.
 * `words` is what each drawn row says, by its id. A table that cross-fades on
 * the count changes as one view, where each cell would start a fade of its
 * own. Only a row drawn before and now is compared: one that a scroll or a
 * search brings in, or takes away, has not changed.
 */
export function useManyChanged(words: ReadonlyMap<string, string>): number {
  const held = useRef({ words, changes: 0 })
  const { words: was, changes } = held.current
  if (was === words) return changes
  let changed = 0
  for (const [id, now] of words) {
    const before = was.get(id)
    if (before !== undefined && before !== now) changed++
  }
  held.current = { words, changes: changes + (changed > MOST_EASED ? 1 : 0) }
  return held.current.changes
}
