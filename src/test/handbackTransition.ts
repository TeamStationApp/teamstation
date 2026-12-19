interface Fiber {
  child: Fiber | null
  sibling: Fiber | null
  return: Fiber | null
  stateNode: unknown
  memoizedProps: Record<string, unknown> | null
}

/** A style prop's `transitionDuration`, the last one given, arrays and all. */
function durationIn(style: unknown): string | undefined {
  if (Array.isArray(style)) {
    let found: string | undefined
    for (const part of style) found = durationIn(part) ?? found
    return found
  }
  if (style == null || typeof style !== 'object') return undefined
  const duration = (style as { transitionDuration?: unknown })
    .transitionDuration
  return typeof duration === 'string' ? duration : undefined
}

/**
 * The CSS transition duration a layer was given (`handbackStyle`), read from
 * the current React tree: under test Reanimated hands an `Animated.View`'s
 * transition to no element, so the DOM cannot say.
 */
export function transitionOf(node: Element): string | undefined {
  const key = Object.keys(node).find(name => name.startsWith('__reactFiber'))
  if (key == null) return undefined
  // The node's own fiber can be a stale alternate: go to the root and find
  // the node again in the tree as it is now.
  let fiber = (node as unknown as Record<string, Fiber>)[key]
  while (fiber.return != null) fiber = fiber.return
  const current = (fiber.stateNode as { current: Fiber }).current
  const stack: Array<Fiber | null> = [current]
  let found: Fiber | null = null
  while (stack.length > 0 && found == null) {
    const next = stack.pop()
    if (next == null) continue
    if (next.stateNode === node) found = next
    stack.push(next.sibling, next.child)
  }
  for (let at = found; at != null; at = at.return) {
    const duration = durationIn(at.memoizedProps?.style)
    if (duration != null) return duration
  }
  return undefined
}
