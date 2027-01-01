/**
 * The space between two cards in the roster, lineup and defense columns:
 * one rem, the app's body text size (`theme.rem(1)`, 16 points), so a card's
 * drop shadow reads against the next card. The lists, the space a drag opens
 * for its card, and the drag geometry all use it, so what the scorer sees and
 * where a drop lands agree.
 */
export const ROSTER_CARD_GAP = 16
/** How long the cards of a list take to move out of a held card's way. */
export const ROSTER_SLOT_MS = 160

/**
 * A division row (the Season screen's and Umpire requirements' Sort). Its rows
 * abut in their card, where a roster's cards stand `ROSTER_CARD_GAP` apart: a
 * lifted one gives back its own height alone, and no gap with it.
 */
export const isDivisionRow = (target?: string): boolean =>
  target?.startsWith('division-') === true
/** The space between the Roster and Lineup columns side by side: a rem. */
export const ROSTER_COLUMN_GAP = 16

/**
 * Defense's two roster columns in a grid `width` wide: the left card's left
 * edge `margin` in from one side, the right card's right edge `margin` in
 * from the other, and `gap` between them.
 */
export function rosterGridColumns(
  width: number,
  margin: number,
  gap: number
): [{ left: number; width: number }, { left: number; width: number }] {
  const column = Math.max(0, (width - 2 * margin - gap) / 2)
  return [
    { left: margin, width: column },
    { left: margin + column + gap, width: column }
  ]
}
