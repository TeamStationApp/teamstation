/**
 * Where square media tiles go, and how large they are: in a bubble, in the
 * tray of a draft, and wherever else a `ChatMediaTile` is drawn.
 */

/** The largest side of a tile, on a tablet or in a wide window. */
export const MAX_TILE_SIDE = 160
/** A tile's side beside a mouse or a trackpad. */
const POINTER_TILE_SIDE = 120

/** The side a tile takes where there is room for it. */
export function mediaTileSide(window: {
  windowWidth: number
  /** A mouse or a trackpad, rather than a finger. */
  finePointer: boolean
}): number {
  return window.finePointer
    ? POINTER_TILE_SIDE
    : Math.min(MAX_TILE_SIDE, Math.round(window.windowWidth / 3))
}

export interface MediaGrid {
  columns: number
  side: number
}

/** How many tiles stand in a row, and their side, in the room there is. */
export function mediaGrid(tiles: {
  count: number
  /** The side they would like (`mediaTileSide`). */
  side: number
  available: number
  gap: number
}): MediaGrid {
  const { count, side, gap } = tiles
  const available = Math.max(0, tiles.available)
  if (count <= 1) return { columns: 1, side: Math.min(side, available) }
  // The half point is what rounding to pixels may have taken of an exact fit.
  const fit = Math.floor((available + gap + 0.5) / (side + gap))
  const columns = Math.min(count, Math.max(2, fit))
  const most = Math.floor((available - (columns - 1) * gap) / columns)
  return { columns, side: Math.max(0, Math.min(side, most)) }
}

/**
 * The room for media in a bubble. It follows from the row, never from how wide
 * the bubble happens to be: that would measure the tiles against themselves.
 */
export function mediaAvailable(row: {
  /** The widest a bubble may be. */
  maxWidth: number
  rowWidth: number
  /** What the row draws next to the bubble, with the gaps. */
  beside: number
  /** The bubble's own padding and border, both sides. */
  inset: number
}): number {
  return Math.max(
    0,
    Math.min(row.maxWidth, row.rowWidth - row.beside) - row.inset
  )
}

/** The room for the tiles of a history's rows. */
export interface MediaRoom {
  /** The side a tile would like. */
  side: number
  /** What a message of one's own has for them, and one of someone else's. */
  sent: number
  received: number
}

/** The tiles, `columns` to a row. */
export function mediaRows<T>(tiles: readonly T[], columns: number): T[][] {
  const rows: T[][] = []
  for (let at = 0; at < tiles.length; at += columns)
    rows.push(tiles.slice(at, at + columns))
  return rows
}
