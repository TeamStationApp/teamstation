import { asObject, asOptional, asString } from 'cleaners'
import { Router } from 'express'
import type { Kysely } from 'kysely'

import { badRequest, gone, notFound, unauthorized } from '../../common/errors'
import { namedTeamIds, OPEN_SIDE_NAME } from '../../common/openSides'
import { canFilm, roleScopes } from '../access'
import { lockKeys } from '../db/advisoryLocks'
import type { Database } from '../db/database'
import { cleanBody } from '../jsonBody'
import {
  cameraLabelOf,
  checkCameraLimits,
  createLiveStream,
  isActiveStream,
  type LiveStreamRow,
  myLiveStreams,
  revealKey,
  setCameraName,
  streamUrlFor
} from '../live/streamKeys'
import type { SpaceSettings } from '../media/spacesHls'
import { setAudit } from '../middleware/withAudit'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import { streamHost } from '../nodeSettings'
import type { LiveSettings } from '../serverConfig'

/**
 * What TS Director asks for once it has picked a game.
 *
 * The list itself is `GET /events?scope=film`. The operator picks a game from
 * that list and the app claims it, which is the whole of choosing a
 * destination: no URL is typed and none is shown. The key comes back to the
 * app and goes in its keychain.
 */

export interface DirectorRouteOptions {
  live: LiveSettings
  sessionSecret: string
  /**
   * What this deployment is called: the host a stream URL names when the
   * node has no ingest host set (`live.ingestHost`).
   */
  host: string
  space?: SpaceSettings
  /** What a camera claimed by a Director is called in the list. */
  deviceLabel?: string
}

/**
 * The key, or a sentence an operator at a field can act on.
 *
 * An unreadable seal means the server's secret changed under a key that was
 * already issued. The Director cannot rotate it — that is done on the website —
 * so the message has to say where to go.
 */
function readKey(sessionSecret: string, row: LiveStreamRow): string {
  try {
    return revealKey(sessionSecret, row)
  } catch {
    throw badRequest(
      'This game’s stream key cannot be read any more. Rotate it on the website.'
    )
  }
}

const asClaim = asObject({ cameraName: asOptional(asString) })

/** What an installed Director whose camera was deleted is told, with `410`. */
export const DELETED_DIRECTOR_CAMERA =
  'This camera was ended and deleted on TeamStation, so it stays off the air.'

/**
 * The stream the legacy claim route resolves among this account's streams on
 * a game, oldest active first, as `liveStreamsFor` lists them: one it has
 * returned before (`director_claimed`) or, failing that, an active
 * device-less one nobody has published on yet.
 *
 * Never a device-less stream somebody has published on that this route did
 * not return: that is a stream made on the website for streaming software, and
 * its key is the coach's encoder's. Handed to an installed Director it put two
 * encoders on one key, and the claimed flag then let a phone adopt it. A
 * stream nobody has published on has no encoder to collide with, and once it
 * is returned it is the Director's. One that has ended can publish nothing,
 * and no Director holds it, so it is passed over.
 *
 * A stream this route has returned is its own even once ended. An installed
 * build claims on every redial, and this route cannot tell that from a start:
 * answering with the ended key is what keeps an ended camera off the air.
 * Builds that ask by device say which they mean (`requestDeviceStream`).
 *
 * The same holds once its owner has deleted it, which takes it out of `mine`:
 * `deleted` then, ahead of the fallback, and the claim answers `410` rather
 * than making a camera the next redial would put on the air. Installed builds
 * keep the address they hold when a claim fails on a redial, which is the
 * deleted camera's own dead key, and show the sentence when somebody picks
 * the game.
 */
async function directorsStream(
  db: Kysely<Database>,
  gameId: string,
  userId: string,
  mine: LiveStreamRow[]
): Promise<LiveStreamRow | 'deleted' | undefined> {
  const deviceLess = mine.filter(row => row.deviceId == null)
  const claimed = deviceLess.find(row => row.directorClaimed)
  if (claimed != null) return claimed
  const deleted = await db
    .selectFrom('live_streams')
    .select('id')
    .where('game_id', '=', gameId)
    .where('user_id', '=', userId)
    .where('device_id', 'is', null)
    .where('director_claimed', '=', true)
    .where('discarded_at', 'is not', null)
    .executeTakeFirst()
  if (deleted != null) return 'deleted'
  if (deviceLess.length === 0) return undefined
  const candidates = deviceLess
    .filter(row => isActiveStream(row))
    .map(row => row.id)
  if (candidates.length === 0) return undefined
  const unused = await db
    .selectFrom('live_streams')
    .select('id')
    .where('id', 'in', candidates)
    .where('first_published_at', 'is', null)
    .execute()
  const ids = new Set(unused.map(row => row.id))
  return deviceLess.find(row => ids.has(row.id))
}

export function directorRoutes(
  db: Kysely<Database>,
  options: DirectorRouteOptions
): Router {
  const router = Router()

  /**
   * Taking a game: the app gets the URL for it, key and all, and the operator
   * never sees either. Asked for again — a reinstall, a second Director — it
   * answers with the same key rather than minting another, because two keys on
   * one game means the second silently takes the first one's place.
   */
  router.post(
    '/director/events/:gameId/claim',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)

      // An open side joins no team: it is TBD and films for nobody.
      const game = await db
        .selectFrom('games')
        .leftJoin('teams as home', 'home.id', 'games.home_team_id')
        .leftJoin('teams as away', 'away.id', 'games.away_team_id')
        .select([
          'games.id as id',
          'games.start_at as startAt',
          'games.home_team_id as homeTeamId',
          'games.away_team_id as awayTeamId',
          'home.name as homeTeamName',
          'away.name as awayTeamName'
        ])
        .where('games.id', '=', gameId)
        .executeTakeFirst()
      if (game == null) throw notFound()

      const scopes = await roleScopes(db, actor.userId, actor.isAdmin)
      const teamId = namedTeamIds(game.homeTeamId, game.awayTeamId).find(id =>
        canFilm(scopes, id)
      )
      if (teamId == null) throw notFound()
      if (!options.live.enabled) {
        // Said here rather than at the ingest: a Director that has been handed
        // a URL will dial it at the first pitch and hear nothing back.
        throw badRequest('Live streaming is switched off on this server.')
      }

      // Refused before any row is written, so a too-long name or one that
      // contains the angle separator leaves a stored name as it was.
      const claim = cleanBody(asClaim, req.body ?? {})
      const cameraName = cameraLabelOf(claim.cameraName) ?? undefined

      // Taking a game twice is the ordinary case, not the exception: the same
      // Director claims it again on every redial. It gets **its own account's**
      // camera — its oldest active one that no device holds, and that
      // streaming software is not using (`directorsStream`) — so a second
      // Director signed in as somebody else is a second camera on the game
      // rather than a second publisher turned away from the same key. A
      // phone's stream, or the new Director build's, is never returned or
      // renamed here: those are asked for by device.
      //
      // Under the game's lock, so a claim and a device's request cannot both
      // take the same slot.
      const claimed = await db.transaction().execute(async trx => {
        await lockKeys(trx, [`liveStreams:${game.id}`])
        const mine = await myLiveStreams(trx, game.id, actor.userId)
        const existing = await directorsStream(trx, game.id, actor.userId, mine)
        if (existing === 'deleted') throw gone(DELETED_DIRECTOR_CAMERA)
        if (existing != null) {
          return {
            row: existing,
            key: readKey(options.sessionSecret, existing)
          }
        }
        const slot = await checkCameraLimits(trx, game.id, actor.userId)
        const created = await createLiveStream(trx, {
          gameId: game.id,
          teamId,
          startAt: new Date(game.startAt),
          userId: actor.userId,
          slot,
          label: cameraName ?? options.deviceLabel,
          live: options.live,
          sessionSecret: options.sessionSecret,
          videoTitle: `${game.awayTeamName ?? OPEN_SIDE_NAME} at ${game.homeTeamName ?? OPEN_SIDE_NAME}`,
          directorClaimed: true
        })
        const { key, ...row } = created
        return { row, key }
      })
      // Every stream this route returns is one an installed Director holds,
      // which is what lets a device updating mid-game adopt it. The only one
      // not yet marked is one nobody had published on.
      if (!claimed.row.directorClaimed) {
        await db
          .updateTable('live_streams')
          .set({ director_claimed: true, updated_at: new Date() })
          .where('id', '=', claimed.row.id)
          .execute()
      }
      // A later claim with no name, including `{ "cameraName": "" }`, leaves
      // a name already stored. Clearing stays the live-stream PATCH.
      if (cameraName != null) {
        await setCameraName(db, claimed.row.id, cameraName)
      }

      const row = claimed.row
      const key = claimed.key
      setAudit(res.locals, { entityType: 'liveStream', entityId: row.id })
      res.json({
        gameId: game.id,
        url: streamUrlFor(
          options.live,
          await streamHost(db, options.host),
          key
        ),
        opensAt: row.opensAt.toISOString(),
        closesAt: row.closesAt?.toISOString() ?? null
      })
    })
  )

  /**
   * What this Director's own camera on a game is doing, and why it is not.
   *
   * Asked when a publish fails. The ingest writes the reason on the row — the
   * key is not open, the codec is wrong, there is no room on the disk — and
   * that sentence is far better than the socket's, which can only say that a
   * connection closed.
   *
   * Its own camera only: the one the claim resolves (`directorsStream`).
   */
  router.get(
    '/director/events/:gameId/stream',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      const mine = await directorsStream(
        db,
        gameId,
        actor.userId,
        await myLiveStreams(db, gameId, actor.userId)
      )
      if (mine == null || mine === 'deleted') throw notFound()
      res.json({
        gameId,
        state: mine.state,
        lastError: mine.lastError
      })
    })
  )

  return router
}

function pathParam(value: string | string[] | undefined): string {
  if (typeof value !== 'string' || value === '') throw notFound()
  return value
}
