import { makeId } from '../../../common/ids'
import { finalGame, inProgressGame } from '../../../test/replayGameFixture'
import { drain } from '../../statsBuilder/builder'
import {
  createAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'
import { createReplaySides, postScoredGame } from './replaySides'

/**
 * The replay fixture's game, finished and in progress, as the replay seed
 * stores it (`src/server/dev/replaySeed.ts`), but under ids of its own so a
 * world never meets another on a shared stack: the Harbor Hawks visit the
 * Valley Pines in a division of their own, each side's players rostered with
 * the seed's jerseys. `team` is a member of the Pines, and `scorer` keeps
 * their score.
 *
 * The finished game is the box score's: the visitors' pitchers took the
 * mound Cole, then Gil. The game in progress is the scorer's to go on with.
 */
export async function runReplayGames(
  context: WorldContext
): Promise<FixtureManifest> {
  const world = 'replay-games'
  const { db, nonce } = context
  const sides = await createReplaySides(db, {
    league: `Replay League ${nonce}`,
    division: {
      name: 'Replay Division',
      year: 2026,
      startsOn: '2026-01-01',
      endsOn: '2026-12-31'
    }
  })
  const { league, division, away, home, setup } = sides
  const team = await createAccount(context, world, 'team', {
    first: 'Clayton',
    last: 'Kershaw'
  })
  const scorer = await createAccount(context, world, 'scorer', {
    first: 'Walker',
    last: 'Buehler'
  })
  for (const account of [team, scorer])
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: account.userId,
        team_id: home,
        role: 'member'
      })
      .execute()
  await db
    .insertInto('scope_roles')
    .values({
      id: makeId('scopeRole'),
      user_id: scorer.userId,
      scope_type: 'team',
      scope_id: home,
      role: 'scorekeeper'
    })
    .execute()
  const games = { final: makeId('game'), inProgress: makeId('game') }
  for (const id of Object.values(games))
    await db
      .insertInto('games')
      .values({
        id,
        home_team_id: home,
        away_team_id: away,
        division_id: division,
        start_at: new Date(),
        venue: 'Replay Field',
        status: 'scheduled'
      })
      .execute()
  await postScoredGame(db, sides, games.final, await finalGame(setup))
  await postScoredGame(db, sides, games.inProgress, await inProgressGame(setup))
  await drain(db, () => new Date())
  return {
    world,
    nonce,
    accounts: { team, scorer },
    ids: {
      league,
      division,
      awayTeam: away,
      homeTeam: home,
      finalGame: games.final,
      inProgressGame: games.inProgress
    }
  }
}
