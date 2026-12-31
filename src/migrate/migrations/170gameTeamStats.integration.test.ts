import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { migrateDown, migrateUp } from '../runner'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../testDatabase'
import { migration170GameTeamStats as migration } from './170gameTeamStats'
import { migrations as all } from './index'

const through169 = all.slice(
  0,
  all.findIndex(m => m.name === migration.name) + 1
)

const LEAGUE = 'lea_team_line_league'
const DIVISION = 'div_team_line_division'
const HOME = 'tem_team_line_home'
const AWAY = 'tem_team_line_away'
const FIRST = 'gam_team_line_1'
const SECOND = 'gam_team_line_2'

const TEAM_COLUMNS = [
  ['computed_at', 'timestamp with time zone', 'NO'],
  ['extra', 'jsonb', 'NO'],
  ['game_id', 'text', 'NO'],
  ['pitch_er', 'integer', 'NO'],
  ['pitch_r', 'integer', 'NO'],
  ['team_id', 'text', 'NO']
]

describe('170: a team’s own line in a game', function () {
  this.timeout(120000)
  const name = `teamstation_team_stats_${process.pid}_${Date.now()}`
  let admin: Pool | undefined
  let pool: Pool | undefined

  const live = (): Pool => {
    if (pool == null) throw new Error('no database')
    return pool
  }
  const rows = async <T>(text: string, values: unknown[] = []): Promise<T[]> =>
    (await live().query(text, values)).rows as T[]
  const tables = async (): Promise<string[]> =>
    (
      await rows<{ table_name: string }>(
        `select table_name from information_schema.tables
        where table_schema = 'public'
          and table_name = 'game_team_stats'`
      )
    ).map(row => row.table_name)
  const states = async (): Promise<unknown[]> =>
    await rows(
      `select game_id, requested_generation::int, built_generation::int, status
      from game_stats_state order by game_id`
    )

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
    await createMigratedDatabase(admin, name, through169.slice(0, -1))
    pool = new Pool({ connectionString: testDatabaseUrlOf(name), max: 4 })
    await live().query(
      `insert into leagues (id, name) values ($1, 'Demo Team Line League')`,
      [LEAGUE]
    )
    await live().query(
      `insert into divisions (id, league_id, name, year, starts_on, ends_on, timezone)
      values ($1, $2, 'Demo Team Line', 2027, '2027-03-01', '2027-05-31', 'UTC')`,
      [DIVISION, LEAGUE]
    )
    await live().query(
      `insert into teams (id, name, league_id) values
        ($1, 'Demo Home', $3), ($2, 'Demo Away', $3)`,
      [HOME, AWAY, LEAGUE]
    )
    for (const id of [FIRST, SECOND]) {
      await live().query(
        `insert into games (id, home_team_id, away_team_id, division_id, start_at)
        values ($1, $2, $3, $4, '2027-04-01T18:00:00Z')`,
        [id, HOME, AWAY, DIVISION]
      )
      await live().query(
        `insert into game_stats_state (game_id, requested_generation, built_generation, status)
        values ($1, 1, 1, 'built')`,
        [id]
      )
    }
  })
  after(async function () {
    pool?.end().catch(() => undefined)
    pool = undefined
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  it('applies only 170, and nothing on a second run', async function () {
    const before = await states()
    expect((await migrateUp(live(), through169)).applied).deep.equals([
      migration.name
    ])
    expect((await migrateUp(live(), through169)).applied).deep.equals([])
    // It asks for no game's stats again.
    expect(await states()).deep.equals(before)
  })

  it('creates the table with its columns, key and cascades', async function () {
    expect(await tables()).deep.equals(['game_team_stats'])
    const columns = await rows<{
      column_name: string
      data_type: string
      is_nullable: string
    }>(
      `select column_name, data_type, is_nullable from information_schema.columns
      where table_schema = 'public' and table_name = 'game_team_stats'
      order by column_name`
    )
    expect(
      columns.map(row => [row.column_name, row.data_type, row.is_nullable])
    ).deep.equals(TEAM_COLUMNS)
    const key = await rows<{ column_name: string }>(
      `select kcu.column_name from information_schema.table_constraints tc
      join information_schema.key_column_usage kcu
        on kcu.constraint_name = tc.constraint_name
      where tc.table_name = 'game_team_stats' and tc.constraint_type = 'PRIMARY KEY'
      order by kcu.ordinal_position`
    )
    expect(key.map(row => row.column_name)).deep.equals(['game_id', 'team_id'])
    const cascades = await rows<{ target: string; delete_rule: string }>(
      `select ccu.table_name as target, rc.delete_rule
      from information_schema.referential_constraints rc
      join information_schema.constraint_column_usage ccu
        on ccu.constraint_name = rc.constraint_name
      join information_schema.table_constraints tc
        on tc.constraint_name = rc.constraint_name
      where tc.table_name = 'game_team_stats'
      order by ccu.table_name`
    )
    expect(cascades).deep.equals([
      { target: 'games', delete_rule: 'CASCADE' },
      { target: 'teams', delete_rule: 'CASCADE' }
    ])
  })

  it('drops the table on the way down, and makes it again on the way up', async function () {
    expect(await migrateDown(live(), through169)).deep.equals([migration.name])
    expect(await tables()).deep.equals([])
    expect((await migrateUp(live(), through169)).applied).deep.equals([
      migration.name
    ])
    expect(await tables()).deep.equals(['game_team_stats'])
  })

  it('deletes a team line with its game, and with its team', async function () {
    const OTHER = 'tem_team_line_other'
    await live().query(
      `insert into teams (id, name, league_id) values ($1, 'Demo Other', $2)`,
      [OTHER, LEAGUE]
    )
    await live().query(
      `insert into game_team_stats (game_id, team_id, pitch_r, pitch_er)
      values ($1, $2, 1, 0), ($1, $3, 2, 1), ($4, $3, 0, 0)`,
      [FIRST, HOME, OTHER, SECOND]
    )
    const left = async (): Promise<string[]> =>
      (
        await rows<{ game_id: string; team_id: string }>(
          'select game_id, team_id from game_team_stats order by game_id, team_id'
        )
      ).map(row => `${row.game_id} ${row.team_id}`)
    expect(await left()).has.length(3)
    await live().query('delete from games where id = $1', [FIRST])
    expect(await left()).deep.equals([`${SECOND} ${OTHER}`])
    await live().query('delete from teams where id = $1', [OTHER])
    expect(await left()).deep.equals([])
  })
})
