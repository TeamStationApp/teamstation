import type { Bounds, FocusNode } from './typeInto'

/** An iPhone's screen, in points. */
export const PHONE: Bounds = { x: 0, y: 0, width: 390, height: 844 }

/** Where the sheet's two buttons are once it is at rest. */
export const CLOSE_BOX: Bounds = { x: 336, y: 494, width: 32, height: 32 }
export const FILL_BOX: Bounds = { x: 36, y: 768, width: 318, height: 44 }

/** The made-up account the sheet's sentence names, which nothing may repeat. */
export const SAVED_ACCOUNT = 'player@example.test'

/**
 * iOS's saved-password sheet as XCUITest lists it, `lower` points below its
 * place at rest, without the buttons `without` names.
 */
export function savedPasswordSheetNode(
  lower = 0,
  without: string[] = []
): FocusNode {
  const down = (box: Bounds): Bounds => ({ ...box, y: box.y + lower })
  return {
    id: 'SFAutoFillInputView',
    type: 'Other',
    bounds: down({ x: 0, y: 478, width: 390, height: 366 }),
    children: [
      {
        type: 'Other',
        bounds: down({ x: 0, y: 478, width: 390, height: 64 }),
        children: [
          {
            id: 'xmark',
            accessibilityText: 'Close',
            type: 'Button',
            bounds: down(CLOSE_BOX)
          }
        ]
      },
      {
        type: 'StaticText',
        text: `Use the saved password for ${SAVED_ACCOUNT} on example.test?`,
        bounds: down({ x: 36, y: 640, width: 318, height: 60 })
      },
      {
        id: 'FillPasswordButton',
        type: 'Button',
        bounds: down(FILL_BOX)
      }
    ]
      .map(node => ({
        ...node,
        children: node.children?.filter(({ id }) => !without.includes(id))
      }))
      .filter(({ id }) => id == null || !without.includes(id))
  }
}

/** Where the bubble's Close is. */
export const BUBBLE_CLOSE_BOX: Bounds = {
  x: 356,
  y: 255,
  width: 15,
  height: 14
}

/** iOS 26's saved-password bubble as XCUITest lists it, over a form. */
export function savedPasswordBubbleNode(): FocusNode {
  return {
    id: 'Suggested',
    text: 'Suggested',
    type: 'Other',
    bounds: { x: 10, y: 223, width: 370, height: 81 },
    children: [
      {
        id: SAVED_ACCOUNT,
        type: 'Other',
        bounds: { x: 10, y: 245, width: 530, height: 59 }
      },
      {
        id: 'Dismiss',
        type: 'Other',
        bounds: { x: 350, y: 245, width: 26, height: 59 },
        children: [
          {
            id: 'xmark',
            text: 'Close',
            type: 'Image',
            bounds: BUBBLE_CLOSE_BOX
          }
        ]
      }
    ]
  }
}

/** The tree flattened, as the typing helper reads it: the screen, then what is on it. */
export function flatTree(children: FocusNode[]): FocusNode[] {
  const flat = (node: FocusNode): FocusNode[] => [
    node,
    ...(node.children ?? []).flatMap(flat)
  ]
  return flat({ type: 'Application', bounds: PHONE, children })
}

/** Whether the point a tap names lies in `box`. */
export function tapIn(selector: { point?: string }, box: Bounds): boolean {
  if (selector.point == null) return false
  const [x, y] = selector.point.split(',').map(Number)
  return (
    x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height
  )
}

/**
 * Puts the sheet over `device`'s page while `covers` says so, until its Close
 * is tapped: meanwhile every other tap is lost.
 * Answers how many times it was closed.
 */
export function coverWithSheet(
  device: any,
  covers: () => boolean = () => true
): () => number {
  const { hierarchy, tapOn } = device
  let closed = 0
  const up = (): boolean => closed === 0 && covers()
  device.hierarchy = async () => {
    const tree = await hierarchy()
    return {
      ...tree,
      children: [
        ...(tree.children ?? []),
        ...(up() ? [savedPasswordSheetNode()] : [])
      ]
    }
  }
  device.tapOn = async (selector: { point?: string }) => {
    if (!up()) {
      await tapOn(selector)
      return
    }
    if (tapIn(selector, FILL_BOX)) throw new Error('filled the saved password')
    if (tapIn(selector, CLOSE_BOX)) closed++
  }
  return () => closed
}
