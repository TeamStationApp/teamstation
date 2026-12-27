import type { Kysely } from 'kysely'

import { memoryStore } from '../app/scoring/scoringSource'
import type { CurrentPlay, GumboPlay } from '../common/gumboPlay'
import { makeId } from '../common/ids'
import type { ScoringAction } from '../common/scoring/actions'
import { importBodyOf, type ImportedFromV1 } from '../common/scoring/importBody'
import { ScoringSession, type SessionContext } from '../common/scoring/session'
import type { GameSetup } from '../common/scoring/state'
import type { SideTeams } from '../common/scoring/teamRecord'
import { type UserId, userIdOfGumbo } from '../common/userId'
import type { Database } from '../server/db/database'
import {
  type ImportAnswerV1,
  type ImportOptions,
  importPlays
} from '../server/import/v1/replay'

/**
 * Integration-test help for import API v1: games whose plays an import
 * stores, built from plays TeamStation scored, as the importer sends them.
 */

/**
 * The account of each session id the database knows (`gumbo_ids`), else
 * the one `userIdOfGumbo` names: how a test's players are found by account.
 */
export async function accountsOf(
  db: Kysely<Database>
): Promise<(id: number) => UserId> {
  const rows = await db
    .selectFrom('gumbo_ids')
    .select(['gumbo_id', 'user_id'])
    .execute()
  const users = new Map(rows.map(row => [row.gumbo_id, row.user_id]))
  return id => users.get(id) ?? userIdOfGumbo(id)
}

/**
 * Puts every player of `setup` on his team as a member who plays, unless he
 * is one already, so that import API v1 finds him among the game's people.
 */
export async function rosterSetup(
  db: Kysely<Database>,
  setup: GameSetup
): Promise<void> {
  const accountOf = await accountsOf(db)
  for (const player of Object.values(setup.players)) {
    const userId = accountOf(player.id)
    const found = await db
      .selectFrom('memberships')
      .select('id')
      .where('user_id', '=', userId)
      .where('team_id', '=', player.teamId)
      .executeTakeFirst()
    if (found == null)
      await db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: userId,
          team_id: player.teamId,
          role: 'member',
          is_player: true,
          jersey: player.jersey
        })
        .execute()
  }
}

/**
 * Scores `actions` through a session held in memory, as the app scores
 * them, action `i` taken at `timeOf(i)`. Answers the plays as the session
 * would save them, the at-bat in progress last when there is one.
 */
export async function scoredPlays(
  context: SessionContext,
  actions: readonly ScoringAction[],
  timeOf: (i: number) => string
): Promise<Array<GumboPlay | CurrentPlay>> {
  let clock = new Date(timeOf(0))
  const session = await ScoringSession.open(
    memoryStore(),
    context.gamePk,
    context,
    { now: () => clock, setTimer: () => null, clearTimer: () => undefined }
  )
  try {
    actions.forEach((action, i) => {
      clock = new Date(timeOf(i))
      const problems = session.apply(action, { time: timeOf(i) }).problems
      if (problems.length > 0) throw new Error(JSON.stringify(problems))
    })
    const picture = session.picture()
    return [
      ...picture.plays.values(),
      ...(picture.current == null ? [] : [picture.current])
    ]
  } finally {
    session.close()
  }
}

/**
 * Stores `plays`, scored in TeamStation, on the game through import API v1:
 * their records' actions and times, each player named by his account
 * (`accountsOf`). Every player must be one of the game's people
 * (`rosterSetup`).
 */
export async function importScored(
  db: Kysely<Database>,
  gameId: string,
  plays: readonly unknown[],
  teams: SideTeams,
  options: ImportOptions & { importedFrom?: ImportedFromV1 } = {}
): Promise<ImportAnswerV1> {
  const { importedFrom, ...rest } = options
  const accountOf = await accountsOf(db)
  return await importPlays(
    db,
    gameId,
    importBodyOf(
      plays,
      accountOf,
      importedFrom ?? { system: 'outsideScorer', eventId: gameId },
      { away: { id: teams.away.id }, home: { id: teams.home.id } }
    ),
    rest
  )
}
