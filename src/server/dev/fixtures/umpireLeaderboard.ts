import { makeId } from '../../../common/ids'
import {
  LEADERBOARD_IDLE,
  LEADERBOARD_RANKED
} from '../../../test/leaderboardFixture'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type Person,
  type WorldContext
} from './accounts'

export const WORLD = 'umpire-leaderboard'

/** How many games the leaderboard world's league holds; the first six are final. */
export const LEADERBOARD_GAMES = 12
export const LEADERBOARD_FINAL = 6

/** The role a ranked umpire signs in as: `umpire1` has the most games. */
export function rankedRole(index: number): string {
  return `umpire${index + 1}`
}

function personOf(name: string): Person {
  const [first, ...rest] = name.split(' ')
  return { first, last: rest.join(' ') }
}

/**
 * The umpire leaderboard's league (`src/test/leaderboardFixture.ts`'s
 * `seedLeaderboard`, on its own league rather than `umpireFixture`'s): an
 * `admin` who administers it and is one of its umpires, as `umpireFixture`'s
 * Babe Ruth is; a second idle umpire (`junior`, as its 104 is); the twelve
 * ranked umpires, the first with twelve games down to the last with one;
 * and `idle`, who has worked none. Fifteen umpires in all. Twelve games of
 * the league's division, the first six final, each umpire assigned to the
 * first of them as many as their count. Every umpire signs in with a
 * password; only the admin administers the league.
 */
export async function runUmpireLeaderboard(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const admin = await createAccount(context, WORLD, 'admin', {
    first: 'Tommy',
    last: 'Lasorda'
  })
  const junior = await createAccount(context, WORLD, 'junior', {
    first: 'Yogi',
    last: 'Berra'
  })
  const ranked: FixtureAccount[] = []
  for (const [index, { name }] of LEADERBOARD_RANKED.entries())
    ranked.push(
      await createAccount(context, WORLD, rankedRole(index), personOf(name))
    )
  const idle = await createAccount(
    context,
    WORLD,
    'idle',
    personOf(LEADERBOARD_IDLE.name)
  )

  const now = new Date()
  const league = makeId('league')
  const division = makeId('division')
  const home = makeId('team')
  const away = makeId('team')
  await db
    .insertInto('leagues')
    .values({
      id: league,
      name: `Leaderboard League ${nonce}`,
      short_name: null,
      locality: null,
      website: null,
      logo_path: null,
      logo_sha256: null,
      logo_source: null,
      logo_updated_at: null,
      notes: null,
      era_innings: null,
      fence_distance_ft: null,
      umpire_management: true,
      umpire_credits: true,
      created_at: now,
      updated_at: now
    })
    .execute()
  await db
    .insertInto('scope_roles')
    .values({
      id: makeId('scopeRole'),
      user_id: admin.userId,
      scope_type: 'league',
      scope_id: league,
      role: 'admin',
      granted_by: null,
      granted_at: now
    })
    .execute()
  await db
    .insertInto('divisions')
    .values({
      id: division,
      league_id: league,
      name: `Leaderboard Division ${nonce}`,
      year: now.getUTCFullYear(),
      starts_on: `${now.getUTCFullYear()}-01-01`,
      ends_on: `${now.getUTCFullYear()}-12-31`
    })
    .execute()
  for (const [id, name] of [
    [home, `Leaderboard Hawks ${nonce}`],
    [away, `Leaderboard Owls ${nonce}`]
  ]) {
    await db.insertInto('teams').values({ id, name }).execute()
    await db
      .insertInto('division_teams')
      .values({ division_id: division, team_id: id })
      .execute()
  }
  // The plate umpire's type, under an id of this world's own.
  const plate = makeId('umpireType')
  await db
    .insertInto('umpire_types')
    .values({ id: plate, league_id: league, name: 'Plate', position: 0 })
    .execute()
  await db
    .insertInto('league_umpires')
    .values(
      [admin, junior, ...ranked, idle].map(person => ({
        league_id: league,
        user_id: person.userId,
        granted_by: admin.userId
      }))
    )
    .execute()
  // The games are a month off: none has happened, whatever the date; the
  // first six are final by their status, which is all the leaderboard reads.
  const start = new Date(now.getTime() + 30 * 86_400_000)
  const games = Array.from({ length: LEADERBOARD_GAMES }, (_, i) => ({
    id: makeId('game'),
    home_team_id: home,
    away_team_id: away,
    division_id: division,
    start_at: start,
    status: i < LEADERBOARD_FINAL ? ('final' as const) : ('scheduled' as const)
  }))
  await db.insertInto('games').values(games).execute()
  await db
    .insertInto('umpire_assignments')
    .values(
      LEADERBOARD_RANKED.flatMap(({ games: count }, slot) =>
        games.slice(0, count).map(game => ({
          game_id: game.id,
          slot: `${plate}:${slot + 1}`,
          user_id: ranked[slot].userId,
          assigned_by: admin.userId
        }))
      )
    )
    .execute()

  const accounts: Record<string, FixtureAccount> = { admin, junior, idle }
  for (const [index, account] of ranked.entries())
    accounts[rankedRole(index)] = account
  return {
    world: WORLD,
    nonce,
    accounts,
    ids: {
      league,
      division,
      homeTeam: home,
      awayTeam: away,
      plateType: plate,
      games: games.map(game => game.id).join(',')
    }
  }
}
