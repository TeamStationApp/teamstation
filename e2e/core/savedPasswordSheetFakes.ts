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
