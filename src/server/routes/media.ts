import { type Request, type Response, Router } from 'express'
import type { Kysely } from 'kysely'

import {
  badRequest,
  membersOnly,
  notFound,
  unauthorized,
  unavailable
} from '../../common/errors'
import { adminScopes, canSeeGame, visibleScopes } from '../access'
import type { Database } from '../db/database'
import { requireVisibleGame } from '../events/requireVisibleGame'
import { deleteVideo } from '../media/deleteVideo'
import {
  type DownloadableVideo,
  type DownloadDeps,
  downloadedBy,
  joinedDownload,
  videoDownload
} from '../media/downloadVideo'
import { sendJoined } from '../media/joinedRecording'
import { videoFrameSource } from '../media/locations'
import type { FeedHolder, MediaContext } from '../media/mediaContext'
import {
  MEDIA_TOKEN_TTL_SEC,
  verifyMediaPath,
  verifyQueryToken
} from '../media/mediaTokens'
import {
  hlsSubject,
  playbackAnswer,
  type PlaybackVideo
} from '../media/playbackAnswer'
import {
  mediaVariant,
  PlaylistCache,
  rewriteMasterPlaylist,
  spaceConfigured,
  SpacePlayback
} from '../media/spacesHls'
import {
  ensureStill,
  stillInSpace,
  stillSpaceUrl,
  stillSubject
} from '../media/stills'
import type { VideoPath } from '../media/videoPrefix'
import { gameClockOf, readWallTimeline } from '../media/wallTimeline'
import { auditInTransaction, setAudit } from '../middleware/withAudit'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'

/**
 * How many joined recordings a worker sends at once. Each holds a stretch or
 * two in memory, a few megabytes, for as long as its transfer takes.
 */
const JOINED_DOWNLOADS_AT_ONCE = 16

/** How many of those one account may have, so nobody takes them all. */
const JOINED_DOWNLOADS_EACH = 4

/** A video somebody may watch, as playback and a download read it. */
interface WatchableVideo extends DownloadableVideo, PlaybackVideo {}

/**
 * The video a request names, once whoever sent it may watch it.
 *
 * A video that is not there, or hidden, is 404. Anybody else signed in reads
 * its game, as a member or in the non-member view, and so is told the video
 * is for members when they are not one.
 */
async function watchableVideo(
  db: Kysely<Database>,
  req: Request
): Promise<WatchableVideo> {
  const actor = req.actor
  if (actor == null) throw unauthorized()
  const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
  const video = await db
    .selectFrom('videos')
    .innerJoin('games', 'games.id', 'videos.game_id')
    .select([
      'videos.id as id',
      'videos.title as title',
      'videos.storage as storage',
      'videos.kind as kind',
      'videos.status as status',
      'videos.duration_sec as durationSec',
      'videos.hidden as hidden',
      'videos.space_secret as spaceSecret',
      'videos.codecs as codecs',
      'videos.spaces_verified_at as spacesVerifiedAt',
      'games.home_team_id as homeTeamId',
      'games.away_team_id as awayTeamId',
      'games.division_id as divisionId'
    ])
    .where('videos.id', '=', pathParam(req.params.videoId))
    .executeTakeFirst()
  if (video == null || video.hidden) throw notFound()
  if (!canSeeGame(scopes, video)) throw membersOnly()
  return { ...video, verified: video.spacesVerifiedAt != null }
}

/**
 * Playback URLs, and the check behind them.
 *
 * Membership is checked **once**, here, when a player asks where a video is.
 * After that the `/media` token carries the decision, because a player fetches
 * a playlist and then hundreds of segments, and a database hit per segment
 * would be the slowest thing on the host. See `mediaTokens.ts`.
 */
export function mediaRoutes(
  db: Kysely<Database>,
  options: MediaContext
): Router {
  const { ffmpegPath, mediaRoot, mediaSecret, publicUrl, space, liveFeed } =
    options
  const router = Router()
  const playback = new SpacePlayback(
    {
      space,
      expiresSec: MEDIA_TOKEN_TTL_SEC
    },
    Date.now,
    options.livePlaylists == null
      ? undefined
      : {
          ...options.livePlaylists,
          enabled: () => liveFeed?.filled === true,
          log: message => {
            console.error(message)
          }
        }
  )
  // The playback answer reads a master only for its variant's name, whether or
  // not the video is still open. Its copies are kept apart, so one read while
  // the video was open is never served as the final master.
  const answerPlaylists = new PlaylistCache({
    space,
    expiresSec: MEDIA_TOKEN_TTL_SEC
  })
  const hlsRows = hlsRowCache(db, liveFeed)
  const downloads: DownloadDeps = {
    mediaRoot,
    mediaSecret,
    publicUrl,
    space,
    playlists: playback
  }
  let joining = 0
  /** How many of them each account has, by the mark its links carry. */
  const joiningBy = new Map<string, number>()

  router.get(
    '/videos/:videoId/playback',
    requireActor,
    withAsync(async (req, res) => {
      const video = await watchableVideo(db, req)
      res.json(
        await playbackAnswer(
          {
            mediaRoot,
            space,
            playlists: answerPlaylists,
            publicUrl,
            mediaSecret
          },
          video,
          Date.now()
        )
      )
    })
  )

  /**
   * A link to the whole recording, for whoever may play it. `withAudit` skips
   * a read, so the route writes its own row, without the URL.
   */
  router.get(
    '/videos/:videoId/download',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const video = await watchableVideo(db, req)
      const answer = await videoDownload(
        downloads,
        video,
        actor.userId,
        Date.now()
      )
      await auditInTransaction(db, req, res.locals, {
        entityType: 'video',
        entityId: video.id,
        after: { filename: answer.filename, sizeBytes: answer.sizeBytes }
      })
      res.set('cache-control', 'no-store')
      res.json(answer)
    })
  )

  /**
   * A recording kept as segments, sent as one file: the URL `/download`
   * answers for one.
   *
   * Not behind `requireActor`: a browser fetches the link by itself, so the
   * token in the query is the check, minted once whoever asked was let in, and
   * the mark beside it says which account that was.
   * Its bytes pass through this process, which live games share, so a worker
   * sends only so many at once, and fewer to one account.
   */
  router.get(
    '/videos/:videoId/download/file',
    withAsync(async (req, res) => {
      const videoId = pathParam(req.params.videoId)
      const by = downloadedBy(mediaSecret, videoId, req.query, Date.now())
      if (by == null) {
        res.status(403).end()
        return
      }
      const video = await db
        .selectFrom('videos')
        .select([
          'id',
          'title',
          'storage',
          'status',
          'hidden',
          'space_secret as spaceSecret',
          'spaces_verified_at as spacesVerifiedAt'
        ])
        .where('id', '=', videoId)
        .executeTakeFirst()
      if (video == null || video.hidden) throw notFound()
      const own = joiningBy.get(by) ?? 0
      if (own >= JOINED_DOWNLOADS_EACH || joining >= JOINED_DOWNLOADS_AT_ONCE) {
        res.set('retry-after', '60')
        throw unavailable(
          own >= JOINED_DOWNLOADS_EACH
            ? 'You are downloading several recordings already. Please wait for one to finish'
            : 'Too many recordings are being downloaded. Please try again in a minute'
        )
      }
      joining += 1
      joiningBy.set(by, own + 1)
      try {
        const { recording, filename } = await joinedDownload(
          downloads,
          { ...video, verified: video.spacesVerifiedAt != null },
          Date.now()
        )
        await sendJoined(req, res, recording, filename)
      } finally {
        joining -= 1
        const left = (joiningBy.get(by) ?? 1) - 1
        if (left > 0) joiningBy.set(by, left)
        else joiningBy.delete(by)
      }
    })
  )

  /**
   * Where each moment of a video falls on the server's clock, so a player can
   * show the scoreboard as it was at the frame on screen. The same access as
   * the video itself: a player that may not have the picture has no use for
   * its clock.
   */
  router.get(
    '/videos/:videoId/wall-timeline',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const videoId = pathParam(req.params.videoId)
      const afterMs = afterMsParam(req.query.afterMs)
      const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)

      const video = await db
        .selectFrom('videos')
        .innerJoin('games', 'games.id', 'videos.game_id')
        .select([
          'videos.id as id',
          'videos.status as status',
          'videos.start_at as startAt',
          'videos.sync_offset_sec as syncOffsetSec',
          'videos.start_at_clock_offset_ms as clockOffsetMs',
          'videos.hidden as hidden',
          'games.home_team_id as homeTeamId',
          'games.away_team_id as awayTeamId',
          'games.division_id as divisionId'
        ])
        .where('videos.id', '=', videoId)
        .executeTakeFirst()
      if (video == null || video.hidden) throw notFound()
      if (!canSeeGame(scopes, video)) throw membersOnly()

      res.json(await readWallTimeline(db, video, afterMs))
    })
  )

  /**
   * The game on one clock: zero at its start, and the wall spans each of its
   * visible angles has pictures for. The game's to read: anybody it is not
   * visible to gets 404. A live game's players poll it, each sending back
   * every angle's `throughMs` in `after`, and are answered the spans from
   * there on.
   */
  router.get(
    '/games/:gameId/game-clock',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      const cursors = cursorsParam(req.query.after)
      await requireVisibleGame(db, actor.userId, actor.isAdmin, gameId)
      res.json(await gameClockOf(db, gameId, cursors))
    })
  )

  router.get(
    '/videos/:videoId/still',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const videoId = pathParam(req.params.videoId)
      const atSec = secondsParam(req.query.t)
      const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)

      const video = await db
        .selectFrom('videos')
        .innerJoin('games', 'games.id', 'videos.game_id')
        .select([
          'videos.storage as storage',
          'videos.hidden as hidden',
          'videos.spaces_verified_at as spacesVerifiedAt',
          'videos.space_secret as spaceSecret',
          'games.home_team_id as homeTeamId',
          'games.away_team_id as awayTeamId',
          'games.division_id as divisionId'
        ])
        .where('videos.id', '=', videoId)
        .executeTakeFirst()
      if (video == null || video.hidden) throw notFound()
      // A non-member has each highlight's signed still from the list; a
      // frame of their own choosing is part of the video, which is for
      // members.
      if (!canSeeGame(scopes, video)) throw membersOnly()

      await redirectToStill(
        res,
        video.storage,
        { id: videoId, spaceSecret: video.spaceSecret },
        atSec,
        video.spacesVerifiedAt != null
      )
    })
  )

  /**
   * A still a list handed out, by its signed URL.
   *
   * Not behind `requireActor`: an `<img>` cannot send a header, so the token
   * in the query is the check, minted by the route that listed the video. The
   * answer is a redirect to the still in the Space, cut and kept there first
   * if this is the first time anybody asked for it.
   */
  router.get(
    '/videos/:videoId/stills/:file',
    withAsync(async (req, res) => {
      const videoId = pathParam(req.params.videoId)
      const match = /^(\d{1,6})\.jpg$/.exec(pathParam(req.params.file))
      if (match == null) throw notFound()
      const atSec = Number(match[1])
      // The token names the second it was minted for, so a URL opens only the
      // frame it was handed out for, not any other second of the video.
      if (
        !verifyQueryToken(
          mediaSecret,
          stillSubject(videoId, atSec),
          req.query.t
        )
      ) {
        res.status(403).end()
        return
      }
      if (!spaceConfigured(space)) throw notFound()
      if (await stillInSpace(space, videoId, atSec)) {
        sendStillRedirect(res, videoId, atSec)
        return
      }
      const video = await db
        .selectFrom('videos')
        .select(['storage', 'hidden', 'spaces_verified_at', 'space_secret'])
        .where('id', '=', videoId)
        .executeTakeFirst()
      if (video == null || video.hidden) throw notFound()
      await redirectToStill(
        res,
        video.storage,
        { id: videoId, spaceSecret: video.space_secret },
        atSec,
        video.spaces_verified_at != null
      )
    })
  )

  /** Cuts and keeps the still if the Space lacks it, then redirects to it. */
  async function redirectToStill(
    res: Response,
    storage: 'peertube' | 'local' | 'spaces',
    video: VideoPath,
    atSec: number,
    verified: boolean
  ): Promise<void> {
    const videoId = video.id
    const source = await videoFrameSource({
      mediaRoot,
      space,
      storage,
      videoId,
      spaceSecret: video.spaceSecret,
      verified
    })
    if (source == null) throw notFound()
    const kept = await ensureStill({
      ffmpegPath,
      source,
      space,
      videoId,
      atSec
    }).catch(() => undefined)
    if (kept == null) throw notFound()
    sendStillRedirect(res, videoId, atSec)
  }

  /**
   * The redirect to a still in the Space. A still never changes for a given
   * second, so the redirect is cached for as long as the URL it names is good.
   */
  function sendStillRedirect(
    res: Response,
    videoId: string,
    atSec: number
  ): void {
    res.setHeader('cache-control', `private, max-age=${STILL_URL_TTL_SEC - 60}`)
    res.redirect(302, stillSpaceUrl(space, videoId, atSec, STILL_URL_TTL_SEC))
  }

  /**
   * The two playlists of a video that lives in the Space.
   *
   * Not behind `requireActor`: a player cannot send a header, so the token in
   * the query is the check. It was minted by `/playback`, which is where
   * membership was tested.
   */
  router.get(
    '/videos/:videoId/hls/:file',
    withAsync(async (req, res) => {
      const videoId = pathParam(req.params.videoId)
      const file = pathParam(req.params.file)
      const token = typeof req.query.t === 'string' ? req.query.t : ''

      if (!verifyQueryToken(mediaSecret, hlsSubject(videoId), token)) {
        // 403, not 404: the player is told to fetch a fresh playback URL and
        // resume, rather than to give up on the video.
        res.status(403).end()
        return
      }
      if (!['master.m3u8', 'index.m3u8', 'video.m3u8'].includes(file))
        throw notFound()
      if (!spaceConfigured(space)) throw notFound()
      const video = await hlsRows.get(videoId)
      if (video == null || video.hidden || video.storage !== 'spaces')
        throw notFound()
      const verified = video.spaces_verified_at != null
      // Its media URLs carry the secret path, which only a viewer this route
      // has let in (by the token `/playback` minted) ever sees.
      const path = { id: videoId, spaceSecret: video.space_secret }
      if (file === 'index.m3u8' && !verified) {
        const open = await playback.live(path)
        if (open == null) throw notFound()
        res.type('application/vnd.apple.mpegurl')
        res.setHeader('cache-control', 'private, max-age=1')
        res.send(open)
        return
      }
      const body = await playback.get(path, file, verified)
      if (body == null) throw notFound()

      res.type('application/vnd.apple.mpegurl')
      // An open video's master can be rewritten until the video is verified.
      const maxAge = file === 'master.m3u8' && !verified ? 1 : 3600
      res.setHeader('cache-control', `private, max-age=${maxAge}`)

      if (file === 'master.m3u8') {
        const name = mediaVariant(body)
        if (name == null) throw notFound()
        const variant = `${publicUrl}/api/v1/videos/${videoId}/hls/${name}?t=${token}`
        res.send(rewriteMasterPlaylist(body, variant))
        return
      }
      res.send(playback.rewrite(path, file, body))
    })
  )

  /**
   * Deletes a video, its files, and what the Space is being paid to hold.
   *
   * Nothing removed a video before. Deleting one in TeamStation — which was
   * not possible either — would have left every byte of it in the bucket
   * being paid for, and a stream somebody started to test the URL leaves a
   * recording of a car park that nobody wants and nobody could get rid of.
   *
   * Who may: whoever runs one of the game's teams, and the person whose camera
   * made it. The second is the addition. A key is a person's, so the recording
   * it produced is theirs to withdraw — somebody who streamed to the wrong
   * game should not have to find an administrator to undo it.
   *
   * Legacy videos are refused. Those live in PeerTube's tree, which this
   * server reads and does not own, and removing the row while the file stays
   * would be the worst of both.
   */
  router.delete(
    '/videos/:videoId',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const videoId = pathParam(req.params.videoId)

      const video = await db
        .selectFrom('videos')
        .leftJoin('games', 'games.id', 'videos.game_id')
        .select([
          'videos.id as id',
          'videos.title as title',
          'videos.kind as kind',
          'videos.storage as storage',
          'videos.status as status',
          'videos.space_secret as spaceSecret',
          'games.id as gameId',
          'games.home_team_id as homeTeamId',
          'games.away_team_id as awayTeamId'
        ])
        .where('videos.id', '=', videoId)
        .executeTakeFirst()
      if (video == null) throw notFound()

      // Every camera that produced this video, so the person who owns one can
      // delete it and so a running one can stop this before it starts.
      const cameras = await db
        .selectFrom('live_streams')
        .select(['user_id'])
        .where('video_id', '=', videoId)
        .execute()

      const scopes = await adminScopes(db, actor.userId, actor.isAdmin)
      const runsTheGame =
        scopes.isAdmin ||
        (video.homeTeamId != null && scopes.teamIds.has(video.homeTeamId)) ||
        (video.awayTeamId != null && scopes.teamIds.has(video.awayTeamId))
      const isMine = cameras.some(row => row.user_id === actor.userId)
      // 404 rather than 403: whether a video exists is not something to
      // confirm to somebody who may not touch it.
      if (!runsTheGame && !isMine) throw notFound()

      const { removedFromSpace, restored } = await deleteVideo(
        { db, space, mediaRoot },
        videoId
      )

      setAudit(res.locals, {
        entityType: 'video',
        entityId: videoId,
        before: {
          title: video.title,
          kind: video.kind,
          storage: video.storage,
          gameId: video.gameId
        },
        after: { removedFromSpace, restored }
      })
      res.json({
        id: videoId,
        removedFromSpace,
        // What came back out of hiding because this went.
        restored
      })
    })
  )

  return router
}

/** How long the Space URL a still redirect names stays good for. */
const STILL_URL_TTL_SEC = 60 * 60

/** What the playlist route reads of a video's row. */
interface HlsRow {
  hidden: boolean
  storage: 'peertube' | 'local' | 'spaces'
  spaces_verified_at: Date | null
  space_secret: string | null
}

/** How long the playlist route trusts a row it read, notice or none. */
export const HLS_ROW_TTL_MS = 30_000

/**
 * The rows the playlist route reads, kept per worker: a viewer reloads a
 * live playlist every few seconds, and the row changes a few times a game.
 *
 * An entry lasts until a `live_changes` notice names its video, the feed is
 * back after a gap (`onListening(false)`), or `HLS_ROW_TTL_MS`, whichever
 * comes first. Nothing is kept until the worker's feed exists and is
 * listening, and a read a notice overtook is not kept, so while the feed is
 * up a hidden or deleted video is never served from a row older than its
 * notice. Nothing says when a gap begins, so during one the TTL is the bound:
 * a row read before it can be served for up to `HLS_ROW_TTL_MS`.
 *
 * Expired entries are dropped once every `HLS_ROW_TTL_MS`, so a worker keeps
 * only the videos it served lately, not every one it ever served.
 */
export function hlsRowCache(
  db: Kysely<Database>,
  holder: FeedHolder | undefined,
  now: () => number = Date.now
): {
  get: (videoId: string) => Promise<HlsRow | undefined>
  /** How many rows are kept, expired or not. */
  held: () => number
} {
  const rows = new Map<string, { row: HlsRow; at: number }>()
  let swept = now()
  let listening = false
  /** Moves on every notice, so a read it overtook is not kept. */
  let notices = 0
  holder?.onFill(feed => {
    feed.subscribe('live_changes', {
      onPayload: payload => {
        const named = noticeVideo(payload)
        // A game's notice, or a stream's with no video, names no row here.
        if (named === null) return
        notices++
        // One that cannot be read may name any video.
        if (named === undefined) rows.clear()
        else rows.delete(named)
      },
      onListening: () => {
        // The first time, nothing is held; after a gap, notices went unheard.
        notices++
        rows.clear()
        listening = true
      }
    })
  })
  const read = async (videoId: string): Promise<HlsRow | undefined> =>
    await db
      .selectFrom('videos')
      .select(['hidden', 'storage', 'spaces_verified_at', 'space_secret'])
      .where('id', '=', videoId)
      .executeTakeFirst()
  return {
    held: () => rows.size,
    get: async videoId => {
      if (!listening) return await read(videoId)
      const at = now()
      if (at - swept >= HLS_ROW_TTL_MS) {
        swept = at
        for (const [id, entry] of rows)
          if (at - entry.at >= HLS_ROW_TTL_MS) rows.delete(id)
      }
      const held = rows.get(videoId)
      if (held != null && at - held.at < HLS_ROW_TTL_MS) return held.row
      const before = notices
      const row = await read(videoId)
      // A video that is not there has no notice to come when it is.
      if (row != null && listening && notices === before)
        rows.set(videoId, { row, at })
      else rows.delete(videoId)
      return row
    }
  }
}

/**
 * The video a `live_changes` notice names: its `v`, null when it names none
 * (a game's `g`, or a stream's with no video), undefined when it cannot be
 * read.
 */
function noticeVideo(payload: string | undefined): string | null | undefined {
  if (payload == null) return undefined
  try {
    const value = JSON.parse(payload) as { v?: unknown } | null
    if (typeof value?.v === 'string') return value.v
    return typeof value === 'object' && value != null ? null : undefined
  } catch {
    return undefined
  }
}

/**
 * What the reverse proxy's auth check calls before serving a byte of media.
 *
 * It answers 204 or 403 and nothing else: no body, no database, no file
 * system. The URL the proxy is being asked about arrives in `x-forwarded-uri`.
 */
export function mediaAuthRoute(mediaSecret: string): Router {
  const router = Router()

  router.get('/internal/media-auth', (req, res) => {
    const forwarded = req.header('x-forwarded-uri') ?? req.originalUrl
    const path = forwarded.split('?')[0]
    const result = verifyMediaPath(mediaSecret, path)
    if (!result.ok) {
      res.status(403).end()
      return
    }
    res.status(204).end()
  })

  return router
}

/** The largest `video_wall_anchors.media_ms`: Postgres's `integer`. */
const MAX_MEDIA_MS = 2 ** 31 - 1

/** `?t=` in seconds. Anything that is not a number starts at the beginning. */
function secondsParam(value: unknown): number {
  if (typeof value !== 'string') return 0
  const seconds = Number(value)
  if (!Number.isFinite(seconds) || seconds < 0) return 0
  return seconds
}

/**
 * `afterMs`: a whole number of ms into the video, or absent. No more than a
 * point's `media_ms` can hold, a 32-bit integer, which Postgres would refuse
 * to compare with.
 */
function afterMsParam(value: unknown): number | undefined {
  if (value == null) return undefined
  const ms =
    typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN
  if (!Number.isSafeInteger(ms) || ms > MAX_MEDIA_MS) {
    throw badRequest('afterMs must be a whole number of milliseconds.')
  }
  return ms
}

/** The most angles one `after` may name. */
const MAX_CURSORS = 64

/**
 * `after`: each angle's cursor, `<videoId>:<mediaMs>`, comma-separated, or
 * absent. Each media time as `afterMs` takes it.
 */
function cursorsParam(value: unknown): Map<string, number> {
  const cursors = new Map<string, number>()
  if (value == null || value === '') return cursors
  if (typeof value !== 'string') {
    throw badRequest('after must be videoId:mediaMs pairs.')
  }
  const pairs = value.split(',')
  if (pairs.length > MAX_CURSORS) {
    throw badRequest(`after may name at most ${MAX_CURSORS} videos.`)
  }
  for (const pair of pairs) {
    const match = /^([^:,]+):(\d+)$/.exec(pair)
    const ms = match == null ? NaN : Number(match[2])
    if (match == null || !Number.isSafeInteger(ms) || ms > MAX_MEDIA_MS) {
      throw badRequest('after must be videoId:mediaMs pairs.')
    }
    cursors.set(match[1], ms)
  }
  return cursors
}

function pathParam(value: string | string[] | undefined): string {
  if (typeof value !== 'string' || value === '') throw notFound()
  return value
}
