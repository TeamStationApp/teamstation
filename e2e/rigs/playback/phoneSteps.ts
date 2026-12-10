import { chipFor, type ChipRow, type Found } from './device'
import type { Rect } from './motion'

/**
 * The decisions `phone-playback.e2e.ts` makes about where to look and what
 * to do next, kept apart from the phone so each can be tested on its own.
 */

/**
 * A grid tile above the scrub line, which is drawn over the bottom of the
 * lowest tile: `picture` is the tile whole, where the test pattern's counter
 * and name are drawn; `rect` stops short of the line, whose moving playhead
 * and clock are not the picture moving, and is what motion is measured in.
 */
export function tileAboveBar(
  tile: Rect,
  track: Rect
): { picture: Rect; rect: Rect } {
  return {
    picture: { ...tile },
    rect: {
      ...tile,
      h: Math.max(1, Math.min(tile.h, track.y - track.h - tile.y))
    }
  }
}

/** Taps for the controls before giving up on the ✕. */
export const CLOSE_TAPS = 3
/** How long the taps for the controls may take together. */
export const CLOSE_WITHIN_MS = 6000

/**
 * The sheet pulled down a quarter of the screen: a phone's full-screen grid
 * closes on a downward swipe anywhere on it that goes far enough (its
 * grabber says so). It starts below the top inset, where a swipe would pull
 * down the phone's own notifications instead.
 */
export const SHEET_DRAG: Record<string, unknown> = {
  start: '50%,12%',
  end: '50%,37%',
  duration: 300
}

export type CloseStep =
  | { action: 'close'; node: Found }
  | { action: 'tap' }
  | { action: 'drag'; swipe: Record<string, unknown> }
  | { action: 'fail'; reason: string }

/**
 * What to do next to close the full-screen grid. The controls, the ✕ among
 * them, show on a tap and hide again a moment later, sometimes before the
 * tree is read: so tap and read again, up to three taps within 6 s. Then a
 * phone's app pulls the sheet down instead; a browser's grid has no sheet to
 * pull (a vertical swipe there hides Safari's bars), and the step fails.
 *
 * `found` is the ✕ from the last read, `taps` the taps made so far and
 * `elapsedMs` the time since the first was asked for.
 */
export function closeAttempt(
  found: Found | undefined,
  taps: number,
  elapsedMs: number,
  native: boolean
): CloseStep {
  if (found != null) return { action: 'close', node: found }
  if (taps < CLOSE_TAPS && elapsedMs < CLOSE_WITHIN_MS) {
    return { action: 'tap' }
  }
  if (native) return { action: 'drag', swipe: SHEET_DRAG }
  return {
    action: 'fail',
    reason: `no Close on screen after ${taps} taps in ${Math.round(elapsedMs / 1000)} s`
  }
}

/** Swipes down Home before its card is given up on. */
export const CARD_SWIPES = 3

/** Home scrolled on by a third of the screen: a quick drag, which an iPhone takes as a scroll. */
export const CARD_SWIPE: Record<string, unknown> = {
  start: '50%,70%',
  end: '50%,35%',
  duration: 300
}

/**
 * Home's "Recent game" or "Live now" card sits below the teams, and a
 * browser's tree leaves out what is below the screen: scroll Home on until
 * the card shows, up to three times, then give up.
 */
export function scrollForCard(
  found: boolean,
  swipes: number
): 'found' | 'swipe' | 'missing' {
  if (found) return 'found'
  return swipes < CARD_SWIPES ? 'swipe' : 'missing'
}

/** The chip row dragged leftwards at its own height, to bring later chips on. */
export function chipRowSwipe(
  row: ChipRow,
  screenHeight: number
): Record<string, unknown> {
  const y = `${((row.rowY / screenHeight) * 100).toFixed(2)}%`
  return { start: `85%,${y}`, end: `25%,${y}`, duration: 300 }
}

/** The angles the game page has a chip for, in the order given. */
export function anglesShown(
  nodes: Found[],
  angles: readonly string[]
): string[] {
  return angles.filter(angle => chipFor(nodes, angle) != null)
}

interface Camera {
  id?: unknown
  label?: unknown
  state?: unknown
}

/** The live game's cameras, as `GET /games/:gameId/live-streams` lists them. */
export function describeCameras(body: unknown): string {
  const lists = body as { mine?: unknown; others?: unknown } | null
  const all = [lists?.mine, lists?.others].flatMap(list =>
    Array.isArray(list) ? (list as Camera[]) : []
  )
  if (all.length === 0) return `none listed (${JSON.stringify(body)})`
  return all
    .map(
      camera =>
        `${String(camera.label)} (${String(camera.id)}, ${String(camera.state)})`
    )
    .join(', ')
}

/**
 * A live scenario sends only its first `count` angles, so the game page's
 * chips must be among them. On a chip for an angle it did not send, the
 * reason names those chips and the live game's cameras (asked of the server
 * only then), so the cause is in the run's own words; null when they agree.
 */
export async function checkLiveAngles(
  shown: string[],
  sent: readonly string[],
  cameras: () => Promise<unknown>
): Promise<string | null> {
  const extra = shown.filter(angle => !sent.includes(angle))
  if (extra.length === 0) return null
  return `the game page shows ${extra.join(', ')}, which this run did not send (it sent ${sent.join(', ')}); the live game's cameras: ${describeCameras(await cameras())}`
}

/**
 * Where the player's `?debug=1` readout can be read while a step plays.
 * Chrome's page on Android is cheap to read, so it is polled beside the
 * pictures. A browser's system tree is read between batches of pictures.
 * The phone app never draws the readout (`debugFlag.native.ts`), and an
 * iPhone's tree takes seconds to read: reading it there would only open a
 * gap in the pictures, and a start falling in that gap would be measured
 * late, so it is not read at all.
 */
export function readoutSource(
  surface: string,
  chromePage: boolean
): 'page' | 'tree' | 'none' {
  if (surface === 'ios-app' || surface === 'android-app') return 'none'
  return chromePage ? 'page' : 'tree'
}

/**
 * The wait between the inline player's two taps on "Watch full screen": the
 * first only shows its hidden controls, which hide again `CARD_HIDE_MS`
 * (2 s) later, and the second, while they show, opens the grid. Short, and
 * with nothing read between, so the second always lands in time.
 */
export const REVEAL_THEN_OPEN_MS = 300

/** Taps the inline player's full-screen button twice, `REVEAL_THEN_OPEN_MS` apart, and nothing between. */
export async function revealThenOpen(
  tap: () => Promise<void>,
  wait: (ms: number) => Promise<void>
): Promise<void> {
  await tap()
  await wait(REVEAL_THEN_OPEN_MS)
  await tap()
}

/**
 * The angle the game page opens on: the first video in the game's order,
 * whose chip comes first, leftmost, in the row. Null when no angle's chip
 * is on screen.
 */
export function openingAngle(
  nodes: Found[],
  angles: readonly string[]
): string | null {
  const chips = angles
    .map(angle => ({ angle, chip: chipFor(nodes, angle) }))
    .filter((one): one is { angle: string; chip: Found } => one.chip != null)
    .sort((a, b) => a.chip.rect.x - b.chip.rect.x)
  return chips[0]?.angle ?? null
}

/**
 * The tile the Watch step judges. With one angle sent there are no chips,
 * and the picture is that angle. With more it is the leftmost chip's angle;
 * when no chip is on screen the angle cannot be known, and the picture's name
 * is not judged (`named` false) rather than guessed.
 */
export function openingTile(
  nodes: Found[],
  sent: readonly string[]
): { tile: string; named: boolean } {
  if (sent.length === 1) return { tile: sent[0], named: true }
  const opening = openingAngle(nodes, sent)
  return opening == null
    ? { tile: sent[0], named: false }
    : { tile: opening, named: true }
}

/**
 * The angles the game page's chips are tapped through: each one but the
 * one it opened on, then back to that one. None for a single angle, which
 * has no chips.
 */
export function angleTour(
  sent: readonly string[],
  opening: string | null
): string[] {
  if (sent.length < 2) return []
  const first = opening != null && sent.includes(opening) ? opening : sent[0]
  return [...sent.filter(angle => angle !== first), first]
}

/**
 * Lines of the player's `?debug=1` readouts as the screen's text shows
 * them: the single player's (`SinglePlayerReadout`: its element, the page's
 * state, the last media events) and the grid's (`useMultiCam`'s tiles and
 * clock).
 */
const READOUT_TEXT = [
  /^(playing|paused) ready \d+ net \S+ /,
  /^recovering (true|false) wants /,
  /^[a-z]+(×\d+)?@\d+(–\d+)?(\s|$)/,
  / buf -?[0-9.]+s {2}ready /,
  /^clock -?[0-9.]+s /
]

/** The single player's readout's padding around its lines, in points. */
export const READOUT_PADDING = 4

/**
 * The box the readout overlay draws over `player`: every readout line on
 * screen that overlaps it, together, grown by the overlay's padding. Null
 * when the screen shows none there.
 */
export function readoutOverlay(nodes: Found[], player: Rect): Rect | null {
  const lines = nodes.filter(
    node =>
      node.rect.w > 0 &&
      node.rect.h > 0 &&
      READOUT_TEXT.some(pattern => pattern.test(node.text.trim())) &&
      overlap(node.rect, player)
  )
  if (lines.length === 0) return null
  const left = Math.min(...lines.map(line => line.rect.x)) - READOUT_PADDING
  const top = Math.min(...lines.map(line => line.rect.y)) - READOUT_PADDING
  const right =
    Math.max(...lines.map(line => line.rect.x + line.rect.w)) + READOUT_PADDING
  const bottom =
    Math.max(...lines.map(line => line.rect.y + line.rect.h)) + READOUT_PADDING
  return { x: left, y: top, w: right - left, h: bottom - top }
}

/** Whether two rectangles share any area. */
function overlap(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
  )
}

/**
 * Whether the readout overlay covers any of the counter's box: its 72 %
 * black under green text spoils the digits, so the counter there cannot be
 * read and is not judged. Only where the two provably overlap; anywhere
 * else the counter is judged as ever.
 */
export function counterCovered(counter: Rect, overlay: Rect | null): boolean {
  return overlay != null && overlap(counter, overlay)
}
