/**
 * The event page's video card and its scrub line: where a point along the
 * line takes the card, and how long the card's controls stay up.
 *
 * On the game clock the line is the game window (`gameWindow`), so a point
 * along it is a wall time, which the selected angle then shows or, where it
 * has no pictures, parks at (`placeOnAngle`). A recording no clock places is
 * scrubbed across its own length, its axis its own media time in ms.
 */
import { type GameClockAngle, spanAt } from './gameClock'
import type { ParkReason } from './multiCam/align'
import type { Window } from './wallClock'

/** How long a group of the card's controls stays up after a press or hover. */
export const CARD_HIDE_MS = 2000

/**
 * A recording's own scrub line, in media ms: across its length, or, live,
 * across what can be reached so far. Null when neither is known yet.
 */
export function mediaWindow(video: {
  duration: number
  seekableEnd: number | null
}): Window | null {
  if (Number.isFinite(video.duration) && video.duration > 0)
    return { fromMs: 0, toMs: video.duration * 1000 }
  if (video.seekableEnd != null && video.seekableEnd > 0)
    return { fromMs: 0, toMs: video.seekableEnd * 1000 }
  return null
}

/**
 * The time a point `fraction` of the way along the card's scrub line stands
 * for, on the line's own axis: a wall time across the game window, or media
 * ms across a recording's own length (`mediaWindow`). Null while the line has
 * no length.
 */
export function cardSeekTarget(
  fraction: number,
  window: Window | null
): number | null {
  if (window == null) return null
  const at = Math.min(1, Math.max(0, fraction))
  return window.fromMs + at * (window.toMs - window.fromMs)
}

/**
 * What the card does to be at a wall time on its selected angle: seek the
 * angle's player to `sec` (`secondsAt` of the angle's mapping), or park the
 * picture under the notice for `reason`, where the angle has no pictures.
 */
export type CardPlace =
  | { kind: 'seek'; wallMs: number; sec: number }
  | { kind: 'park'; wallMs: number; reason: ParkReason }

/**
 * Where the card goes for wall time `wallMs` on `angle`: inside one of its
 * spans it seeks there; before its first, in one of its holes, or past its
 * last it parks. A live angle past the last picture the clock has read is
 * not parked: its player knows of pictures the last poll did not.
 */
export function placeOnAngle(
  angle: Pick<GameClockAngle, 'spans' | 'unplaceable' | 'live'>,
  wallMs: number,
  secondsAt: (wallMs: number) => number | null
): CardPlace {
  const where = spanAt(angle, wallMs)
  if (where.kind === 'inside' || (where.kind === 'afterEnd' && angle.live)) {
    const sec = secondsAt(wallMs)
    if (sec != null) return { kind: 'seek', wallMs, sec: Math.max(0, sec) }
  }
  const reason: ParkReason =
    where.kind === 'hole'
      ? 'hole'
      : where.kind === 'afterEnd'
        ? 'afterEnd'
        : 'beforeStart'
  return { kind: 'park', wallMs, reason }
}
