import { Router } from 'express'
import type { Kysely } from 'kysely'

import type { DivisionGame } from '../../common/api'
import { notFound, unauthorized, unavailable } from '../../common/errors'
import { adminScopes, roleScopes, visibleScopes } from '../access'
import type { Database } from '../db/database'
import {
  eventWindow,
  parseEventListQuery,
  schedulePageAsk
} from '../events/eventListQuery'
import {
  accessibleVideoGames,
  hasVideoFilter,
  videoCollectionFilter
} from '../events/videoCollections'
import { opponentFixed, scoredInTeamStation } from '../games/opponentFixed'
import { imageUrl } from '../media/imageUrls'
import type { MediaContext } from '../media/mediaContext'
import { posterSecond, posterUrl } from '../media/posters'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import {
  type ScheduleFilter,
  scheduleOf,
  schedulePage,
  type ScheduleRow
} from './divisions'

/**
 * Every game list is this one route.
 *
 * `scope=visible` is what the schedule shows. `scope=run` is the games this
 * account may score. `scope=film` is the games it may film. Division, time,
 * and the scoreboard being open are query parameters on the same URL.
 */

/** Two hours after the start the board stays open only while its key does. */
const SCOREBOARD_OPEN_MS = 2 * 3_600_000

export interface EventListStore {
  now: () => number
  exists: (gameId: string) => Promise<boolean>
}

export interface EventListItem extends DivisionGame {
  gameId: string
  homeLogoUrl: string | null
  awayLogoUrl: string | null
  liveState: 'none' | 'idle' | 'publishing' | 'ended'
  /** A schedule can never change this game's opponent (`opponentFixed`). */
  opponentFixed: boolean
}

/**
 * A game's cameras, folded into one state.
 *
 * Four cameras are still one row: if any is publishing the game is on.
 */
function liveStateOf(
  streams: Array<{ state: string }>
): EventListItem['liveState'] {
  if (streams.length === 0) return 'none'
  if (streams.some(one => one.state === 'publishing')) return 'publishing'
  if (streams.some(one => one.state === 'idle')) return 'idle'
  return 'ended'
}

/**
 * Open from the moment the game exists until two hours after the start, and
 * after that for as long as its key is still there. A cancelled game is not.
 */
function boardStillOpen(
  game: { startAt: string | null; status: string },
  keyExists: boolean,
  nowMs: number
): boolean {
  if (game.status === 'cancelled') return false
  const start = game.startAt == null ? Number.NaN : Date.parse(game.startAt)
  return keyExists || nowMs < start + SCOREBOARD_OPEN_MS
}

function scoreboardAway(error: unknown): boolean {
  return error instanceof Error && error.name === 'ScoreboardUnavailable'
}

/** Schedule rows as `GET /events` lists them, with their streams' state. */
export async function eventListItems(
  db: Kysely<Database>,
  media: MediaContext,
  rows: ScheduleRow[]
): Promise<EventListItem[]> {
  const streams =
    rows.length === 0
      ? []
      : await db
          .selectFrom('live_streams')
          .select(['game_id as gameId', 'user_id as userId', 'state'])
          .where(
            'game_id',
            'in',
            rows.map(row => row.id)
          )
          .where('state', '<>', 'revoked')
          .where('discarded_at', 'is', null)
          .execute()
  const scored = await scoredInTeamStation(
    db,
    rows.map(row => row.id)
  )

  return rows.map(row => {
    const { homeLogoPath, awayLogoPath, ...game } = row
    const onThisGame = streams.filter(one => one.gameId === row.id)
    return {
      ...game,
      officialResult: game.officialResult ?? null,
      gameId: game.id,
      homeLogoUrl: imageUrl(media.space, homeLogoPath),
      awayLogoUrl: imageUrl(media.space, awayLogoPath),
      liveState: liveStateOf(onThisGame),
      opponentFixed: opponentFixed(game, scored.has(game.id))
    }
  })
}

export function eventListRoutes(
  db: Kysely<Database>,
  media: MediaContext,
  options: { store?: EventListStore } = {}
): Router {
  const router = Router()

  router.get(
    '/events',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      // A paged list's `hasVideo` is one of its filters, read below with the
      // rest; on its own it asks for the video collection.
      if (req.query.paged === undefined && hasVideoFilter(req.query)) {
        const filter = videoCollectionFilter(req.query)
        const videos = await accessibleVideoGames(db, actor, filter)
        const metadata = new Map(videos.map(video => [video.gameId, video]))
        const games = await scheduleOf(db, media, {
          actor,
          gamesOnly: true,
          publishedOnly: true,
          gameIds: videos.map(video => video.gameId)
        })
        const listed = games
          .filter(game =>
            `${game.awayTeamName} ${game.homeTeamName}`
              .toLowerCase()
              .includes(filter.q.toLowerCase())
          )
          .sort((a, b) => {
            const left =
              filter.sort === 'upload'
                ? metadata.get(a.id)!.uploadedAt.getTime()
                : a.startAt == null
                  ? 0
                  : Date.parse(a.startAt)
            const right =
              filter.sort === 'upload'
                ? metadata.get(b.id)!.uploadedAt.getTime()
                : b.startAt == null
                  ? 0
                  : Date.parse(b.startAt)
            return right === left ? a.id.localeCompare(b.id) : right - left
          })
          .slice(filter.offset, filter.offset + filter.limit)
        res.json(
          (await eventListItems(db, media, listed)).map(game => {
            const video = metadata.get(game.id)!
            return {
              ...game,
              latestVideoId: video.videoId,
              latestVideoAt: video.uploadedAt.toISOString(),
              posterUrl: posterUrl(
                media,
                video.videoId,
                posterSecond(video.durationSec)
              )
            }
          })
        )
        return
      }
      const parsed = parseEventListQuery(req.query)
      const now = new Date()
      const window = eventWindow(parsed, now)

      const scoped = await (async (): Promise<ScheduleFilter> => {
        if (parsed.scope === 'run') {
          return { run: await adminScopes(db, actor.userId, actor.isAdmin) }
        }
        if (parsed.scope === 'film') {
          const scopes = await roleScopes(db, actor.userId, actor.isAdmin)
          return {
            film: {
              teamIds: scopes.videographer.teamIds,
              isAdmin: scopes.isAdmin
            }
          }
        }
        const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
        if (parsed.divisionIds != null && !scopes.isAdmin) {
          for (const divisionId of parsed.divisionIds) {
            if (!scopes.divisionIds.has(divisionId)) throw notFound()
          }
        }
        return { visible: scopes }
      })()
      const filter: ScheduleFilter = {
        ...scoped,
        actor,
        publishedOnly: parsed.scoreboardOpen,
        divisionIds: parsed.divisionIds,
        externalIds: parsed.externalIds,
        played: window.played,
        since: window.since,
        until: window.until,
        untilInclusive: window.untilInclusive,
        upcoming: window.upcoming,
        past: window.past,
        future: window.future,
        now,
        order: window.order,
        omitCancelled: window.omitCancelled,
        hasVideo: parsed.hasVideo,
        // A closed board must not consume a slot, so the limit waits.
        limit: parsed.scoreboardOpen ? undefined : parsed.limit
      }

      if (parsed.paged) {
        const page = await schedulePage(
          db,
          media,
          filter,
          schedulePageAsk(parsed, now)
        )
        res.json({
          ...page,
          items: await eventListItems(db, media, page.items)
        })
        return
      }

      const rows = await scheduleOf(db, media, filter)
      let listed = rows
      if (parsed.scoreboardOpen) {
        const store = options.store
        if (store == null) throw unavailable('The scoreboard is unavailable')
        try {
          const nowMs = store.now()
          const open: ScheduleRow[] = []
          for (const row of rows) {
            if (parsed.limit != null && open.length >= parsed.limit) break
            if (boardStillOpen(row, await store.exists(row.id), nowMs)) {
              open.push(row)
            }
          }
          listed = open
        } catch (error) {
          if (scoreboardAway(error)) {
            throw unavailable('The scoreboard is unavailable')
          }
          throw error
        }
      }

      res.json(await eventListItems(db, media, listed))
    })
  )

  return router
}
