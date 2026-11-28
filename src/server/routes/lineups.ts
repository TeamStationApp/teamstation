import { isDeepStrictEqual } from 'node:util'

import { asArray, asObject, asOptional, asString } from 'cleaners'
import { Router } from 'express'
import type { Kysely, Transaction } from 'kysely'

import {
  asSaveLineupsBody,
  asUnrosterBody,
  type DjBatter,
  type DjGame,
  type DjSide,
  type RosterEntry,
  type SaveLineupsBody
} from '../../common/api'
import { asLiteral } from '../../common/asLiteral'
import { atBatFromCurrentPlay } from '../../common/djAtBat'
import {
  badRequest,
  conflict,
  forbidden,
  type HttpError,
  notFound,
  unauthorized
} from '../../common/errors'
import { asExternalIdAt } from '../../common/externalIds'
import {
  asPostEventsBody,
  type CurrentPlay,
  type GumboPlay
} from '../../common/gumboPlay'
import {
  asPlayerSettingsName,
  asRosterPlayerBody
} from '../../common/playerSettings'
import type { Problem, ScoringAction } from '../../common/scoring/actions'
import { addPlayer, pitchThrown } from '../../common/scoring/lineup'
import {
  type Lineup,
  NO_DEFAULT_LINEUP,
  placeholderSidesOf
} from '../../common/scoring/lineupHistory'
import {
  latestLineupChanges,
  olderThan
} from '../../common/scoring/lineupTimes'
import {
  appearedIn,
  reconcileRoster
} from '../../common/scoring/rosterAvailability'
import { awaitingResult } from '../../common/scoring/rules'
import {
  type EventStore,
  ScoringSession,
  type SessionContext,
  type StoredGame
} from '../../common/scoring/session'
import { startingSetup, teamsOf } from '../../common/scoring/startingSetup'
import {
  type GameSetup,
  type GameState,
  type Position,
  POSITIONS,
  setupOf,
  type Side
} from '../../common/scoring/state'
import { SCORING_FEATURE_HEADER } from '../../common/scoring/teamRecord'
import { asGumboId, asUserId } from '../../common/userId'
import {
  canCoach,
  canKeepSongs,
  canManageRoster,
  canSeeGame,
  canSeeTeam,
  lineupTeams,
  roleScopes,
  visibleScopes
} from '../access'
import type { ValkeyCache } from '../cache/valkeyCache'
import type { Database } from '../db/database'
import {
  type Answer,
  answerOnce,
  type ClaimKey,
  idempotentCallOf
} from '../db/syncIdempotency'
import { atBatOf } from '../events/atBatInProgress'
import { postGamePlays, readPlays } from '../events/postPlays'
import { requireVisibleGame } from '../events/requireVisibleGame'
import {
  gameLineups,
  lineupsAnswer,
  resolvedDefaultOf,
  storedLineupsDigest,
  type TeamSideLineups
} from '../events/teamLineups'
import { ensureExternalGuests } from '../games/externalGuests'
import { fenceDistanceFor, gameHasPlays } from '../games/fenceDistance'
import {
  addExistingGuest,
  createGuestPlayer,
  type ExistingGuest,
  type GuestRenamed,
  renameGuestPlayer
} from '../games/guestPlayers'
import { requireNamedSides } from '../games/namedSides'
import {
  type FilledSides,
  filledTeamId,
  fillSeenOpenSides,
  namedSideMay,
  requireFilled,
  withOpenSidesFilled,
  withVisibleOpenSidesFilled
} from '../games/openSides'
import {
  type GameAvailability,
  gameAvailability
} from '../games/rosterAvailability'
import { setRostered, unrosteredNow } from '../games/unroster'
import { publicNames } from '../groups/playerNamePrivacy'
import { realClock } from '../groups/requests'
import { cleanBody } from '../jsonBody'
import { setAudit, skipAudit } from '../middleware/withAudit'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import { scoringUsers } from '../scoring/gumboIds'
import { resolveScoringGame } from '../scoring/openRow'
import { contextOf } from '../scoring/replayContext'
import { type Reader, readerOf } from '../users/readerNames'
import { tellGameWritten, tellGameWrittenOnCommit } from './gameWritten'
import { teamWalkUpSongs } from './walkUpSongs'

type Trx = Kysely<Database>

export interface LineupRouteOptions {
  /**
   * Called with the game's id once a lineup save has committed, as
   * `eventRoutes`' hook is, so the game's scoreboard follows a coach's change.
   * Fire and forget: whatever it throws is logged and never fails the save.
   */
  onGameWritten?: (gameId: string) => void
  /**
   * Called each time a save has replayed the game, just before it writes:
   * where a test posts a scorer's play, as one arriving mid-save would.
   */
  beforeSave?: (gameId: string) => Promise<void>
  /**
   * Where a save's live post, and an unroster's, leaves the game socket's
   * frame of its edits.
   */
  cache?: ValkeyCache
  /**
   * Called once a save has committed, before its answer is read: where a test
   * saves another device's change, as one landing in between would.
   */
  afterSave?: (gameId: string) => Promise<void>
}

/** How many times a save replays a game that changed under it. */
const SAVE_ATTEMPTS = 3

/**
 * Lineups, read back out of what TeamStation stores.
 *
 * `PUT /games/:gameId/guest-players/:userId` corrects a game-only player's
 * name, `{ firstName, lastName }`, on his account (`renameGuestPlayer`), for
 * a caller who may save the lineup of the guest's side. A lineup save never
 * renames a guest: his name is his account's.
 *
 * `GET /teams/:teamId/default-lineup` is the team's default lineup: the
 * starting lineup of the last game scored here that began with a different
 * one, with that game's id and when it was taken, or all three null. It
 * needs somebody who can see the team.
 *
 * `GET /games/:gameId/lineups` is each side's lineups in the game: the one it
 * began with (null until the game has begun), every substitution the stored
 * plays announce, and the lineup as it stands now, including a change not
 * announced yet, with the `digest` the game keeps of them. A game
 * TeamStation did not score, or whose record no longer replays, has only its
 * announced changes. It needs somebody who can see the game; anybody else
 * gets 404.
 *
 * `POST /games/:gameId/lineups` saves one side's players, batting order and
 * defence (`SaveLineupsBody`), as its coach, an assistant or a scorekeeper of
 * either team sets them; anybody else who can see the game gets 403. The game is
 * replayed as the scoring screen replays it, the side's lineup is applied as
 * a scorer's roster change, and only what that changes is posted, through
 * `postGamePlays`, as a scorer's save is. The other side is never read from
 * the body, so it cannot change. A change the game refuses is 409 when it
 * cannot be made now (a play to finish, a game over) and 400 when it cannot
 * be made at all. A game that changes while the save replays it is replayed
 * again, up to three times, and then answers 409. A save before the game
 * begins does not start it. A game with no record yet opens as the scoring
 * screen of the one saving opens it: each team's default lineup arranges its
 * side only when he may see that team, else its roster order does. The
 * answer is the lineups as `GET` reads them, with the digest the save itself
 * left, read as it was written (or the one it found, when it changed
 * nothing), so a later save is never taken for this one.
 *
 * `GET /games/:gameId/dj` is what DJ Game lists: each side's batters in
 * order, with their walk-up songs on that team. The order is the game's own
 * lineup as it stands once TeamStation has a record of it (`'lineup'`), the
 * team's default before that (`'default'`), and otherwise the team's players
 * by jersey number, then name (`'roster'`). `canEditWalkUp` says whether the
 * caller keeps that team's songs. Game lineups share game visibility;
 * defaults and rosters require team visibility.
 */
export function lineupRoutes(
  db: Kysely<Database>,
  options: LineupRouteOptions = {}
): Router {
  const router = Router()

  router.put(
    '/games/:gameId/unroster',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      const body = cleanBody(asUnrosterBody, req.body)
      // A game with an open side is given its TBD placeholders first, in the
      // write's transaction. A coach of the named side, who may change its
      // availability, fills it by changing it, as by saving its lineup.
      const answer = await withVisibleOpenSidesFilled(
        db,
        actor,
        gameId,
        req.get(SCORING_FEATURE_HEADER),
        async db => {
          // Once for each request key, claimed in the write's transaction: a
          // late copy of a send the phone gave up on writes nothing, and is
          // answered the lists as they stand now, which the phone keeps as
          // the server's, not as they stood when the first was answered.
          let wrote = false
          const answer = await answerOnce(
            db,
            idempotentCallOf(req, actor.userId),
            {
              write: async claim => {
                const result = await setRostered(
                  db,
                  actor,
                  gameId,
                  body,
                  options.cache,
                  async trx => {
                    await claim?.(trx, { status: 200 })
                  }
                )
                wrote = true
                return { status: 200, body: result }
              },
              rebuild: async () => ({
                status: 200,
                body: await unrosteredNow(db, gameId)
              }),
              keepsAnswer: false
            }
          )
          if (wrote)
            await tellGameWrittenOnCommit(db, options.onGameWritten, gameId)
          return answer
        },
        namedSideMay(body.side, canCoach)
      )
      res.status(answer.status).json(answer.body)
    })
  )

  router.post(
    '/games/:gameId/guest-players',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      const side = cleanBody(asLiteral('away', 'home'), req.body?.side)
      const asked = cleanBody(
        (raw: unknown) => asRosterPlayerBody(raw, ['side', 'teamId']),
        req.body
      )
      const askedTeamId =
        req.body?.teamId == null
          ? undefined
          : cleanBody(asString, req.body.teamId)
      // Once for each request key: a phone's queue that gave up on a send
      // on a stalled link sends it again under the same key, and the first
      // may still land. The key is claimed in the write's own transaction,
      // so the second waits for it and is answered what it made.
      const answerOf = (added: ExistingGuest): Answer =>
        added.kind === 'pending'
          ? { status: 202, body: { pending: { requestId: added.requestId } } }
          : {
              status: 201,
              body: {
                ...added.entry,
                ...(added.requestId == null
                  ? {}
                  : {
                      notice: { requestId: added.requestId, told: added.told }
                    })
              }
            }
      // A game with an open side is given its TBD placeholders first, in the
      // write's transaction. Its caller read the open side as `''`: that is
      // the team this call gave it.
      const answer = await withVisibleOpenSidesFilled(
        db,
        actor,
        gameId,
        req.get(SCORING_FEATURE_HEADER),
        async (db, filled) => {
          const teamId =
            askedTeamId == null
              ? undefined
              : filledTeamId(askedTeamId, side, filled)
          return await answerOnce(db, idempotentCallOf(req, actor.userId), {
            write: async claim => {
              const claimed = async (
                trx: Transaction<Database>,
                answer: Answer
              ): Promise<void> => {
                await claim?.(trx, { answer })
              }
              if ('existing' in asked) {
                // An existing player for this game only: at once with a notice
                // to their side, or, after one was rejected, as a request they
                // accept.
                let answer: Answer | undefined
                await addExistingGuest(
                  db,
                  actor,
                  gameId,
                  side,
                  asked.existing,
                  teamId,
                  undefined,
                  async (trx, added) => {
                    answer = answerOf(added)
                    await claimed(trx, answer)
                  }
                )
                return answer!
              }
              let answer: Answer | undefined
              await createGuestPlayer(
                db,
                actor,
                gameId,
                side,
                asked.player,
                teamId,
                async (trx, entry) => {
                  answer = { status: 201, body: entry }
                  await claimed(trx, answer)
                }
              )
              return answer!
            },
            // Each write stores its answer as it claims its key.
            rebuild: async () => {
              throw conflict('The player was added; open the game again')
            }
          })
        },
        // A roster manager of the named side, who may add its guest, fills
        // it by adding one, as by saving its lineup.
        namedSideMay(side, canManageRoster)
      )
      res.status(answer.status).json(answer.body)
    })
  )

  // An outside scorer's players with no account: one guest each, made once
  // under the scorer's id for them and reused for every game they play.
  router.post(
    '/games/:gameId/guests/external',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      const body = cleanBody(asExternalGuestsBody, req.body)
      // A game with an open side is given its TBD placeholders first, in the
      // write's transaction.
      const guests = await withVisibleOpenSidesFilled(
        db,
        actor,
        gameId,
        req.get(SCORING_FEATURE_HEADER),
        async db => await ensureExternalGuests(db, actor, gameId, body.guests),
        // A roster manager of the named side fills it by seating that side's
        // guests, and only that side's.
        (roles, game) =>
          body.guests.length > 0 &&
          body.guests.every(guest =>
            namedSideMay(guest.side, canManageRoster)(roles, game)
          )
      )
      res.json({ guests })
    })
  )

  router.put(
    '/games/:gameId/guest-players/:userId',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      const userId = userIdParam(req.params.userId)
      const name = cleanBody(asPlayerSettingsName, req.body)
      // Once for each request key, claimed in the write's transaction: a
      // late copy of a send the phone gave up on writes nothing. A game with
      // an open side is given its TBD placeholders first, in that
      // transaction; the game is told of the rename once it commits, below.
      let renamed: GuestRenamed | undefined
      const answer = await withVisibleOpenSidesFilled(
        db,
        actor,
        gameId,
        req.get(SCORING_FEATURE_HEADER),
        async db =>
          await answerOnce(db, idempotentCallOf(req, actor.userId), {
            write: async claim => {
              renamed = await renameGuestPlayer(
                db,
                actor,
                gameId,
                userId,
                name,
                async (trx, done) => {
                  await claim?.(trx, {
                    answer: { status: 200, body: done.entry }
                  })
                }
              )
              return { status: 200, body: renamed.entry }
            },
            rebuild: async () => {
              throw conflict('The player was renamed; open the game again')
            }
          })
      )
      // A name the account already has, or a key already answered, changed
      // nothing to audit or tell.
      const done = renamed
      if (done?.changed !== true) {
        skipAudit(res.locals)
        res.status(answer.status).json(answer.body)
        return
      }
      setAudit(res.locals, {
        entityType: 'user',
        entityId: userId,
        before: done.before,
        after: {
          firstName: name.firstName,
          lastName: name.lastName,
          displayName: done.entry.shortName
        }
      })
      res.json(done.entry)
      tellGameWritten(options.onGameWritten, gameId)
    })
  )

  router.get(
    '/teams/:teamId/default-lineup',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const teamId = pathParam(req.params.teamId)
      const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
      if (!canSeeTeam(scopes, teamId)) throw notFound()
      const team = await db
        .selectFrom('teams')
        .select('default_lineup')
        .where('id', '=', teamId)
        .executeTakeFirst()
      if (team == null) throw notFound()
      res.json(
        (await resolvedDefaultOf(db, teamId, team.default_lineup, {
          reader: readerOf(actor)
        })) ?? NO_DEFAULT_LINEUP
      )
    })
  )

  router.get(
    '/games/:gameId/lineups',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      const game = await db
        .selectFrom('games')
        .select([
          'home_team_id',
          'away_team_id',
          'division_id',
          'currentPlay',
          'pregame',
          'lineups_digest',
          'play_generation',
          'guests',
          'unrostered'
        ])
        .where('id', '=', gameId)
        .executeTakeFirst()
      if (game == null) throw notFound()
      const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
      if (
        !canSeeGame(scopes, {
          homeTeamId: game.home_team_id,
          awayTeamId: game.away_team_id,
          divisionId: game.division_id
        })
      )
        throw notFound()
      res.json(await lineupsAnswer(db, { id: gameId, ...game }))
    })
  )

  router.post(
    '/games/:gameId/lineups',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      const body = cleanBody(asSaveLineupsBody, req.body)
      // The save, on the game as filled, in the transaction that filled it.
      const saveLineupsOf = async (
        db: Kysely<Database>,
        filled: FilledSides | undefined
      ): Promise<Answer> => {
        // The side's coach or assistant, or a scorekeeper of either team. Asked before
        // the game is replayed, so a save with nothing to change is refused
        // too, and again on the locked row the save is written against.
        const mayPost = async (
          reader: Trx,
          game: { home_team_id: string; away_team_id: string }
        ): Promise<void> => {
          const roles = await roleScopes(reader, actor.userId, actor.isAdmin)
          const teamId =
            body.side === 'home' ? game.home_team_id : game.away_team_id
          if (!lineupTeams(roles, game).includes(teamId))
            throw forbidden(
              "Only the team's coach, an assistant or a scorekeeper may save its lineup"
            )
        }
        const teams = await db
          .selectFrom('games')
          .select(['home_team_id', 'away_team_id'])
          .where('id', '=', gameId)
          .executeTakeFirst()
        if (teams == null) throw notFound()
        await mayPost(db, requireNamedSides(teams))
        // A team's default lineup is only for somebody who may see the team.
        const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
        const sees = (teamId: string): boolean => canSeeTeam(scopes, teamId)
        // Both sides as they stand, with the digest the save left.
        const answerFor = async (digest: string): Promise<Answer> => {
          const game = await db
            .selectFrom('games')
            .select([
              'home_team_id',
              'away_team_id',
              'currentPlay',
              'pregame',
              'lineups_digest',
              'play_generation',
              'guests',
              'unrostered'
            ])
            .where('id', '=', gameId)
            .executeTakeFirstOrThrow()
          return {
            status: 200,
            body: {
              ...(await lineupsAnswer(db, { id: gameId, ...game })),
              digest
            }
          }
        }
        return await answerOnce(db, idempotentCallOf(req, actor.userId), {
          write: async claim => {
            // Asked here, once the request's key is known to be new: a save
            // sent again after its answer was lost finds its own fill.
            if (body.openSides != null) requireFilled(body.openSides, filled)
            let saved: SideSaved | undefined
            for (let attempt = 0; ; attempt++) {
              if (attempt === SAVE_ATTEMPTS)
                // Nothing is wrong with the save: sent again, it goes.
                throw conflict('The game changed while saving; try again', {
                  retry: true
                })
              const outcome = await saveSide(
                db,
                gameId,
                body,
                mayPost,
                sees,
                options,
                claim
              )
              if (outcome.outcome === 'moved') continue
              saved = outcome
              break
            }
            if (saved.outcome === 'saved') {
              await options.afterSave?.(gameId)
              await tellGameWrittenOnCommit(db, options.onGameWritten, gameId)
            }
            return await answerFor(saved.digest)
          },
          // The side was saved and its answer never stored: read it again.
          rebuild: async held => await answerFor(held.resultId!)
        })
      }
      await requireVisibleGame(db, actor.userId, actor.isAdmin, gameId)
      const features = req.get(SCORING_FEATURE_HEADER)
      // A game with an open side is given its TBD placeholders first, in the
      // save's transaction, and the save runs on the filled game: a save
      // refused (a lineup without every available player, a stale base)
      // takes the placeholders back with it, and the game stays open.
      // Whoever may save the named side's lineup, a coach of it among them,
      // fills it by saving that lineup. A save that names the sides it read
      // open goes only if it is the one to fill them (`requireFilled`).
      const answer = await withOpenSidesFilled(
        db,
        gameId,
        async trx =>
          await fillSeenOpenSides(
            trx,
            gameId,
            actor,
            realClock,
            features,
            (roles, game) =>
              namedSideMay(body.side, (roles, teamId) =>
                lineupTeams(roles, game).includes(teamId)
              )(roles, game)
          ),
        async (db, filled) => await saveLineupsOf(db, filled)
      )
      res.status(answer.status).json(answer.body)
    })
  )

  router.get(
    '/games/:gameId/dj',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      const game = await db
        .selectFrom('games')
        .select([
          'home_team_id',
          'away_team_id',
          'division_id',
          'currentPlay',
          'pregame'
        ])
        .where('id', '=', gameId)
        .executeTakeFirst()
      if (game == null) throw notFound()
      const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
      if (
        !canSeeGame(scopes, {
          homeTeamId: game.home_team_id,
          awayTeamId: game.away_team_id,
          divisionId: game.division_id
        })
      )
        throw notFound()
      const roles = await roleScopes(db, actor.userId, actor.isAdmin)
      const reader = readerOf(actor)
      const lineups = await gameLineups(
        db,
        {
          id: gameId,
          home_team_id: game.home_team_id,
          away_team_id: game.away_team_id,
          currentPlay: game.currentPlay,
          pregame: game.pregame
        },
        { reader }
      )
      const side = async (which: Side): Promise<DjSide> => {
        const read = lineups[which]
        return {
          teamId: read.teamId,
          teamName: read.teamName,
          canEditWalkUp: canKeepSongs(roles, read.teamId),
          ...(await djBatters(
            db,
            read,
            canSeeTeam(scopes, read.teamId),
            reader
          ))
        }
      }
      // Before the first pitch no at-bat is stored: the away leadoff is up.
      // Once a play is stored the pregame lineups are no at-bat.
      const pregameOnly =
        game.currentPlay == null &&
        atBatOf(game, await gameHasPlays(db, gameId)) != null
      const scoringAtBat =
        atBatFromCurrentPlay(game.currentPlay) ??
        (pregameOnly
          ? {
              side: 'away' as const,
              gumboId: lineups.away.current?.batters[0]?.gumboId ?? null
            }
          : null)
      const atBatUser =
        scoringAtBat?.gumboId == null
          ? null
          : (await scoringUsers(db, [scoringAtBat.gumboId])).get(
              scoringAtBat.gumboId
            )!
      const answer: DjGame = {
        away: await side('away'),
        home: await side('home'),
        atBat:
          scoringAtBat == null
            ? null
            : { side: scoringAtBat.side, userId: atBatUser }
      }
      res.json(answer)
    })
  )

  return router
}

/** A game that changed between its replay and its save, which tries again. */
class GameMoved extends Error {
  constructor() {
    super('The game changed while saving')
  }
}

/** A save older than a change of the same side already stored. */
export const NEWER_LINEUP =
  'This lineup was changed later on another device; that change stands.'

/** What a save replayed: the game's lineups digest, at-bat and plays. */
function snapshotOf(
  game: {
    currentPlay: unknown
    pregame?: unknown
    lineups_digest: string | null
    guests?: unknown
    unrostered?: unknown
  },
  plays: Array<{ id: string }>
): string {
  return JSON.stringify([
    game.lineups_digest,
    game.currentPlay,
    game.pregame ?? null,
    game.guests,
    game.unrostered,
    plays.map(play => play.id)
  ])
}

/**
 * What a save did, and the lineups digest that goes with it: the one it
 * wrote, or the one it found when there was nothing to write.
 */
type SideSaved =
  { outcome: 'saved' | 'unchanged'; digest: string } | { outcome: 'moved' }

/**
 * Replays the game, applies one side's lineup from `body` to it, and posts
 * what changed. `'moved'` when the game changed between the replay and the
 * save, so nothing was written; `'unchanged'` when there was nothing to save.
 * A game with no record yet opens with the defaults of the teams `sees`.
 */
async function saveSide(
  db: Kysely<Database>,
  gameId: string,
  body: SaveLineupsBody,
  mayPost: (
    trx: Trx,
    game: { home_team_id: string; away_team_id: string }
  ) => Promise<void>,
  sees: (teamId: string) => boolean,
  options: LineupRouteOptions,
  /** Keeps the digest on the request's key, in the transaction that saves. */
  claim?: ClaimKey
): Promise<SideSaved> {
  // The plays and the game row as one moment: in the transaction that
  // filled the game's open sides, which holds its row, or in one of its own.
  const moment = async <T>(read: (trx: Trx) => Promise<T>): Promise<T> =>
    db.isTransaction
      ? await read(db)
      : await db
          .transaction()
          .setIsolationLevel('repeatable read')
          .execute(read)
  const read = await moment(async trx => {
    const found = await trx
      .selectFrom('games')
      .select([
        'home_team_id',
        'away_team_id',
        'currentPlay',
        'pregame',
        'lineups_digest',
        'play_generation',
        'guests',
        'unrostered',
        'updated_at'
      ])
      .where('id', '=', gameId)
      .executeTakeFirst()
    if (found == null) throw notFound()
    const game = requireNamedSides(found)
    const rows = await readPlays(trx, gameId)
    const stored: StoredGame = await resolveScoringGame(
      trx,
      {
        plays: rows.map(row => row.gumbo as GumboPlay),
        currentPlay: atBatOf(game, rows.length > 0) as CurrentPlay | null
      },
      { gameId }
    )
    const context =
      (await contextOf(trx, gameId, game, stored)) ??
      (await startingContext(trx, gameId, game, sees))
    const availability = await gameAvailability(
      trx,
      { id: gameId, ...game },
      { roster: true }
    )
    return {
      stored,
      context,
      availability,
      guests: availability.guests[body.side].filter(
        id =>
          !availability.roster[body.side].some(
            row => row.isPlayer && row.gumboId === id
          )
      ),
      roster: availability.roster[body.side].filter(
        person =>
          person.isPlayer &&
          !availability.unrostered[body.side].includes(
            asGumboId(person.gumboId)
          )
      ),
      snapshot: snapshotOf(game, rows),
      digest: await storedLineupsDigest(trx, { id: gameId, ...game }),
      // Every write of the game sets it: no action stored was received
      // after it.
      received: new Date(game.updated_at).getTime()
    }
  })

  let failure: Error | undefined
  // The digest the save left, read in the transaction that wrote it.
  let wrote: string | undefined
  const store: EventStore = {
    load: async () => read.stored,
    save: async (_gameId, change) => {
      try {
        const posted = await postGamePlays(
          db,
          gameId,
          asPostEventsBody({
            mode: 'live',
            source: { system: 'teamstation' },
            plays: change.plays,
            remove: change.remove,
            currentPlay: change.currentPlay,
            fenceDistanceFt: change.fenceDistanceFt
          }),
          async (trx, game) => {
            await mayPost(trx, game)
            const now = await trx
              .selectFrom('games')
              .select([
                'currentPlay',
                'pregame',
                'lineups_digest',
                'guests',
                'unrostered'
              ])
              .where('id', '=', gameId)
              .executeTakeFirstOrThrow()
            if (snapshotOf(now, await readPlays(trx, gameId)) !== read.snapshot)
              throw new GameMoved()
          },
          claim == null
            ? undefined
            : async (trx, posted) => {
                await claim(trx, {
                  resultId: posted.lineupsDigest ?? read.digest
                })
              },
          // The replay reads every play the post leaves.
          {
            expectedGeneration: body.generation,
            answer: 'all',
            cache: options.cache
          }
        )
        // A live post always keeps one.
        wrote = posted.lineupsDigest ?? read.digest
        return {
          plays: posted.plays.map(play => play.gumbo as GumboPlay),
          currentPlay: posted.currentPlay as CurrentPlay | null
        }
      } catch (error) {
        failure = error instanceof Error ? error : new Error(String(error))
        throw failure
      }
    }
  }
  const session = await ScoringSession.open(store, gameId, read.context, {
    requireCurrentSetup: true,
    // The request saves once, with `flush`; no retry outlives it.
    setTimer: () => null,
    clearTimer: () => undefined
  })
  // A game with no record of its lineups yet takes them as they stand: a
  // coach accepts the lineup it opens on by saving it unchanged.
  const held =
    session.actions.length > 0 ||
    session.state.liveData.plays.allPlays.length > 0
  const actions = sideActions(
    session.state,
    body,
    held,
    read.roster,
    read.guests,
    read.availability
  )
  markRosterVisibility(
    actions,
    session.actions,
    body.side,
    held,
    read.context.teams,
    sees
  )
  if (actions.length === 0) return { outcome: 'unchanged', digest: read.digest }
  // A device whose clock runs ahead is not let to claim the future.
  const changedAt =
    body.changedAt == null
      ? undefined
      : Date.parse(body.changedAt) > Date.now()
        ? new Date().toISOString()
        : body.changedAt
  // The latest creation time wins: a stored change of this side made after
  // this one stands, and this one changes nothing. A save made on the
  // lineups as they stand (its base is the current digest) saw every change
  // stored and is never refused. Once the digest has moved, every stored
  // lineup change of the side is weighed, not only those since the base,
  // which the digest cannot place in the log. A stored stamp counts no later
  // than the game's last write (`updated_at`), so a device whose clock runs
  // ahead does not win every save after its own.
  if (
    changedAt != null &&
    body.base !== read.digest &&
    olderThan(
      [body.side],
      changedAt,
      latestLineupChanges(
        session.lineupSides,
        session.actionStamps.map(stamp => {
          const time = stamp == null ? NaN : Date.parse(stamp)
          return Number.isNaN(time) || time <= read.received
            ? stamp
            : new Date(read.received).toISOString()
        })
      )
    )
  )
    throw conflict(NEWER_LINEUP, { stale: true, newer: true })
  // The game takes a lineup change with a ball in play; the scorer's screen
  // offers none until the play has its result, and nor does this.
  if (awaitingResult(session.state))
    throw conflict('Finish the current play first')
  for (const action of actions) {
    // Stored at the time the change was made, so a later one can tell; it
    // plays, and its event is recorded, at the time it entered the log.
    const problem = session.apply(
      action,
      changedAt == null ? {} : { time: changedAt }
    ).problems[0]
    if (problem != null) throw refusal(problem)
  }
  await options.beforeSave?.(gameId)
  // A refused store is kept in the session's state, so its error is rethrown
  // here, and its 400, 403 or 409 reaches the caller.
  await session.flush()
  if (failure instanceof GameMoved) return { outcome: 'moved' }
  if (failure != null) throw failure
  return wrote == null
    ? { outcome: 'unchanged', digest: read.digest }
    : { outcome: 'saved', digest: wrote }
}

/**
 * The lineups a game with no TeamStation record opens with, as the scoring
 * screen of somebody who `sees` the teams it does opens it: the teams'
 * rosters as they stand, never topped up with made-up players, each arranged
 * as its team's default lineup when he may see that team (as
 * `GET /teams/:teamId/default-lineup` asks), else in roster order.
 */
export async function startingContext(
  db: Trx,
  gameId: string,
  game: { home_team_id: string; away_team_id: string },
  sees: (teamId: string) => boolean
): Promise<SessionContext> {
  const gameRow = await db
    .selectFrom('games')
    .selectAll()
    .where('id', '=', gameId)
    .executeTakeFirstOrThrow()
  const availability = await gameAvailability(db, gameRow, { roster: true })
  const rows = await db
    .selectFrom('teams')
    .select(['id', 'name', 'logo_path', 'default_lineup'])
    .where('id', 'in', [game.home_team_id, game.away_team_id])
    .execute()
  const row = (id: string): (typeof rows)[number] | undefined =>
    rows.find(item => item.id === id)
  const teams = {
    awayTeamId: game.away_team_id,
    awayTeamName: row(game.away_team_id)?.name ?? '',
    awayLogoUrl: row(game.away_team_id)?.logo_path ?? null,
    homeTeamId: game.home_team_id,
    homeTeamName: row(game.home_team_id)?.name ?? '',
    homeLogoUrl: row(game.home_team_id)?.logo_path ?? null
  }
  return {
    gamePk: gameId,
    teams: teamsOf(teams),
    setup: startingSetup(
      {
        ...teams,
        unrostered: availability.unrostered,
        guestPlayers: availability.guestPlayers
      },
      availability.roster.away,
      availability.roster.home,
      {
        away: sees(game.away_team_id)
          ? (
              await resolvedDefaultOf(
                db,
                game.away_team_id,
                row(game.away_team_id)?.default_lineup
              )
            )?.lineup
          : null,
        home: sees(game.home_team_id)
          ? (
              await resolvedDefaultOf(
                db,
                game.home_team_id,
                row(game.home_team_id)?.default_lineup
              )
            )?.lineup
          : null
      },
      false
    ),
    fenceDistanceFt: await fenceDistanceFor(db, gameId)
  }
}

/**
 * Marks the roster action with the side this save sets, and, on a game with
 * no record yet, the sides the saver could not see. He can set only his own
 * side: the other side is never confirmed, so this save does not take that
 * team's lineup or its default. A side he could not see is in roster order
 * in that setup. The first pitch leaves that team's default as it stands. A
 * side an earlier save already left unseen stays unseen: the saver is
 * looking at an order the game does not hold as that team's lineup.
 */
function markRosterVisibility(
  actions: ScoringAction[],
  prior: readonly ScoringAction[],
  saved: Side,
  held: boolean,
  teams: Record<Side, { id: string }>,
  sees: (teamId: string) => boolean
): void {
  const sides: Side[] = ['away', 'home']
  const seen = (side: Side): boolean => sees(teams[side].id)
  const blocked = placeholderSidesOf(prior)
  const unseen = held ? [] : sides.filter(side => !seen(side))
  const confirmed = seen(saved) && !blocked.has(saved) ? [saved] : []
  if (unseen.length === 0 && confirmed.length === 0) return
  for (const action of actions) {
    if (action.type !== 'lineup' || action.kind !== 'roster') continue
    if (unseen.length > 0) action.unseen = unseen
    if (confirmed.length > 0) action.confirmed = confirmed
  }
}

/**
 * The actions that make one side's lineup the one `body` names: a roster
 * change carrying the game's setup with that side's players, order and
 * defence replaced, then a pinch runner per runner. None when the lineup is
 * already that one and the game `held` it.
 *
 * Players retain their persistent identities. A new option must already be
 * a team roster member or a guest created for this side of this game.
 */
function sideActions(
  state: GameState,
  body: SaveLineupsBody,
  held: boolean,
  roster: readonly RosterEntry[],
  guests: readonly number[],
  availability: GameAvailability<true>
): ScoringAction[] {
  // Who this side fields, read as the app reads it to build this body: with
  // the setup and who has played, or no body could ever be saved.
  const required = new Set(
    reconcileRoster(
      setupOf(state),
      state.gameData.teams,
      availability.roster,
      availability.guestPlayers,
      availability.unrostered,
      appearedIn(state)
    ).sides[body.side].players
  )
  const sent = body.players.map(player => player.gumboId)
  if (
    sent.length !== required.size ||
    sent.some(id => id == null || !required.has(id))
  )
    throw badRequest(
      'The lineup must include every available roster player and game guest'
    )
  const side = body.side
  const setup: GameSetup = setupOf(state)
  const team = setup.sides[side]
  const draft = {
    gameData: { teams: state.gameData.teams, players: setup.players },
    liveData: { boxscore: { teams: setup.sides } },
    meta: { tagOrder: setup.tagOrder }
  }
  const teamId = state.gameData.teams[side].id
  // Somebody the other side's setup still names is only a saved setup, or
  // `required` would not hold them: this side fields them now.
  const takeOver = (id: number): void => {
    if (setup.players[id]?.teamId === teamId) return
    const other = setup.sides[side === 'away' ? 'home' : 'away']
    other.players = other.players.filter(held => held !== id)
    other.battingOrder = other.battingOrder.filter(held => held !== id)
    for (const position of POSITIONS)
      if (other.defense[position] === id) other.defense[position] = null
  }
  const ids: number[] = []
  for (const player of body.players) {
    if (player.gumboId == null)
      throw badRequest('Create the player before saving the lineup')
    let known = team.players.find(id => id === player.gumboId)
    if (known == null && guests.includes(player.gumboId)) {
      takeOver(player.gumboId)
      known = addPlayer(
        draft,
        side,
        player.gumboId,
        player.fullName,
        player.jersey
      )
    }
    // A guest's name is his account's: a save never renames him, so a stale
    // copy held by an open session or an older build cannot undo a
    // correction (`PUT /games/:gameId/guest-players/:userId` makes one).
    if (known != null && guests.includes(known))
      setup.players[known].jersey = player.jersey
    if (known == null) {
      const entry = roster.find(person => person.gumboId === player.gumboId)
      if (entry == null)
        throw badRequest(`${player.fullName} is not on this team's roster`)
      const id = asGumboId(entry.gumboId)
      if (!setup.tagOrder.includes(id)) setup.tagOrder.push(id)
      takeOver(id)
      // Use current roster data, never caller-provided identity/name details.
      const existing = setup.players[id]
      setup.players[id] =
        existing?.teamId === teamId
          ? existing
          : {
              id,
              teamId,
              fullName: entry.shortName,
              jersey: entry.jersey ?? '',
              bats: entry.bats ?? 'right',
              throws: entry.throws ?? null,
              positions: [...entry.positions],
              local: false
            }
      known = id
    }
    const id = known
    if (ids.includes(id))
      throw badRequest(`${player.fullName} is named more than once`)
    ids.push(id)
  }
  team.players = ids
  team.battingOrder = body.battingOrder.map(index => ids[index])
  team.defense = Object.fromEntries(
    POSITIONS.map(position => {
      const index = body.defense[position]
      return [position, index == null ? null : ids[index]]
    })
  ) as Record<Position, number | null>
  const runners = body.runners ?? []
  if (
    held &&
    body.nextBatter == null &&
    runners.length === 0 &&
    state.deferredLineups?.some(action =>
      (
        action.effectiveSides ??
        (action.side == null ? ['away', 'home'] : [action.side])
      ).includes(side)
    ) !== true &&
    isDeepStrictEqual(setup, setupOf(state))
  )
    return []
  return [
    {
      type: 'lineup',
      kind: 'roster',
      side,
      setup,
      // After the first pitch a saved order keeps each side's batting slot.
      ...(pitchThrown(state) ? { keepSlot: true as const } : {}),
      ...(body.nextBatter == null ? {} : { nextBatter: ids[body.nextBatter] })
    },
    ...runners.map((runner): ScoringAction => ({
      type: 'lineup',
      kind: 'runner',
      side,
      base: runner.base,
      player: ids[runner.player]
    }))
  ]
}

/** The game's refusal as an answer: 409 for not now, 400 for not at all. */
function refusal(problem: Problem): HttpError {
  return problem.code === 'notNow' || problem.code === 'gameOver'
    ? conflict(problem.message)
    : badRequest(problem.message)
}

/**
 * One side's batters for DJ Game, and where they came from, each with his
 * walk-up song on that team. A placeholder has none. A default or a roster
 * names in full everyone `reader` may read in full, as `read` already does.
 */
async function djBatters(
  db: Kysely<Database>,
  read: TeamSideLineups,
  maySeeTeam: boolean,
  reader: Reader | undefined
): Promise<Pick<DjSide, 'source' | 'batters'>> {
  // Game visibility shares this game’s lineup, never an unrelated team default
  // or roster. Check before querying either fallback or its private songs.
  if (read.current == null && !maySeeTeam)
    return { source: 'roster', batters: [] }
  const songs = await teamWalkUpSongs(db, read.teamId)
  const withSongs = async (lineup: Lineup): Promise<DjBatter[]> => {
    const accounts = await scoringUsers(
      db,
      lineup.batters.flatMap(person =>
        person.gumboId == null ? [] : [person.gumboId]
      )
    )
    return lineup.batters.map(person => {
      const userId =
        person.gumboId == null ? null : accounts.get(person.gumboId)!
      return {
        userId,
        name: person.name,
        walkUpSong: userId == null ? null : (songs.get(userId) ?? null)
      }
    })
  }
  if (read.current != null) {
    return { source: 'lineup', batters: await withSongs(read.current) }
  }
  const team = await db
    .selectFrom('teams')
    .select('default_lineup')
    .where('id', '=', read.teamId)
    .executeTakeFirst()
  const kept = await resolvedDefaultOf(db, read.teamId, team?.default_lineup, {
    reader
  })
  if (kept?.lineup != null) {
    return { source: 'default', batters: await withSongs(kept.lineup) }
  }
  const rows = await db
    .selectFrom('memberships')
    .innerJoin('users', 'users.id', 'memberships.user_id')
    .select([
      'memberships.user_id as userId',
      'users.display_name as displayName',
      'users.first_name as firstName',
      'users.last_name as lastName',
      'memberships.jersey as jersey'
    ])
    .where('memberships.team_id', '=', read.teamId)
    .where('memberships.is_player', '=', true)
    .where('users.merged_into', 'is', null)
    .execute()
  const names = await publicNames(
    db,
    rows.map(row => ({
      person: {
        id: row.userId,
        firstName: row.firstName,
        lastName: row.lastName,
        displayName: row.displayName
      },
      teamId: read.teamId
    })),
    { reader }
  )
  const nameOf = (row: (typeof rows)[number]): string =>
    names.get(row.userId) ?? row.displayName
  const batters = [...rows]
    .sort((a, b) => {
      const byJersey = jerseyNumber(a.jersey) - jerseyNumber(b.jersey)
      return byJersey !== 0 ? byJersey : nameOf(a).localeCompare(nameOf(b))
    })
    .map(row => ({
      userId: row.userId,
      name: nameOf(row),
      walkUpSong: songs.get(row.userId) ?? null
    }))
  return { source: 'roster', batters }
}

/** A jersey as a number to sort by; none, or not a number, sorts last. */
function jerseyNumber(jersey: string | null): number {
  const number = jersey == null ? NaN : Number.parseInt(jersey, 10)
  return Number.isFinite(number) ? number : Number.MAX_SAFE_INTEGER
}

function pathParam(value: string | string[] | undefined): string {
  if (typeof value !== 'string' || value === '') throw notFound()
  return value
}

function userIdParam(value: string | string[] | undefined): string {
  try {
    return asUserId(pathParam(value))
  } catch {
    throw badRequest('Expected a canonical user id')
  }
}

/** `POST /games/:gameId/guests/external`: who to seat, side by side. */
const asExternalGuestsBody = asObject({
  guests: asArray(
    asObject({
      side: asLiteral('away', 'home'),
      externalId: (raw: unknown) => asExternalIdAt(raw, 'externalId'),
      firstName: asOptional(asString, ''),
      lastName: asOptional(asString, ''),
      jersey: asOptional(asString, '')
    })
  )
})
