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

interface Size {
  width: number
  height: number
}

/**
 * How wide a photo or video is for its height: as its reference says, else as
 * the opened file measures, else as a video's poster does.
 */
export function mediaAspect(
  ref: {
    contentType: string
    width?: number
    height?: number
    poster?: Size
  },
  opened?: { width?: number; height?: number }
): number {
  for (const size of [ref, opened, ref.poster]) {
    const { width = 0, height = 0 } = size ?? {}
    if (width > 0 && height > 0) return width / height
  }
  return ref.contentType.startsWith('video/') ? 16 / 9 : 1
}

/** The largest size of a proportion in a room. */
export function fitted(aspect: number, room: Size): Size {
  const width = Math.min(room.width, room.height * aspect)
  return { width, height: width / aspect }
}

/** The most of the window's height that a message's words take. */
const MOST_BUBBLE = 0.35
/** The least of it that is the photo's or the video's. */
const LEAST_ROOM = 0.4

/** Where a full-screen photo or video goes, between header and footer. */
export function viewerRoom(page: {
  window: Size
  /** What the hardware takes at the top, and at the sides. */
  top: number
  side?: number
  /** The room kept under the footer. */
  bottom: number
  /** The header, at its real height. */
  header: number
  /** The message's words with their padding: none without words. */
  words: number
  /** One line of them, with the padding. */
  line: number
  /** Share, where there is one. */
  share: number
  /** Between the header or footer and the media. */
  gap: number
  /** Between the words and Share. */
  footerGap: number
}): { room: { x: number; y: number } & Size; bubble: number } {
  const { window, side = 0, gap, share } = page
  const y = page.top + page.header + gap
  const below = page.bottom + gap + share
  const between = share > 0 ? page.footerGap : 0
  const most = Math.min(
    window.height * MOST_BUBBLE,
    window.height * (1 - LEAST_ROOM) - y - below - between
  )
  const bubble =
    page.words <= 0 ? 0 : Math.min(page.words, Math.max(page.line, most))
  const footer = below + (bubble > 0 ? bubble + between : 0)
  return {
    room: {
      x: side,
      y,
      width: Math.max(1, window.width - 2 * side),
      height: Math.max(1, window.height - y - footer)
    },
    bubble
  }
}

/** The tiles, `columns` to a row. */
export function mediaRows<T>(tiles: readonly T[], columns: number): T[][] {
  const rows: T[][] = []
  for (let at = 0; at < tiles.length; at += columns)
    rows.push(tiles.slice(at, at + columns))
  return rows
}
