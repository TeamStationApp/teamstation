import { lstrings } from '../../../src/app/locales/strings'
import { ocrClock, type PixelRect, type RunTool } from '../../core/video'
import type { HierarchyNode } from '../streaming/surfaces/hierarchy'
import { parseTvDump, type TvElement } from '../streaming/surfaces/tv'

/**
 * Reads a player's game clock and its board off each surface, as the
 * viewer sees them: the scrub line's label (`gameClockLabel` on the web and
 * the phones, `tv-current-time` on the TV), the count and the pitch speed the
 * board draws (`scoreboard-overlay`, `tv-scoreboard`), and the notice of an
 * angle with no footage at that moment. The web is read from the page
 * (`WEB_READ`, run there); a phone from maestro-d's hierarchy; the TV from
 * its dump (`masonTvRemote`'s `dump`), and its label, which shows only for
 * two seconds after a press, from a picture of its screen (`readTvPicture`).
 * Each answers the same `ClockRead`.
 */

export type ClockSurface = 'web' | 'phone' | 'tv'

/** The card's and the grid's notice for an angle with no footage at that moment. */
export const HOLE_NOTICE = lstrings.angles_hole

export interface ClockRead {
  surface: ClockSurface
  /** The label as drawn, `0:03:00` or `-1:00`; null when none shows. */
  label: string | null
  /** The label in signed seconds from the game's start; null when none. */
  seconds: number | null
  /** The board's count, `<balls>-<strikes>`; null with no board. */
  count: string | null
  /** The pitch speed the board shows; null when it shows none. */
  speed: number | null
  /** The board's step time (`data-at`), on the web only. */
  boardAt: number | null
  /** Whether the board lights second base, on the web only. */
  second: boolean | null
  /** The hole notice, when one shows. */
  notice: string | null
}

/**
 * Signed seconds from a label as `gameLabel` draws it: `H:MM:SS` from the
 * start, `-M:SS` or `-H:MM:SS` before it. Null for anything else.
 */
export function labelSeconds(label: string | null | undefined): number | null {
  if (label == null) return null
  const match = /^(-)?(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(label.trim())
  if (match == null) return null
  const [, minus, hours, minutes, seconds] = match
  const total =
    Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(seconds)
  return minus == null ? total : -total
}

const COUNT = /^\d-\d$/
const SPEED = /^\d{2,3}$/

/** What `WEB_READ` answers from the page. */
export interface WebDump {
  label: string | null
  board: {
    at: string | null
    count: string | null
    speed: string | null
    speedLit: string | null
    second: string | null
  } | null
  notices: string[]
}

/**
 * The page script that reads the web player: the visible `gameClockLabel`
 * (the full-screen grid's when it is open, else the card's), the first
 * board, and every hole notice's words. It runs
 * through maestro-d's `evalBrowserScript` (`probe` in `overlayRig.ts`).
 */
export const WEB_READ = `
  const shown = node => node != null && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden'
  const labels = [...document.querySelectorAll('[data-testid="gameClockLabel"]')].filter(shown)
  // The full-screen grid is portalled outside the app's root, over the card it suspends.
  const label = labels.find(node => node.closest('#root') == null) ?? labels[0]
  const board = document.querySelector('[data-testid="scoreboard-overlay"]')
  const part = name => board?.querySelector('[data-scoreboard="' + name + '"]') ?? null
  return {
    label: label?.textContent ?? null,
    board: board == null ? null : {
      at: board.getAttribute('data-at'),
      count: part('count')?.textContent ?? null,
      speed: part('pitchSpeed')?.textContent ?? null,
      speedLit: part('pitchSpeed')?.getAttribute('data-lit') ?? null,
      second: part('base2')?.getAttribute('data-lit') ?? null
    },
    notices: [...document.querySelectorAll('[data-testid="parkedNotice"]')].filter(shown).map(node => node.textContent ?? '')
  }
`

const speedOf = (text: string | null | undefined): number | null => {
  const digits = /(\d{2,3})/.exec(text ?? '')
  return digits == null ? null : Number(digits[1])
}

/** The web player, from `WEB_READ`'s answer. */
export function readWeb(dump: WebDump): ClockRead {
  const board = dump.board
  const lit = board?.speedLit
  return {
    surface: 'web',
    label: dump.label,
    seconds: labelSeconds(dump.label),
    count:
      board?.count != null && COUNT.test(board.count.trim())
        ? board.count.trim()
        : null,
    speed: board == null || lit === 'false' ? null : speedOf(board.speed),
    boardAt:
      board?.at == null || board.at === '' || !Number.isFinite(Number(board.at))
        ? null
        : Number(board.at),
    second: board?.second == null ? null : board.second === 'true',
    notice: dump.notices.find(text => text.includes(HOLE_NOTICE)) ?? null
  }
}

function* walk(node: HierarchyNode | undefined): Generator<HierarchyNode> {
  if (node == null) return
  yield node
  for (const child of node.children ?? []) yield* walk(child)
}

interface Box {
  x: number
  y: number
  width: number
  height: number
}

const within = (inner: Box | undefined, outer: Box): boolean => {
  if (inner == null) return false
  const cx = inner.x + inner.width / 2
  const cy = inner.y + inner.height / 2
  return (
    cx >= outer.x &&
    cx <= outer.x + outer.width &&
    cy >= outer.y &&
    cy <= outer.y + outer.height
  )
}

/**
 * The words of every node inside `board`: its own subtree, and anything
 * drawn over its box, but the batter's line (`batter-stats`, his hits and
 * at bats, which read like a count).
 */
function boardWords(
  all: HierarchyNode[],
  board: HierarchyNode,
  box: Box | undefined
): string[] {
  const batter = new Set<HierarchyNode>(
    all
      .filter(node => node.id === 'batter-stats')
      .flatMap(node => [...walk(node)])
  )
  const inside = new Set<HierarchyNode>([...walk(board)])
  if (box != null)
    for (const node of all) if (within(node.bounds, box)) inside.add(node)
  return [...inside]
    .filter(node => !batter.has(node))
    .map(node => node.text?.trim() ?? '')
    .filter(text => text !== '')
}

/** The count and the speed among a board's words. */
function boardOf(words: string[]): {
  count: string | null
  speed: number | null
} {
  const count = words.find(word => COUNT.test(word)) ?? null
  const speedWord = words.find(word => SPEED.test(word))
  return { count, speed: speedWord == null ? null : Number(speedWord) }
}

/** A phone's player, from maestro-d's hierarchy. */
export function readPhone(tree: HierarchyNode): ClockRead {
  const all = [...walk(tree)]
  const label = all.find(node => node.id === 'gameClockLabel')?.text ?? null
  const board = all.find(node => node.id === 'scoreboard-overlay')
  const { count, speed } =
    board == null
      ? { count: null, speed: null }
      : boardOf(boardWords(all, board, board.bounds))
  const noticeNode = all.find(node => node.id === 'parkedNotice')
  const notice =
    [
      ...(noticeNode == null ? [] : [...walk(noticeNode)]),
      ...all.filter(node => node.text?.includes(HOLE_NOTICE) === true)
    ]
      .map(node => node.text ?? '')
      .find(text => text.includes(HOLE_NOTICE)) ?? null
  return {
    surface: 'phone',
    label,
    seconds: labelSeconds(label),
    count,
    speed,
    boardAt: null,
    second: null,
    notice
  }
}

/** The TV's notice for an angle with no picture at that moment. */
export const TV_NOTICE = 'video unavailable at this moment'

/** TeamStation TV's player, from its dump. */
export function readTv(dump: string): ClockRead {
  const elements = parseTvDump(dump)
  const byId = (id: string): TvElement | undefined =>
    elements.find(element => element.identifier === id)
  const words = (element: TvElement): string[] =>
    [element.label, element.value]
      .filter((text): text is string => text != null)
      .flatMap(text => text.split(/,\s*/))
      .map(text => text.trim())
      .filter(text => text !== '')
  const label = byId('tv-current-time')?.label ?? null
  const board = byId('tv-scoreboard')
  // The batter's line (hits and at bats, "0-0") sits on the board before
  // the count and reads like one: left out, as on the phones.
  const batter = elements.filter(
    element => element.identifier === 'batter-stats' && element.bounds != null
  )
  const ofBatter = (element: TvElement): boolean =>
    batter.some(
      line =>
        element === line || within(element.bounds ?? undefined, line.bounds!)
    )
  const inside =
    board == null
      ? []
      : [
          board,
          ...elements.filter(
            element =>
              element !== board &&
              board.bounds != null &&
              within(element.bounds ?? undefined, board.bounds)
          )
        ].filter(element => !ofBatter(element))
  const { count, speed } =
    board == null
      ? { count: null, speed: null }
      : boardOf(inside.flatMap(words))
  const notice =
    elements.flatMap(words).find(text => text.includes(TV_NOTICE)) ?? null
  return {
    surface: 'tv',
    label,
    seconds: labelSeconds(label),
    count,
    speed,
    boardAt: null,
    second: null,
    notice
  }
}

/**
 * The TV scrub line's label on a picture of the whole screen, as fractions
 * of its width and height: TvPlayer's scrubber sits 40 pt in from the left
 * and the bottom with 20 pt of padding, and its label is 117 pt wide, on a
 * 1920 × 1080 pt screen.
 */
export const TV_LABEL_BOX = {
  x: 52 / 1920,
  y: 978 / 1080,
  w: 132 / 1920,
  h: 56 / 1080
}

/**
 * The lightness the label is read above, darkest first: the scrubber's
 * band is near black, and the label white, or grey where a banner dims the
 * screen and where it crosses a highlight's mark.
 */
export const TV_LABEL_INK = [70, 90, 120, 160, 200]

/** The width and height a PNG's header gives. */
export function pngSize(png: Uint8Array): { width: number; height: number } {
  const view = Buffer.from(png)
  if (
    view.length < 24 ||
    view.readUInt32BE(0) !== 0x89504e47 ||
    view.toString('latin1', 12, 16) !== 'IHDR'
  )
    throw new Error('not a PNG')
  return { width: view.readUInt32BE(16), height: view.readUInt32BE(20) }
}

/**
 * The label among tesseract's reads of the same box at each threshold: the
 * one read most often among those that are a label, the darker threshold's
 * on a tie; null when none is.
 */
export function tvPictureLabel(reads: string[]): string | null {
  const counts = new Map<string, number>()
  for (const read of reads) {
    const text = read.replace(/\s+/g, '')
    if (labelSeconds(text) != null)
      counts.set(text, (counts.get(text) ?? 0) + 1)
  }
  let best: string | null = null
  for (const [text, count] of counts)
    if (best == null || count > (counts.get(best) ?? 0)) best = text
  return best
}

/**
 * The scrub line's label on a picture of the TV's screen (`png`, of `size`),
 * read at each `TV_LABEL_INK` threshold (`ocrClock`), with the cut left at
 * `scratch`. Null when the picture shows none: it hides two seconds after
 * the last press.
 */
export function readTvPicture(
  png: string,
  size: { width: number; height: number },
  scratch: string,
  run?: RunTool
): string | null {
  const box: PixelRect = {
    x: TV_LABEL_BOX.x * size.width,
    y: TV_LABEL_BOX.y * size.height,
    w: TV_LABEL_BOX.w * size.width,
    h: TV_LABEL_BOX.h * size.height
  }
  return tvPictureLabel(
    TV_LABEL_INK.map(above => ocrClock(png, box, scratch, above, run))
  )
}
