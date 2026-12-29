import { masonGap } from '../../core/masonGap'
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

/** Tap-then-read tries for the scrub bar before the row gives up. */
export const BAR_TRIES = 4

/**
 * Past the controls' time up, how long a retry waits more before it taps:
 * a tap on the scrub row while the controls are up seeks, so a retry taps
 * only once they have surely hidden, when a tap there only shows them.
 */
export const BAR_HIDDEN_MARGIN_MS = 500

/** One tap that calls the scrub bar up, and the tree read right after it. */
export interface BarTry {
  /** How long the tree read took. */
  readMs: number
  /** From the tap to the end of its read. */
  sinceTapMs: number
  found: boolean
}

export type BarStep =
  | { action: 'found' }
  | { action: 'tap'; waitMs: number }
  | { action: 'blocked'; reason: string }
  | { action: 'fail'; reason: string }

/**
 * The scrub bar hides `upMs` after the tap that calls it up, so each try
 * taps right before its read. A tap on the scrub row while the bar is up
 * seeks the take, so after a read that missed, the next tap waits until the
 * bar has surely hidden (`waitMs`): a read can miss a bar that is showing,
 * one not yet drawn or exposed.
 *
 * Four misses are a Mason gap only when slowness explains them: the bar was
 * found earlier in the run (`earlier`, this run's tries from earlier calls),
 * and every miss outlasted both the bar's time up and the slowest read that
 * ever found it, so the phone is slower now than whenever it worked. A run
 * that never found the bar, or a read at least as slow as these misses that
 * found it, makes the misses the app's, and they fail.
 */
export function barAttempt(
  tries: readonly BarTry[],
  upMs: number,
  platform: string,
  earlier: readonly BarTry[] = []
): BarStep {
  const last = tries.at(-1)
  if (last?.found === true) return { action: 'found' }
  if (tries.length < BAR_TRIES) {
    return {
      action: 'tap',
      waitMs: Math.max(
        0,
        upMs + BAR_HIDDEN_MARGIN_MS - (last?.sinceTapMs ?? Infinity)
      )
    }
  }
  const reads = tries.map(t => Math.round(t.readMs)).join(', ')
  const misses = tries.map(t => t.readMs)
  const fastestMiss = Math.min(...misses)
  const finds = earlier.filter(t => t.found).map(t => t.readMs)
  const slowestFind = finds.length > 0 ? Math.max(...finds) : undefined
  const missRange = `misses ${Math.round(fastestMiss)}–${Math.round(Math.max(...misses))} ms`
  if (slowestFind != null && fastestMiss > upMs && fastestMiss > slowestFind) {
    return {
      action: 'blocked',
      reason: masonGap(
        `${platform}-tree-read`,
        `the scrub bar shows for ${upMs} ms after a tap, and every tree read after one took longer than that and than any read that found it (${missRange}, slowest find ${Math.round(slowestFind)} ms; reads ${reads} ms)`
      )
    }
  }
  return {
    action: 'fail',
    reason:
      `no Position in the game on screen after ${tries.length} taps (tree reads ${reads} ms)` +
      (slowestFind == null
        ? '; no read found the bar earlier in the run'
        : `; ${missRange}, slowest find ${Math.round(slowestFind)} ms, so slowness does not explain them`)
  }
}

/** A note of how the scrub bar was found: which try, and how long each read took. */
export function barNote(tries: readonly BarTry[], upMs: number): string {
  const reads = tries.map(t => Math.round(t.readMs)).join(', ')
  return `scrub bar found on tap ${tries.length}; tree reads ${reads} ms (the bar stays up ${upMs} ms)`
}

/** How long a scrub's finger moves along the line. */
export const SCRUB_DRAG_MS = 600

/** Reveal-then-drag tries for one scrub before it is left unmeasured. */
export const SCRUB_TRIES = 3

/**
 * Whether all a step found wrong is that its scrub landed somewhere else
 * (`judgeStep`): all a drag that came too late does. A step with any other
 * reason is a failure to keep, never a scrub to make again.
 */
export function onlyMissedLanding(reasons: readonly string[]): boolean {
  return (
    reasons.length > 0 &&
    reasons.every(reason => reason.startsWith('landed at '))
  )
}

/**
 * The latest a drag's finger can have come down after the reveal, from how
 * long after it the swipe's call answered. On iOS the call answers once the
 * finger has lifted, a whole drag after it came down. On Android it can
 * answer sooner, so all that is sure is that the finger was down by then.
 */
export function latestTouchMs(
  answeredMs: number,
  platform: 'ios' | 'android'
): number {
  return platform === 'ios' ? answeredMs - SCRUB_DRAG_MS : answeredMs
}

/**
 * What to do after a scrub. The controls hide `upMs` after the tap that
 * reveals them, and a drag on the hidden line only shows them again, so a
 * phone whose tap and swipe are slow drags too late and the game plays on
 * from where it was. `lateBy` has, for each try, the latest its finger can
 * have come down after the reveal.
 *
 * A scrub that landed, or missed with its drag surely in time, is `done`: a
 * miss is then the app's and fails. A miss the lateness explains is made
 * `again`, and after `SCRUB_TRIES` of them is `late`: not measured.
 */
export function scrubAttempt(
  lateBy: readonly number[],
  missed: boolean,
  upMs: number
): 'done' | 'again' | 'late' {
  if (!missed || (lateBy.at(-1) ?? 0) <= upMs) return 'done'
  return lateBy.length < SCRUB_TRIES ? 'again' : 'late'
}

/** A note of how late each try's drag can have come after its reveal. */
export function scrubNote(lateBy: readonly number[], upMs: number): string {
  const late = lateBy.map(ms => Math.round(ms)).join(', ')
  return `dragged on try ${lateBy.length}, at most ${late} ms after the reveal (the controls stay up ${upMs} ms)`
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

/**
 * The chip row dragged leftwards at its own height, to bring later chips
 * on; `back`, rightwards, to bring earlier chips on.
 */
export function chipRowSwipe(
  row: ChipRow,
  screenHeight: number,
  back = false
): Record<string, unknown> {
  const y = `${((row.rowY / screenHeight) * 100).toFixed(2)}%`
  const [from, to] = back ? ['25%', '85%'] : ['85%', '25%']
  // Slow, so the strip moves with the finger and does not fling on.
  return { start: `${from},${y}`, end: `${to},${y}`, duration: 800 }
}

/**
 * The swipes `chip` tries, in order, while a chip is not on the screen
 * (`true` is back, rightwards), from the row's cut ends: the glass tab strip
 * opens scrolled to the selected chip, so the chip looked for lies the way
 * the row is cut. Up to three that way, then up to six the other way (three
 * to come back, three past). Each swipe is followed by a read, and the
 * search stops at the first that shows the chip; nothing is counted, since
 * a swipe at the row's end moves it less than a whole swipe.
 */
export function chipSearch(clip: { left: boolean; right: boolean }): boolean[] {
  const first = clip.left || !clip.right
  return [...Array(3).fill(first), ...Array(6).fill(!first)]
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

/**
 * Taps the inline player's full-screen button twice, `REVEAL_THEN_OPEN_MS`
 * apart. With `opened` given (where the screen reads fast enough to ask
 * between), the second tap is skipped when the first already opened the
 * grid: it would land on the open grid's own controls.
 */
export async function revealThenOpen(
  tap: () => Promise<void>,
  wait: (ms: number) => Promise<void>,
  opened?: () => Promise<boolean>
): Promise<void> {
  await tap()
  await wait(REVEAL_THEN_OPEN_MS)
  if (opened != null && (await opened())) return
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

/** How long the live game has to appear in the server's live list. */
export const LIVE_LISTED_WITHIN_MS = 60_000
/** How often the live list is asked for while waiting. */
export const LIVE_POLL_MS = 2000
/** How long after load Home is looked at again for its "Live now" card, without a swipe. */
export const CARD_RECHECK_MS = 20_000

/** Whether `GET /live`'s answer lists the game. */
export function listsGame(body: unknown, gameId: string): boolean {
  return (
    Array.isArray(body) &&
    body.some(
      entry => (entry as { gameId?: unknown } | null)?.gameId === gameId
    )
  )
}

export interface LiveListing {
  /** When the game was first listed, in ms after the asking began; null when it never was. */
  listedAfterMs: number | null
  /** When it was first listed, as the clock read. */
  listedAt: string | null
  polls: number
  /** The last answer, for the notes when the game never showed. */
  last: string
}

/** Rejects with `signal`'s reason once it aborts. */
async function abortedBy(signal: AbortSignal): Promise<never> {
  return await new Promise((_resolve, reject) => {
    signal.addEventListener(
      'abort',
      () => {
        reject(signal.reason)
      },
      { once: true }
    )
  })
}

/**
 * Asks the server's live list (`list`, `GET /live` as the viewer) every
 * `everyMs` until it lists `gameId` or `withinMs` has passed. It never
 * throws for a game not listed: the row's own card check fails it, and the
 * listing goes in its notes.
 */
export async function waitListedLive(
  list: (signal: AbortSignal) => Promise<unknown>,
  gameId: string,
  withinMs: number = LIVE_LISTED_WITHIN_MS,
  everyMs: number = LIVE_POLL_MS,
  now: () => number = Date.now,
  sleep: (ms: number) => Promise<void> = async ms => {
    await new Promise(resolve => setTimeout(resolve, ms))
  }
): Promise<LiveListing> {
  const began = now()
  let polls = 0
  let last = ''
  const notListed = (): LiveListing => ({
    listedAfterMs: null,
    listedAt: null,
    polls,
    last
  })
  for (;;) {
    const left = withinMs - (now() - began)
    // After the first, no ask is begun with less than `everyMs` left: the
    // bound would cut it before the server could answer.
    if (polls > 0 && left < everyMs) return notListed()
    let body: unknown
    let cut = false
    // Each ask gets only the time left: one that never answers ends with
    // the bound, not the network's own timeout, even where a step of it
    // (the viewer's sign-in) cannot take the signal.
    const signal = AbortSignal.timeout(Math.max(1, left))
    try {
      body = await Promise.race([list(signal), abortedBy(signal)])
    } catch (error) {
      cut = signal.aborted
      body = { error: String(error) }
    }
    polls++
    // An ask the bound cut says nothing of the server: the last answer it
    // gave stays the last.
    if (!cut || last === '') last = JSON.stringify(body)
    const at = now()
    if (listsGame(body, gameId)) {
      return {
        listedAfterMs: at - began,
        listedAt: new Date(at).toISOString(),
        polls,
        last
      }
    }
    // An ask cut by the bound is the bound, though the clock may read a
    // millisecond short of it.
    if (cut || at - began >= withinMs) return notListed()
    await sleep(everyMs)
  }
}

/**
 * The home card step's notes on a live game: when the server listed it,
 * whether Home showed its card at load and, if not, `CARD_RECHECK_MS`
 * later with no swipe, and what that makes the cause when the card is
 * missing — so the next run decides between the app and the stack:
 *
 * - never listed: the stack (its cameras never made the game live);
 * - listed, and the card only after the wait: the app (Home missed the
 *   server's notice that the game went live);
 * - listed, and no card at load or after the wait: the app (Home did not
 *   show what the server lists), unless a swipe then found it below the
 *   screen, which the step's own search says.
 *
 * `later` is null when the card showed at load and was not looked for again.
 */
export function liveCardNotes(
  listing: LiveListing,
  card: { atLoad: boolean; later: boolean | null },
  withinMs: number = LIVE_LISTED_WITHIN_MS,
  recheckMs: number = CARD_RECHECK_MS
): string[] {
  const listed =
    listing.listedAfterMs == null
      ? `the server's live list (GET /live, as the viewer) did not list the game within ${Math.round(withinMs / 1000)} s (${listing.polls} asks; last answer ${listing.last.slice(0, 300)})`
      : `the server's live list (GET /live, as the viewer) listed the game ${listing.listedAfterMs} ms after the cameras started (${listing.listedAt}), before the page opened`
  const seen = card.atLoad
    ? 'Home showed the Live now card at load'
    : `Home showed no Live now card at load, and ${card.later === true ? 'did' : 'still did not'} ${Math.round(recheckMs / 1000)} s later, with no swipe`
  const cause =
    listing.listedAfterMs == null
      ? 'cause if the card is missing: the stack (never listed live)'
      : card.atLoad
        ? null
        : card.later === true
          ? 'cause: the app (the game was listed, but Home showed it only later: it missed the server notice)'
          : 'cause if no swipe below finds it: the app (the game was listed, but Home did not show it)'
  return cause == null ? [listed, seen] : [listed, seen, cause]
}

/**
 * When a filmed step's recording was asked for and answered, when it was
 * asked to stop and that answered, and how long it ran.
 */
export interface FilmTimes {
  askedMs: number
  answeredMs: number
  stopAskedMs: number
  stopAnsweredMs: number
  videoSec: number
}

/** A disagreement over when a recording started, in ms, worth a note. */
export const FILM_SLACK_MS = 500

/**
 * When a filmed step's first picture was taken. The recording ended
 * somewhere between when it was asked to stop and when that answered (the
 * stop lands on the way), so its own length, counted back from those two,
 * puts its start between two times, each held between when it was asked
 * for and when the phone answered (it starts on the way to answering).
 * The pictures are dated from the earlier, `fromMs`: never later than they
 * were taken, so a drag before the release stays before it. They may have
 * been taken up to `spreadMs` later, which the step's start is judged with
 * (`judgeStep`'s `filmSpreadMs`). Noted, for whoever checks the timing,
 * when either answer took longer than `FILM_SLACK_MS` or the length puts
 * the start that far from the ask.
 */
export function filmStart(times: FilmTimes): {
  fromMs: number
  spreadMs: number
  note: string | null
} {
  const answer = times.answeredMs - times.askedMs
  const stop = times.stopAnsweredMs - times.stopAskedMs
  const held = (endedMs: number): number =>
    Math.min(
      times.answeredMs,
      Math.max(times.askedMs, endedMs - times.videoSec * 1000)
    )
  const byLength = times.stopAskedMs - times.videoSec * 1000 - times.askedMs
  const fromMs = held(times.stopAskedMs)
  const spreadMs = held(times.stopAnsweredMs) - fromMs
  const note =
    answer > FILM_SLACK_MS ||
    stop > FILM_SLACK_MS ||
    Math.abs(byLength) > FILM_SLACK_MS
      ? `the recording was asked for and answered after ${answer} ms, asked to stop and answered after ${stop} ms, and its ${times.videoSec.toFixed(1)} s, counted back from when it was asked to stop, put its start ${Math.round(byLength)} ms from the ask; filmed from ${Math.round(fromMs - times.askedMs)} ms after it, or up to ${Math.round(spreadMs)} ms later`
      : null
  return { fromMs, spreadMs, note }
}
