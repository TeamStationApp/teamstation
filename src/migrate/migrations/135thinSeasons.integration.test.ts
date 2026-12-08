import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'
import { type DatabaseError, Pool, type PoolClient } from 'pg'

import { userIdOfGumbo } from '../../common/userId'
import { migrateDown, migrateUp } from '../runner'
import { type SchemaSnapshot, schemaSnapshot } from '../schemaSnapshot'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../testDatabase'
import { migration135ThinSeasons as migration } from './135thinSeasons'
import { migrations as all } from './index'

const through134 = all.slice(
  0,
  all.findIndex(m => m.name === migration.name)
)
const through135 = all.slice(
  0,
  all.findIndex(m => m.name === migration.name) + 1
)

const LEAGUE_A = 'lea_thin_a'
const LEAGUE_B = 'lea_thin_b'
/** League A's divisions before 135, and two with no league. */
const SPRING = 'sea_thin_spring'
const FALL = 'sea_thin_fall'
const LONE = 'sea_thin_lone'
const LONE_TOO = 'sea_thin_lone_too'
const HAWKS = 'tem_thin_hawks'
const OWLS = 'tem_thin_owls'
const SENDER = userIdOfGumbo(901350)

interface Effective {
  id: string
  seasonId: string | null
  startsOn: string
  endsOn: string
  timezone: string
  year: number
  overridden: boolean
}

describe('135: seasons group a league’s divisions', function () {
  this.timeout(120000)
  const name = `teamstation_thin_seasons_${process.pid}_${Date.now()}`
  let admin: Pool | undefined
  let pool: Pool | undefined
  let schema134: SchemaSnapshot

  const live = (): Pool => {
    if (pool == null) throw new Error('no database')
    return pool
  }
  const run = async (text: string, values: unknown[] = []): Promise<void> => {
    await live().query(text, values)
  }
  const rows = async <T>(text: string, values: unknown[] = []): Promise<T[]> =>
    (await live().query(text, values)).rows as T[]
  /** The error a statement is refused with. */
  const refusal = async (
    text: string,
    values: unknown[] = [],
    on: Pool | PoolClient = live()
  ): Promise<DatabaseError> => {
    try {
      await on.query(text, values)
    } catch (error) {
      return error as DatabaseError
    }
    throw new Error(`Not refused: ${text}`)
  }
  const division = async (id: string): Promise<Effective> =>
    (
      await rows<Effective>(
        `select id, season_id as "seasonId",
          to_char(starts_on, 'YYYY-MM-DD') as "startsOn",
          to_char(ends_on, 'YYYY-MM-DD') as "endsOn",
          timezone, year, dates_overridden as overridden
        from divisions where id = $1`,
        [id]
      )
    )[0]
  const season = async (
    id: string | null
  ): Promise<Record<string, string> | undefined> =>
    (
      await rows<Record<string, string>>(
        `select id, league_id as "leagueId", name,
          to_char(starts_on, 'YYYY-MM-DD') as "startsOn",
          to_char(ends_on, 'YYYY-MM-DD') as "endsOn", timezone
        from seasons where id = $1`,
        [id]
      )
    )[0]
  const seasonOf = async (divisionId: string): Promise<string> => {
    const { seasonId } = await division(divisionId)
    if (seasonId == null) throw new Error(`${divisionId} has no season`)
    return seasonId
  }
  const addDivision = async (
    id: string,
    leagueId: string | null,
    divisionName: string,
    startsOn = '2027-03-01',
    endsOn = '2027-05-31'
  ): Promise<void> => {
    await run(
      `insert into divisions (id, league_id, name, year, starts_on, ends_on, timezone)
      values ($1, $2, $3, 2027, $4, $5, 'UTC')`,
      [id, leagueId, divisionName, startsOn, endsOn]
    )
  }
  const addSeason = async (
    id: string,
    leagueId: string,
    seasonName: string,
    startsOn: string,
    endsOn: string,
    timezone = 'UTC'
  ): Promise<void> => {
    await run(
      `insert into seasons (id, league_id, name, starts_on, ends_on, timezone)
      values ($1, $2, $3, $4, $5, $6)`,
      [id, leagueId, seasonName, startsOn, endsOn, timezone]
    )
  }
  const join = async (
    divisionId: string,
    teamId: string,
    active = true
  ): Promise<void> => {
    await run(
      'insert into division_teams (division_id, team_id, active) values ($1, $2, $3)',
      [divisionId, teamId, active]
    )
  }

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    try {
      await admin.query('select 1')
    } catch {
      await admin.end()
      admin = undefined
      this.skip()
      return
    }
    await createMigratedDatabase(admin, name, through134)
    pool = new Pool({ connectionString: testDatabaseUrlOf(name), max: 4 })
    await run(
      `insert into users (id, display_name) values ($1, 'Synthetic sender')`,
      [SENDER]
    )
    await run(
      `insert into leagues (id, name) values
        ($1, 'Demo League A'), ($2, 'Demo League B')`,
      [LEAGUE_A, LEAGUE_B]
    )
    await run(
      `insert into divisions (id, league_id, name, year, starts_on, ends_on, timezone, created_at) values
        ($1, $5, 'Demo Spring', 2027, '2027-03-01', '2027-05-31', 'America/Chicago', '2026-01-02T03:04:05Z'),
        ($2, $5, 'Demo Fall', 2027, '2027-09-01', '2027-11-30', 'UTC', '2026-02-03T04:05:06Z'),
        ($3, null, 'Demo Lone', 2027, '2027-03-01', '2027-05-31', 'UTC', now()),
        ($4, null, 'Demo Lone Too', 2027, '2027-03-01', '2027-05-31', 'UTC', now())`,
      [SPRING, FALL, LONE, LONE_TOO, LEAGUE_A]
    )
    await run(
      `insert into teams (id, name) values ($1, 'Demo Hawks'), ($2, 'Demo Owls')`,
      [HAWKS, OWLS]
    )
    await join(SPRING, HAWKS)
    schema134 = await schemaSnapshot(live())
    expect((await migrateUp(live(), through135)).applied).deep.equals([
      migration.name
    ])
  })
  after(async function () {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  it('wraps every league division in a season of its own, and a league-less one in none', async function () {
    const spring = await division(SPRING)
    const fall = await division(FALL)
    expect(spring.seasonId).match(/^szn_[A-Za-z0-9_-]{16}$/)
    expect(fall.seasonId).match(/^szn_/)
    expect(spring.seasonId).not.equals(fall.seasonId)
    expect(await season(spring.seasonId)).deep.equals({
      id: spring.seasonId,
      leagueId: LEAGUE_A,
      name: 'Demo Spring',
      startsOn: '2027-03-01',
      endsOn: '2027-05-31',
      timezone: 'America/Chicago'
    })
    expect(await season(fall.seasonId)).deep.include({
      leagueId: LEAGUE_A,
      name: 'Demo Fall',
      startsOn: '2027-09-01',
      endsOn: '2027-11-30',
      timezone: 'UTC'
    })
    // Each season was made when its division was.
    expect(
      await rows(
        `select d.id from divisions d join seasons s on s.id = d.season_id
        where s.created_at <> d.created_at`
      )
    ).deep.equals([])
    expect(spring.overridden).equals(false)
    expect((await division(LONE)).seasonId).equals(null)
    expect((await division(LONE_TOO)).seasonId).equals(null)
    expect(await rows('select count(*)::int as n from seasons')).deep.equals([
      { n: 2 }
    ])
  })

  it('gives a league division written with no season one of its own, and clears it with the league', async function () {
    // Inserted into a league with no season: its own, named and dated as it is.
    await addDivision(
      'sea_thin_new',
      LEAGUE_A,
      'Demo New',
      '2028-03-01',
      '2028-05-31'
    )
    const made = await division('sea_thin_new')
    expect(await season(made.seasonId)).deep.include({
      leagueId: LEAGUE_A,
      name: 'Demo New',
      startsOn: '2028-03-01',
      endsOn: '2028-05-31'
    })
    // The year follows the start, whatever the insert said.
    expect(made.year).equals(2028)
    // With no league, none.
    await addDivision('sea_thin_free', null, 'Demo Free')
    expect((await division('sea_thin_free')).seasonId).equals(null)
    // Given a league, a season there.
    await run(
      `update divisions set league_id = $1 where id = 'sea_thin_free'`,
      [LEAGUE_A]
    )
    const joined = await division('sea_thin_free')
    expect(await season(joined.seasonId)).deep.include({
      leagueId: LEAGUE_A,
      name: 'Demo Free'
    })
    // Moved to another league, a season there; the old one stays.
    await run(
      `update divisions set league_id = $1 where id = 'sea_thin_free'`,
      [LEAGUE_B]
    )
    const moved = await division('sea_thin_free')
    expect(moved.seasonId).not.equals(joined.seasonId)
    expect(await season(moved.seasonId)).deep.include({ leagueId: LEAGUE_B })
    expect(await season(joined.seasonId)).deep.include({ leagueId: LEAGUE_A })
    // Moved to a league with one of its seasons named alongside, that one.
    await addSeason(
      'szn_thin_a_named',
      LEAGUE_A,
      'Demo Named',
      '2029-01-01',
      '2029-02-01'
    )
    await run(
      `update divisions set league_id = $1, season_id = 'szn_thin_a_named'
      where id = 'sea_thin_free'`,
      [LEAGUE_A]
    )
    expect(await division('sea_thin_free')).deep.include({
      seasonId: 'szn_thin_a_named',
      startsOn: '2029-01-01',
      endsOn: '2029-02-01',
      year: 2029
    })
    // Leaving its league clears its season and its override, and keeps the
    // dates it had.
    await run(
      `update divisions set dates_overridden = true, starts_on = '2029-01-05'
      where id = 'sea_thin_free'`
    )
    await run(
      `update divisions set league_id = null where id = 'sea_thin_free'`
    )
    expect(await division('sea_thin_free')).deep.include({
      seasonId: null,
      overridden: false,
      startsOn: '2029-01-05',
      endsOn: '2029-02-01'
    })
    // An edit that leaves the league alone is left alone.
    await run(`update divisions set name = 'Demo Renamed' where id = $1`, [
      'sea_thin_new'
    ])
    expect((await division('sea_thin_new')).seasonId).equals(made.seasonId)
  })

  it('makes no season for an insert of a division that is already there, as a seed run again is', async function () {
    await addDivision('sea_thin_seeded', LEAGUE_A, 'Demo Seeded')
    const seeded = await division('sea_thin_seeded')
    const count = async (): Promise<number> =>
      Number(
        (
          await rows<{ n: string }>(
            'select count(*) as n from seasons where league_id = $1',
            [LEAGUE_A]
          )
        )[0].n
      )
    const before = await count()
    // The before trigger runs ahead of on conflict: it must see the row.
    await run(
      `insert into divisions (id, league_id, name, year, starts_on, ends_on, timezone)
      values ('sea_thin_seeded', $1, 'Demo Seeded', 2027, '2027-03-01', '2027-05-31', 'UTC')
      on conflict (id) do nothing`,
      [LEAGUE_A]
    )
    expect(await count()).equals(before)
    expect(await division('sea_thin_seeded')).deep.equals(seeded)
    // A plain insert of it is refused, and leaves no season either.
    expect(
      (
        await refusal(
          `insert into divisions (id, league_id, name, year, starts_on, ends_on, timezone)
          values ('sea_thin_seeded', $1, 'Demo Seeded', 2027, '2027-03-01', '2027-05-31', 'UTC')`,
          [LEAGUE_A]
        )
      ).code
    ).equals('23505')
    expect(await count()).equals(before)
  })

  it('refuses a season of another league, none on a league division, and one on a league-less division (TS002)', async function () {
    await addDivision('sea_thin_b', LEAGUE_B, 'Demo B')
    const other = await seasonOf('sea_thin_b')
    const spring = await seasonOf(SPRING)
    for (const [text, values] of [
      ['update divisions set season_id = $1 where id = $2', [other, SPRING]],
      ['update divisions set season_id = null where id = $1', [SPRING]],
      ['update divisions set season_id = $1 where id = $2', [spring, LONE]],
      [
        `insert into divisions (id, league_id, season_id, name, year, starts_on, ends_on)
        values ('sea_thin_crossed', $1, $2, 'Demo Crossed', 2027, '2027-03-01', '2027-05-31')`,
        [LEAGUE_A, other]
      ]
    ] as const) {
      const error = await refusal(text, [...values])
      expect(error.code, text).equals('TS002')
      expect(error.message).equals('That season belongs to another league')
    }
    expect(await seasonOf(SPRING)).equals(spring)
    expect((await division(LONE)).seasonId).equals(null)
    // Deleting a league takes its divisions and its seasons in one statement.
    await run(
      `insert into leagues (id, name) values ('lea_thin_gone', 'Demo Gone')`
    )
    await addDivision('sea_thin_gone', 'lea_thin_gone', 'Demo Gone Division')
    const gone = await seasonOf('sea_thin_gone')
    await addSeason(
      'szn_thin_gone_empty',
      'lea_thin_gone',
      'Demo Empty',
      '2027-01-01',
      '2027-02-01'
    )
    await run(`delete from leagues where id = 'lea_thin_gone'`)
    expect(await division('sea_thin_gone')).equals(undefined)
    expect(await season(gone)).equals(undefined)
    expect(await season('szn_thin_gone_empty')).equals(undefined)
  })

  it('carries a season’s dates to the divisions that take them, and leaves an overridden one its own', async function () {
    await addSeason(
      'szn_thin_dates',
      LEAGUE_A,
      'Demo Dates',
      '2027-04-01',
      '2027-06-30',
      'America/Denver'
    )
    // Into the season with no override: the season's dates, and their year.
    await run(
      `insert into divisions (id, league_id, season_id, name, year, starts_on, ends_on, timezone)
      values ('sea_thin_takes', $1, 'szn_thin_dates', 'Demo Takes', 1999, '1999-01-01', '1999-02-01', 'UTC')`,
      [LEAGUE_A]
    )
    expect(await division('sea_thin_takes')).deep.include({
      seasonId: 'szn_thin_dates',
      startsOn: '2027-04-01',
      endsOn: '2027-06-30',
      timezone: 'America/Denver',
      year: 2027
    })
    // Overridden: its own.
    await run(
      `insert into divisions (id, league_id, season_id, dates_overridden, name, year, starts_on, ends_on, timezone)
      values ('sea_thin_own', $1, 'szn_thin_dates', true, 'Demo Own', 2027, '2027-05-01', '2027-05-20', 'UTC')`,
      [LEAGUE_A]
    )
    await run(
      `update seasons set starts_on = '2028-01-15', ends_on = '2028-04-30', timezone = 'America/Chicago'
      where id = 'szn_thin_dates'`
    )
    expect(await division('sea_thin_takes')).deep.include({
      startsOn: '2028-01-15',
      endsOn: '2028-04-30',
      timezone: 'America/Chicago',
      year: 2028,
      overridden: false
    })
    expect(await division('sea_thin_own')).deep.include({
      startsOn: '2027-05-01',
      endsOn: '2027-05-20',
      timezone: 'UTC',
      year: 2027,
      overridden: true
    })
    // Renaming the season touches no division.
    await run(
      `update seasons set name = 'Demo Dated' where id = 'szn_thin_dates'`
    )
    expect(await division('sea_thin_own')).deep.include({ overridden: true })
    // Dropping the override takes the season's dates back.
    await run(
      `update divisions set dates_overridden = false where id = 'sea_thin_own'`
    )
    expect(await division('sea_thin_own')).deep.include({
      startsOn: '2028-01-15',
      endsOn: '2028-04-30',
      timezone: 'America/Chicago',
      year: 2028
    })
    // Moved into another season: that season's dates. Moved with an
    // override: its own dates and its override.
    await addSeason(
      'szn_thin_next',
      LEAGUE_A,
      'Demo Next',
      '2029-03-01',
      '2029-05-31'
    )
    await run(
      `update divisions set season_id = 'szn_thin_next' where id = 'sea_thin_takes'`
    )
    expect(await division('sea_thin_takes')).deep.include({
      seasonId: 'szn_thin_next',
      startsOn: '2029-03-01',
      endsOn: '2029-05-31',
      timezone: 'UTC',
      year: 2029
    })
    await run(
      `update divisions set dates_overridden = true, starts_on = '2028-02-01', ends_on = '2028-03-01'
      where id = 'sea_thin_own'`
    )
    await run(
      `update divisions set season_id = 'szn_thin_next' where id = 'sea_thin_own'`
    )
    expect(await division('sea_thin_own')).deep.include({
      seasonId: 'szn_thin_next',
      startsOn: '2028-02-01',
      endsOn: '2028-03-01',
      overridden: true
    })
  })

  it('makes dates written directly on a division that takes its season’s its own, with the override, so a season edit leaves them', async function () {
    await addSeason(
      'szn_thin_direct',
      LEAGUE_A,
      'Demo Direct',
      '2027-04-01',
      '2027-06-30',
      'America/Denver'
    )
    for (const id of ['sea_thin_direct', 'sea_thin_zone', 'sea_thin_same'])
      await run(
        `insert into divisions (id, league_id, season_id, name, year, starts_on, ends_on, timezone)
        values ($1, $2, 'szn_thin_direct', $1, 2027, '2027-04-01', '2027-06-30', 'America/Denver')`,
        [id, LEAGUE_A]
      )
    // Dates written as a fixture writes them: kept, and now its own.
    await run(
      `update divisions set starts_on = '2027-05-01', ends_on = '2027-05-31'
      where id = 'sea_thin_direct'`
    )
    expect(await division('sea_thin_direct')).deep.include({
      startsOn: '2027-05-01',
      endsOn: '2027-05-31',
      timezone: 'America/Denver',
      overridden: true
    })
    // The timezone alone counts too.
    await run(
      `update divisions set timezone = 'UTC' where id = 'sea_thin_zone'`
    )
    expect(await division('sea_thin_zone')).deep.include({
      startsOn: '2027-04-01',
      timezone: 'UTC',
      overridden: true
    })
    // The season's own dates written again override nothing.
    await run(
      `update divisions set name = 'Demo Same', starts_on = '2027-04-01', ends_on = '2027-06-30'
      where id = 'sea_thin_same'`
    )
    expect(await division('sea_thin_same')).deep.include({ overridden: false })
    await run(
      `update seasons set starts_on = '2027-03-15', ends_on = '2027-07-15'
      where id = 'szn_thin_direct'`
    )
    expect(await division('sea_thin_same')).deep.include({
      startsOn: '2027-03-15',
      endsOn: '2027-07-15',
      overridden: false
    })
    expect(await division('sea_thin_direct')).deep.include({
      startsOn: '2027-05-01',
      endsOn: '2027-05-31',
      overridden: true
    })
    expect(await division('sea_thin_zone')).deep.include({
      startsOn: '2027-04-01',
      endsOn: '2027-06-30',
      timezone: 'UTC',
      overridden: true
    })
    // Dropping the override still takes the season's dates back, and dates
    // written with a move into another season are that season's.
    await run(
      `update divisions set dates_overridden = false where id = 'sea_thin_zone'`
    )
    expect(await division('sea_thin_zone')).deep.include({
      startsOn: '2027-03-15',
      endsOn: '2027-07-15',
      timezone: 'America/Denver',
      overridden: false
    })
    await addSeason(
      'szn_thin_direct_next',
      LEAGUE_A,
      'Demo Direct Next',
      '2028-03-01',
      '2028-05-31'
    )
    await run(
      `update divisions set season_id = 'szn_thin_direct_next', starts_on = '2020-01-01'
      where id = 'sea_thin_same'`
    )
    expect(await division('sea_thin_same')).deep.include({
      seasonId: 'szn_thin_direct_next',
      startsOn: '2028-03-01',
      endsOn: '2028-05-31',
      overridden: false
    })
  })

  it('lets a team play in one division of a season (TS001), whatever else it plays in', async function () {
    const spring = await seasonOf(SPRING)
    await run(
      `insert into divisions (id, league_id, season_id, name, year, starts_on, ends_on)
      values ('sea_thin_spring_b', $1, $2, 'Demo Spring B', 2027, '2027-03-01', '2027-05-31')`,
      [LEAGUE_A, spring]
    )
    // Hawks play in Demo Spring already.
    const error = await refusal(
      `insert into division_teams (division_id, team_id) values ('sea_thin_spring_b', $1)`,
      [HAWKS]
    )
    expect(error.code).equals('TS001')
    expect(error.message).equals(
      'This team already plays in Demo Spring this season'
    )
    expect(error.detail).equals('Demo Spring')
    // In another season's division, they may.
    await join(FALL, HAWKS)
    // Two league-less divisions never conflict.
    await join(LONE, HAWKS)
    await join(LONE_TOO, HAWKS)
    // An inactive row never conflicts; made active, it does.
    await join('sea_thin_spring_b', HAWKS, false)
    const activated = await refusal(
      `update division_teams set active = true
      where division_id = 'sea_thin_spring_b' and team_id = $1`,
      [HAWKS]
    )
    expect(activated.code).equals('TS001')
    // Once they leave Demo Spring, Demo Spring B is theirs to play in.
    await run(
      `update division_teams set active = false where division_id = $1 and team_id = $2`,
      [SPRING, HAWKS]
    )
    await run(
      `update division_teams set active = true
      where division_id = 'sea_thin_spring_b' and team_id = $1`,
      [HAWKS]
    )
    // And another team plays in Demo Spring meanwhile.
    await join(SPRING, OWLS)
    expect(
      await rows(
        `select division_id from division_teams where team_id = $1 and active order by division_id`,
        [HAWKS]
      )
    ).deep.equals([
      { division_id: FALL },
      { division_id: LONE },
      { division_id: LONE_TOO },
      { division_id: 'sea_thin_spring_b' }
    ])
  })

  it('makes a second concurrent join of one team to a season wait for the first, then refuses it', async function () {
    await addSeason(
      'szn_thin_race',
      LEAGUE_A,
      'Demo Race',
      '2027-03-01',
      '2027-05-31'
    )
    for (const [id, divisionName] of [
      ['sea_thin_race_a', 'Demo Race A'],
      ['sea_thin_race_b', 'Demo Race B']
    ])
      await run(
        `insert into divisions (id, league_id, season_id, name, year, starts_on, ends_on)
        values ($1, $2, 'szn_thin_race', $3, 2027, '2027-03-01', '2027-05-31')`,
        [id, LEAGUE_A, divisionName]
      )
    await run(
      `insert into teams (id, name) values ('tem_thin_racer', 'Demo Racer')`
    )
    const first = await live().connect()
    const second = await live().connect()
    try {
      await first.query('begin')
      await second.query('begin')
      await first.query(
        `insert into division_teams (division_id, team_id) values ('sea_thin_race_a', 'tem_thin_racer')`
      )
      let settled = false
      const waiting = refusal(
        `insert into division_teams (division_id, team_id) values ('sea_thin_race_b', 'tem_thin_racer')`,
        [],
        second
      ).finally(() => {
        settled = true
      })
      // The second waits on the team's lock while the first is open.
      for (let tries = 0; tries < 50; tries++) {
        const [held] = await rows<{ n: number }>(
          `select count(*)::int as n from pg_stat_activity
          where wait_event_type = 'Lock' and wait_event = 'advisory'
            and datname = current_database()`
        )
        if (held.n > 0) break
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      expect(settled).equals(false)
      await first.query('commit')
      const error = await waiting
      expect(error.code).equals('TS001')
      expect(error.detail).equals('Demo Race A')
      await second.query('rollback')
    } finally {
      first.release()
      second.release()
    }
    expect(
      await rows(
        `select division_id from division_teams where team_id = 'tem_thin_racer'`
      )
    ).deep.equals([{ division_id: 'sea_thin_race_a' }])
  })

  it('refuses moving a division into a season where one of its teams already plays (TS001)', async function () {
    // Owls play in Demo Spring; Demo Owls Fall, in a season of its own, has
    // them too.
    await addDivision('sea_thin_owls_fall', LEAGUE_A, 'Demo Owls Fall')
    await join('sea_thin_owls_fall', OWLS)
    const before = await division('sea_thin_owls_fall')
    const error = await refusal(
      'update divisions set season_id = $1 where id = $2',
      [await seasonOf(SPRING), 'sea_thin_owls_fall']
    )
    expect(error.code).equals('TS001')
    expect(error.detail).equals('Demo Spring')
    expect(await division('sea_thin_owls_fall')).deep.equals(before)
    // Its team gone from it, the move goes through.
    await run(
      `update division_teams set active = false where division_id = 'sea_thin_owls_fall'`
    )
    await run('update divisions set season_id = $1 where id = $2', [
      await seasonOf(SPRING),
      'sea_thin_owls_fall'
    ])
  })

  it('goes back down to 134, its dates the divisions’ own and no season in a stored request, and up again', async function () {
    const spring = await seasonOf(SPRING)
    const actions = [
      {
        operation: 'attach',
        child: { kind: 'division', id: LONE },
        parent: { kind: 'league', id: LEAGUE_A },
        seasonId: spring
      },
      {
        operation: 'detach',
        child: { kind: 'division', id: FALL },
        parent: { kind: 'league', id: LEAGUE_A }
      }
    ]
    const expected = {
      [`division:${LONE}`]: 'lone-state',
      [`season:${spring}`]: LEAGUE_A,
      [`league:${LEAGUE_A}`]: 'league-state'
    }
    const terms = (preview: object): string =>
      JSON.stringify({ kind: 'parent', preview })
    await run(
      `insert into group_requests (id, kind, sender_id, sender_scope_type, sender_scope_id, terms, expires_at) values
        ('grq_thin_seasoned', 'parent', $1, 'league', $2, $3, now() + interval '7 days'),
        ('grq_thin_plain', 'parent', $1, 'league', $2, $4, now() + interval '7 days'),
        ('grq_thin_other', 'participation', $1, 'league', $2, $5, now() + interval '7 days')`,
      [
        SENDER,
        LEAGUE_A,
        terms({ actions, expected, effects: [] }),
        terms({ actions: [actions[1]], expected: {}, effects: [] }),
        JSON.stringify({ divisionId: SPRING, seasonId: spring })
      ]
    )
    const effective = await rows<Effective>(
      `select id, to_char(starts_on, 'YYYY-MM-DD') as "startsOn",
        to_char(ends_on, 'YYYY-MM-DD') as "endsOn", timezone, year
      from divisions order by id`
    )
    const plain = await rows('select terms from group_requests where id = $1', [
      'grq_thin_plain'
    ])
    const other = await rows('select terms from group_requests where id = $1', [
      'grq_thin_other'
    ])

    expect(await migrateDown(live(), through135, 1)).deep.equals([
      migration.name
    ])
    expect(await schemaSnapshot(live())).deep.equals(schema134)
    expect(
      await rows(
        `select id, to_char(starts_on, 'YYYY-MM-DD') as "startsOn",
          to_char(ends_on, 'YYYY-MM-DD') as "endsOn", timezone, year
        from divisions order by id`
      )
    ).deep.equals(effective)
    const [seasoned] = await rows<{ terms: { preview: unknown } }>(
      'select terms from group_requests where id = $1',
      ['grq_thin_seasoned']
    )
    expect(seasoned.terms.preview).deep.equals({
      actions: [
        {
          operation: 'attach',
          child: { kind: 'division', id: LONE },
          parent: { kind: 'league', id: LEAGUE_A }
        },
        actions[1]
      ],
      expected: {
        [`division:${LONE}`]: 'lone-state',
        [`league:${LEAGUE_A}`]: 'league-state'
      },
      effects: []
    })
    // A parent request with no season, and any other kind, as they were.
    expect(
      await rows('select terms from group_requests where id = $1', [
        'grq_thin_plain'
      ])
    ).deep.equals(plain)
    expect(
      await rows('select terms from group_requests where id = $1', [
        'grq_thin_other'
      ])
    ).deep.equals(other)

    // Up again, every league division is wrapped again, in its own dates.
    expect((await migrateUp(live(), through135)).applied).deep.equals([
      migration.name
    ])
    const wrapped = await rows<Record<string, unknown>>(
      `select d.id, d.league_id = s.league_id as "sameLeague",
        d.name = s.name as "sameName",
        d.starts_on = s.starts_on and d.ends_on = s.ends_on
          and d.timezone = s.timezone as "sameDates",
        d.dates_overridden as overridden
      from divisions d left join seasons s on s.id = d.season_id
      where d.league_id is not null order by d.id`
    )
    expect(wrapped.length).greaterThan(5)
    for (const row of wrapped)
      expect(row, String(row.id)).deep.equals({
        id: row.id,
        sameLeague: true,
        sameName: true,
        sameDates: true,
        overridden: false
      })
    expect(await rows('select count(*)::int as n from seasons')).deep.equals([
      { n: wrapped.length }
    ])
    expect(
      await rows(
        'select id from divisions where league_id is null and season_id is not null'
      )
    ).deep.equals([])
  })
})
