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

/**
 * Where to touch a person's second line, in their row: the middle of the
 * line's height, a little left of the row's middle, where a short line has
 * words too. The row is an avatar beside a name and, right under it, the
 * line, the two centred together; an iPhone's tree shows none of them apart.
 */
export function secondLinePoint(row: Bounds): { x: number; y: number } {
  return {
    x: Math.round(row.x + row.width * 0.42),
    y: Math.round(row.y + row.height * 0.66)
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
 * The row to start `swipeUpFromRow` on: the first under the top one with a
 * run of at least three tenths of the panel above it. From a row scrolled up
 * to the panel's head the swipe is so short that a phone takes it for a tap,
 * which chooses the account.
 */
export function rowToSwipe(panel: ViewNode | undefined): Bounds | undefined {
  const box = panel?.bounds
  if (box == null) return undefined
  const rows = resultRows(panel).map(row => row.bounds!)
  return (
    rows.slice(1).find(row => {
      const { startY, endY } = swipeUpFromRow(row, box)
      return startY - endY >= box.height * 0.3
    }) ?? rows.at(-1)
  )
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

/**
 * Whether the tree holds the notice Add People shows once it has added
 * `added` accounts and invited `invited`, in any node's text or label.
 */
export function noticeIn(
  root: ViewNode | undefined,
  added: number,
  invited: number
): boolean {
  const notice = new RegExp(addedNotice(added, invited))
  return flatten(root).some(node =>
    [node.text, node.accessibilityText].some(
      value => value != null && notice.test(value)
    )
  )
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
