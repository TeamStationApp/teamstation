/**
 * Where the game page's card player should open a new source, so a phone's
 * player draws its first picture at the moment being watched rather than at
 * the recording's first frame (`VideoViewProps.openAtSec`).
 *
 * The restore that follows (GameScreen's `land` and `apply`) still seeks to
 * the exact target; when that is the moment opened at, the phone's handle
 * answers it in place, and otherwise it is a short seek from the right
 * moment, never from frame 0.
 */

import { type AngleVideo, resumeSecondsAt, type Window } from './wallClock'
import { stepWall } from './zones'

/** The card's pending resume, as GameScreen holds it. */
export interface CardResume {
  videoId: string
  /**
   * The second an angle switch computed, unrounded, where a phone's player
   * opens the new source (`cardOpenSec`): the restore's seek to it is
   * answered where the player already stands.
   */
  openSec?: number
  /** Seconds into the video, or */
  sec?: number
  /** the wall time to put it at, from the full-screen player. */
  wallMs?: number
  /**
   * Where the server places `wallMs` in the video, for a source that knows
   * nothing better than its start: a highlight's own seconds.
   */
  placedSec?: number
}

/** Where a viewer's scrub or skip on the card goes. */
export type ViewerMove =
  /** To a wall time, on the game clock. */
  | { wallMs: number }
  /** To a second of the recording, off it. */
  | { sec: number }
  /** By so many seconds, kept in the game window where there is one. */
  | { stepSec: number; window: Window | null }

/** Where a resume still waiting to land goes once the viewer has moved. */
export function movedTo(
  from: Pick<CardResume, 'videoId' | 'sec' | 'wallMs' | 'placedSec'>,
  move: ViewerMove
): CardResume {
  const { videoId } = from
  if ('wallMs' in move) return { videoId, wallMs: move.wallMs }
  if ('sec' in move) return { videoId, sec: move.sec }
  const { stepSec, window } = move
  if (from.wallMs == null)
    return { videoId, sec: Math.max(0, (from.sec ?? 0) + stepSec) }
  const wallMs =
    window == null
      ? from.wallMs + stepSec * 1000
      : stepWall(from.wallMs, stepSec, window)
  if (from.placedSec == null) return { videoId, wallMs }
  const placedSec = from.placedSec + (wallMs - from.wallMs) / 1000
  return { videoId, wallMs, placedSec: Math.max(0, placedSec) }
}

/** The card's video, as far as opening it at a moment needs. */
export interface CardVideo extends AngleVideo {
  id: string
  status: string
}

/**
 * How far before a recording's end a source is opened at the most. A phone's
 * player prepared at or past its file's end can end before it ever reports
 * its load, and is then opened again from frame 0: an angle switch to a
 * camera that stopped before the moment watched (clamped to its end) opens
 * on its last second instead, and the restore's write to the end is a short
 * seek that ends it.
 */
export const OPEN_BEFORE_END_SEC = 1

/**
 * `sec`, kept `OPEN_BEFORE_END_SEC` short of the recording's end when its
 * length is known, or null when that leaves nothing after the start.
 */
export function openBeforeEnd(
  sec: number,
  durationSec: number | null | undefined
): number | null {
  const at =
    durationSec != null && Number.isFinite(durationSec)
      ? Math.min(sec, durationSec - OPEN_BEFORE_END_SEC)
      : sec
  return at > 0 ? at : null
}

/**
 * The second the card's new source opens at, or null to open it as before:
 * no resume for this video, a live video (it joins at its live point), or a
 * moment at or before the start. Never within its last second
 * (`openBeforeEnd`).
 */
export function cardOpenSec(
  resume: CardResume | undefined,
  video: CardVideo | undefined
): number | null {
  if (resume == null || video == null) return null
  if (resume.videoId !== video.id || video.status === 'live') return null
  const sec =
    resume.openSec ??
    resume.sec ??
    (resume.wallMs == null
      ? null
      : resumeSecondsAt(video, resume.wallMs, Number.NaN))
  return sec != null && sec > 0 ? openBeforeEnd(sec, video.durationSec) : null
}
