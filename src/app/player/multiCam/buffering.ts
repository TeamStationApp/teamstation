/**
 * How far ahead four pictures load, and when they may play.
 *
 * A grid that starts a tile the moment it has its next frame starts it with
 * nothing in hand: it runs dry a moment later, the grid holds everybody for
 * it, and the cycle repeats — which on the screen is a stutter that never
 * settles. So the grid plays the way a streaming app does: it waits until
 * **every** tile holds a few seconds, then lets them load on well ahead of
 * the picture, so a dip in the connection is absorbed by what is already
 * there instead of by the picture.
 *
 * Two numbers make the hysteresis: a tile must hold `START_AHEAD_SEC` before
 * the grid plays, and the grid only stops again when a tile is down to
 * `LOW_AHEAD_SEC`. Starting and stopping at the same level is the stutter.
 *
 * A phone's player measures what it holds itself and says only whether it is
 * ready, so a phone tile is told its numbers up front (`TILE_BUFFER`): what
 * to hold before it plays at its first open and after a seek, and what to
 * hold once it has run dry. The grid stops every tile when one runs dry,
 * which makes that tile's player forget it ran dry, so the grid waits out
 * the difference itself, timed by how fast that tile loads
 * (`refillWaitSec`, `refilled`).
 *
 * The other half is the budget: every player, alone or one of four, loads
 * `AHEAD_SEC` ahead and keeps `BEHIND_SEC` of what it has shown. Half a
 * minute ahead is deep enough to ride out a dip in the line, and shallow
 * enough that four of them never ask for minutes of a game somebody is about
 * to scrub away from.
 */

import { HAVE_ENOUGH_DATA } from '../videoHandle'
import { NUDGE_MAX_SEC } from './align'

/**
 * What every tile must hold before the grid plays, or plays again.
 *
 * A browser tile is measured against it. A phone tile holds it only once it
 * has run dry (`TILE_BUFFER.rebufferSec`): it starts on `PHONE_START_SEC`.
 */
export const START_AHEAD_SEC = 5

/**
 * What a phone tile's player holds before it says ready, at its first open
 * and after every seek: a scrub.
 *
 * Twice the 1 s Android's player starts on by default, and the 2 s it restarts
 * on. The card's single player runs on those defaults and starts a scrub in
 * 2–3.3 s on a Pixel, so four tiles holding 2 s each start within the 4 s a
 * scrub is allowed, where holding `START_AHEAD_SEC` took them 4–6 s. A tile
 * that runs dry while playing is the one the connection is failing. Its
 * player says ready again on this, and the grid then waits `refillSec` more,
 * stretched by how slowly the tile loaded this much (`refillWaitSec`), so it
 * holds about `START_AHEAD_SEC` of video before the grid plays again.
 */
export const PHONE_START_SEC = 2

/** A playing tile with less than this is about to run dry. */
export const LOW_AHEAD_SEC = 0.5

/** How far ahead of its picture every player loads, single or tile. */
export const AHEAD_SEC = 30

/**
 * What a player keeps of the picture it has already shown.
 *
 * Enough to step back ten seconds twice without asking the network again,
 * and no more: kept without limit, four tiles hold the whole game in memory
 * until the browser refuses to take any more.
 */
export const BEHIND_SEC = 20

/**
 * How long one tile may keep the rest of the grid waiting.
 *
 * A camera that cannot fill its few seconds in this long is not stumbling, it
 * is starved, and three pictures standing still for it is worse than three
 * pictures playing beside a tile that says it is catching up.
 */
export const LEAVE_OUT_MS = 10_000

/**
 * How long the gate waits for a tile of several, other than one Safari's own
 * HLS plays (an hls.js tile, or a phone's player), before trusting its
 * player's own word. A lone tile, and a tile Safari's own HLS plays that
 * stands within `NUDGE_MAX_SEC` of its place, are taken at their player's
 * word at once (`readyWhereItStands`).
 */
export const HOLD_LIMIT_MS = 2000

/**
 * What such a tile, released on its player's word, must still hold where it
 * stands. A lone tile, and a tile Safari's own HLS plays, need only hold
 * something (`readyWhereItStands`).
 */
export const STAND_AHEAD_SEC = 1

/** `HAVE_FUTURE_DATA`: the player can play on from where it stands. */
const CAN_PLAY = 3

/**
 * Whether a tile's player's own word lets the gate release it: it can play
 * from where it stands, with something in hand there. A lone tile, and one
 * Safari's own HLS plays, are taken at that word at once; any other tile only
 * once the gate has waited on it long enough.
 *
 * The gate measures what a tile holds at the grid's clock and wants
 * `START_AHEAD_SEC` of it. A paused player in Safari loads only a little
 * ahead and then stops, so that measure could stay short for ever over a
 * player saying, correctly, that it was ready — and a lone angle has no other
 * to be left out for. That was the freeze behind "Waiting for the pictures".
 *
 * So a lone angle, and a tile Safari's own HLS plays (`loadsItself`), are
 * never held to a measure of ours: paused, Safari's player loads about half a
 * second and stops, so even `STAND_AHEAD_SEC` is a second it would only fetch
 * by playing, and the grid would not let it play until it had. Their player's
 * word decides at once, with anything at all in hand. But that word is about
 * where the tile stands, so in a grid of several a tile Safari plays is taken
 * at it only while it stands within `NUDGE_MAX_SEC` of its place (the moment,
 * or wherever it landed when the gate moved it for this moment): one left
 * ahead by a join it did not finish would open the grid with that angle
 * ahead of the others. Any other tile of
 * several (an hls.js tile, or a phone's player) waits `HOLD_LIMIT_MS` and, when
 * its hold is measured, must hold `STAND_AHEAD_SEC`.
 */
export function readyWhereItStands(tile: {
  waitedMs: number
  readyState: number
  aheadSec: number | null
  /**
   * The only tile the gate waits for: with no other angle to keep in step,
   * its player's word decides at once, as a lone video's would.
   */
  alone?: boolean
  /** The browser's own HLS plays it, and decides how far ahead it loads (`loadsItself`). */
  loadsItself?: boolean
  /**
   * How far, in seconds either way, it stands from its place at the grid's
   * moment: from the moment itself, or 0 once the gate has moved it for this
   * moment, wherever it landed. Unknown is taken as off.
   */
  offSec?: number | null
}): boolean {
  if (tile.alone === true || tile.loadsItself === true) {
    if (
      tile.alone !== true &&
      (tile.offSec == null || Math.abs(tile.offSec) > NUDGE_MAX_SEC)
    ) {
      return false
    }
    return (
      tile.readyState >= CAN_PLAY &&
      (tile.aheadSec == null || tile.aheadSec > 0)
    )
  }
  return (
    tile.waitedMs >= HOLD_LIMIT_MS &&
    tile.readyState >= CAN_PLAY &&
    (tile.aheadSec == null || tile.aheadSec >= STAND_AHEAD_SEC)
  )
}

/**
 * Whether the browser's own HLS plays this tile: its address is the playlist
 * itself, as `attachNativeHls` sets it, not hls.js's Media Source `blob:`. A
 * phone's player has no `src` and is never one.
 */
export function loadsItself(tile: { src?: string }): boolean {
  return (
    typeof tile.src === 'string' &&
    tile.src !== '' &&
    !tile.src.startsWith('blob:')
  )
}

/**
 * What a phone tile's player is told up front (`VideoView.native.tsx`).
 *
 * A phone's player cannot have its limit moved while it plays, so it is
 * given one, and the rule for starting. On Android it calls itself ready
 * only once it holds `startSec`, at its first open and after every seek, and
 * `rebufferSec` once it has run dry while playing — which is what the grid
 * waits for. The grid pauses every tile when one runs dry, and a pause makes
 * ExoPlayer judge that tile on `startSec` again, so the grid keeps such a
 * tile waiting for the difference after its player says ready, at the rate
 * the tile loads (`refillWaitSec`, `refilled`). AVPlayer takes neither number
 * and judges for itself.
 *
 * Shallower than a browser's, and nothing kept behind, because Android's
 * player keeps its buffer in the app's Java heap — 256 MB on a Pixel 10.
 * Four players told to hold a minute ahead and half a minute behind filled it
 * and took the app down. Half a minute ahead is about 21 MB a tile at 6 Mbit/s,
 * and `heapShare` stops each player loading at that fraction of the heap
 * whatever its seconds say, so a richer recording cannot do it again.
 */
export const TILE_BUFFER = {
  aheadSec: AHEAD_SEC,
  startSec: PHONE_START_SEC,
  rebufferSec: START_AHEAD_SEC,
  behindSec: BEHIND_SEC,
  heapShare: 0.15
}

/**
 * A gap in what a player holds that it plays straight across.
 *
 * WebKit reports what it holds as the stretches its audio and video share, so
 * a recording's first stretch starts at its first frame's timestamp — 0.021 s
 * on ours — rather than at nought, and fragments can meet with a sliver
 * between them. Counted strictly, a tile at the start of a recording held
 * nothing at all, and Safari's grid waited for it for ever. hls.js steps over
 * holes this size on its own (`maxBufferHole`), so they are counted as held.
 */
export const HOLE_SEC = 0.3

/**
 * Seconds held ahead of `atSec`, given the stretches a player holds in order.
 *
 * From the stretch it is in — or one starting within a hole of it — and on
 * across any that follow within a hole. Not the furthest stretch held: a tile
 * that has been moved holds stretches it is nowhere near, and counting those
 * is how a starving tile looks comfortable.
 */
export function heldAhead(
  ranges: Array<[number, number]>,
  atSec: number,
  holeSec: number = HOLE_SEC
): number {
  let end: number | null = null
  let from = atSec
  for (const [start, stop] of ranges) {
    if (end == null) {
      if (start - holeSec <= atSec && atSec <= stop) end = stop
      else if (atSec < start && start - atSec <= START_GAP_SEC) {
        // A hole at the very place it starts, which its player steps over:
        // it holds what is past the hole.
        end = stop
        from = start
      }
      continue
    }
    if (start - end > holeSec) break
    end = Math.max(end, stop)
  }
  return end == null ? 0 : Math.max(0, end - from)
}

/**
 * A held tile that holds nothing where it is measured, and stands somewhere
 * else: one to move there, since its player only loads around where it is.
 *
 * A live tile is placed by its recording's start until its stream's own dates
 * arrive, and the two can disagree by more than a segment. The grid then
 * measures it at the place the dates say, and a tile left where it stood
 * holds nothing there for ever.
 */
export function strayed(
  ranges: Array<[number, number]>,
  atSec: number,
  targetSec: number,
  holeSec: number = HOLE_SEC
): boolean {
  if (Math.abs(atSec - targetSec) <= holeSec) return false
  return !ranges.some(
    ([start, stop]) => start - holeSec <= targetSec && targetSec <= stop
  )
}

/**
 * A hole where a tile is to start that its player steps over on its own:
 * hls.js moves a start in a gap to the footage after it. A live stream that
 * was cut and carried on can begin its first segment's pictures a segment
 * late, and a grid waiting for the hole to fill waited for ever.
 */
export const START_GAP_SEC = 5

/**
 * The hole a recording's player steps over where it starts. hls.js allows
 * twice the target duration only on a live level; on a recording, once a
 * parsed fragment's start has moved to its first picture, the hole is no
 * longer inside it and only `MAX_START_GAP_JUMP` is jumped.
 */
export const RECORDED_START_GAP_SEC = 2

/**
 * Where a recording's tile standing in a start hole its player will not jump
 * — wider than `RECORDED_START_GAP_SEC`, up to `START_GAP_SEC` — is to be
 * sent: the start of the footage after it. Null when it is not in one.
 */
export function acrossStartHole(
  ranges: Array<[number, number]>,
  atSec: number,
  holeSec: number = HOLE_SEC
): number | null {
  for (const [start, stop] of ranges) {
    if (start - holeSec <= atSec && atSec <= stop) return null
    const gap = start - atSec
    if (gap > RECORDED_START_GAP_SEC && gap <= START_GAP_SEC) return start
  }
  return null
}

/** `HAVE_FUTURE_DATA`: the next frame is there, if not much after it. */
const HAVE_FUTURE_DATA = 3

/** Short of the end by this much still counts as holding everything. */
const END_SLACK_SEC = 0.25

/**
 * The most `refillWaitSec` stretches a refill by: a tile loading slower than
 * a third of real time is short however long the grid holds the others.
 */
export const REFILL_STRETCH_MAX = 3

/**
 * How much slower than real time a phone tile loaded its start buffer: the
 * time from when it was last empty — it ran dry, or was sent to join — to
 * its player's ready, over the `startSec` its player holds then. Below 1 for
 * a connection faster than real time. A ready is seen up to a look late,
 * which only lengthens the load, so the rate errs slow, never fast. 1 when
 * there is no load to measure; at most `REFILL_STRETCH_MAX`.
 */
export function refillStretch(
  emptyAtMs: number,
  readyAtMs: number,
  /** What its player holds when it says ready (`TILE_BUFFER.startSec`). */
  startSec: number
): number {
  const loadMs = readyAtMs - emptyAtMs
  if (startSec <= 0 || loadMs <= 0) return 1
  return Math.min(REFILL_STRETCH_MAX, loadMs / (startSec * 1000))
}

/**
 * How long the grid waits after a phone tile's player said ready again
 * before it counts the tile refilled: the time to load `refillSec` of video
 * at the rate the tile loaded its start buffer (`refillStretch`), or at the
 * rate of its last load after a seek (`seekStretch`), whichever is faster.
 *
 * The load after running dry spans whatever emptied it: a Wi-Fi drop of a
 * few seconds followed by a fast link reads as a slow load, and would hold
 * the grid seconds longer than the link needs. A seek's load is taken on
 * the link as it is, with no outage before it to count; a link slow all
 * along was slow there too, so the faster of the two is still its own.
 *
 * Its player cannot say how much it holds, only that it holds `startSec`
 * (`TILE_BUFFER.startSec`). Android's react-native-video reports
 * `playableDuration` as a whole percent of the recording, about a minute's
 * step on a long one, so the time to load the start buffer is the only
 * measure of its connection. A tile loading at 0.6× waits `refillSec / 0.6`,
 * so it holds about `refillSec` more video, not 0.6 of it; one loading at
 * 3× waits a third of it. A connection that slows after the ready leaves it
 * short: it runs dry again and refills again.
 */
export function refillWaitSec(
  refillSec: number,
  emptyAtMs: number,
  readyAtMs: number,
  /** What its player holds when it says ready (`TILE_BUFFER.startSec`). */
  startSec: number,
  /** `refillStretch` of the tile's last load after a seek, if measured. */
  seekStretch: number = REFILL_STRETCH_MAX
): number {
  if (refillSec <= 0) return Math.max(0, refillSec)
  return (
    refillSec *
    Math.min(refillStretch(emptyAtMs, readyAtMs, startSec), seekStretch)
  )
}

/**
 * Whether a tile refilling with its player ready has kept the grid waiting
 * for its refill as long as any tile may (`LEAVE_OUT_MS`, from when the grid
 * first found it short): its refill ends there, and the grid plays it with
 * the rest rather than leaving out a tile whose player holds its start
 * buffer for a wait the grid added.
 */
export function refillOverdue(waitingSinceMs: number, nowMs: number): boolean {
  return nowMs - waitingSinceMs >= LEAVE_OUT_MS
}

/**
 * Whether a phone tile that ran dry has held its player's ready long enough
 * to have refilled: `waitSec` (`refillWaitSec`) since its player last said
 * ready.
 */
export function refilled(
  readySinceMs: number,
  nowMs: number,
  waitSec: number
): boolean {
  return nowMs - readySinceMs >= waitSec * 1000
}

/** What one tile has in hand. */
export interface TileBuffer {
  /**
   * Seconds loaded ahead of where it is playing.
   *
   * Null where the player does not say. A phone's player keeps its own
   * buffer and reports only whether it is ready to play, which on Android is
   * set to mean "holds `TILE_BUFFER.startSec`" at a start or after a seek
   * (see `VideoView.native.tsx`), with the grid adding its refill for a tile
   * that ran dry (`refilled`), and on iOS is AVPlayer's own judgement;
   * `readyState` carries that answer.
   */
  aheadSec: number | null
  /**
   * How much more there is to load at all: to the end of the recording, or
   * to the live edge. Null when that is not known yet.
   */
  leftSec: number | null
  readyState: number
}

/** What a tile must hold to play: the usual few seconds, or all there is. */
export function neededSec(tile: TileBuffer): number {
  const left = tile.leftSec ?? Number.POSITIVE_INFINITY
  return Math.min(START_AHEAD_SEC, Math.max(0, left - END_SLACK_SEC))
}

/** Holds enough to play without stopping again straight away. */
export function isReady(tile: TileBuffer): boolean {
  if (tile.aheadSec == null) return tile.readyState >= HAVE_ENOUGH_DATA
  return tile.aheadSec >= neededSec(tile)
}

/**
 * About to stop for want of pictures.
 *
 * Not a tile at the end of what there is: running out of a recording that
 * has ended, or reaching the live edge, is not a shortage the grid can wait
 * out.
 *
 * `byWord` is for a tile the gate takes at its player's word (a lone angle,
 * or one Safari's own HLS plays): it was let go with under a second in hand,
 * so while its player says it can play on it is not dry, or the grid would
 * hold it again straight after letting it go. Otherwise the usual measure.
 */
export function isDry(tile: TileBuffer, byWord = false): boolean {
  if (byWord && tile.readyState >= HAVE_FUTURE_DATA) return false
  if (tile.aheadSec == null) return tile.readyState < HAVE_FUTURE_DATA
  if (tile.aheadSec >= LOW_AHEAD_SEC) return false
  return tile.leftSec == null || tile.leftSec - tile.aheadSec > LOW_AHEAD_SEC
}

/** Every tile holds enough. An empty grid has nothing to wait for. */
export function canStart(tiles: TileBuffer[]): boolean {
  return tiles.every(isReady)
}

/**
 * Which of the tiles the grid is waiting for have kept it waiting too long.
 *
 * Only while another tile is ready: with nobody ready there is no picture to
 * play instead, and leaving tiles out would only start the grid on whichever
 * of them happened to fill first.
 */
export function toLeaveOut(
  tiles: Array<{ id: string; ready: boolean; waitingSinceMs: number }>,
  nowMs: number
): string[] {
  if (!tiles.some(tile => tile.ready)) return []
  return tiles
    .filter(tile => !tile.ready && nowMs - tile.waitingSinceMs >= LEAVE_OUT_MS)
    .map(tile => tile.id)
}
