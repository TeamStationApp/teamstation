interface Fiber {
  type: unknown
  stateNode: unknown
  memoizedProps: Record<string, unknown> | null
  return: Fiber | null
  child: Fiber | null
  sibling: Fiber | null
}

/** What React drew `node` from last: the page holds on to an older one. */
function fiberOf(node: Element): Fiber | undefined {
  const key = Object.keys(node).find(name => name.startsWith('__reactFiber'))
  if (key == null) return undefined
  let top = (node as unknown as Record<string, Fiber>)[key]
  while (top.return != null) top = top.return
  const waiting: Fiber[] = [(top.stateNode as { current: Fiber }).current]
  while (waiting.length > 0) {
    const fiber = waiting.pop()!
    if (fiber.stateNode === node) return fiber
    if (fiber.sibling != null) waiting.push(fiber.sibling)
    if (fiber.child != null) waiting.push(fiber.child)
  }
  return undefined
}

/**
 * The props of the nearest component around `node` that `is` names (the
 * component, or a prop it was given), for what the page itself does not show,
 * as jsdom plays no animation: a view's fades, a `Reveal`'s way of moving.
 * None when nothing around it is one.
 */
export function propsAround(
  node: Element,
  is: string | ((...args: never[]) => unknown)
): Record<string, unknown> | undefined {
  let fiber = fiberOf(node) ?? null
  while (fiber != null) {
    const props = fiber.memoizedProps
    if (typeof is === 'string' ? props?.[is] != null : fiber.type === is)
      return props ?? {}
    fiber = fiber.return
  }
  return undefined
}
