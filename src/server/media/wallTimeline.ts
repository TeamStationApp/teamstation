import { type Kysely, type RawBuilder, sql } from 'kysely'

import { notFound } from '../../common/errors'
import {
  coverageOf,
  filledAfter,
  type GameClock,
  type GameClockAngle,
  HOLE_MS,
  pictureRunMs,
  splitsAt,
  type WallAnchor,
  type WallSource,
  type WallTimeline
} from '../../common/wallTimeline'
import type { Database } from '../db/database'
import { isRealVideo } from '../db/realVideos'

/** What the answer needs of the video itself. */
export interface WallTimelineVideo {
  id: string
  status: string
  startAt: Date | string | null
  syncOffsetSec: number
  /** `start_at_clock_offset_ms`: the start was measured onto the server's clock. */
  clockOffsetMs: number | null
}

/** A video's points, summed up: whether it has any, and of what kind. */
export interface AnchorSummary {
  /** The video has at least one point. */
  any: boolean
  /** Every point is a frame's own wall clock. */
  allSei: boolean
  /** Every point was stamped on the server's clock. */
  allCorrected: boolean
}

/**
 * The summary, in one statement of three `exists`.
 *
 * Counting or aggregating the points would read every one of them, twenty
 * thousand in a three-hour programme, on each live player's poll every few
 * seconds. Instead the first point on the key says whether there are any,
 * and the two partial indexes of migration 060, which hold only the points
 * that are not a corrected SEI frame, say whether any is not SEI and whether
 * any is uncorrected. The conditions are written as the indexes' own, never
 * as parameters, so the planner can match them.
 */
export async function anchorSummary(
  db: Kysely<Database>,
  videoId: string
): Promise<AnchorSummary> {
  const { rows } = await anchorSummaryQuery(videoId).execute(db)
  const [row] = rows
  return { any: row.any, allSei: row.allSei, allCorrected: row.allCorrected }
}

export function anchorSummaryQuery(videoId: string): RawBuilder<AnchorSummary> {
  return sql<AnchorSummary>`
    select
      exists (
        select 1 from video_wall_anchors where video_id = ${videoId}
      ) as "any",
      not exists (
        select 1 from video_wall_anchors
        where video_id = ${videoId} and source <> 'sei'
      ) as "allSei",
      not exists (
        select 1 from video_wall_anchors
        where video_id = ${videoId} and not corrected
      ) as "allCorrected"`
}

/**
 * A video's wall-clock timeline, from the points stored for it, or else from
 * its start.
 *
 * `afterMs` leaves out every point at or before it, so a live player that
 * already holds the timeline asks only for what has been added since.
 * `source` and `confidence` describe the whole video whatever it leaves out,
 * and cost the same few index pages however many points the video has.
 */
export async function readWallTimeline(
  db: Kysely<Database>,
  video: WallTimelineVideo,
  afterMs?: number
): Promise<WallTimeline> {
  const summary = await anchorSummary(db, video.id)
  let query = db
    .selectFrom('video_wall_anchors')
    .select(['media_ms as mediaMs', 'wall'])
    .where('video_id', '=', video.id)
    .orderBy('media_ms')
  if (afterMs != null) query = query.where('media_ms', '>', afterMs)
  const stored = !summary.any
    ? []
    : (await query.execute()).map((row): WallAnchor => [
        row.mediaMs,
        new Date(row.wall).getTime()
      ])
  return wallTimelineOf(video, summary, stored, afterMs)
}

/**
 * The answer, from the summary and the points already read.
 *
 * | Points                    | `source`  | `confidence`  |
 * | ------------------------- | --------- | ------------- |
 * | SEI, all corrected        | `sei`     | `frame`       |
 * | SEI, any uncorrected      | `sei`     | `approximate` |
 * | Arrival (any at all)      | `arrival` | `approximate` |
 * | None, offset recorded     | `start`   | `clock`       |
 * | None, no offset           | `start`   | `approximate` |
 *
 * With no points, the one point is the video's start: media time zero at
 * `start_at` less the angle's sync offset, which is where the multi-camera
 * view already puts it. A video with no `start_at` has no point at all.
 */
export function wallTimelineOf(
  video: WallTimelineVideo,
  summary: AnchorSummary,
  stored: WallAnchor[],
  afterMs?: number
): WallTimeline {
  const startAt =
    video.startAt == null ? null : new Date(video.startAt).toISOString()
  const live = video.status === 'live'
  if (summary.any) {
    const sei = summary.allSei
    return {
      anchors: stored,
      source: sei ? 'sei' : 'arrival',
      confidence: sei && summary.allCorrected ? 'frame' : 'approximate',
      live,
      startAt
    }
  }
  // The start's point is at media time zero, so any `afterMs` has it already.
  const anchors: WallAnchor[] =
    startAt == null || afterMs != null
      ? []
      : [[0, Date.parse(startAt) - video.syncOffsetSec * 1000]]
  return {
    anchors,
    source: 'start',
    confidence:
      startAt != null && video.clockOffsetMs != null ? 'clock' : 'approximate',
    live,
    startAt
  }
}

/** A point to store: a frame's own SEI or a live segment's arrival. */
export interface StoredWallPoint {
  mediaMs: number
  wallMs: number
  source: 'sei' | 'arrival'
  corrected: boolean
}

/** Rows per insert, well inside Postgres's limit on bound parameters. */
const POINTS_PER_INSERT = 5000

/**
 * Adds points to a video's timeline. A point already stored at the same
 * media time stays as it was, so a scan that runs over a segment twice (a
 * restarted server, two ticks at once) adds nothing the second time.
 *
 * A three-hour programme is twenty thousand points, so they go in batches.
 */
export async function storeWallPoints(
  db: Kysely<Database>,
  videoId: string,
  points: StoredWallPoint[]
): Promise<void> {
  for (let at = 0; at < points.length; at += POINTS_PER_INSERT) {
    await db
      .insertInto('video_wall_anchors')
      .values(
        points.slice(at, at + POINTS_PER_INSERT).map(point => ({
          video_id: videoId,
          media_ms: point.mediaMs,
          wall: new Date(point.wallMs),
          source: point.source,
          corrected: point.corrected
        }))
      )
      .onConflict(conflict =>
        conflict.columns(['video_id', 'media_ms']).doNothing()
      )
      .execute()
  }
}

/** A video's cursor: the media time of the last point the client holds. */
export type GameClockCursors = ReadonlyMap<string, number>

/** What the anchor summary answers for each angle, beside its first point. */
interface AngleSummary {
  videoId: string
  firstMediaMs: number | null
  firstWall: Date | string | null
  allSei: boolean
  allCorrected: boolean
}

/**
 * Every angle's summary in one statement: its first point on the key, which
 * also says whether it has any, and the two `not exists` of
 * `anchorSummaryQuery` on the partial indexes, so it costs a few index pages
 * per angle however long the recordings are.
 */
export function anchorSummariesQuery(
  videoIds: readonly string[]
): RawBuilder<AngleSummary> {
  return sql<AngleSummary>`
    select
      c.video_id as "videoId",
      f.media_ms as "firstMediaMs",
      f.wall as "firstWall",
      not exists (
        select 1 from video_wall_anchors
        where video_id = c.video_id and source <> 'sei'
      ) as "allSei",
      not exists (
        select 1 from video_wall_anchors
        where video_id = c.video_id and not corrected
      ) as "allCorrected"
    from unnest(${[...videoIds]}::text[]) as c(video_id)
    left join lateral (
      select media_ms, wall from video_wall_anchors
      where video_id = c.video_id
      order by media_ms
      limit 1
    ) f on true`
}

/**
 * Each angle's points from its own cursor on, the cursor's point included, in
 * one statement: one forward range scan of the primary key per pair. A cursor
 * of -1 reads the angle whole. Media times of different recordings are never
 * compared.
 */
export function cursorAnchorsQuery(
  pairs: ReadonlyArray<[videoId: string, after: number]>
): RawBuilder<{ videoId: string; mediaMs: number; wall: Date | string }> {
  return sql<{ videoId: string; mediaMs: number; wall: Date | string }>`
    select c.video_id as "videoId", a.media_ms as "mediaMs", a.wall
    from unnest(
      ${pairs.map(([videoId]) => videoId)}::text[],
      ${pairs.map(([, after]) => after)}::int[]
    ) as c(video_id, after)
    cross join lateral (
      select media_ms, wall from video_wall_anchors a
      where a.video_id = c.video_id and a.media_ms >= c.after
      order by a.media_ms
    ) a`
}

/**
 * How long after a stream ends its finish is waited for (`isSettling`): one
 * that failed for good would otherwise be asked about for ever.
 */
export const SETTLE_LIMIT_MS = 60 * 60_000

/**
 * Whether a finished stream's points are still to be replaced by the
 * recording's own, which happens behind `ready` (`queueOriginClose`). A
 * recording in the Space is done once verified there; one packed up here,
 * once its row is written again after the stream's end, which wrote
 * `published_at` and `updated_at` alike.
 */
export function isSettling(
  video: {
    kind: string
    status: string
    storage: string
    publishedAt: Date | string | null
    updatedAt: Date | string
    verifiedAt: Date | string | null
  },
  nowMs: number
): boolean {
  if (video.kind !== 'live' || video.status !== 'ready') return false
  if (video.publishedAt == null) return false
  const endedMs = new Date(video.publishedAt).getTime()
  if (nowMs - endedMs > SETTLE_LIMIT_MS) return false
  return video.storage === 'spaces'
    ? video.verifiedAt == null
    : new Date(video.updatedAt).getTime() <= endedMs
}

/**
 * A game on one clock: zero at its start, and the wall spans each visible
 * angle has pictures for.
 *
 * Four statements whatever the number of angles and the recordings' lengths:
 * the game, its visible videos, every angle's anchor summary, and every
 * angle's points from its cursor. A finished angle the client has read
 * through costs one row; a live one the points added since. An angle the
 * client names no cursor for is read whole, once.
 *
 * Placement reads the points as stored, or a video's `start_at` where it has
 * none; `sync_offset_sec` is not read. A video with neither is listed with no
 * spans, `unplaceable`.
 */
export async function gameClockOf(
  db: Kysely<Database>,
  gameId: string,
  cursors: GameClockCursors = new Map()
): Promise<GameClock> {
  const game = await db
    .selectFrom('games')
    .select('start_at as startAt')
    .where('id', '=', gameId)
    .executeTakeFirst()
  if (game == null) throw notFound()
  const videos = await db
    .selectFrom('videos')
    .select([
      'id',
      'title',
      'status',
      'start_at as startAt',
      'start_at_clock_offset_ms as clockOffsetMs',
      'duration_sec as durationSec',
      'kind',
      'storage',
      'published_at as publishedAt',
      'updated_at as updatedAt',
      'spaces_verified_at as verifiedAt'
    ])
    .where('game_id', '=', gameId)
    .where('hidden', '=', false)
    .where('replaced_by', 'is', null)
    .where(isRealVideo)
    // In the order the game's own detail lists them.
    .orderBy(sql`coalesce(start_at, created_at)`)
    .orderBy('id')
    .execute()

  const summaries = new Map<string, AngleSummary>()
  if (videos.length > 0) {
    const { rows } = await anchorSummariesQuery(
      videos.map(video => video.id)
    ).execute(db)
    for (const row of rows) summaries.set(row.videoId, row)
  }
  const anchored = videos.filter(
    video => summaries.get(video.id)?.firstMediaMs != null
  )
  const points = new Map<string, WallAnchor[]>()
  if (anchored.length > 0) {
    const { rows } = await cursorAnchorsQuery(
      anchored.map(video => [video.id, cursors.get(video.id) ?? -1])
    ).execute(db)
    for (const row of rows) {
      const list = points.get(row.videoId) ?? []
      list.push([row.mediaMs, new Date(row.wall).getTime()])
      points.set(row.videoId, list)
    }
  }

  const nowMs = Date.now()
  const angles = videos.map((video): GameClockAngle => {
    const summary = summaries.get(video.id)
    const live = video.status === 'live'
    const durationMs =
      video.durationSec == null ? null : Math.round(video.durationSec * 1000)
    const base = {
      videoId: video.id,
      label: video.title,
      live,
      ...(isSettling(video, nowMs) ? { settling: true } : {})
    }
    if (summary?.firstMediaMs != null) {
      const anchors = (points.get(video.id) ?? []).sort((a, b) => a[0] - b[0])
      const cursor = cursors.get(video.id)
      const source: WallSource = summary.allSei ? 'sei' : 'arrival'
      return {
        ...base,
        spans: coverageOf({ anchors, source }, durationMs, cursor == null),
        source,
        confidence:
          summary.allSei && summary.allCorrected ? 'frame' : 'approximate',
        throughMs:
          anchors.length > 0
            ? anchors[anchors.length - 1][0]
            : (cursor ?? null),
        unplaceable: false
      }
    }
    const start =
      video.startAt == null ? null : new Date(video.startAt).getTime()
    return {
      ...base,
      spans:
        start == null
          ? []
          : coverageOf({ anchors: [[0, start]], source: 'start' }, durationMs),
      source: 'start',
      confidence:
        start != null && video.clockOffsetMs != null ? 'clock' : 'approximate',
      throughMs: null,
      unplaceable: start == null
    }
  })

  const firsts = videos.flatMap(video => {
    const summary = summaries.get(video.id)
    if (summary?.firstMediaMs != null && summary.firstWall != null) {
      return [new Date(summary.firstWall).getTime() - summary.firstMediaMs]
    }
    return video.startAt == null ? [] : [new Date(video.startAt).getTime()]
  })
  return {
    zeroMs: new Date(game.startAt).getTime(),
    firstPictureMs: firsts.length === 0 ? null : Math.min(...firsts),
    angles,
    live: angles.some(angle => angle.live)
  }
}

/**
 * Where a wall-clock instant falls in one recording.
 *
 * - `picture`: on its pictures, at `mediaMs`.
 * - `hole`: in a stretch it has no pictures for (`splitsAt`). The pictures
 *   stopped at `stopMs` and came back at `resumeMs`, both media times; across
 *   a reconnect the recording closed they are the same.
 * - `before`: before its first picture, which is at media time zero.
 * - `after`: after its last, at `endMs`, the end of the media.
 * - `unplaced`: nothing places the recording on the clock: no points and no
 *   `start_at`.
 */
export type WallPlace =
  | { in: 'picture'; mediaMs: number }
  | { in: 'hole'; stopMs: number; resumeMs: number }
  | { in: 'before' }
  | { in: 'after'; endMs: number }
  | { in: 'unplaced' }

/** How a recording's placement was read. */
export type PlacementRead = 'bracket' | 'whole' | 'start' | 'none'

/** One recording's placement of the wall times it was asked about. */
export interface VideoPlacement {
  read: PlacementRead
  place: (wallMs: number) => WallPlace
  /**
   * The stretch of `fromMs`–`toMs` around `wallMs` (a wall time on its
   * pictures) that the recording has pictures for all through (`runOf`):
   * `fromMs` and `toMs` themselves unless a hole lies between. Exact for a
   * stretch it was asked about as a span (`bracketAnchors`, from the stretch's
   * holes, `runAcross`), and for one read whole; otherwise `fromMs` and
   * `toMs`. `place` places the ends it answers.
   */
  run: (wallMs: number, fromMs: number, toMs: number) => [number, number]
}

/** What placement needs of a video. */
export interface PlacementVideo {
  id: string
  startAt: Date | string | null
  syncOffsetSec: number
  durationSec: number | null
}

/** A recording's ends and kind, which every placement in it reads. */
interface RecordingEnds {
  first: WallAnchor
  last: WallAnchor
  source: WallSource
  durationMs: number | null
}

/**
 * Where `wallMs` falls, from the recording's ends and the two neighbouring
 * points around it (`low` at or before it, `high` the point after `low`).
 *
 * Before the first point the media runs back from it at 1×, to media time
 * zero; after the last it runs on at 1× to the end of the media, or without
 * end while the length is not known (a recording still streaming). Between
 * two points `mediaAt` interpolates, and `splitsAt` on them says the instant
 * is in a hole once the pictures past `low` have run out.
 */
function placeAround(
  ends: RecordingEnds,
  around: readonly [low: WallAnchor, high: WallAnchor | null] | null,
  wallMs: number
): WallPlace {
  const { first, last, source, durationMs } = ends
  if (wallMs < first[1]) {
    const mediaMs = first[0] + (wallMs - first[1])
    return mediaMs < 0 ? { in: 'before' } : { in: 'picture', mediaMs }
  }
  const [low, high] =
    wallMs >= last[1] || around == null ? [last, null] : around
  if (high == null) {
    const mediaMs = low[0] + (wallMs - low[1])
    return durationMs != null && mediaMs > durationMs
      ? { in: 'after', endMs: durationMs }
      : { in: 'picture', mediaMs }
  }
  if (source !== 'start' && splitsAt(low, high, source)) {
    const run = pictureRunMs(low, high, source)
    return wallMs - low[1] <= run
      ? { in: 'picture', mediaMs: low[0] + (wallMs - low[1]) }
      : { in: 'hole', stopMs: low[0] + run, resumeMs: high[0] }
  }
  return {
    in: 'picture',
    mediaMs: Math.min(low[0] + (wallMs - low[1]), high[0])
  }
}

/**
 * A recording placed from all of its points, in memory: the last point at
 * or before each wall time by halving, and the one after it.
 */
export function placementOf(
  anchors: readonly WallAnchor[],
  source: WallSource,
  durationMs: number | null,
  read: PlacementRead = 'whole'
): VideoPlacement {
  if (anchors.length === 0) {
    return {
      read: 'none',
      place: () => ({ in: 'unplaced' }),
      run: (_wallMs, fromMs, toMs) => [fromMs, toMs]
    }
  }
  const ends: RecordingEnds = {
    first: anchors[0],
    last: anchors[anchors.length - 1],
    source,
    durationMs
  }
  return {
    read,
    place: wallMs => {
      const low = pointAtOrBefore(anchors, wallMs)
      return placeAround(ends, [anchors[low], anchors[low + 1] ?? null], wallMs)
    },
    run: (wallMs, fromMs, toMs) => runOf(anchors, source, wallMs, fromMs, toMs)
  }
}

/**
 * The last point at or before `wallMs`, by halving (the first point when
 * none is).
 */
function pointAtOrBefore(
  anchors: readonly WallAnchor[],
  wallMs: number
): number {
  let low = 0
  let high = anchors.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (anchors[middle][1] <= wallMs) low = middle
    else high = middle - 1
  }
  return low
}

/**
 * The stretch of `fromMs`–`toMs` around `wallMs`, a wall time on the
 * recording's pictures, that it has pictures for all through: from where
 * they came back after the last hole before `wallMs`, to where they stopped
 * at the first hole after it, as `placeAround` splits the points. A hole the
 * stretch crosses whole, with pictures on both sides of it, bounds it too.
 *
 * `anchors` holds every point from the one at or before `fromMs` to the one
 * after `toMs`, in media order. A recording placed from its start has no
 * holes.
 */
export function runOf(
  anchors: readonly WallAnchor[],
  source: WallSource,
  wallMs: number,
  fromMs: number,
  toMs: number
): [number, number] {
  let from = fromMs
  let to = toMs
  if (source === 'start' || anchors.length < 2) return [from, to]
  const at = pointAtOrBefore(anchors, wallMs)
  for (let k = at; k + 1 < anchors.length && anchors[k][1] < toMs; k++) {
    const a = anchors[k]
    const b = anchors[k + 1]
    if (splitsAt(a, b, source)) {
      to = Math.min(to, Math.max(wallMs, a[1] + pictureRunMs(a, b, source)))
      break
    }
  }
  for (let k = at; k > 0 && anchors[k][1] > fromMs; k--) {
    const a = anchors[k - 1]
    const b = anchors[k]
    if (splitsAt(a, b, source)) {
      from = Math.max(from, Math.min(wallMs, b[1]))
      break
    }
  }
  return [from, to]
}

/**
 * `runOf` from a stretch's holes alone: each pair of neighbouring points
 * `splitsAt` parts (`spanHolesQuery`), in media order, rather than every
 * point. The first hole whose later point is past `wallMs` and whose earlier
 * one is before `toMs` ends the run; the last whose later point is at or
 * before `wallMs` and after `fromMs` starts it, as `runOf`'s walks find them.
 */
export function runAcross(
  holes: ReadonlyArray<readonly [WallAnchor, WallAnchor]>,
  source: WallSource,
  wallMs: number,
  fromMs: number,
  toMs: number
): [number, number] {
  let from = fromMs
  let to = toMs
  if (source === 'start') return [from, to]
  const after = holes.find(([a, b]) => b[1] > wallMs && a[1] < toMs)
  if (after != null) {
    const [a, b] = after
    to = Math.min(to, Math.max(wallMs, a[1] + pictureRunMs(a, b, source)))
  }
  const before = holes.findLast(([, b]) => b[1] <= wallMs && b[1] > fromMs)
  if (before != null) from = Math.max(from, Math.min(wallMs, before[1][1]))
  return [from, to]
}

/**
 * A recording with no points, placed from its `start_at` as the highlights
 * always were: media time zero at the start less the angle's sync offset,
 * the point `wallTimelineOf` answers for it. With no start it is unplaced.
 */
export function startPlacement(
  video: Omit<PlacementVideo, 'id'>
): VideoPlacement {
  const durationMs = durationMsOf(video.durationSec)
  if (video.startAt == null) return placementOf([], 'start', durationMs)
  const zero = new Date(video.startAt).getTime() - video.syncOffsetSec * 1000
  return placementOf([[0, zero]], 'start', durationMs, 'start')
}

function durationMsOf(durationSec: number | null): number | null {
  return durationSec == null ? null : Math.round(durationSec * 1000)
}

/** Each candidate video's first and last point and kind, for placement. */
interface PlacementSummary {
  videoId: string
  firstMediaMs: number | null
  firstWall: Date | string | null
  lastMediaMs: number | null
  lastWall: Date | string | null
  allSei: boolean
}

/**
 * Every candidate video's first and last point on the primary key, and
 * whether every point is SEI (`anchorSummaryQuery`'s partial index): two
 * rows per video however long the recording.
 */
export function placementSummariesQuery(
  videoIds: readonly string[]
): RawBuilder<PlacementSummary> {
  return sql<PlacementSummary>`
    select
      c.video_id as "videoId",
      f.media_ms as "firstMediaMs",
      f.wall as "firstWall",
      l.media_ms as "lastMediaMs",
      l.wall as "lastWall",
      not exists (
        select 1 from video_wall_anchors
        where video_id = c.video_id and source <> 'sei'
      ) as "allSei"
    from unnest(${[...videoIds]}::text[]) as c(video_id)
    left join lateral (
      select media_ms, wall from video_wall_anchors
      where video_id = c.video_id
      order by media_ms
      limit 1
    ) f on true
    left join lateral (
      select media_ms, wall from video_wall_anchors
      where video_id = c.video_id
      order by media_ms desc
      limit 1
    ) l on true`
}

/** One wall time to bracket: its video, the instant, and the scan's bound. */
export interface BracketAsk {
  videoId: string
  wallMs: number
  /** The largest media time the instant can be at, from the first point. */
  boundMs: number
}

/**
 * The two points around each (video, wall time), in one statement.
 *
 * Per pair, a backward scan of the primary key from `boundMs` for the first
 * point at or before the wall time, and a forward read of the point after
 * it. Wall time never runs slower than media in a recording (a gap only adds
 * wall time), so the instant's media time is at most the first point's plus
 * the wall time since it; the bound adds `HOLE_MS` for the frames' jitter.
 * The scan examines the points between the bound and the instant: about
 * `HOLE_MS / KEEP_EVERY_MS` on a recording with no closed time, and the
 * closed time before the instant on one with.
 */
export function bracketAnchorsQuery(asks: readonly BracketAsk[]): RawBuilder<{
  i: number
  lowMediaMs: number | null
  lowWall: Date | string | null
  highMediaMs: number | null
  highWall: Date | string | null
}> {
  return sql`
    select
      c.i::int as "i",
      b.media_ms as "lowMediaMs",
      b.wall as "lowWall",
      n.media_ms as "highMediaMs",
      n.wall as "highWall"
    from unnest(
      ${asks.map(ask => ask.videoId)}::text[],
      ${asks.map(ask => new Date(ask.wallMs).toISOString())}::timestamptz[],
      ${asks.map(ask => ask.boundMs)}::int[]
    ) with ordinality as c(video_id, wall, bound, i)
    left join lateral (
      select media_ms, wall from video_wall_anchors a
      where a.video_id = c.video_id and a.media_ms <= c.bound
        and a.wall <= c.wall
      order by a.media_ms desc
      limit 1
    ) b on true
    left join lateral (
      select media_ms, wall from video_wall_anchors a
      where a.video_id = c.video_id and a.media_ms > b.media_ms
      order by a.media_ms
      limit 1
    ) n on true`
}

/**
 * Every point of the videos read whole, in one statement: one range scan of
 * the primary key per video, as `cursorAnchorsQuery` reads one, so the
 * statement examines those videos' points and no other video's, whatever
 * the planner makes of a small table.
 */
export function wholeAnchorsQuery(
  videoIds: readonly string[]
): RawBuilder<{ videoId: string; mediaMs: number; wall: Date | string }> {
  return sql<{ videoId: string; mediaMs: number; wall: Date | string }>`
    select whole.video_id as "videoId", a.media_ms as "mediaMs", a.wall
    from unnest(${[...videoIds]}::text[]) as whole(video_id)
    cross join lateral (
      select media_ms, wall from video_wall_anchors a
      where a.video_id = whole.video_id
      order by a.media_ms
    ) a`
}

/**
 * One stretch of wall time to look for holes in: its video, its start, the
 * scan bounds of its start and its end (as `BracketAsk.boundMs`), and the
 * longest media gap that is still pictures for the video's kind
 * (`filledAfter`).
 */
export interface SpanAsk {
  videoId: string
  fromMs: number
  fromBoundMs: number
  toBoundMs: number
  filledMs: number
}

/**
 * The holes of each (video, stretch), in one statement: every pair of
 * neighbouring points `splitsAt` parts, from the point at or before the
 * stretch's start (a backward scan from its bound, as `bracketAnchorsQuery`
 * reads it) to the one after the end's bound.
 *
 * Holes are not indexed, so each pair is one range scan of the primary key
 * over the stretch's own points, plus the closed time before its end and
 * `HOLE_MS`, as the bound overshoots: about
 * `(length + 2 × HOLE_MS) / KEEP_EVERY_MS` points on a recording with no
 * closed time. A `lead()` window pairs each point with the next and only
 * the pairs that split are sent back: none on a recording with no hole. The
 * test is a millisecond looser than `splitsAt`, for the walls' microseconds;
 * `bracketAnchors` applies `splitsAt` itself to what comes back.
 */
export function spanHolesQuery(asks: readonly SpanAsk[]): RawBuilder<{
  i: number
  lowMediaMs: number
  lowWall: Date | string
  highMediaMs: number
  highWall: Date | string
}> {
  return sql`
    select
      c.i::int as "i",
      p.media_ms as "lowMediaMs",
      p.wall as "lowWall",
      p.next_media_ms as "highMediaMs",
      p.next_wall as "highWall"
    from unnest(
      ${asks.map(ask => ask.videoId)}::text[],
      ${asks.map(ask => new Date(ask.fromMs).toISOString())}::timestamptz[],
      ${asks.map(ask => ask.fromBoundMs)}::int[],
      ${asks.map(ask => ask.toBoundMs)}::int[],
      ${asks.map(ask => ask.filledMs)}::int[]
    ) with ordinality as c(video_id, from_wall, from_bound, to_bound, filled, i)
    cross join lateral (
      select media_ms from video_wall_anchors b
      where b.video_id = c.video_id and b.media_ms <= c.from_bound
        and b.wall <= c.from_wall
      order by b.media_ms desc
      limit 1
    ) b
    cross join lateral (
      select
        s.media_ms,
        s.wall,
        lead(s.media_ms) over (order by s.media_ms) as next_media_ms,
        lead(s.wall) over (order by s.media_ms) as next_wall
      from (
        (
          select media_ms, wall from video_wall_anchors a
          where a.video_id = c.video_id
            and a.media_ms >= b.media_ms and a.media_ms <= c.to_bound
          order by a.media_ms
        )
        union all
        (
          select media_ms, wall from video_wall_anchors a
          where a.video_id = c.video_id and a.media_ms > c.to_bound
          order by a.media_ms
          limit 1
        )
      ) s
    ) p
    where p.next_media_ms is not null
      and (
        extract(epoch from p.next_wall - p.wall) * 1000
          - (p.next_media_ms - p.media_ms) > ${HOLE_MS - 1}
        or p.next_media_ms - p.media_ms > c.filled - 1
      )`
}

/** The largest value an `integer` column holds. */
const INT_MAX = 2_147_483_647

/** Stretches of wall time, overlapping ones joined, in order. */
function joinedSpans(
  spans: ReadonlyArray<readonly [number, number]>
): Array<[number, number]> {
  const sorted = spans
    .filter(([fromMs, toMs]) => fromMs <= toMs)
    .map(([fromMs, toMs]): [number, number] => [fromMs, toMs])
    .sort((a, b) => a[0] - b[0])
  const out: Array<[number, number]> = []
  for (const span of sorted) {
    const held = out[out.length - 1]
    if (held != null && span[0] <= held[1]) held[1] = Math.max(held[1], span[1])
    else out.push(span)
  }
  return out
}

/**
 * Places wall times in recordings, reading only the points around each.
 *
 * `asks` names each video, the wall times to place in it, and the stretches
 * of wall time to read whole (`spans`: a highlight's lead-in to its tail, so
 * a hole it crosses whole is seen, `VideoPlacement.run`). At most three
 * statements when an ask gives wall times or stretches, four when one gives
 * both, whatever the number of videos and the recordings' lengths:
 *
 * 1. Each video's first and last point and kind (`placementSummariesQuery`).
 *    A video with no points is placed from its `start_at`
 *    (`startPlacement`), and reads nothing more.
 * 2. For the others, the two points around each wall time that falls
 *    between its first and last point (`bracketAnchorsQuery`), and the holes
 *    of each stretch, overlapping ones joined (`spanHolesQuery`). A wall time
 *    outside them is placed from the first or the last. A wall time is
 *    placed from its own two points, so each one placed is asked for, but
 *    for the ends `run` answers, placed from the holes that bound them.
 * 3. **The cap.** A video whose closed time `G` (the wall its reconnects
 *    added beyond the media) makes these reads examine more points than it
 *    holds, `walls × (G + HOLE_MS)` plus each stretch's length and
 *    `2 × (G + HOLE_MS)`, against its media length, is read whole instead,
 *    once, with the others like it (`wholeAnchorsQuery`), and placed in
 *    memory (`placementOf`).
 *
 * So a request examines, per video, the smaller of its reads and one read
 * of the recording. Every placement goes through `placeAround`, which reads
 * only a wall time's ends and its two neighbouring points, so the three ways
 * of reading place a wall time the same.
 */
export async function bracketAnchors(
  db: Kysely<Database>,
  asks: ReadonlyArray<{
    video: PlacementVideo
    walls?: readonly number[]
    spans?: ReadonlyArray<readonly [number, number]>
  }>
): Promise<Map<string, VideoPlacement>> {
  const placements = new Map<string, VideoPlacement>()
  const wallsOf = new Map<string, Set<number>>()
  const spansOf = new Map<string, Array<readonly [number, number]>>()
  const videoOf = new Map<string, PlacementVideo>()
  for (const { video, walls = [], spans = [] } of asks) {
    videoOf.set(video.id, video)
    const held = wallsOf.get(video.id) ?? new Set<number>()
    for (const wall of walls) held.add(wall)
    wallsOf.set(video.id, held)
    spansOf.set(video.id, [...(spansOf.get(video.id) ?? []), ...spans])
  }
  if (videoOf.size === 0) return placements

  const { rows: summaries } = await placementSummariesQuery([
    ...videoOf.keys()
  ]).execute(db)
  const ends = new Map<string, RecordingEnds>()
  const whole: string[] = []
  const bracketAsks: BracketAsk[] = []
  const spanAsks: SpanAsk[] = []
  /** The stretches each video's points are read whole for. */
  const readSpans = new Map<string, Array<[number, number]>>()
  for (const row of summaries) {
    const video = videoOf.get(row.videoId)
    if (video == null) continue
    if (
      row.firstMediaMs == null ||
      row.firstWall == null ||
      row.lastMediaMs == null ||
      row.lastWall == null
    ) {
      placements.set(row.videoId, startPlacement(video))
      continue
    }
    const first: WallAnchor = [
      row.firstMediaMs,
      new Date(row.firstWall).getTime()
    ]
    const last: WallAnchor = [row.lastMediaMs, new Date(row.lastWall).getTime()]
    const recording: RecordingEnds = {
      first,
      last,
      source: row.allSei ? 'sei' : 'arrival',
      durationMs: durationMsOf(video.durationSec)
    }
    ends.set(row.videoId, recording)
    // Only the wall times between the first and the last point need their
    // neighbours read; the rest are placed from the ends.
    const inner = [...(wallsOf.get(row.videoId) ?? [])].filter(
      wall => wall >= first[1] && wall < last[1]
    )
    // A stretch is read from the first point on and to the last.
    const spans = joinedSpans(
      (spansOf.get(row.videoId) ?? []).map(
        ([fromMs, toMs]): [number, number] => [
          Math.max(fromMs, first[1]),
          Math.min(toMs, last[1])
        ]
      )
    )
    const closedMs = Math.max(0, last[1] - last[0] - (first[1] - first[0]))
    // A wall time's scan examines the closed time before it and `HOLE_MS`;
    // a stretch's, its own length and that, at each end.
    const examines =
      inner.length * (closedMs + HOLE_MS) +
      spans.reduce(
        (sum, [fromMs, toMs]) =>
          sum + (toMs - fromMs) + 2 * (closedMs + HOLE_MS),
        0
      )
    if (examines > last[0] - first[0]) {
      whole.push(row.videoId)
      continue
    }
    const boundOf = (wallMs: number): number =>
      Math.min(INT_MAX, first[0] + Math.ceil(wallMs - first[1]) + HOLE_MS)
    for (const wallMs of inner) {
      bracketAsks.push({
        videoId: row.videoId,
        wallMs,
        boundMs: boundOf(wallMs)
      })
    }
    for (const [fromMs, toMs] of spans)
      spanAsks.push({
        videoId: row.videoId,
        fromMs,
        fromBoundMs: boundOf(fromMs),
        toBoundMs: boundOf(toMs),
        filledMs: filledAfter(recording.source)
      })
    if (spans.length > 0) readSpans.set(row.videoId, spans)
  }

  const around = new Map<string, Map<number, [WallAnchor, WallAnchor | null]>>()
  if (bracketAsks.length > 0) {
    const { rows } = await bracketAnchorsQuery(bracketAsks).execute(db)
    for (const row of rows) {
      const ask = bracketAsks[row.i - 1]
      if (row.lowMediaMs == null || row.lowWall == null) continue
      const low: WallAnchor = [row.lowMediaMs, new Date(row.lowWall).getTime()]
      const high: WallAnchor | null =
        row.highMediaMs == null || row.highWall == null
          ? null
          : [row.highMediaMs, new Date(row.highWall).getTime()]
      const held = around.get(ask.videoId) ?? new Map()
      held.set(ask.wallMs, [low, high])
      around.set(ask.videoId, held)
    }
  }
  const spanHoles = new Map<string, Array<[WallAnchor, WallAnchor]>>()
  if (spanAsks.length > 0) {
    const { rows } = await spanHolesQuery(spanAsks).execute(db)
    // By the earlier point's media time: the point after one stretch can be
    // the first of the next.
    const byMedia = new Map<string, Map<number, [WallAnchor, WallAnchor]>>()
    for (const row of rows) {
      const videoId = spanAsks[row.i - 1].videoId
      const low: WallAnchor = [row.lowMediaMs, new Date(row.lowWall).getTime()]
      const high: WallAnchor = [
        row.highMediaMs,
        new Date(row.highWall).getTime()
      ]
      if (!splitsAt(low, high, ends.get(videoId)!.source)) continue
      const held = byMedia.get(videoId) ?? new Map()
      held.set(low[0], [low, high])
      byMedia.set(videoId, held)
    }
    for (const [videoId, held] of byMedia)
      spanHoles.set(
        videoId,
        [...held.values()].sort((a, b) => a[0][0] - b[0][0])
      )
  }
  if (whole.length > 0) {
    const { rows } = await wholeAnchorsQuery(whole).execute(db)
    const points = new Map<string, WallAnchor[]>()
    for (const row of rows) {
      const list = points.get(row.videoId) ?? []
      list.push([row.mediaMs, new Date(row.wall).getTime()])
      points.set(row.videoId, list)
    }
    for (const videoId of whole) {
      const recording = ends.get(videoId)!
      placements.set(
        videoId,
        placementOf(
          (points.get(videoId) ?? []).sort((a, b) => a[0] - b[0]),
          recording.source,
          recording.durationMs
        )
      )
    }
  }
  for (const [videoId, recording] of ends) {
    if (placements.has(videoId)) continue
    const held = around.get(videoId) ?? new Map()
    const holes = spanHoles.get(videoId) ?? []
    const spans = readSpans.get(videoId) ?? []
    /** Whether `fromMs`–`toMs` lies in a stretch read for its holes. */
    const covers = (fromMs: number, toMs: number): boolean =>
      spans.some(([from, to]) => from <= fromMs && toMs <= to)
    placements.set(videoId, {
      read: 'bracket',
      place: wallMs => {
        const pair = held.get(wallMs)
        if (pair != null || !covers(wallMs, wallMs))
          return placeAround(recording, pair ?? null, wallMs)
        // A stretch's ends as `run` bounds them at a hole: inside the hole's
        // two points, or on the point the pictures come back at.
        const inside = holes.find(([a, b]) => a[1] <= wallMs && wallMs < b[1])
        const back = holes.find(([, b]) => b[1] === wallMs)
        return placeAround(
          recording,
          inside ?? (back == null ? null : [back[1], null]),
          wallMs
        )
      },
      run: (wallMs, fromMs, toMs) => {
        // Clamped to the recording, as its stretches were read.
        const from = Math.max(fromMs, recording.first[1])
        const to = Math.min(toMs, recording.last[1])
        if (from > to || !covers(from, to)) return [fromMs, toMs]
        const [runFrom, runTo] = runAcross(
          holes,
          recording.source,
          wallMs,
          from,
          to
        )
        return [
          runFrom === from ? fromMs : runFrom,
          runTo === to ? toMs : runTo
        ]
      }
    })
  }
  return placements
}
