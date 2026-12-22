/**
 * `items`, in their order, with each one of `before` that is no longer among
 * them left where it was: right after the one it followed.
 */
export function withLeaving<T>(
  before: readonly T[],
  items: readonly T[],
  keyOf: (item: T) => string
): T[] {
  const keys = new Set(items.map(keyOf))
  const placed = new Set<string>()
  const result: T[] = []
  let next = 0
  for (const old of before) {
    const key = keyOf(old)
    if (!keys.has(key)) {
      result.push(old)
      continue
    }
    while (!placed.has(key)) {
      const item = items[next++]
      placed.add(keyOf(item))
      result.push(item)
    }
  }
  return result.concat(items.slice(next))
}
