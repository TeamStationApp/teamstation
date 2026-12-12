import type { Kysely } from 'kysely'

import { memoryStore } from '../app/scoring/scoringSource'
import { liveEventsBody } from '../common/api'
import {
  asPostEventsBody,
  type CurrentPlay,
  type GumboPlay
} from '../common/gumboPlay'
import { makeId } from '../common/ids'
import type { ScoringAction } from '../common/scoring/actions'
import { recordOf } from '../common/scoring/gumbo'
import { importBodyOf, type ImportedFromV1 } from '../common/scoring/importBody'
import { newSetup } from '../common/scoring/lineup'
import { asScoringMutation } from '../common/scoring/scoringMutation'
import {
  type EventStore,
  ScoringSession,
  type SessionContext
} from '../common/scoring/session'
import { asUserId, userIdOfGumbo } from '../common/userId'
import type { Database } from '../server/db/database'
import { postGamePlays, readPlays } from '../server/events/postPlays'
import { gamePeople } from '../server/import/v1/actions'
import { type ImportAnswerV1, importPlays } from '../server/import/v1/replay'
import { startingContext } from '../server/routes/lineups'
import { contextOf } from '../server/scoring/replayContext'
import { ensureGumboId } from '../server/users/insertUser'
import { mintUserId } from './historicalUserIds'
import { insertFixtureUsers } from './insertFixtureUsers'

/**
 * A game's plays stored for integration tests the two ways TeamStation now
 * takes them: imported through import API v1 (`importScored`), for a test
 * that only needs the plays there, and scored as the scoring screen saves
 * them (`scoreLive`), for a test of the post itself.
 */

type Lineups = Pick<SessionContext, 'teams' | 'setup'>

/** A plate appearance that writes its play: three called strikes, closed. */
export const STRIKEOUT: ScoringAction[] = [
  { type: 'pitch', call: 'C' },
  { type: 'pitch', call: 'C' },
  { type: 'pitch', call: 'C' },
  { type: 'gameFlow', kind: 'closePlay' }
]

async function teamsOfGame(
  db: Kysely<Database>,
  gameId: string
): Promise<{ home_team_id: string; away_team_id: string }> {
  return await db
    .selectFrom('games')
    .select(['home_team_id', 'away_team_id'])
    .where('id', '=', gameId)
    .executeTakeFirstOrThrow()
}

/** Puts each player of `setup` on his team's roster, so an import can name him. */
export async function rosterSetup(
  db: Kysely<Database>,
  setup: SessionContext['setup']
): Promise<void> {
  const rows = Object.values(setup.players).map(player => ({
    id: makeId('membership'),
    user_id: userIdOfGumbo(player.id),
    team_id: player.teamId,
    is_player: true
  }))
  if (rows.length === 0) return
  await db
    .insertInto('memberships')
    .values(rows)
    .onConflict(oc =>
      oc.columns(['user_id', 'team_id']).doUpdateSet({ is_player: true })
    )
    .execute()
}

/**
 * The lineups a scorer opening the game starts from: both teams' rostered
 * players, each given his scoring identity first.
 */
export async function rosteredLineups(
  db: Kysely<Database>,
  gameId: string
): Promise<Lineups> {
  const game = await teamsOfGame(db, gameId)
  const players = await db
    .selectFrom('memberships')
    .select('user_id')
    .where('team_id', 'in', [game.home_team_id, game.away_team_id])
    .where('is_player', '=', true)
    .execute()
  for (const row of players) await ensureGumboId(db, asUserId(row.user_id))
  return await startingContext(db, gameId, game, () => false)
}

/**
 * Scores `actions` through a session on the source's clock, each at
 * `timeOf(i)` (by default a second apart, ending a second ago), then imports
 * the game through import API v1 (`importPlays`, a `PUT`), as a tool
 * bringing it from another app does. The lineups are `lineups`, or the
 * game's rostered players; every player must be on a roster of the game's
 * teams.
 */
export async function importScored(
  db: Kysely<Database>,
  gameId: string,
  actions: readonly ScoringAction[],
  options: {
    lineups?: Lineups
    timeOf?: (i: number) => number
    importedFrom?: ImportedFromV1
  } = {}
): Promise<ImportAnswerV1> {
  const lineups = options.lineups ?? (await rosteredLineups(db, gameId))
  const start = Date.now() - (actions.length + 1) * 1000
  const timeOf = options.timeOf ?? ((i: number) => start + i * 1000)
  let clock = new Date(timeOf(0))
  const session = await ScoringSession.open(
    memoryStore(),
    gameId,
    { gamePk: gameId, ...lineups },
    {
      now: () => clock,
      setTimer: () => null,
      clearTimer: () => undefined
    }
  )
  const plays: unknown[] = []
  try {
    actions.forEach((action, i) => {
      clock = new Date(timeOf(i))
      const problems = session.apply(action, {
        time: clock.toISOString()
      }).problems
      if (problems.length > 0)
        throw new Error(`Action ${i} (${action.type}): ${problems[0].message}`)
    })
    const picture = session.picture()
    plays.push(...picture.plays.values())
    // The at-bat in progress, once anything was done in it.
    const current = picture.current
    if ((recordOf(current, lineups.teams)?.actions.length ?? 0) > 0)
      plays.push(current)
  } finally {
    session.close()
  }
  const people = await gamePeople(db, gameId)
  const body = importBodyOf(
    plays,
    id => {
      const userId = people.userIdOf(id)
      if (userId == null)
        throw new Error(`Player ${id} is on neither roster of ${gameId}`)
      return userId
    },
    options.importedFrom ?? { system: 'testTool', eventId: gameId },
    lineups.teams
  )
  return await importPlays(db, gameId, body)
}

/**
 * Lineups of one new player on each side, a batter away and a pitcher at
 * home, on no roster.
 */
export async function pickupLineups(
  db: Kysely<Database>,
  gameId: string
): Promise<Lineups> {
  const game = await teamsOfGame(db, gameId)
  const names = await db
    .selectFrom('teams')
    .select(['id', 'name'])
    .where('id', 'in', [game.home_team_id, game.away_team_id])
    .execute()
  const team = (id: string): { id: string; name: string; logoUrl: null } => ({
    id,
    name: names.find(row => row.id === id)?.name ?? '',
    logoUrl: null
  })
  const teams = { away: team(game.away_team_id), home: team(game.home_team_id) }
  const now = new Date()
  const made = [mintUserId(() => false), mintUserId(() => false)]
  const labels = ['Away Batter', 'Home Pitcher']
  await insertFixtureUsers(
    db,
    made.map((one, i) => ({
      id: one.userId,
      legacyId: one.legacyId,
      display_name: labels[i],
      created_at: now,
      updated_at: now
    }))
  )
  const row = (i: number): Parameters<typeof newSetup>[1]['away'][number] => ({
    gumboId: made[i].userId,
    shortName: labels[i]
  })
  return { teams, setup: newSetup(teams, { away: [row(0)], home: [row(1)] }) }
}

/**
 * Scores `actions` on a game as the scoring screen saves them: a session
 * whose store posts its save through `postGamePlays` as a live TeamStation
 * post (`liveEventsBody`), flushed once at the end, so the actions make one
 * post. The lineups are the game's own records' when it holds any, else
 * `lineups`, else one new player on each side, on no roster. `authorize`
 * and `written` are handed to the post. A post refused, or answered as
 * superseded, throws.
 */
export async function scoreLive(
  db: Kysely<Database>,
  gameId: string,
  actions: readonly ScoringAction[],
  options: {
    lineups?: Lineups
    authorize?: Parameters<typeof postGamePlays>[3]
    written?: Parameters<typeof postGamePlays>[4]
  } = {}
): Promise<void> {
  const load = async (id: string): ReturnType<EventStore['load']> => {
    const game = await db
      .selectFrom('games')
      .select(['currentPlay', 'scoring_mutation'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
    return {
      plays: (await readPlays(db, id)).map(row => row.gumbo as GumboPlay),
      currentPlay: game.currentPlay as CurrentPlay | null,
      scoringMutation:
        game.scoring_mutation == null
          ? undefined
          : asScoringMutation(game.scoring_mutation)
    }
  }
  const failed: { error?: Error } = {}
  const store: EventStore = {
    load,
    save: async (id, change) => {
      try {
        const posted = await postGamePlays(
          db,
          id,
          asPostEventsBody(liveEventsBody(change)),
          options.authorize,
          options.written
        )
        if (posted.superseded === true)
          throw new Error('The post was answered as superseded')
      } catch (error) {
        failed.error =
          error instanceof Error ? error : new Error('The post failed')
        throw failed.error
      }
      return await load(id)
    }
  }
  const stored = await load(gameId)
  const recorded = await contextOf(
    db,
    gameId,
    await teamsOfGame(db, gameId),
    stored
  )
  const lineups =
    recorded ?? options.lineups ?? (await pickupLineups(db, gameId))
  const session = await ScoringSession.open(
    store,
    gameId,
    { gamePk: gameId, ...lineups },
    { setTimer: () => null, clearTimer: () => undefined }
  )
  try {
    actions.forEach((action, i) => {
      const problems = session.apply(action).problems
      if (problems.length > 0)
        throw new Error(`Action ${i} (${action.type}): ${problems[0].message}`)
    })
    await session.flush()
    if (failed.error != null) throw failed.error
    if (session.problem != null) throw new Error(session.problem)
  } finally {
    session.close()
  }
}
