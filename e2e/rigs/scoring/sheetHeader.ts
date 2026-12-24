import { type Node, textOf } from './scorerSheets'

/** The titles of the player form's sheet (`PlayerEntrySheet`). */
const PLAYER_SHEET_TITLES = ['Create Player', 'Edit Player', 'Add to Roster']

/** The room a scoring sheet leaves between its header and what scrolls. */
const HEADER_GAP = 12

/**
 * Where the player form begins to show under its sheet's header, or undefined
 * when no such sheet is open. A field scrolled above it is still listed, but a
 * press there lands on the header. The header is the row that holds both the
 * title and Cancel: the roster behind the sheet has a button named Create
 * Player and a Cancel of its own, on rows apart. Where the sheet stands
 * depends on the room the browser's own bars leave.
 */
export function playerSheetTop(nodes: readonly Node[]): number | undefined {
  const titles = nodes.filter(node =>
    PLAYER_SHEET_TITLES.includes(textOf(node) ?? '')
  )
  for (const node of nodes) {
    const { type, bounds } = node
    if (textOf(node) !== 'Cancel' || type !== 'Button' || bounds == null)
      continue
    const bottom = bounds.y + bounds.height
    const titled = titles.some(({ bounds: title }) => {
      if (title == null) return false
      const middle = title.y + title.height / 2
      return title.x < bounds.x && middle > bounds.y && middle < bottom
    })
    if (titled) return bottom + HEADER_GAP
  }
  return undefined
}
