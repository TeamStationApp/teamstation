/** A node of a device's hierarchy, as far as the keyboard check reads it. */
export interface KeyboardNode {
  type?: string
  bounds?: { x: number; y: number; width: number; height: number }
  children?: KeyboardNode[]
}

const nodesOf = (node: KeyboardNode): KeyboardNode[] => [
  node,
  ...(node.children ?? []).flatMap(nodesOf)
]

/**
 * Whether the hierarchy holds a keyboard on screen. iOS 27 leaves a closed
 * keyboard's node in the tree, parked below the window (y 869 on an 852 pt
 * phone), so a node of type Keyboard counts only when it reaches into the
 * application's or window's bounds. With no bounds to compare, a Keyboard
 * node counts, as before.
 */
export function keyboardOnScreen(root: KeyboardNode): boolean {
  const nodes = nodesOf(root)
  const screen = nodes.find(
    node =>
      (node.type === 'Application' || node.type === 'Window') &&
      node.bounds != null
  )?.bounds
  return nodes.some(node => {
    if (node.type !== 'Keyboard') return false
    const box = node.bounds
    if (screen == null || box == null) return true
    return box.y < screen.y + screen.height && box.y + box.height > screen.y
  })
}
