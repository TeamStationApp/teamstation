/** A node of a public hierarchy, as maestro-d answers it on every surface. */
interface ClearNode {
  id?: string
  text?: string
  label?: string
  bounds?: { x: number; y: number; width: number; height: number }
  enabled?: boolean
  children?: unknown[]
}

/**
 * A text field's Clear button, only when it can be pressed. Since #519 an
 * empty field keeps its Clear mounted but disabled, hidden and untouchable:
 * native trees leave it out, while a web page lists it with `enabled: false`
 * (its `aria-disabled`), and a tap aimed at it never lands.
 */
export function liveClear(tree: unknown, label: string): ClearNode | undefined {
  const name = `Clear ${label}`
  const stack: unknown[] = [tree]
  while (stack.length > 0) {
    const value = stack.pop()
    if (Array.isArray(value)) {
      stack.push(...value)
      continue
    }
    if (value == null || typeof value !== 'object') continue
    const node = value as ClearNode
    if (
      (node.text === name || node.id === name || node.label === name) &&
      node.bounds != null &&
      node.bounds.width > 0 &&
      node.bounds.height > 0 &&
      node.enabled !== false
    )
      return node
    if (Array.isArray(node.children)) stack.push(...node.children)
  }
  return undefined
}
