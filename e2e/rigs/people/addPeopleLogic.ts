/**
 * What the Add People scenarios (`people/add-people/*`) work out from values:
 * the phone's tree, where to touch it, what the notice says and who a
 * group's people answer lists. Nothing here touches a page, a device or a
 * stack.
 */

export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

/** A node of maestro-d's normalized hierarchy, as far as these scenarios read it. */
export interface ViewNode {
  id?: string
  type?: string
  text?: string
  accessibilityText?: string
  bounds?: Bounds
  children?: ViewNode[]
}

/** Every node under `node`, itself first. */
export function flatten(node: ViewNode | undefined): ViewNode[] {
  if (node == null) return []
  return [node, ...(node.children ?? []).flatMap(flatten)]
}

/** The first node with this id, or undefined. */
export function findById(
  node: ViewNode | undefined,
  id: string
): ViewNode | undefined {
  return flatten(node).find(each => each.id === id)
}

/** The text fields on screen, top to bottom as the tree lists them. */
export function textFields(nodes: ViewNode[]): ViewNode[] {
  return nodes.filter(
    node => /TextField|EditText/.test(node.type ?? '') && node.bounds != null
  )
}

/** The middle of a box, in whole points. */
export function centre(bounds: Bounds): { x: number; y: number } {
  return {
    x: Math.round(bounds.x + bounds.width / 2),
    y: Math.round(bounds.y + bounds.height / 2)
  }
}

/** The result rows inside `panel`, top to bottom: its boxed nodes labelled `Select …`. */
export function resultRows(panel: ViewNode | undefined): ViewNode[] {
  return flatten(panel)
    .filter(
      node =>
        node.bounds != null &&
        (node.text ?? node.accessibilityText ?? '').startsWith('Select ')
    )
    .sort((a, b) => a.bounds!.y - b.bounds!.y)
}

/**
 * A swipe up inside the results panel, down its middle, from the centre of
 * `row` to just below the panel's head. Started on a row near the field,
 * not at the panel's foot, whose last pixels the keyboard may cover: a
 * touch there is the keyboard's, not the panel's.
 */
export function swipeUpFromRow(
  row: Bounds,
  panel: Bounds
): {
  startX: number
  startY: number
  endX: number
  endY: number
} {
  const x = Math.round(panel.x + panel.width / 2)
  return {
    startX: x,
    startY: Math.round(row.y + row.height / 2),
    endX: x,
    endY: Math.round(panel.y + 12)
  }
}

/**
 * The row a swipe up starts from: the first whose middle is a third of the
 * way down the panel or lower. The panel's own scroll leaves the rows at any
 * height under its head, and a swipe of a few points from one beside it is
 * read as a tap, which chooses that person and closes the panel.
 */
export function swipeRow(rows: ViewNode[], panel: Bounds): Bounds | undefined {
  return rows.find(
    ({ bounds }) =>
      bounds != null &&
      bounds.y + bounds.height / 2 >= panel.y + panel.height / 3
  )?.bounds
}

/** Whether the row labelled `label` lies wholly inside the panel's box. */
export function rowInside(panel: ViewNode | undefined, label: string): boolean {
  const box = panel?.bounds
  const row = resultRows(panel).find(
    node => (node.text ?? node.accessibilityText) === label
  )?.bounds
  if (box == null || row == null) return false
  return row.y >= box.y && row.y + row.height <= box.y + box.height
}

/** The notice Add People leaves, as a maestro-d regex. */
export function addedNotice(added: number, invited: number): string {
  return `.*Added ${added}, invited ${invited}.*`
}

/** Every `userId` named anywhere in an answer. */
export function userIdsIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(userIdsIn)
  if (typeof value !== 'object' || value === null) return []
  return Object.entries(value).flatMap(([key, held]) =>
    key === 'userId' && typeof held === 'string' ? [held] : userIdsIn(held)
  )
}

/** The ids in `wanted` that `answer` names nowhere. */
export function missingPeople(answer: unknown, wanted: string[]): string[] {
  const present = new Set(userIdsIn(answer))
  return wanted.filter(id => !present.has(id))
}
