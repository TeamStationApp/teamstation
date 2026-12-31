import { sql, type Transaction } from 'kysely'

import type { ReopenAnswer, ReopenConfirmed } from '../../common/api'
import { conflict, forbidden, notFound } from '../../common/errors'
import { systemCancelled } from '../../common/gameApprovals'
import {
  asPostEventsBody,
  type CurrentPlay,
  type GumboPlay
} from '../../common/gumboPlay'
import type { ScoringAction } from '../../common/scoring/actions'
import { recordOf, storedRecordOf } from '../../common/scoring/gumbo'
import { WITHDRAWN_GAME } from '../../common/scoring/playsLost'
import { carriedScore, reopenEffect } from '../../common/scoring/reopenEffect'
import { asScoringMutation } from '../../common/scoring/scoringMutation'
import {
  type EventStore,
  type SaveChange,
  ScoringSession,
  type StoredGame
} from '../../common/scoring/session'
import { teamsOfRow } from '../../common/teamLists'
import { canScore, roleScopes } from '../access'
import { lockPlayerEdits } from '../admin/people'
import type { Actor } from '../auth/sessions'
import type { ValkeyCache } from '../cache/valkeyCache'
import { lockGameTeams } from '../db/advisoryLocks'
import type { Database } from '../db/database'
import { atBatOf } from '../events/atBatInProgress'
import { playsDigest, postGamePlays } from '../events/postPlays'
import { recordIn } from '../events/wireRecords'
import type { AuditSubject } from '../middleware/withAudit'
import { forgetRecap } from '../recap/queue'
import { resolveScoringGame } from '../scoring/openRow'
import { contextOf } from '../scoring/replayContext'
import { notifyPlaysChanged } from '../socket/gameChanges'
import { noteGameFigures } from '../socket/syncRevision'
import {
  archivablePlays,
  type ArchivedGame,
  archivePlays,
  gameFigures
} from './playArchive'
import { PLAYS_CHANGED } from './resetSwap'

export const REOPEN_REFUSED =
  'Only someone who can score this game may reopen it'
export const FORFEIT_STANDS =
  'This game has a forfeit. Undo the forfeit to reopen the game.'

export interface Reopened {
  answer: ReopenAnswer
  /** What the request's audit row says; none for a game left as it was. */
  audit?: AuditSubject
}

/**
 * Reopens a finished game for whoever may score either team, in the caller's
 * transaction, as `reopenEffect` decides for what the game stores:
 *
 * - `undo` undoes End Game on the plays TeamStation scored (`undoEndGame`);
 * - `scoreOnly` and `deletePlays` archive the game, delete its plays and
 *   carry its score into scoring (`carryScore`).
 *
 * Refused for a cancelled or withdrawn game, for one whose forfeit stands
 * (only `DELETE /games/:gameId/forfeit` takes a forfeit back, by rights of
 * its own, and leaves the game as its plays have it), and when it no longer
 * does what `confirmed` says its sender was shown; a reopen that deletes
 * plays must name them as they stand. A game that is not final is answered
 * as it is: another scorer reopened it first.
 */
export async function reopenGame(
  trx: Transaction<Database>,
  actor: Actor,
  gameId: string,
  confirmed: ReopenConfirmed,
  /** Where the post leaves the game socket's frame. */
  cache?: ValkeyCache
): Promise<Reopened> {
  // The order every roster writer locks in: people, the teams, the game.
  await lockPlayerEdits(trx)
  await lockGameTeams(trx, gameId)
  const game = await trx
    .selectFrom('games')
    .selectAll()
    .where('id', '=', gameId)
    .forUpdate()
    .executeTakeFirst()
  if (game == null) throw notFound()
  const roles = await roleScopes(trx, actor.userId, actor.isAdmin)
  if (
    !canScore(roles, game.home_team_id) &&
    !canScore(roles, game.away_team_id)
  )
    throw forbidden(REOPEN_REFUSED)
  if (game.status === 'cancelled' || systemCancelled(game.cancellation_reason))
    throw conflict(WITHDRAWN_GAME)
  if (game.status !== 'final')
    return {
      answer: {
        status: game.status,
        generation: game.play_generation,
        reopened: false
      }
    }
  if (game.official_result != null) throw conflict(FORFEIT_STANDS)
  const plays = await archivablePlays(trx, gameId)
  const stored = {
    plays: plays.map(play => play.gumbo as GumboPlay),
    currentPlay: atBatOf(game, plays.length > 0) as CurrentPlay | null
  }
  const effect = reopenEffect(stored)
  if (
    effect !== confirmed.effect ||
    (effect === 'deletePlays' &&
      (confirmed.playsDigest !== playsDigest(plays, stored.currentPlay) ||
        confirmed.generation !== game.play_generation))
  )
    throw conflict(PLAYS_CHANGED)
  if (effect === 'undo') await undoEndGame(trx, actor, game, stored, cache)
  else await carryScore(trx, actor, game, plays, cache)

  const after = await trx
    .selectFrom('games')
    .select(eb => [
      'home_team_id',
      'away_team_id',
      'status',
      'home_score',
      'away_score',
      'play_generation',
      eb
        .selectFrom('events')
        .select(events => events.fn.countAll<string>().as('plays'))
        .where('gameId', '=', gameId)
        .as('plays')
    ])
    .where('id', '=', gameId)
    .executeTakeFirstOrThrow()
  return {
    answer: {
      status: after.status,
      generation: after.play_generation,
      reopened: true
    },
    audit: {
      entityType: 'game',
      entityId: gameId,
      before: gameFigures(game, plays.length),
      after: { ...gameFigures(after, Number(after.plays)), effect }
    }
  }
}

const endsGame = (action: ScoringAction): boolean =>
  action.type === 'gameFlow' && action.kind === 'endGame'

/**
 * Takes End Game off a game TeamStation scored, as its scorer's Undo would,
 * and posts the result as that scorer. The session's own change is enough
 * for a game TeamStation owns, unless it leaves a stored record holding End
 * Game: an import files it inside its last play's own record, which the
 * session's fold already names no different. Then the whole game is posted.
 */
async function undoEndGame(
  trx: Transaction<Database>,
  actor: Actor,
  game: ArchivedGame,
  rows: { plays: GumboPlay[]; currentPlay: CurrentPlay | null },
  cache?: ValkeyCache
): Promise<void> {
  const stored = await resolveScoringGame(
    trx,
    {
      generation: game.play_generation,
      ...(game.scoring_mutation == null
        ? {}
        : { scoringMutation: asScoringMutation(game.scoring_mutation) }),
      ...rows
    },
    { gameId: game.id }
  )
  if (
    [...stored.plays, stored.currentPlay].some(
      play => play?.teamStation != null && storedRecordOf(play) == null
    )
  )
    throw conflict('The stored game cannot be read')
  const context = await contextOf(trx, game.id, game, stored)
  if (context == null) throw conflict('The stored game cannot be read')
  const ended = rows.plays
    .filter(play => storedRecordOf(play)?.actions.some(endsGame) === true)
    .map(play => play.about.atBatIndex)
  const clears = (change: SaveChange): boolean => {
    const written = new Set([
      ...change.remove,
      ...change.plays.map(play => play.about.atBatIndex)
    ])
    return ended.every(index => written.has(index))
  }
  // An import never marked its game as started. Unmarked, the post would be
  // taken for the one the game began with, and its old lineups would become
  // both teams' defaults. A game that has not begun loses the mark again.
  if (game.lineup_started_at == null)
    await trx
      .updateTable('games')
      .set({ lineup_started_at: new Date() })
      .where('id', '=', game.id)
      .execute()
  const post = async (change: SaveChange): Promise<StoredGame> => {
    const posted = await postGamePlays(
      trx,
      game.id,
      asPostEventsBody({
        ...change,
        mode: 'live',
        source: { system: 'teamstation' }
      }),
      undefined,
      undefined,
      {
        scoringUserId: actor.userId,
        scoringAuthor: true,
        answer: 'all',
        cache
      }
    )
    return {
      scoringMutation: posted.scoringMutation,
      generation: posted.generation,
      plays: posted.plays.map(row => row.gumbo as GumboPlay),
      currentPlay: posted.currentPlay as CurrentPlay | null
    }
  }
  let posted = false
  let failure: Error | undefined
  const store: EventStore = {
    load: async () => stored,
    save: async (_id, change) => {
      posted = true
      try {
        return await post(
          game.scoringOwner === 'teamstation' && clears(change)
            ? change
            : session.wholeChange()
        )
      } catch (error) {
        failure = error instanceof Error ? error : new Error(String(error))
        throw failure
      }
    }
  }
  const session = await ScoringSession.open(store, game.id, context, {
    setTimer: () => null,
    clearTimer: () => undefined
  })
  if (session.problem != null) throw conflict(session.problem)
  const problem = session.sync(
    session.actions.filter(action => !endsGame(action)),
    [],
    true
  )[0]
  if (problem != null) throw conflict(problem.message)
  await session.flush()
  // The post's own refusal, not the session's account of it.
  if (failure != null) throw failure
  if (session.problem != null) throw conflict(session.problem)
  // A game made final by a post of its score alone holds no End Game to take
  // off, so the session has nothing of its own to save.
  if (!posted) await post(session.wholeChange())
}

/**
 * Reopens a game TeamStation has no plays of its own for: the game is
 * archived as it stood, its plays and tags are deleted, and its score is
 * posted as the plays that carry it (`carriedScore`), on a new play
 * generation, so a device still on the old plays is refused. Lineups saved
 * before the game go with the post, as the at-bat in progress of the half it
 * opens in: with plays stored, nobody reads them from `pregame`.
 */
async function carryScore(
  trx: Transaction<Database>,
  actor: Actor,
  game: ArchivedGame,
  plays: Awaited<ReturnType<typeof archivablePlays>>,
  cache?: ValkeyCache
): Promise<void> {
  await archivePlays(trx, {
    game,
    plays,
    actorUserId: actor.userId,
    reason: 'reopen'
  })
  await trx
    .updateTable('games')
    .set({
      status: 'inProgress',
      scoringOwner: 'teamstation',
      play_generation: sql<number>`play_generation + 1`,
      currentPlay: null,
      scoring_mutation: null,
      scoring_authorship: null,
      lineups_digest: null,
      updated_at: new Date()
    })
    .where('id', '=', game.id)
    .execute()
  const carried = carriedScore({
    linescore: game.linescore,
    awayScore: game.away_score,
    homeScore: game.home_score
  })
  const { inning, halfInning, isTopInning } = carried[carried.length - 1].about
  const teamStation = lineupsSaved(game)
  const currentPlay =
    teamStation == null
      ? null
      : {
          about: {
            atBatIndex: carried.length,
            inning,
            halfInning,
            isTopInning,
            isComplete: false,
            hasOut: false,
            hasReview: false
          },
          teamStation
        }
  if (currentPlay != null)
    await assertOpens(trx, game, {
      plays: carried,
      currentPlay: currentPlay as unknown as CurrentPlay
    })
  await postGamePlays(
    trx,
    game.id,
    asPostEventsBody({
      mode: 'live',
      source: { system: 'teamstation' },
      plays: carried,
      currentPlay,
      // The fence the game was played to, which its first plays fix again.
      fenceDistanceFt: game.fence_distance_ft ?? undefined
    }),
    undefined,
    undefined,
    { answer: 'edits', cache }
  )
  // The post found a game that was not final, so it told no list that a
  // result left them, nor a screen that the plays it holds are gone.
  // Nor did it drop a recap of the plays deleted here.
  await noteGameFigures(trx, game.id)
  await forgetRecap(trx, game.id)
  await notifyPlaysChanged(trx, game.id)
}

/**
 * Refuses a reopen that would leave a game no scorer could open: one whose
 * saved lineups do not replay on the score it carries.
 */
async function assertOpens(
  trx: Transaction<Database>,
  game: ArchivedGame,
  carried: { plays: GumboPlay[]; currentPlay: CurrentPlay | null }
): Promise<void> {
  const stored = await resolveScoringGame(
    trx,
    { generation: game.play_generation, ...carried },
    { gameId: game.id }
  )
  const context = await contextOf(trx, game.id, game, stored)
  if (context == null) throw conflict('The stored game cannot be read')
  const session = await ScoringSession.open(
    { load: async () => stored, save: async () => stored },
    game.id,
    context,
    { setTimer: () => null, clearTimer: () => undefined }
  )
  if (session.problem != null) throw conflict(session.problem)
  session.close()
}

/**
 * The lineups saved before a game nobody scored, wherever an older write
 * left them (`swapGameSides`), or null for none that reads under its teams.
 */
function lineupsSaved(game: ArchivedGame): unknown {
  const raw = game.pregame ?? recordIn(game.currentPlay)
  return recordOf({ teamStation: raw }, teamsOfRow(game)) == null ? null : raw
}
