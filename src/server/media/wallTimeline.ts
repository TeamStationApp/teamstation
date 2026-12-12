import { type Kysely, type RawBuilder, sql } from 'kysely'

import { notFound } from '../../common/errors'
import {
  coverageOf,
  type GameClock,
  type GameClockAngle,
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
      'duration_sec as durationSec'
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

  const angles = videos.map((video): GameClockAngle => {
    const summary = summaries.get(video.id)
    const live = video.status === 'live'
    const durationMs =
      video.durationSec == null ? null : Math.round(video.durationSec * 1000)
    const base = { videoId: video.id, label: video.title, live }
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
