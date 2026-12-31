/** A node of a device's view tree, as far as finding a button needs. */
export interface TreeNode {
  type?: string
  text?: string
  accessibilityText?: string
  bounds?: { x: number; y: number; width: number; height: number }
  children?: TreeNode[]
}

/**
 * The centre of the lowest button labelled `label` in the tree, as a tap
 * point; undefined when the tree has none. The iPhone's driver resolves a
 * text selector to the first node so labelled, which on the sign-in screen
 * is the header's "Sign in" title, with or without a `below` anchor (two
 * runs on iOS 27 left the code typed and the form unsent).
 */
export function lowestButton(
  root: TreeNode | undefined,
  label: string
): string | undefined {
  const all: TreeNode[] = []
  const walk = (node: TreeNode | undefined): void => {
    if (node == null) return
    all.push(node)
    for (const child of node.children ?? []) walk(child)
  }
  walk(root)
  const box = all
    .filter(
      node =>
        (node.type ?? '').includes('Button') &&
        (node.text === label || node.accessibilityText === label) &&
        node.bounds != null &&
        node.bounds.width > 0 &&
        node.bounds.height > 0
    )
    .map(node => node.bounds!)
    .sort((a, b) => b.y - a.y)[0]
  if (box == null) return undefined
  return `${Math.round(box.x + box.width / 2)},${Math.round(box.y + box.height / 2)}`
}
