/** The parts of a React fiber these helpers read. */
interface Fiber {
  elementType: unknown
  memoizedProps: unknown
  stateNode: unknown
  key: string | null
  child: Fiber | null
  sibling: Fiber | null
}

/**
 * The fibers from the one that draws `node` up to its root, in the tree now
 * committed. Neither the node's own fiber reference nor a fiber's `return`
 * can be trusted for that: each can be the alternate a render left behind,
 * as in a subtree that bailed out, so the path is found from the root down.
 */
function pathOf(node: Element): Fiber[] {
  const parents = new Map<Fiber, Fiber | null>()
  const found = fibers(parents).find(fiber => fiber.stateNode === node)
  const path: Fiber[] = []
  for (let at = found ?? null; at != null; at = parents.get(at) ?? null)
    path.push(at)
  return path
}

/**
 * Every fiber of each mounted React root, in page order, each one's parent
 * put in `parents` if given.
 */
function fibers(parents?: Map<Fiber, Fiber | null>): Fiber[] {
  const found: Fiber[] = []
  for (const host of document.body.children) {
    const key = Object.keys(host).find(name =>
      name.startsWith('__reactContainer')
    )
    if (key == null) continue
    // None once its root has been unmounted.
    const root = (host as unknown as Record<string, Fiber | null>)[key]
    if (root == null) continue
    const top = (root.stateNode as { current: Fiber } | null)?.current ?? root
    const stack: Array<[Fiber, Fiber | null]> = [[top, null]]
    while (stack.length > 0) {
      const [fiber, parent] = stack.pop()!
      found.push(fiber)
      parents?.set(fiber, parent)
      if (fiber.sibling != null) stack.push([fiber.sibling, parent])
      if (fiber.child != null) stack.push([fiber.child, fiber])
    }
  }
  return found
}

/** The props each mounted instance of `type` was last drawn with, in page order. */
export function propsOf<P>(type: unknown): P[] {
  return fibers()
    .filter(fiber => fiber.elementType === type)
    .map(fiber => fiber.memoizedProps as P)
}

/**
 * The props of each instance of `type` from the DOM `node` up to its root,
 * nearest first.
 */
export function propsAbove<P>(node: Element, type: unknown): P[] {
  const found: P[] = []
  for (const at of pathOf(node))
    if (at.elementType === type) found.push(at.memoizedProps as P)
  return found
}

/**
 * The nearest view above `node` drawn with an `exiting` motion (a keyed
 * `Animated.View` that fades in and out): its key and props.
 */
export function motionAbove(node: Element): {
  key: string | null
  props: { entering?: unknown; exiting?: unknown; style?: unknown }
} {
  // The keyed view itself, above any view it draws its motion through.
  let first: { key: string | null; props: object } | undefined
  for (const at of pathOf(node)) {
    // Past the view's own element is another view: a table's own fade, say,
    // around a row that has its motion but no key.
    if (first != null && at.stateNode instanceof Element) break
    const props = at.memoizedProps as object | null
    if (props == null || !('entering' in props || 'exiting' in props)) continue
    first ??= { key: at.key, props }
    if (at.key != null) return { key: at.key, props }
  }
  return first ?? { key: null, props: {} }
}

/** The `layout` of the nearest view above `node` that is given one or none. */
export function layoutAbove(node: Element): unknown {
  for (const at of pathOf(node)) {
    const props = at.memoizedProps as { layout?: unknown } | null
    if (props != null && 'layout' in props) return props.layout
  }
  return undefined
}
