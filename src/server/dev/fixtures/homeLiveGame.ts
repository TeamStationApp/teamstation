import { makeId } from '../../../common/ids'
import { createTeam } from '../../teams/createTeam'
import {
  createAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

/** Invented people with MLB players' names, as `AGENTS.md` asks of test data. */
const PEOPLE = {
  admin: { first: 'Walter', last: 'Alston' },
  scorer: { first: 'Vin', last: 'Scully' },
  reader: { first: 'Duke', last: 'Snider' }
}

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

function day(offset: number): string {
  return new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10)
}

/**
 * A game going live under Home (`app-shell/refresh/home-coalesce`).
 *
 * - Two teams in a division, made by an administrator. The game between them
 *   is scheduled to start at the seed time and to end two hours later, and
 *   has no plays yet.
 * - The scorer is a scorekeeper of the home team, and posts the plays
 *   through the API.
 * - The reader is a member of the home team, so the game's notices reach
 *   their Home.
 *
 * Every group's name ends in the nonce.
 */
export async function runHomeLiveGame(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'home-live-game'
  const named = (name: string): string => `${name} ${nonce}`
  const admin = await createAccount(context, world, 'admin', PEOPLE.admin)
  const scorer = await createAccount(context, world, 'scorer', PEOPLE.scorer)
  const reader = await createAccount(context, world, 'reader', PEOPLE.reader)
  const ids: Record<string, string> = {
    league: makeId('league'),
    division: makeId('division'),
    game: makeId('game')
  }
  await db
    .insertInto('leagues')
    .values({ id: ids.league, name: named('Demo League') })
    .execute()
  await db
    .insertInto('divisions')
    .values({
      id: ids.division,
      league_id: ids.league,
      name: named('Demo Regular'),
      year: Number(day(0).slice(0, 4)),
      starts_on: day(-30),
      ends_on: day(90)
    })
    .execute()
  for (const [key, name] of [
    ['homeTeam', 'Demo Hawks'],
    ['awayTeam', 'Demo Owls']
  ] as const) {
    const team = await createTeam(
      db,
      { name: named(name), externalIds: [] },
      { userId: admin.userId, isAdmin: false }
    )
    ids[key] = team.id
    await db
      .insertInto('division_teams')
      .values({ division_id: ids.division, team_id: team.id })
      .execute()
  }
  await db
    .insertInto('scope_roles')
    .values({
      id: makeId('scopeRole'),
      user_id: scorer.userId,
      scope_type: 'team',
      scope_id: ids.homeTeam,
      role: 'scorekeeper',
      granted_by: admin.userId
    })
    .execute()
  await db
    .insertInto('memberships')
    .values({
      id: makeId('membership'),
      user_id: reader.userId,
      team_id: ids.homeTeam,
      role: 'member',
      is_player: false
    })
    .execute()
  const start = Date.now()
  await db
    .insertInto('games')
    .values({
      id: ids.game,
      home_team_id: ids.homeTeam,
      away_team_id: ids.awayTeam,
      division_id: ids.division,
      start_at: new Date(start),
      end_at: new Date(start + 2 * HOUR_MS),
      status: 'scheduled'
    })
    .execute()

  return {
    world,
    nonce,
    accounts: { admin, scorer, reader },
    ids
  }
}
