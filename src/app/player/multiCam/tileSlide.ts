/**
 * How a phone tile gets from where it was drawn to where it is now during a
 * held drag: the tiles a carried one displaces slide, the one let go settles
 * from under the finger into its slot, and anything else that moves (a turn
 * of the phone, the first layout) is simply put there.
 */
import type { Rect } from './layout'

/** A tile's slide to its slot, as the browser's grid takes (`tileSliding`). */
export const TILE_SLIDE_MS = 200

/** What a tile is, in one render, for the move it is given. */
export interface TilePlace {
  /** Its slot. */
  rect: Rect
  /** Another tile is carried, so this one may stand aside for it. */
  standingAside: boolean
  /** It is the one carried. */
  dragged: boolean
}

/**
 * - `settle`: let go, it eases from where the finger left it to its slot.
 * - `jump`: carried, or moved with nothing carried, it is put at once.
 * - `none`: it stays where it is.
 * - `slide`: it stands aside, or comes back, easing to its slot.
 */
export type TileMove = 'none' | 'slide' | 'settle' | 'jump'

const sameRect = (a: Rect, b: Rect): boolean =>
  a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h

/** The move a tile makes between the render before and this one. */
export function tileMove(prev: TilePlace, next: TilePlace): TileMove {
  // Whatever its slot: a move, a swap, or a drop that went nowhere.
  if (prev.dragged && !next.dragged) return 'settle'
  if (next.dragged) return 'jump'
  if (sameRect(prev.rect, next.rect)) return 'none'
  // Out of the carried tile's way, or back into its own slot once let go.
  if (next.standingAside || prev.standingAside) return 'slide'
  return 'jump'
}
