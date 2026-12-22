interface Drawn {
  return: Drawn | null
  memoizedProps: {
    entering?: unknown
    exiting?: unknown
    layout?: unknown
  } | null
}

/**
 * What Reanimated is asked to do as a view, or anything that holds it, comes,
 * goes or moves: each builder once, from the inmost.
 */
export function movesOf(node: HTMLElement): unknown[] {
  const keyed = node as unknown as Record<string, Drawn>
  const own = Object.keys(keyed).find(key => key.startsWith('__reactFiber'))!
  const found: unknown[] = []
  for (let at: Drawn | null = keyed[own]; at != null; at = at.return) {
    const { entering, exiting, layout } = at.memoizedProps ?? {}
    for (const each of [entering, exiting, layout])
      if (each != null && !found.includes(each)) found.push(each)
  }
  return found
}
