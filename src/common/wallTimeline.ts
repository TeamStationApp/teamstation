/**
 * A video's wall-clock timeline: where each position in it falls on the
 * server's clock.
 *
 * The server answers it as points, each `[mediaMs, wallMs]`: a position in
 * the video as a player reports it (playlist time, `currentTime` in ms) and
 * the server-clock instant of the frame there. Between points the video runs
 * at 1×, so one point at the start places a recording that never stopped,
 * and a later point is where something moved it: a stream that dropped out
 * and came back, or a frame whose own wall clock says it is somewhere else.
 *
 * Shared by the server, which builds it, and the players, which read the
 * scoreboard at the wall time of the frame on screen.
 */

/** `[mediaMs, wallMs]`, in media order. */
export type WallAnchor = [mediaMs: number, wallMs: number]

/**
 * Where the points came from.
 *
 * - `sei`: a wall clock carried in the frames themselves.
 * - `arrival`: when the server took each live segment in.
 * - `start`: no points; one made from the video's `start_at`.
 */
export type WallSource = 'sei' | 'arrival' | 'start'

/**
 * How far to trust it.
 *
 * - `frame`: every frame's own wall clock, on the server's clock.
 * - `clock`: a start moved onto the server's clock by a measured offset.
 * - `approximate`: anything else: segment arrival, a wall clock stamped
 *   without a measured offset, or a start only as good as the clock that
 *   said it.
 */
export type WallConfidence = 'frame' | 'clock' | 'approximate'

/** `GET /api/v1/videos/:videoId/wall-timeline`. */
export interface WallTimeline {
  anchors: WallAnchor[]
  source: WallSource
  confidence: WallConfidence
  /** Still streaming: more points will follow. */
  live: boolean
  /** The video's `start_at`, ISO 8601, or null when it has none. */
  startAt: string | null
}

/**
 * The server-clock instant of position `mediaMs`, or null with no points.
 *
 * The last point at or before it, plus the media time since, at 1×. A
 * position before the first point runs back from the first point, the
 * same way.
 */
export function wallAt(
  anchors: readonly WallAnchor[],
  mediaMs: number
): number | null {
  if (anchors.length === 0) return null
  // The last anchor at or before `mediaMs`, by halving: a live programme's
  // timeline gains a point every half second for hours.
  let low = 0
  let high = anchors.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (anchors[middle][0] <= mediaMs) low = middle
    else high = middle - 1
  }
  const [anchorMs, wallMs] = anchors[low]
  return wallMs + (mediaMs - anchorMs)
}

/**
 * Where in the media a wall-clock instant falls: the inverse of `wallAt`.
 *
 * Inside an anchored stretch, by its own offset. In a gap between two — the
 * wall clock jumped on while the media did not — at the first picture after
 * the gap, which is the nearest the recording comes to that moment. Before
 * the first anchor, and past the last, by the nearest one's offset.
 */
export function mediaAt(
  anchors: readonly WallAnchor[],
  wallMs: number
): number | null {
  if (anchors.length === 0) return null
  let low = 0
  let high = anchors.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (anchors[middle][1] <= wallMs) low = middle
    else high = middle - 1
  }
  const [anchorMs, anchorWall] = anchors[low]
  const next = anchors[low + 1]
  if (wallMs < anchorWall) return anchorMs + (wallMs - anchorWall)
  if (next != null && anchorMs + (wallMs - anchorWall) >= next[0]) {
    return next[0]
  }
  return anchorMs + (wallMs - anchorWall)
}

/**
 * How long a recording may go without a picture before it is a hole: the
 * jitter of segment-arrival points is a fraction of a second, and a longer
 * stretch with no picture is a stretch the recording does not show.
 */
export const HOLE_MS = 2000

/** How far apart a frame's own wall clock is kept while nothing moves. */
export const KEEP_EVERY_MS = 500

/**
 * How far apart segment-arrival points are: one per live segment, cut every
 * `segmentSeconds` (4) less `SPLIT_EARLY_SEC` (`src/server/live/splitter.ts`),
 * about 3.95 s, rounded up to the segment.
 */
export const SEGMENT_MS = 4000

/** A stretch of the server's clock a recording has pictures for, `[fromMs, toMs]`. */
export type WallSpan = [fromMs: number, toMs: number]

/** How far apart a recording's points run while it has pictures. */
function spacingOf(source: WallSource): number {
  return source === 'sei' ? KEEP_EVERY_MS : SEGMENT_MS
}

/**
 * Whether a recording has no pictures between neighbouring points `a` and
 * `b`, so its coverage is two spans there. Either:
 *
 * - **a reconnect the recording closed:** the wall clock steps on beyond 1×
 *   by more than `HOLE_MS`, while the media runs straight on;
 * - **a filled hole:** media with no point for longer than the points' own
 *   spacing allows, which is the filler the server puts in for an outage.
 *   More than `HOLE_MS` between frames' own clocks (`sei`, kept every
 *   500 ms); more than a segment plus `HOLE_MS` between arrivals.
 */
export function splitsAt(
  a: WallAnchor,
  b: WallAnchor,
  source: WallSource
): boolean {
  const media = b[0] - a[0]
  const wall = b[1] - a[1]
  return wall - media > HOLE_MS || media > filledAfter(source)
}

/** The longest stretch of media with no point that is still pictures. */
export function filledAfter(source: WallSource): number {
  return source === 'sei' ? HOLE_MS : SEGMENT_MS + HOLE_MS
}

/**
 * How far the pictures run on past point `a` when `a` and `b` split
 * (`splitsAt`): to `b`'s media time across a closed reconnect, where the
 * media never stopped, and one point's spacing across a filled hole, where
 * the pictures stopped and the filler began.
 */
export function pictureRunMs(
  a: WallAnchor,
  b: WallAnchor,
  source: WallSource
): number {
  const media = b[0] - a[0]
  return Math.max(0, media > filledAfter(source) ? spacingOf(source) : media)
}

/**
 * The wall spans a recording has pictures for, in order.
 *
 * Walks the points in media order and starts a new span wherever `splitsAt`
 * says. Across a closed reconnect the first span runs on at 1× to the media
 * time of the point after it; across a filled hole it ends one point's
 * spacing after its last point, where the pictures stopped. The last span
 * runs to the end of the media, `durationMs`, or ends at its last point when
 * the length is not known (a recording still streaming).
 *
 * `fromStart` is false for points read from a cursor on, which start
 * somewhere inside the recording: the first span then starts at the first
 * point, where a whole read starts it at media time zero. A recording placed
 * by its start alone (`source` `start`) is one span.
 */
export function coverageOf(
  timeline: Pick<WallTimeline, 'anchors' | 'source'>,
  durationMs: number | null,
  fromStart = true
): WallSpan[] {
  const { anchors, source } = timeline
  if (anchors.length === 0) return []
  const [first] = anchors
  const spans: WallSpan[] = []
  let from = fromStart ? first[1] - first[0] : first[1]
  for (let i = 1; i < anchors.length; i += 1) {
    const a = anchors[i - 1]
    const b = anchors[i]
    if (source === 'start' || !splitsAt(a, b, source)) continue
    spans.push([from, a[1] + pictureRunMs(a, b, source)])
    from = b[1]
  }
  const last = anchors[anchors.length - 1]
  const tail = durationMs == null ? 0 : Math.max(0, durationMs - last[0])
  spans.push([from, last[1] + tail])
  return spans
}

/** The stretches between a recording's spans: where it has no pictures. */
export function holesOf(spans: readonly WallSpan[]): WallSpan[] {
  const holes: WallSpan[] = []
  for (let i = 1; i < spans.length; i += 1) {
    if (spans[i][0] > spans[i - 1][1])
      holes.push([spans[i - 1][1], spans[i][0]])
  }
  return holes
}

/**
 * The spans a client holds, with those a poll answered from its cursor.
 *
 * A poll reads from the client's `throughMs` on, that point included, so its
 * first span starts at the last point the client held: inside the client's
 * last span, which it continues. Whether the points after it split is in the
 * answer already. A first span that starts past the held one's end (the
 * cursor's point is gone) is a span of its own.
 */
export function joinCoverage(
  held: readonly WallSpan[],
  fresh: readonly WallSpan[]
): WallSpan[] {
  if (held.length === 0) return [...fresh]
  if (fresh.length === 0) return [...held]
  const last = held[held.length - 1]
  const [next, ...rest] = fresh
  if (next[0] > last[1]) return [...held, ...fresh]
  return [
    ...held.slice(0, -1),
    [Math.min(last[0], next[0]), Math.max(last[1], next[1])],
    ...rest
  ]
}

/** One recording of a game on the game clock: `GameClock.angles`. */
export interface GameClockAngle {
  videoId: string
  /** The video's title, as the angle strip names it. */
  label: string
  /** The wall spans it has pictures for, of the points this answer read. */
  spans: WallSpan[]
  source: WallSource
  confidence: WallConfidence
  /** Still streaming: more points will follow. */
  live: boolean
  /**
   * Finished, with its points still to be replaced by the recording's own:
   * the client asks again, and reads it whole once this is gone. Absent from
   * a server that does not say.
   */
  settling?: boolean
  /**
   * The media time of the last point this answer read, which the next poll
   * sends back as the angle's cursor; null when it read none.
   */
  throughMs: number | null
  /** No `start_at` and no points: nothing places it on the clock. */
  unplaceable: boolean
}

/** `GET /api/v1/games/:gameId/game-clock`. */
export interface GameClock {
  /** The game's start, `games.start_at`: zero on the game clock. */
  zeroMs: number
  /** The earliest first picture of the game's angles, or null with none placed. */
  firstPictureMs: number | null
  angles: GameClockAngle[]
  /** Any angle still streaming. */
  live: boolean
}
