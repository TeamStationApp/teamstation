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

/** Whether any Keyboard node is in the tree, on screen or parked below it. */
function holdsKeyboardNode(root: KeyboardNode): boolean {
  return nodesOf(root).some(node => node.type === 'Keyboard')
}

/** maestro-d's own `keyboardVisible`, or nothing where the driver cannot answer it. */
async function deviceSaysKeyboard(device: any): Promise<boolean | undefined> {
  if (typeof device.keyboardVisible !== 'function') return undefined
  try {
    const answer = (await device.keyboardVisible()) as
      { visible?: unknown; data?: { visible?: unknown } } | undefined
    const visible = answer?.data?.visible ?? answer?.visible
    return typeof visible === 'boolean' ? visible : undefined
  } catch {
    return undefined
  }
}

/**
 * Whether a soft keyboard is up on `device`, or nothing when it cannot be
 * told. A keyboard the tree shows on screen is up. Otherwise maestro-d's
 * own `keyboardVisible` answers (dumpsys on Android, whose tree never holds
 * the keyboard), except that its yes is overruled by a tree that holds a
 * keyboard only parked below the window (iOS 27, `keyboardOnScreen`).
 */
export async function keyboardShowing(
  device: any
): Promise<boolean | undefined> {
  let tree: KeyboardNode | undefined
  if (typeof device.hierarchy === 'function') {
    try {
      tree = (await device.hierarchy()) as KeyboardNode
    } catch {
      tree = undefined
    }
  }
  if (tree != null && keyboardOnScreen(tree)) return true
  const parked = tree != null && holdsKeyboardNode(tree)
  const said = await deviceSaysKeyboard(device)
  if (said === false || parked) return false
  return said
}

/**
 * Whether a browser's form toolbar (Previous, Next and Done above the
 * keyboard, Safari's) is up: a field holds the keyboard, and a tap on the
 * page or Safari's address can be lost to it. Only that toolbar has all
 * three ids; an app's own keyboard key named Done would send its form.
 */
export async function formToolbarUp(device: any): Promise<boolean> {
  if (typeof device.hierarchy !== 'function') return false
  const ids = new Set<string>()
  const walk = (node: any): void => {
    if (node == null) return
    if (Array.isArray(node)) {
      node.forEach(walk)
      return
    }
    if (node.id != null) ids.add(String(node.id))
    walk(node.children)
  }
  try {
    walk(await device.hierarchy())
  } catch {
    return false
  }
  return ids.has('Previous') && ids.has('Next') && ids.has('Done')
}
