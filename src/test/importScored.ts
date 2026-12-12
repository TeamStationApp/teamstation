import type { Kysely } from 'kysely'

import { makeId } from '../common/ids'
import type { ScoringAction } from '../common/scoring/actions'
import { importBodyOf, type ImportedFromV1 } from '../common/scoring/importBody'
import { ScoringSession, type SessionContext } from '../common/scoring/session'
import { userIdOfGumbo } from '../common/userId'
import type { Database } from '../server/db/database'
import { type ImportAnswerV1, importPlays } from '../server/import/v1/replay'

/**
 * A game's plays stored through import API v1, for integration tests: the
 * actions scored in memory through `ScoringSession`, each at its own time,
 * and sent as `importBodyOf` builds a body from the plays that leaves. The
 * players are named by user id, read from their session ids as
 * `addScorableTeams` makes them (`userIdOfGumbo`).
 */

/**
 * Rosters every player of a context's setup on his team, so an import can
 * name him: the game's people are its teams' rosters.
 */
export async function rosterSetup(
  db: Kysely<Database>,
  context: Pick<SessionContext, 'setup'>
): Promise<void> {
  await db
    .insertInto('memberships')
    .values(
      Object.values(context.setup.players).map(player => ({
        id: makeId('membership'),
        user_id: userIdOfGumbo(player.id),
        team_id: player.teamId,
        role: 'member' as const,
        is_player: true
      }))
    )
    .execute()
}

/** Imports the game `actions` score, action `i` taken at `timeOf(i)`. */
export async function importScored(
  db: Kysely<Database>,
  gameId: string,
  context: Pick<SessionContext, 'teams' | 'setup'>,
  actions: readonly ScoringAction[],
  timeOf: (i: number) => string,
  importedFrom: ImportedFromV1
): Promise<ImportAnswerV1> {
  let clock = new Date(timeOf(0))
  const session = await ScoringSession.open(
    {
      load: async () => ({ plays: [], currentPlay: null }),
      save: async () => {
        throw new Error('The scoring is held in memory')
      }
    },
    gameId,
    { gamePk: gameId, ...context },
    {
      now: () => clock,
      setTimer: () => null,
      clearTimer: () => undefined
    }
  )
  try {
    actions.forEach((action, i) => {
      clock = new Date(timeOf(i))
      const problems = session.apply(action, { time: timeOf(i) }).problems
      if (problems.length > 0) throw new Error(problems[0].message)
    })
    const picture = session.picture()
    return await importPlays(
      db,
      gameId,
      // The at-bat in progress too: its record holds the action that closed
      // the last play.
      importBodyOf(
        [
          ...picture.plays.values(),
          ...(picture.current == null ? [] : [picture.current])
        ],
        id => userIdOfGumbo(id),
        importedFrom,
        context.teams
      )
    )
  } finally {
    session.close()
  }
}
