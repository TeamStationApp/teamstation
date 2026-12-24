import type { Kysely } from 'kysely'
import { Pool } from 'pg'

import { userIdOfGumbo } from '../common/userId'
import { migrations } from '../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../migrate/testDatabase'
import type { Actor } from '../server/auth/sessions'
import { type Database, makeDatabase } from '../server/db/database'
import { insertFixtureUsers } from './insertFixtureUsers'

/**
 * A league of two seasons and another league of one, on a database of its
 * own, with rows written straight to it: who is in a season is a question of
 * memberships, divisions, merges and `season_players`, which a test sets up
 * one at a time.
 */
export interface SeasonPlayersWorld {
  db: Kysely<Database>
  /** The same database, adding to `counted` for each statement. */
  counting: Kysely<Database>
  counted: { statements: number }
  /** Administers `league`. */
  admin: Actor
  league: string
  /** `league`'s seasons, with a division each. */
  spring: string
  fall: string
  springDivision: string
  fallDivision: string
  otherLeague: string
  otherSeason: string
  otherDivision: string
  /** A person with no account of their own to sign in to, by name. */
  person: (name: string, extra?: Record<string, unknown>) => Promise<string>
  people: (names: string[]) => Promise<string[]>
  /** A team of `leagueId`, active in `divisionId` when it is given. */
  team: (
    name: string,
    leagueId: string | null,
    divisionId?: string,
    active?: boolean
  ) => Promise<string>
  play: (teamId: string, userIds: string[], isPlayer?: boolean) => Promise<void>
  add: (seasonId: string, userIds: string[]) => Promise<void>
  /** Closes one account into another, as a merge of people leaves them. */
  merge: (closing: string, keeping: string) => Promise<void>
  close: () => Promise<void>
}

let worlds = 0

export async function seasonPlayersWorld(): Promise<SeasonPlayersWorld> {
  const name = `teamstation_season_players_${process.pid}_${++worlds}_${Date.now()}`
  const admin = new Pool({ connectionString: testDatabaseUrl })
  await createMigratedDatabase(admin, name, migrations)
  const db = makeDatabase(testDatabaseUrlOf(name))
  const counted = { statements: 0 }
  const counting = db.withPlugin({
    transformQuery(args) {
      counted.statements++
      return args.node
    },
    async transformResult(args) {
      return args.result
    }
  })
  let key = 0
  const id = (prefix: string): string =>
    `${prefix}_sp${String(++key).padStart(6, '0')}`
  const now = new Date()
  const dates = { created_at: now, updated_at: now }

  const people = async (
    names: string[],
    extra: Record<string, unknown> = {}
  ): Promise<string[]> => {
    const rows = names.map(display => {
      const [first, ...rest] = display.split(' ')
      return {
        id: userIdOfGumbo(700000 + ++key),
        display_name: display,
        first_name: first,
        last_name: rest.join(' '),
        login_enabled: false,
        ...extra
      }
    })
    if (rows.length > 0) await insertFixtureUsers(db, rows)
    return rows.map(row => row.id)
  }
  const league = async (leagueName: string): Promise<string> => {
    const leagueId = id('lea')
    await db
      .insertInto('leagues')
      .values({ id: leagueId, name: leagueName, ...dates })
      .execute()
    return leagueId
  }
  const season = async (
    seasonName: string,
    leagueId: string
  ): Promise<string> => {
    const seasonId = id('szn')
    await db
      .insertInto('seasons')
      .values({
        id: seasonId,
        league_id: leagueId,
        name: seasonName,
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        timezone: 'UTC',
        ...dates
      })
      .execute()
    return seasonId
  }
  const division = async (
    divisionName: string,
    leagueId: string,
    seasonId: string
  ): Promise<string> => {
    const divisionId = id('sea')
    await db
      .insertInto('divisions')
      .values({
        id: divisionId,
        league_id: leagueId,
        season_id: seasonId,
        name: divisionName,
        year: 2027,
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        timezone: 'UTC'
      })
      .execute()
    return divisionId
  }

  const demo = await league('Demo League')
  const other = await league('Demo Other League')
  const spring = await season('Demo Spring', demo)
  const fall = await season('Demo Fall', demo)
  const otherSeason = await season('Demo Other Season', other)
  const springDivision = await division('Demo Majors', demo, spring)
  const fallDivision = await division('Demo Minors', demo, fall)
  const otherDivision = await division('Demo Other', other, otherSeason)
  const [adminId] = await people(['Derek Jeter'], { login_enabled: true })
  await db
    .insertInto('scope_roles')
    .values({
      id: id('rol'),
      user_id: adminId,
      scope_type: 'league',
      scope_id: demo,
      role: 'admin',
      granted_by: adminId
    })
    .execute()

  return {
    db,
    counting,
    counted,
    admin: { userId: adminId, isAdmin: false, scopes: [] },
    league: demo,
    spring,
    fall,
    springDivision,
    fallDivision,
    otherLeague: other,
    otherSeason,
    otherDivision,
    person: async (display, extra) => (await people([display], extra))[0],
    people: async names => await people(names),
    team: async (teamName, leagueId, divisionId, active = true) => {
      const teamId = id('tem')
      await db
        .insertInto('teams')
        .values({ id: teamId, league_id: leagueId, name: teamName })
        .execute()
      if (divisionId != null)
        await db
          .insertInto('division_teams')
          .values({ division_id: divisionId, team_id: teamId, active })
          .execute()
      return teamId
    },
    play: async (teamId, userIds, isPlayer = true) => {
      await db
        .insertInto('memberships')
        .values(
          userIds.map(userId => ({
            id: id('mem'),
            user_id: userId,
            team_id: teamId,
            is_player: isPlayer
          }))
        )
        .execute()
    },
    add: async (seasonId, userIds) => {
      await db
        .insertInto('season_players')
        .values(
          userIds.map(userId => ({ season_id: seasonId, user_id: userId }))
        )
        .execute()
    },
    merge: async (closing, keeping) => {
      await db
        .updateTable('users')
        .set({ merged_into: keeping })
        .where('id', '=', closing)
        .execute()
    },
    close: async () => {
      await db.destroy()
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  }
}

/** Every page of a list, each asked with the cursor of the one before. */
export async function everyPage<T>(
  read: (cursor?: string) => Promise<{ items: T[]; nextCursor: string | null }>
): Promise<T[][]> {
  const pages: T[][] = []
  let cursor: string | undefined
  for (;;) {
    const page = await read(cursor)
    pages.push(page.items)
    if (page.nextCursor == null) return pages
    cursor = page.nextCursor
  }
}
