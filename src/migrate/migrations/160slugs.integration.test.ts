import { expect } from 'chai'
import { after, afterEach, before, beforeEach, describe, it } from 'mocha'
import { Pool, type PoolClient } from 'pg'

import { slugOf } from '../../common/slug'
import { userIdOfGumbo } from '../../common/userId'
import { migrateDown, migrateUp } from '../runner'
import { schemaSnapshot } from '../schemaSnapshot'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../testDatabase'
import {
  cutOver,
  fill,
  migration160Slugs as migration,
  settle
} from './160slugs'
import { migrations } from './index'

const catalog = migrations.slice(
  0,
  migrations.findIndex(step => step.name === migration.name) + 1
)
/** `ts_slug_base`'s arguments: a kind, a name, a first and a last name. */
const BASES: Array<[string, string | null, string | null, string | null]> = [
  ['moob', 'Mookie Betts', 'Mookie', 'Betts'],
  ['chrs', 'Christopher Sale', 'Christopher', 'Sale'],
  ['bob', 'Bo Bichette', 'Bo', 'Bichette'],
  // Accents, symbols, spaces and a name longer than a slug.
  ['josr', 'José Ramírez', 'José', 'Ramírez'],
  ['oneh', 'O’Neill Hernández', 'O’Neill', 'Hernández'],
  ['jdm', 'J.D. Martinez', 'J.D.', 'Martinez'],
  ['mara', 'Mary Ann', 'Mary Ann', 'A'.repeat(80)],
  // Without one of the names, without either, and with nothing to go on.
  ['ich', 'Ichiro', 'Ichiro', null],
  ['s', 'Suzuki', null, 'Suzuki'],
  ['moo', 'Mookie', null, null],
  ['kens', 'Ken Griffey Sr.', '', ' '],
  ['player', '大谷 翔平', '翔平', '大谷'],
  ['player', '', null, null]
]
const TEAMS: Array<[string, string]> = [
  ['tigers', 'Tigers 12U'],
  ['sandiego', 'San Diego Padres'],
  ['12utigers', '12U Tigers'],
  ['senoresrojos', 'Señ. ores-Rojos'],
  ['cubs', 'Cubs'],
  ['redsox', '⚾ Red   Sox'],
  ['x'.repeat(30), 'X'.repeat(80)],
  ['team', '⚾ !!']
]
/** The other groups: a kind, a name and its base. */
const GROUPS: Array<[string, string, string]> = [
  ['league', 'Las Vegas Softball', 'lasvegas'],
  ['league', 'Little League', 'little'],
  ['league', '⚾', 'league'],
  ['division', '12U Majors', '12umajors'],
  ['division', 'Intermediate 50/70', 'intermediate'],
  ['division', '!!', 'division'],
  // Always both words, for the year.
  ['season', 'Spring 2027', 'spring2027'],
  ['season', 'Fall 2027 Rec', 'fall2027'],
  ['season', 'Winterball', 'winterball'],
  ['season', '⚾ !!', 'season']
]

describe('slugs migration', function () {
  this.timeout(120000)
  let admin: Pool
  let pool: Pool
  let name: string
  let made = 0
  /** The connections a case took and has not given back. */
  const taken = new Set<PoolClient>()

  before(() => {
    admin = new Pool({ connectionString: testDatabaseUrl })
  })
  after(async () => {
    await admin.end()
  })
  // Each case migrates a database of its own.
  beforeEach(async () => {
    name = `teamstation_slugs_${process.pid}_${Date.now()}_${made++}`
    await createMigratedDatabase(admin, name, catalog.slice(0, -1))
    pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
  })
  afterEach(async () => {
    // A case that failed part way leaves some open, which the end waits for.
    for (const client of taken) client.release(true)
    taken.clear()
    await pool.end()
    await dropScratchDatabase(admin, name)
  })

  const id = userIdOfGumbo
  const addPerson = async (
    n: number,
    display: string,
    deleted = false
  ): Promise<void> => {
    await pool.query(
      `insert into users (id, display_name, deleted_at, disabled_at)
       values ($1, $2, $3, $3)`,
      [id(n), display, deleted ? new Date() : null]
    )
  }
  const addTeam = async (team: string, called: string): Promise<void> => {
    await pool.query('insert into teams (id, name) values ($1, $2)', [
      team,
      called
    ])
  }
  /** A league, a season of it and a division in that season, by one id. */
  const addGroups = async (
    n: string,
    names: { league: string; season: string; division: string }
  ): Promise<void> => {
    await pool.query('insert into leagues (id, name) values ($1, $2)', [
      `lge_${n}`,
      names.league
    ])
    await pool.query(
      `insert into seasons (id, league_id, name, starts_on, ends_on, timezone)
       values ($1, $2, $3, '2027-03-01', '2027-06-01', 'America/Los_Angeles')`,
      [`szn_${n}`, `lge_${n}`, names.season]
    )
    await pool.query(
      `insert into divisions
         (id, league_id, season_id, name, year, starts_on, ends_on, timezone)
       values ($1, $2, $3, $4, 2027, '2027-03-01', '2027-06-01', 'America/Los_Angeles')`,
      [`div_${n}`, `lge_${n}`, `szn_${n}`, names.division]
    )
  }
  const SPRING = {
    league: 'Las Vegas Softball',
    season: 'Spring 2027',
    division: '12U Majors'
  }
  const SPRING_BASES = {
    league: 'lasvegas',
    season: 'spring2027',
    division: '12umajors'
  }
  const groupBases = (n: string): Record<string, string> => ({
    [`lge_${n}`]: SPRING_BASES.league,
    [`szn_${n}`]: SPRING_BASES.season,
    [`div_${n}`]: SPRING_BASES.division
  })
  /** Every owner's slug, by their id. */
  const slugs = async (): Promise<Record<string, string>> => {
    const { rows } = await pool.query<{ owner: string; slug: string }>(
      `select coalesce(user_id, team_id, league_id, division_id, season_id)
                as owner, slug
         from slugs`
    )
    for (const row of rows) expect(slugOf(row.slug), row.slug).equals(row.slug)
    return Object.fromEntries(rows.map(row => [row.owner, row.slug]))
  }
  const bases = async (): Promise<Record<string, string>> =>
    Object.fromEntries(
      Object.entries(await slugs()).map(([owner, slug]) => [
        owner,
        slug.split('-')[0]
      ])
    )
  const hasTable = async (): Promise<boolean> =>
    (
      await pool.query<{ found: boolean }>(
        "select to_regclass('slugs') is not null as found"
      )
    ).rows[0].found
  /** A connection part way through a transaction. */
  const begin = async (): Promise<PoolClient> => {
    const client = await pool.connect()
    taken.add(client)
    await client.query('begin')
    return client
  }
  const end = async (client: PoolClient, how: string): Promise<void> => {
    await client.query(how)
    taken.delete(client)
    client.release()
  }
  /** The runner's own transaction, after `up` and `fill`. */
  const filled = async (): Promise<PoolClient> => {
    const client = await begin()
    await client.query(migration.up)
    await fill(client)
    return client
  }
  const refusal = async (work: Promise<unknown>): Promise<string> =>
    await work.then(
      () => 'went through',
      (error: unknown) => (error as Error).message
    )
  /** Waits until `count` sessions are waiting for a lock. */
  const waiting = async (count: number): Promise<void> => {
    for (let tries = 0; ; tries++) {
      const { rows } = await pool.query<{ n: number }>(
        `select count(*)::int as n from pg_locks
          where not granted
            and database = (select oid from pg_database
                             where datname = current_database())`
      )
      if (rows[0].n === count) return
      if (tries > 200)
        throw new Error(`${rows[0].n} sessions wait, not ${count}`)
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }

  it('makes the base from three letters of a first name and one of a last, or a group’s first words', async () => {
    await migrateUp(pool, catalog)
    for (const [base, display, first, last] of BASES) {
      const { rows } = await pool.query<{ base: string }>(
        "select ts_slug_base('user', $1, $2, $3) as base",
        [display, first, last]
      )
      expect(rows[0].base, `${display}`).equals(base)
    }
    for (const [base, called] of TEAMS) {
      const { rows } = await pool.query<{ base: string }>(
        "select ts_slug_base('team', $1) as base",
        [called]
      )
      expect(rows[0].base, called).equals(base)
    }
    for (const [kind, called, base] of GROUPS) {
      const { rows } = await pool.query<{ base: string }>(
        'select ts_slug_base($1, $2) as base',
        [kind, called]
      )
      expect(rows[0].base, `${kind} ${called}`).equals(base)
    }
  })

  it('draws a suffix of every character but l and o, longer for a shorter base', async () => {
    await migrateUp(pool, catalog)
    const { rows } = await pool.query<{ suffix: string }>(
      'select ts_slug_suffix(8) as suffix from generate_series(1, 500)'
    )
    const seen = new Set(rows.flatMap(row => Array.from(row.suffix)))
    expect([...seen].sort().join('')).equals(
      '0123456789abcdefghijkmnpqrstuvwxyz'
    )
    expect(rows.every(row => row.suffix.length === 8)).equals(true)
    for (const [base, length] of [
      ['b', 13],
      ['moob', 13],
      ['player', 13],
      ['sandiego', 13],
      ['x'.repeat(30), 35]
    ] as const) {
      const drawn = await pool.query<{ slug: string }>(
        'select ts_slug_draw($1) as slug',
        [base]
      )
      expect(drawn.rows[0].slug).length(length)
      expect(slugOf(drawn.rows[0].slug)).equals(drawn.rows[0].slug)
    }
  })

  it('gives every row one slug, drawing again after a collision, and none to a deleted person', async () => {
    await addPerson(1, 'Mookie Betts')
    await addPerson(2, 'Mookie Betts')
    await addPerson(3, 'Mookie Betts')
    await addPerson(4, 'Deleted user', true)
    await addTeam('tem_tigers', 'Tigers 12U')
    await addGroups('a', SPRING)
    const client = await begin()
    await client.query(migration.up)
    // The first draws all come out alike.
    await client.query(`
      create sequence slug_draws;
      create or replace function ts_slug_suffix(size int) returns text
      language sql volatile as $$
        select case when n <= 5 then repeat('a', size)
                    else left(md5(n::text), size) end
          from (select nextval('slug_draws') as n) draw
      $$`)
    await fill(client)
    await settle(client, await cutOver(client))
    await end(client, 'commit')
    const found = await slugs()
    expect(Object.keys(found).sort()).deep.equals(
      [id(1), id(2), id(3), 'tem_tigers', 'lge_a', 'szn_a', 'div_a'].sort()
    )
    expect(new Set(Object.values(found)).size).equals(7)
    expect(Object.values(found)).includes('moob-aaaaaaaa')
    expect(await bases()).deep.equals({
      [id(1)]: 'moob',
      [id(2)]: 'moob',
      [id(3)]: 'moob',
      tem_tigers: 'tigers',
      ...groupBases('a')
    })
  })

  it('gives each group made later a slug, keeps it through a rename, and takes it with the group', async () => {
    await migrateUp(pool, catalog)
    await addGroups('a', SPRING)
    await addGroups('b', SPRING)
    expect(await bases()).deep.equals({
      ...groupBases('a'),
      ...groupBases('b')
    })
    const before = await slugs()
    for (const table of ['leagues', 'divisions', 'seasons'])
      await pool.query(`update ${table} set name = 'Renamed'`)
    expect(await slugs()).deep.equals(before)
    for (const table of ['divisions', 'seasons', 'leagues'])
      await pool.query(`delete from ${table} where id like '%\\_a'`)
    expect(await bases()).deep.equals(groupBases('b'))
  })

  it('goes up, down and up again', async () => {
    await addPerson(1, 'Mookie Betts')
    const without = await schemaSnapshot(pool)
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    const once = await schemaSnapshot(pool)
    expect(await migrateDown(pool, catalog)).deep.equals([migration.name])
    expect(await schemaSnapshot(pool)).deep.equals(without)
    // The triggers went too.
    await addPerson(2, 'Bo Bichette')
    await migrateUp(pool, catalog)
    expect(await schemaSnapshot(pool)).deep.equals(once)
    expect(await bases()).deep.equals({ [id(1)]: 'moob', [id(2)]: 'bob' })
  })

  it('puts right what the server wrote after the backfill read it', async () => {
    await addPerson(1, 'Mookie Betts')
    await addPerson(2, 'New account')
    await addPerson(3, 'Christopher Sale')
    await addPerson(4, 'New account')
    await addTeam('tem_gone', 'Tigers 12U')
    await addGroups('gone', SPRING)
    const client = await filled()
    // None of these waits: the backfill holds nothing a write needs.
    await addPerson(5, 'Bo Bichette')
    await addTeam('tem_new', 'San Diego Padres')
    await pool.query(
      "update users set display_name = 'Markus Betts' where id = $1",
      [id(1)]
    )
    await pool.query(
      `update users set display_name = 'Aaron Judge',
        first_name = 'Aaron', last_name = 'Judge' where id = $1`,
      [id(2)]
    )
    await pool.query(
      `update users set display_name = 'Deleted user',
        first_name = 'Deleted user', deleted_at = now(), disabled_at = now()
        where id = $1`,
      [id(3)]
    )
    await pool.query("delete from teams where id = 'tem_gone'")
    await addGroups('new', SPRING)
    for (const table of ['divisions', 'seasons', 'leagues'])
      await pool.query(`delete from ${table} where id like '%\\_gone'`)
    await settle(client, await cutOver(client))
    await end(client, 'commit')
    expect(await bases()).deep.equals({
      // Renamed, so it keeps the slug it was given.
      [id(1)]: 'moob',
      [id(2)]: 'aarj',
      [id(4)]: 'newa',
      [id(5)]: 'bob',
      tem_new: 'sandiego',
      ...groupBases('new')
    })
  })

  it('waits for nobody who holds a row, and lets each of them finish', async () => {
    for (let n = 1; n <= 6; n++) await addPerson(n, 'New account')
    await addTeam('tem_tigers', 'Tigers 12U')
    const holding = async (
      table: string,
      ...rows: string[]
    ): Promise<PoolClient> => {
      const client = await begin()
      for (const row of rows)
        await client.query(`select 1 from ${table} where id = $1 for update`, [
          row
        ])
      return client
    }
    const signIn = await holding('users', id(1))
    const naming = await holding('users', id(2))
    const deletion = await holding('users', id(3))
    const merge = await holding('users', id(5), id(4))
    const lineup = await holding('teams', 'tem_tigers')

    const client = await filled()
    const lockedAt = await cutOver(client)
    // A sign-in writes neither table, so it goes ahead under the lock.
    await signIn.query(
      `insert into auth_sessions (id, user_id, token_hash, expires_at)
       values ('ses_slugs', $1, 'hash', now() + interval '1 day')`,
      [id(1)]
    )
    await end(signIn, 'commit')
    const writes = [
      naming.query(
        `update users set display_name = 'Aaron Judge',
          first_name = 'Aaron', last_name = 'Judge' where id = $1`,
        [id(2)]
      ),
      deletion.query(
        `update users set display_name = 'Deleted user',
          first_name = 'Deleted user', deleted_at = now(), disabled_at = now()
        where id = $1`,
        [id(3)]
      ),
      merge.query('update users set merged_into = $1 where id = $2', [
        id(5),
        id(4)
      ]),
      lineup.query(
        "update teams set default_lineup = '{}' where id = 'tem_tigers'"
      ),
      pool.query(
        "insert into users (id, display_name) values ($1, 'Bo Bichette')",
        [id(7)]
      )
    ]
    await waiting(writes.length)
    await settle(client, lockedAt)
    await end(client, 'commit')
    await Promise.all(writes)
    for (const writer of [naming, deletion, merge, lineup])
      await end(writer, 'commit')
    expect(await bases()).deep.equals({
      [id(1)]: 'newa',
      [id(2)]: 'aarj',
      [id(4)]: 'newa',
      [id(5)]: 'newa',
      [id(6)]: 'newa',
      [id(7)]: 'bob',
      tem_tigers: 'tigers'
    })
  })

  it('asks for its lock again while a write is open, with nobody queued behind it', async () => {
    await addPerson(1, 'New account')
    await addPerson(2, 'Bo Bichette')
    const writer = await begin()
    await writer.query(
      "update users set first_name = 'Mookie', last_name = 'Betts' where id = $1",
      [id(1)]
    )
    const client = await filled()
    let locked = false
    const lock = cutOver(client).then(at => {
      locked = true
      return at
    })
    // Long enough for several refusals, with another write each time.
    for (let round = 0; round < 5; round++) {
      await pool.query(
        "update users set bats = 'left', updated_at = now() where id = $1",
        [id(2)]
      )
      await new Promise(resolve => setTimeout(resolve, 60))
    }
    expect(locked).equals(false)
    await end(writer, 'commit')
    await settle(client, await lock)
    await end(client, 'commit')
    expect(await bases()).deep.equals({ [id(1)]: 'moob', [id(2)]: 'bob' })
  })

  it('gives up on a write that stays open, and leaves nothing behind', async () => {
    await addPerson(1, 'Mookie Betts')
    const writer = await begin()
    await writer.query('update users set updated_at = now() where id = $1', [
      id(1)
    ])
    const client = await filled()
    expect(await refusal(cutOver(client, 200))).equals(
      'users, teams, leagues, divisions, seasons were being written to for 200 ms: run the migration again'
    )
    await end(client, 'rollback')
    await end(writer, 'commit')
    expect(await hasTable()).equals(false)
    await migrateUp(pool, catalog)
    expect(await bases()).deep.equals({ [id(1)]: 'moob' })
  })

  it('passes on any other failure of the lock', async () => {
    const client = await begin()
    await client.query('alter table teams rename to teams_away')
    expect(await refusal(cutOver(client))).includes('does not exist')
    await end(client, 'rollback')
  })

  it('rolls everything back once it has held the lock for its second', async () => {
    await addPerson(1, 'Mookie Betts')
    const late = await filled()
    await cutOver(late)
    expect(await refusal(settle(late, performance.now() - 1000))).includes(
      'was held for 1000 ms'
    )
    await end(late, 'rollback')
    expect(await hasTable()).equals(false)

    // A statement that is still running then is stopped.
    const slow = await filled()
    await addPerson(2, 'Bo Bichette')
    await slow.query(`
      create or replace function ts_slug_suffix(size int) returns text
      language sql volatile as $$ select pg_sleep(30)::text $$`)
    const lockedAt = await cutOver(slow)
    expect(await refusal(settle(slow, lockedAt, 300))).includes(
      'statement timeout'
    )
    expect(performance.now() - lockedAt).lessThan(2000)
    await end(slow, 'rollback')
    expect(await hasTable()).equals(false)
    await addPerson(3, 'Aaron Judge')
  })
})
