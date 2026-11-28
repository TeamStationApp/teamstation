import { asNumber, asObject, asOptional, asString } from 'cleaners'
import { type Request, Router } from 'express'
import type { Kysely } from 'kysely'

import {
  badRequest,
  conflict,
  forbidden,
  notFound,
  replayOutdated,
  unauthorized,
  updateRequired
} from '../../common/errors'
import {
  PROTOCOL_HEADER,
  protocolOf,
  replaysCurrent,
  saveProtocolOf
} from '../../common/gameSocket'
import {
  asPostEventsBody,
  type CurrentPlay,
  type GumboPlay
} from '../../common/gumboPlay'
import type { ScoringAuthorship } from '../../common/scoring/authorship'
import { halfOutcomes } from '../../common/scoring/linescore'
import type { SwapEffect } from '../../common/scoring/playsLost'
import {
  asScoringMutation,
  type ScoringMutation
} from '../../common/scoring/scoringMutation'
import {
  readsEveryScoringRecord,
  SCORING_FEATURE_HEADER,
  supportsScoringRecords
} from '../../common/scoring/teamRecord'
import { teamsOfRow } from '../../common/teamLists'
import { canScore, lineupTeams, roleScopes } from '../access'
import { requireNodeAdmin } from '../admin/nodeAdministration'
import { lockPlayerEdits } from '../admin/people'
import { type Actor, isMachine } from '../auth/sessions'
import type { ValkeyCache } from '../cache/valkeyCache'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { answerOnce, idempotentCallOf } from '../db/syncIdempotency'
import { atBatOf } from '../events/atBatInProgress'
import { pregameFold } from '../events/currentPlay'
import {
  eventTagsNeedRepair,
  reconcileEventTags,
  tagChoices,
  writeEventTag
} from '../events/eventTags'
import type { ImportedCounts } from '../events/importedWrite'
import { addPlayEvents, asPlayEventsBody } from '../events/playEventTimes'
import {
  documentOf,
  type PlayAsked,
  playJson,
  playsDigest,
  postGamePlays,
  readPlay,
  readPlays,
  type StoredPlay
} from '../events/postPlays'
import { requireVisibleGame } from '../events/requireVisibleGame'
import { namedScoringAuthorship } from '../events/scoringAuthorship'
import { storedLineupsDigest } from '../events/teamLineups'
import { playForWire } from '../events/wireRecords'
import { type GameSideIds, requireNamedSides } from '../games/namedSides'
import {
  type FilledSides,
  fillSeenOpenSides,
  withOpenSidesFilled
} from '../games/openSides'
import { swapOrReset } from '../games/resetSwap'
import { gameSwapEffect } from '../games/swapEffect'
import { realClock } from '../groups/requests'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import { namedScoringGame, type ReaderNames } from '../scoring/openRow'
import { notifyPlaysChanged } from '../socket/gameChanges'
import { noteScopeChange } from '../socket/syncRevision'
import { distinctGamePlayers, modelNames } from '../users/nameBook'
import { isSpoken, type Reader, readerOf } from '../users/readerNames'
import { tellGameWritten, tellGameWrittenOnCommit } from './gameWritten'

export interface EventRouteOptions {
  onGameWritten?: (gameId: string) => void
  /**
   * The oldest `GAME_SOCKET_PROTOCOL` an app's save of plays may name, as
   * the game socket's subscribe. Never below `MINIMUM_SAVE_PROTOCOL`.
   */
  minimumProtocol?: number
  /** Where a live post leaves the game socket's frame of its edits. */
  cache?: ValkeyCache
}

/**
 * Refuses a save from a TeamStation app older than the protocol, or naming
 * none: it replays a game short of a play an end of the half kept, and writes
 * its plays at the wrong indexes. An app is a request that names itself in
 * `x-teamstation-app`, or one signed in as a person that carries TeamStation's
 * own scoring records or is a live post, an undo's removal among them, which
 * builds before that header still send. An API key, a machine token or Tess
 * posts as before.
 */
function requireCurrentApp(
  req: Request,
  actor: Actor,
  body: {
    mode?: string
    plays: readonly GumboPlay[]
    currentPlay?: CurrentPlay | null
  },
  minimum: number
): void {
  if (actor.apiKey != null || isMachine(actor)) return
  const scored =
    body.plays.some(play => play.teamStation != null) ||
    body.currentPlay?.teamStation != null
  if (
    req.header('x-teamstation-app') == null &&
    !scored &&
    body.mode !== 'live'
  )
    return
  if ((protocolOf(req.header(PROTOCOL_HEADER)) ?? 0) >= minimum) return
  throw updateRequired('Update TeamStation to keep scoring games.')
}

/**
 * Post, read, and summarise a game's plays.
 *
 * A post is one of two modes. A `replace` post, the default, is a finished
 * game arriving whole: a stored play whose index the body does not name is
 * deleted, even after `scoringOwner` is `teamstation`. That includes a
 * legacy line-score-only `final_score` play, stored for a game whose sender
 * had nothing but a line score and turned into Gumbo by migration 031. It
 * sits at index 9999 after a game's other plays, or at index 0 in a game that
 * has nothing else.
 *
 * `source.system` is `teamstation`, `manual`, or an outside system spelled as
 * an external id's system is, stored as `external`. A post that names none
 * counts as an outside one, so that a sender has to say it is TeamStation's
 * own before it may write a game
 * TeamStation scores or have its play text kept.
 *
 * A replace post whose plays carry both teams' scores sets the game `final`,
 * with the last score each side's plays carry, and a final game refuses every
 * later post with 409. Other unfinished games are `inProgress` only with a
 * surviving pitch or ball in play; otherwise they are scheduled. A cancelled
 * game stays cancelled.
 *
 * A `live` post is a game being scored in TeamStation, a play at a time. Its
 * plays are written in place at their index, keeping each row's id; exactly
 * the indexes in `remove` are deleted; and `currentPlay`, when the body has
 * the key, is the at-bat in progress, kept on the game rather than as a row.
 * The game is `final` when a stored play is its `final_score`, `inProgress`
 * while it has a surviving pitch or ball in play, otherwise scheduled. A
 * cancelled game stays cancelled. The scorer is the record, so a live post never marks a score
 * mismatch. The owning TeamStation scorer may post to a final game to
 * correct it; nobody else may.
 *
 * A live post may name `lineupsBase`, the lineups digest its sender last read
 * (`lineupsDigest` on `GET` and on each post's answer). When the game's
 * lineups have changed since, someone else saved over them, and the post is
 * refused with 409 and `details: { stale: true }`: the sender reads the game
 * again and posts its own changes on top. A post naming none is written as
 * before. A live post naming a `generation` other than the game's, the set
 * of plays a reset left, is refused the same way with `details:
 * { stale: true, generation }`: its sender opens the game again.
 *
 * `GET` answers the game's `generation`, and `GET` and each live post's answer carry `playsDigest`, a digest of the
 * stored plays and the at-bat in progress, as the game socket's `playEdits`
 * changes do; a live post's answer also carries `priorPlaysDigest`, the same
 * of the game as the post found it. A sender whose last digest that is holds
 * everything stored, and can pass over the notice of its own post. `GET` also
 * answers `namesDigest`, the digest of the book its plays are named from: a
 * player's public name can change with nothing written, when a hold lapses,
 * so a `playEdits` change naming another digest does not apply to this read.
 * The plays are named as the public reads them, for every reader; `GET` adds
 * `readerNames`, each of the game's players its reader reads in full, by
 * gumbo id.
 *
 * `GET` with `?play=last`, or one play's `atBatIndex`, answers what the next
 * live post follows on from and that play alone (`onePlayRead`), so its cost
 * does not grow with the game.
 *
 * A post answers every stored play as `GET` does, `readerNames` included, as
 * builds before the edits answer read it and a phone's queue writes it over
 * the game it holds.
 * A live post with `?answer=edits` answers only what it wrote: `edits`, a
 * put of each play it wrote or its tag repair rewrote and a remove of each
 * index it took away, and the at-bat in progress, with those digests and the
 * generation. Any other `answer` is refused. A live post asked for its edits
 * and sent again under its `Idempotency-Key` answers every stored play as a
 * put.
 *
 * The write itself is `postGamePlays` in `events/postPlays.ts`, which the
 * refold script calls too.
 *
 * `options.onGameWritten` is called with the game's id once a post has
 * committed, so the game's scoreboard can be brought up to date. It is fire
 * and forget: it never delays the answer, and whatever it throws is logged
 * and never fails the post.
 *
 * `PATCH /games/:gameId/events` is for a node administrator: it puts every
 * event, with its time, on plays an outside scorer's import stored without
 * them, a final game's included, and writes nothing else; statistics and tags
 * follow the events the next time they are worked out (`addPlayEvents`).
 */
export function eventRoutes(
  db: Kysely<Database>,
  options: EventRouteOptions = {}
): Router {
  const router = Router()

  router.get(
    '/tags',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const includeUnused = req.query.includeUnused
      if (
        includeUnused !== undefined &&
        includeUnused !== 'true' &&
        includeUnused !== 'false'
      )
        throw badRequest('includeUnused must be true or false')
      res.json(await tagChoices(db, actor.userId, includeUnused === 'true'))
    })
  )

  for (const method of ['put', 'delete'] as const) {
    router[method](
      '/games/:gameId/tags/:targetId',
      requireActor,
      withAsync(async (req, res) => {
        const actor = req.actor
        if (actor == null) throw unauthorized()
        const gameId = pathParam(req.params.gameId)
        const targetId = pathParam(req.params.targetId)
        await requireVisibleGame(db, actor.userId, actor.isAdmin, gameId)
        // Once for each request key, claimed in the write's transaction: a
        // late copy of a send the phone gave up on, arriving after a newer
        // tag, writes nothing over it.
        const answer = await answerOnce(
          db,
          idempotentCallOf(req, actor.userId),
          {
            write: async claim =>
              await atomic(db, async trx => {
                const found = await trx
                  .selectFrom('games')
                  .select(['home_team_id', 'away_team_id'])
                  .where('id', '=', gameId)
                  .forUpdate()
                  .executeTakeFirst()
                if (found == null) throw notFound()
                const game = requireNamedSides(found)
                const scopes = await roleScopes(
                  trx,
                  actor.userId,
                  actor.isAdmin
                )
                if (
                  !canScore(scopes, game.home_team_id) &&
                  !canScore(scopes, game.away_team_id)
                )
                  throw forbidden('Only a scorekeeper may change event tags')
                const tag = method === 'delete' ? null : req.body?.tag
                if (method !== 'delete' && typeof tag !== 'string')
                  throw badRequest('tag must be a nonempty string')
                const result = await writeEventTag(
                  trx,
                  gameId,
                  targetId,
                  actor.userId,
                  tag
                )
                await notifyPlaysChanged(trx, gameId)
                noteScopeChange(trx, { gameId })
                const answer = { status: 200, body: result }
                await claim?.(trx, { answer })
                return answer
              }),
            rebuild: async () => {
              throw conflict('The tag was saved; open the game again')
            }
          }
        )
        res.status(answer.status).json(answer.body)
      })
    )
  }

  router.patch(
    '/games/:gameId/events',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      const body = cleanBody(asPlayEventsBody, req.body)
      await requireNodeAdmin(
        db,
        actor,
        'Only a node administrator can add events to stored plays'
      )
      const added = await addPlayEvents(db, gameId, body)
      // The board's timeline steps at the new events from its next read, the
      // game's updated_at having moved; a viewer watching it is told now, as
      // after a post. The live board itself does not change: nothing it reads
      // from a play's result does, and an imported game writes none.
      tellGameWritten(options.onGameWritten, gameId)
      res.json(added)
    })
  )

  router.post(
    '/games/:gameId/events',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      const body = cleanBody(asPostEventsBody, req.body)
      if (body.replaceFinal === true)
        await requireNodeAdmin(
          db,
          actor,
          "Only a node administrator can replace a final game's plays"
        )
      requireCurrentApp(
        req,
        actor,
        body,
        saveProtocolOf(options.minimumProtocol)
      )
      // A live post asked for its edits answers only what it wrote. Every
      // other answers every play, as builds before the edits answer read it
      // and a phone's queue writes it over the game it holds.
      const edits =
        postAnswerOf(req.query.answer) === 'edits' && body.mode === 'live'
      // Only a live post, a play at a time, is sent again from a queue.
      const call =
        body.mode === 'live' ? idempotentCallOf(req, actor.userId) : undefined
      // Only whether the game can be seen is settled here. Everything the
      // write depends on is read from the locked row.
      await requireVisibleGame(db, actor.userId, actor.isAdmin, gameId)
      // A game with an open side is given its TBD placeholders first, in the
      // post's transaction, and the plays are posted on the filled game: a
      // post refused takes the placeholders back with it. The fill never
      // replays a held key: a key is held only for a game its first post
      // already filled, and a racer with the same key waits at the fill's
      // `game:<id>` lock, finds the game named, and posts outside the fill.
      let wrote = false
      const answer = await withOpenSidesFilled(
        db,
        gameId,
        async trx =>
          await fillSeenOpenSides(
            trx,
            gameId,
            actor,
            realClock,
            req.get(SCORING_FEATURE_HEADER)
          ),
        async db =>
          await answerOnce(db, call, {
            write: async claim => {
              const response = await postGamePlays(
                db,
                gameId,
                body,
                async (trx, game) => {
                  const features = req.get(SCORING_FEATURE_HEADER)
                  if (!readsEveryScoringRecord(features)) {
                    // This callback runs with the game row locked, before writes.
                    const held = await trx
                      .selectFrom('games')
                      .select(['currentPlay', 'pregame'])
                      .where('id', '=', gameId)
                      .executeTakeFirstOrThrow()
                    const plays = await readPlays(trx, gameId)
                    if (
                      !supportsScoringRecords(features, [
                        held.currentPlay,
                        { teamStation: held.pregame },
                        ...plays.map(play => play.gumbo),
                        body.currentPlay,
                        ...body.plays,
                        ...(body.scoringHistory ?? [])
                      ])
                    )
                      throw conflict(
                        'Update TeamStation to score this game; its scoring records require a newer app.'
                      )
                  }
                  // A scorekeeper of either team, which an administrator of it is.
                  const scorers = await roleScopes(
                    trx,
                    actor.userId,
                    actor.isAdmin
                  )
                  if (
                    !canScore(scorers, game.home_team_id) &&
                    !canScore(scorers, game.away_team_id)
                  ) {
                    throw forbidden(
                      'Only someone who can score this game may change its plays'
                    )
                  }
                },
                // Every play of the game is too much to keep per post: the key
                // keeps the two digests that are this post's own, as it commits.
                claim == null
                  ? undefined
                  : async (trx, posted) => {
                      const kept: LivePostDigests = {
                        superseded: posted.superseded,
                        priorPlaysDigest: posted.priorPlaysDigest,
                        lineupsDigest: posted.lineupsDigest,
                        ...(posted.imported == null
                          ? {}
                          : { imported: posted.imported })
                      }
                      await claim(trx, {
                        status: 200,
                        resultId: JSON.stringify(kept)
                      })
                    },
                {
                  scoringAuthor: true,
                  scoringUserId: actor.userId,
                  expectedGeneration: body.generation,
                  halves: async (trx, game) =>
                    lineupTeams(
                      await roleScopes(trx, actor.userId, actor.isAdmin),
                      game
                    ),
                  answer: edits ? 'edits' : 'all',
                  listFullNamesFor: readerOf(actor),
                  cache: options.cache,
                  replaceFinal: body.replaceFinal === true
                }
              )
              wrote = response.superseded !== true
              return { status: 200, body: response }
            },
            keepsAnswer: false,
            // The game's plays as they stand, which hold this post's, with the
            // digests it was answered: a later lineups change by somebody else
            // still shows as stale to the queue's next post. Asked for its edits,
            // the post answers every play as a put, which its sender already
            // holds or takes up.
            rebuild: async held => {
              const kept = JSON.parse(held.resultId!) as LivePostDigests
              const read = async (
                trx: Kysely<Database>
              ): ReturnType<typeof storedGameRead> =>
                await storedGameRead(
                  trx,
                  gameId,
                  async game =>
                    lineupTeams(
                      await roleScopes(trx, actor.userId, actor.isAdmin),
                      game
                    ),
                  // Edits are the shared record: nobody is named apart.
                  edits ? undefined : readerOf(actor)
                )
              // What a swap does, and the book's digest, are the read's, not a
              // post's answer. Read in the fill's transaction, which holds the
              // game's row, or in one of its own.
              const {
                swap: _swap,
                namesDigest: _names,
                ...current
              } = await folded(
                db.isTransaction
                  ? await read(db)
                  : await db
                      .transaction()
                      .setIsolationLevel('repeatable read')
                      .execute(read)
              )
              // Acceptance belongs to the original transaction. A peer may
              // have advanced its accepted result before this reply is retried.
              const superseded = kept.superseded === true
              if (superseded)
                return {
                  status: 200,
                  body: {
                    ...current,
                    priorPlaysDigest: current.playsDigest,
                    superseded: true
                  }
                }
              if (!edits) return { status: 200, body: { ...current, ...kept } }
              const {
                plays,
                currentPlay,
                readerNames: _readerNames,
                ...digests
              } = current
              return {
                status: 200,
                body: {
                  edits: plays.map(play => ({ op: 'put', play })),
                  currentPlay,
                  ...digests,
                  ...kept
                }
              }
            }
          })
      )
      if (wrote) tellGameWritten(options.onGameWritten, gameId)
      res.status(answer.status).json(answer.body)
    })
  )

  router.get(
    '/games/:gameId/events',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      // Every replay of stored actions needs a current fold. Refused before
      // the game is read, so an older build's rereads cost one header check,
      // and not as `updateRequired`: an older build reads every kept game in
      // the background, and that reason would close its whole app.
      if (
        actor.apiKey == null &&
        !isMachine(actor) &&
        !replaysCurrent(req.header(PROTOCOL_HEADER))
      )
        throw replayOutdated('Update TeamStation to replay this game.')
      const asked = playAskedOf(req.query.play)
      await requireVisibleGame(db, actor.userId, actor.isAdmin, gameId)
      let teams: readonly string[] = []
      // Players' halves for whoever may save their lineups.
      const halvesIn =
        (trx: Kysely<Database>) =>
        async (
          game: GameSideIds & { season_id: string | null }
        ): Promise<readonly string[]> => {
          teams = lineupTeams(
            await roleScopes(trx, actor.userId, actor.isAdmin),
            game
          )
          return teams
        }
      const result =
        asked == null
          ? await readGameUnlocked(
              db,
              gameId,
              async (trx, plays) =>
                await storedGameRead(
                  trx,
                  gameId,
                  halvesIn(trx),
                  readerOf(actor),
                  plays
                )
            )
          : await db
              .transaction()
              .setIsolationLevel('repeatable read')
              .setAccessMode('read only')
              .execute(
                async trx =>
                  await onePlayRead(
                    trx,
                    gameId,
                    asked,
                    halvesIn(trx),
                    readerOf(actor)
                  )
              )
      if (
        !supportsScoringRecords(req.get(SCORING_FEATURE_HEADER), [
          result.answer.currentPlay,
          ...result.answer.plays.map(play => (play as { gumbo: unknown }).gumbo)
        ])
      )
        throw conflict(
          'Update TeamStation to open scoring for this game; its scoring records require a newer app.'
        )
      // A game with nothing stored has no setup to hold anyone's halves, and
      // whoever may dictate still needs their first names.
      // Dictation's, so nothing Tess, who does not dictate, is told.
      const spoken =
        asked != null || isSpoken() ? {} : await modelNames(db, teams)
      const answer = await folded(result)
      res.json({
        ...answer,
        ...(Object.keys(spoken).length === 0 ? {} : { modelNames: spoken }),
        // Named with these teams' halves, unlike the game socket's edits.
        ...(teams.length === 0 ? {} : { halves: teams })
      })
    })
  )

  router.get(
    '/games/:gameId/halves',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      await requireVisibleGame(db, actor.userId, actor.isAdmin, gameId)
      const stored = await readPlays(db, gameId)
      res.json({ halves: halfOutcomes(stored.map(documentOf)) })
    })
  )

  /**
   * Swaps home and away from the scoring screen, for whoever may score the
   * game: a scorekeeper of either team. Before the first pitch only the
   * teams move. A begun game is reset first (`swapOrReset`): the body must
   * name the `playsDigest` and `generation` its scorer confirmed, or it is
   * refused with 409, as is a withdrawn game or one scored outside
   * TeamStation. The body names the sides the scorer read: a call sent
   * again after its answer was lost finds them already exchanged and
   * changes nothing, rather than swapping them back. The answer is the new
   * sides, the game's generation, what the reset deleted, and the lineups
   * digest the sides have as the swap commits: a save built on the swapped
   * lineups names it as its base, so a lineup another device saved after
   * the swap is refused as stale rather than overwritten.
   */
  router.post(
    '/games/:gameId/swap-sides',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      const asked = cleanBody(asSwapSidesBody, req.body)
      await requireVisibleGame(db, actor.userId, actor.isAdmin, gameId)
      const answerOf = (done: {
        homeTeamId: string
        awayTeamId: string
        generation: number
        reset: { atBats: number; innings: number }
        lineupsDigest: string
      }): { status: number; body: unknown } => ({
        status: 200,
        body: {
          homeTeamId: done.homeTeamId,
          awayTeamId: done.awayTeamId,
          generation: done.generation,
          reset: done.reset,
          lineupsDigest: done.lineupsDigest
        }
      })
      // Answered once per Idempotency-Key, as a phone's queue sends it again
      // after a deadline: a resend of a swap that committed is told what the
      // swap committed, never the sides or lineups as they stand since, nor
      // swapped again after another device swapped back.
      // A game with an open side is given its TBD placeholders first, in the
      // swap's transaction: a swap refused takes them back with it. Its
      // caller read the open side as `''`: a side this call filled is read
      // as its new team, so the swap passes and swaps the filled game. A
      // side another write filled first is still refused as changed.
      const answer = await withOpenSidesFilled(
        db,
        gameId,
        async trx =>
          await fillSeenOpenSides(
            trx,
            gameId,
            actor,
            realClock,
            req.get(SCORING_FEATURE_HEADER)
          ),
        async (db, filled) => {
          const read = filled == null ? asked : filledSwapBody(asked, filled)
          return await answerOnce(db, idempotentCallOf(req, actor.userId), {
            write: async claim => {
              const done = await atomic(db, async trx => {
                await lockKeys(trx, ['creation:parent-graph', `game:${gameId}`])
                await lockPlayerEdits(trx)
                const found = await trx
                  .selectFrom('games')
                  .select([
                    'id',
                    'home_team_id',
                    'away_team_id',
                    'currentPlay',
                    'pregame',
                    'lineups_digest',
                    'play_generation'
                  ])
                  .where('id', '=', gameId)
                  .forUpdate()
                  .executeTakeFirst()
                if (found == null) throw notFound()
                const game = requireNamedSides(found)
                const scorers = await roleScopes(
                  trx,
                  actor.userId,
                  actor.isAdmin
                )
                if (
                  !canScore(scorers, game.home_team_id) &&
                  !canScore(scorers, game.away_team_id)
                )
                  throw forbidden(
                    'Only someone who can score this game may swap it'
                  )
                const unchanged = { atBats: 0, innings: 0 }
                if (
                  game.home_team_id === read.awayTeamId &&
                  game.away_team_id === read.homeTeamId
                )
                  return {
                    ...read.swapped,
                    generation: game.play_generation,
                    reset: unchanged,
                    lineupsDigest: await storedLineupsDigest(trx, game),
                    swapped: false
                  }
                if (
                  game.home_team_id !== read.homeTeamId ||
                  game.away_team_id !== read.awayTeamId
                )
                  throw conflict("This game's teams changed. Open it again.")
                const swap = await swapOrReset(trx, gameId, actor.userId, read)
                const done = {
                  ...read.swapped,
                  generation: game.play_generation + (swap.reset ? 1 : 0),
                  reset: swap.lost,
                  lineupsDigest: swap.lineupsDigest,
                  swapped: true
                }
                // The key is claimed with the answer, in the swap's own
                // transaction.
                await claim?.(trx, { answer: answerOf(done) })
                return done
              })
              if (done.swapped)
                await tellGameWrittenOnCommit(db, options.onGameWritten, gameId)
              return answerOf(done)
            },
            // Every claim here keeps its answer.
            rebuild: async () => {
              throw conflict("This game's teams changed. Open it again.")
            }
          })
        }
      )
      res.status(answer.status).json(answer.body)
    })
  )

  return router
}

/**
 * The sides a swap was asked from, and the sides it makes. A reset names
 * the plays and generation its scorer confirmed; an older app, which only
 * swaps before the first pitch, names neither.
 */
function asSwapSidesBody(raw: unknown): {
  homeTeamId: string
  awayTeamId: string
  generation?: number
  playsDigest?: string
  swapped: { homeTeamId: string; awayTeamId: string }
} {
  const { homeTeamId, awayTeamId, generation, playsDigest } = asObject({
    homeTeamId: asString,
    awayTeamId: asString,
    generation: asOptional(asNumber),
    playsDigest: asOptional(asString)
  })(raw)
  return {
    homeTeamId,
    awayTeamId,
    generation,
    playsDigest,
    swapped: { homeTeamId: awayTeamId, awayTeamId: homeTeamId }
  }
}

/**
 * A swap's body once `fillOpenSides` filled the game: each side it names
 * `''` that was open takes the side's new team, and the sides it makes are
 * those exchanged.
 */
function filledSwapBody(
  asked: ReturnType<typeof asSwapSidesBody>,
  filled: FilledSides
): ReturnType<typeof asSwapSidesBody> {
  const side = (named: string, before: string | null, after: string): string =>
    named === '' && before == null ? after : named
  const homeTeamId = side(
    asked.homeTeamId,
    filled.before.home,
    filled.after.home
  )
  const awayTeamId = side(
    asked.awayTeamId,
    filled.before.away,
    filled.after.away
  )
  return {
    ...asked,
    homeTeamId,
    awayTeamId,
    swapped: { homeTeamId: awayTeamId, awayTeamId: homeTeamId }
  }
}

/**
 * The `answer` a post asks for: `edits`, or none for every play. Anything
 * else is refused.
 */
function postAnswerOf(raw: unknown): 'edits' | undefined {
  if (raw === undefined) return undefined
  if (raw === 'edits') return 'edits'
  throw badRequest('answer must be edits, or left out')
}

/** The one play a read asks for with `play`, or none for every play. */
function playAskedOf(raw: unknown): PlayAsked | undefined {
  if (raw === undefined) return undefined
  if (raw === 'last') return 'last'
  if (typeof raw === 'string' && /^\d{1,9}$/.test(raw)) return Number(raw)
  throw badRequest('play must be last or an atBatIndex, or left out')
}

/** What a live post's key keeps of its answer: the rest is read again. */
interface LivePostDigests {
  superseded?: boolean
  priorPlaysDigest: string | null
  lineupsDigest: string | null
  /** What an outside post said its plays hold (`writeImportedRecords`). */
  imported?: ImportedCounts
}

/** A game's plays as `GET /games/:gameId/events` answers them. */
interface StoredGameAnswer {
  scoringAuthorship?: ScoringAuthorship
  scoringMutation?: ScoringMutation
  plays: unknown[]
  currentPlay: unknown
  playsDigest: string
  /**
   * The digest of the book the plays are named from (`NameBook.digest`), as
   * the game socket's `playEdits` give it: a frame naming another was named
   * otherwise than this read.
   */
  namesDigest: string
  lineupsDigest: string | null
  generation: number
  swap: SwapEffect
  /**
   * Gumbo id → full name, for each of the game's players its reader reads in
   * full and the plays, named as the public reads them, do not. Absent when
   * there are none, or the read goes to a model.
   */
  readerNames?: ReaderNames
}

/**
 * The answer read through `db`: each stored play, the at-bat in progress,
 * both digests, what a swap does, and whom `reader` reads in full. Before the
 * first pitch its at-bat is the pregame shell, and `fold` replays it
 * (`pregameFold`), reading nothing, once the caller has let the game row go.
 */
async function storedGameRead(
  db: Kysely<Database>,
  gameId: string,
  halves: (
    game: GameSideIds & { season_id: string | null }
  ) => Promise<readonly string[]>,
  reader: Reader | undefined,
  held?: StoredPlay[]
): Promise<{
  answer: StoredGameAnswer
  fold: () => Promise<unknown>
  teams: ReturnType<typeof teamsOfRow>
}> {
  const stored = held ?? (await readPlays(db, gameId))
  const game = await db
    .selectFrom('games')
    .select([
      'home_team_id',
      'away_team_id',
      'season_id',
      'currentPlay',
      'pregame',
      'lineups_digest',
      'play_generation',
      'scoring_mutation',
      'scoring_authorship',
      'status',
      'cancellation_reason'
    ])
    .where('id', '=', gameId)
    .executeTakeFirstOrThrow()
  const current = atBatOf(game, stored.length > 0)
  const lineups = await halves(game)
  const {
    game: resolved,
    names,
    readerNames
  } = await namedScoringGame(
    db,
    {
      plays: stored.map(row => row.gumbo as GumboPlay),
      currentPlay: current as CurrentPlay | null
    },
    { halves: lineups, gameId, listFullNamesFor: reader }
  )
  const teams = teamsOfRow(game)
  const scoringAuthorship = await namedScoringAuthorship(
    db,
    game.scoring_authorship,
    reader
  )
  const answer: StoredGameAnswer = {
    ...(scoringAuthorship == null ? {} : { scoringAuthorship }),
    plays: stored.map((row, index) => ({
      ...playJson(row),
      gumbo: playForWire(resolved.plays[index], teams)
    })),
    currentPlay: playForWire(resolved.currentPlay, teams),
    playsDigest: playsDigest(stored, current),
    namesDigest: names.digest,
    lineupsDigest: await storedLineupsDigest(db, {
      id: gameId,
      ...game
    }),
    ...(game.scoring_mutation == null
      ? {}
      : {
          scoringMutation: asScoringMutation(game.scoring_mutation)
        }),
    generation: game.play_generation,
    // What swapping home and away would do, as the swap route decides it.
    swap: gameSwapEffect(
      game,
      stored.map(row => row.gumbo)
    ),
    ...(readerNames == null ? {} : { readerNames })
  }
  return {
    answer,
    fold: await pregameFold(db, gameId, game, resolved),
    teams
  }
}

/**
 * What `GET /games/:gameId/events?play=` answers, the plays last: a client
 * that keeps only the start of a long answer has the rest.
 */
interface OnePlayAnswer {
  scoringMutation?: ScoringMutation
  generation: number
  /**
   * Null for a game whose stored plays no live post wrote: the digest would
   * have to be worked out from all of them.
   */
  lineupsDigest: string | null
  currentPlay: unknown
  /** The play asked for, or none when the game has no such play. */
  plays: unknown[]
  readerNames?: ReaderNames
}

/**
 * What the next live post of a game follows on from, read through `db`: the
 * version, generation and lineups it names, and the at-bat in progress, with
 * the one play `asked` for. Named and folded as `storedGameRead` answers
 * them, and none of the game's other plays is read: the digests of them all
 * and what a swap does are left out, and so is the check of the event tags,
 * which the post makes itself.
 */
async function onePlayRead(
  db: Kysely<Database>,
  gameId: string,
  asked: PlayAsked,
  halves: (
    game: GameSideIds & { season_id: string | null }
  ) => Promise<readonly string[]>,
  reader: Reader | undefined
): Promise<{
  answer: OnePlayAnswer
  fold: () => Promise<unknown>
  teams: ReturnType<typeof teamsOfRow>
}> {
  const row = await readPlay(db, gameId, asked)
  const begun =
    row != null ||
    (asked !== 'last' && (await readPlay(db, gameId, 'last')) != null)
  const game = await db
    .selectFrom('games')
    .select([
      'home_team_id',
      'away_team_id',
      'season_id',
      'currentPlay',
      'pregame',
      'lineups_digest',
      'play_generation',
      'scoring_mutation'
    ])
    .where('id', '=', gameId)
    .executeTakeFirstOrThrow()
  const stored = row == null ? [] : [row]
  const { game: resolved, readerNames } = await namedScoringGame(
    db,
    {
      plays: stored.map(({ gumbo }) => gumbo as GumboPlay),
      currentPlay: atBatOf(game, begun) as CurrentPlay | null
    },
    {
      halves: await halves(game),
      gameId,
      players: await distinctGamePlayers(db, gameId),
      listFullNamesFor: reader
    }
  )
  const teams = teamsOfRow(game)
  return {
    answer: {
      ...(game.scoring_mutation == null
        ? {}
        : { scoringMutation: asScoringMutation(game.scoring_mutation) }),
      generation: game.play_generation,
      lineupsDigest: begun
        ? game.lineups_digest
        : await storedLineupsDigest(db, { id: gameId, ...game }),
      currentPlay: playForWire(resolved.currentPlay, teams),
      plays: stored.map((play, index) => ({
        ...playJson(play),
        gumbo: playForWire(resolved.plays[index], teams)
      })),
      ...(readerNames == null ? {} : { readerNames })
    },
    fold: await pregameFold(db, gameId, game, resolved),
    teams
  }
}

/**
 * Reads a game without taking its row, so readers wait on neither each other
 * nor a post: one read-only `REPEATABLE READ` transaction, so its plays and
 * its game row show one instant, a post's rows all or none of them. That
 * needs the snapshot and no session state, so it holds through a
 * transaction-mode pooler.
 *
 * A write that left event tags unreconciled is the one case that takes the
 * game row: the read lets its snapshot go, repairs under the lock in a
 * transaction of its own, and reads afresh. Should a further write leave them
 * unreconciled again meanwhile, it reads under the lock after one more repair,
 * in `READ COMMITTED`: a post to this game waits until the read is done.
 */
async function readGameUnlocked<T>(
  db: Kysely<Database>,
  gameId: string,
  read: (trx: Kysely<Database>, plays: StoredPlay[]) => Promise<T>
): Promise<T> {
  const lockGame = async (trx: Kysely<Database>): Promise<void> => {
    const locked = await trx
      .selectFrom('games')
      .select('id')
      .where('id', '=', gameId)
      .forUpdate()
      .executeTakeFirst()
    if (locked == null) throw notFound()
  }
  const snapshot = async (): Promise<{ result: T } | null> =>
    await db
      .transaction()
      .setIsolationLevel('repeatable read')
      .setAccessMode('read only')
      .execute(async trx => {
        // One read of a long game's documents, for both: one snapshot.
        const plays = await readPlays(trx, gameId)
        if (await eventTagsNeedRepair(trx, gameId, plays)) return null
        return { result: await read(trx, plays) }
      })
  const first = await snapshot()
  if (first != null) return first.result
  await db.transaction().execute(async trx => {
    await lockGame(trx)
    await reconcileEventTags(trx, gameId)
  })
  const second = await snapshot()
  if (second != null) return second.result
  return await db.transaction().execute(async trx => {
    await lockGame(trx)
    await reconcileEventTags(trx, gameId)
    return await read(trx, await readPlays(trx, gameId))
  })
}

/** A read's answer, its at-bat folded. */
async function folded<A extends OnePlayAnswer | StoredGameAnswer>(read: {
  answer: A
  fold: () => Promise<unknown>
  teams: ReturnType<typeof teamsOfRow>
}): Promise<A> {
  return {
    ...read.answer,
    currentPlay: playForWire(await read.fold(), read.teams)
  }
}

function cleanBody<T>(cleaner: (raw: unknown) => T, raw: unknown): T {
  try {
    return cleaner(raw)
  } catch (error) {
    throw badRequest(
      error instanceof Error ? error.message : 'Malformed request body'
    )
  }
}

function pathParam(value: string | string[] | undefined): string {
  if (typeof value !== 'string' || value === '') throw notFound()
  return value
}

export {
  readPlays,
  statusAfterLivePost,
  statusAfterPost,
  unknownUser
} from '../events/postPlays'
