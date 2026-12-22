import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import {
  BASEBALL_GAME_RULES,
  rulesForGame
} from '../../common/gameRules/forGame'
import { PRESETS } from '../../common/gameRules/presets'
import { migrateDown, migrateUp } from '../runner'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../testDatabase'
import {
  migration151GameTeamStats as migration,
  UP_151
} from './151gameTeamStats'
import { migrations as all } from './index'

const through151 = all.slice(
  0,
  all.findIndex(m => m.name === migration.name) + 1
)

const LEAGUE = 'lea_recount_league'
const DIVISION = 'div_recount_division'
const HOME = 'tem_recount_home'
const AWAY = 'tem_recount_away'
/** iPride C with a play; iPride C with none; Baseball with a play; unlocked with a play. */
const IPRIDE_PLAYED = 'gam_recount_ipride'
const IPRIDE_UNPLAYED = 'gam_recount_ipride_empty'
const BASEBALL_PLAYED = 'gam_recount_baseball'
const UNLOCKED_PLAYED = 'gam_recount_unlocked'

const IPRIDE = rulesForGame({
  homeRules: { presetId: 'ipride.C', rules: PRESETS['ipride.C'].rules },
  awayRules: { presetId: 'ipride.C', rules: PRESETS['ipride.C'].rules }
})

const TEAM_COLUMNS = [
  ['computed_at', 'timestamp with time zone', 'NO'],
  ['extra', 'jsonb', 'NO'],
  ['game_id', 'text', 'NO'],
  ['pitch_er', 'integer', 'NO'],
  ['pitch_r', 'integer', 'NO'],
  ['team_id', 'text', 'NO']
]

describe('151: a team’s own line, and the games an older builder counted as Baseball', function () {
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
          and table_name in ('game_team_stats', 'game_stats_recount')
        order by table_name`
      )
    ).map(row => row.table_name)
  const listed = async (): Promise<string[]> =>
    (
      await rows<{ game_id: string }>(
        'select game_id from game_stats_recount order by game_id'
      )
    ).map(row => row.game_id)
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
    await createMigratedDatabase(admin, name, through151.slice(0, -1))
    pool = new Pool({ connectionString: testDatabaseUrlOf(name), max: 4 })
    await live().query(
      `insert into leagues (id, name) values ($1, 'Demo Recount League')`,
      [LEAGUE]
    )
    await live().query(
      `insert into divisions (id, league_id, name, year, starts_on, ends_on, timezone)
      values ($1, $2, 'Demo Recount', 2027, '2027-03-01', '2027-05-31', 'UTC')`,
      [DIVISION, LEAGUE]
    )
    await live().query(
      `insert into teams (id, name, league_id) values
        ($1, 'Demo Home', $3), ($2, 'Demo Away', $3)`,
      [HOME, AWAY, LEAGUE]
    )
    const locks: Array<[string, unknown]> = [
      [IPRIDE_PLAYED, IPRIDE],
      [IPRIDE_UNPLAYED, IPRIDE],
      [BASEBALL_PLAYED, BASEBALL_GAME_RULES],
      [UNLOCKED_PLAYED, null]
    ]
    for (const [id, rules] of locks) {
      await live().query(
        `insert into games (id, home_team_id, away_team_id, division_id, start_at,
          locked_rules, locked_at)
        values ($1, $2, $3, $4, '2027-04-01T18:00:00Z', $5::jsonb,
          case when $5::jsonb is null then null else now() end)`,
        [id, HOME, AWAY, DIVISION, rules == null ? null : JSON.stringify(rules)]
      )
      // Every game's stats are built; the migration requests none.
      await live().query(
        `insert into game_stats_state (game_id, requested_generation, built_generation, status)
        values ($1, 1, 1, 'built')`,
        [id]
      )
    }
    for (const id of [IPRIDE_PLAYED, BASEBALL_PLAYED, UNLOCKED_PLAYED])
      await live().query(
        'insert into events (id, "gameId", gumbo) values ($1, $2, $3)',
        [
          `evt_${id}`,
          id,
          JSON.stringify({
            about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
            result: { eventType: 'single', awayScore: 0, homeScore: 0 }
          })
        ]
      )
  })
  after(async function () {
    pool?.end().catch(() => undefined)
    pool = undefined
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  it('creates the team table last, after the list and its insert', function () {
    expect(UP_151).has.length(3)
    expect(UP_151[0]).matches(/^create table game_stats_recount/)
    expect(UP_151[1]).matches(/^insert into game_stats_recount/)
    expect(UP_151.at(-1)).matches(/^create table game_team_stats/)
  })

  it('applies only 151, and nothing on a second run', async function () {
    const before = await states()
    expect((await migrateUp(live(), through151)).applied).deep.equals([
      migration.name
    ])
    expect((await migrateUp(live(), through151)).applied).deep.equals([])
    // No request: an older builder still serving has nothing to build.
    expect(await states()).deep.equals(before)
  })

  it('creates both tables, the team table with its columns, key and cascades', async function () {
    expect(await tables()).deep.equals([
      'game_stats_recount',
      'game_team_stats'
    ])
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

  it('lists only the scored game locked with rules that do not fold like Baseball', async function () {
    expect(await listed()).deep.equals([IPRIDE_PLAYED])
  })

  it('drops both tables on the way down, and lists the game again on the way up', async function () {
    expect(await migrateDown(live(), through151)).deep.equals([migration.name])
    expect(await tables()).deep.equals([])
    expect((await migrateUp(live(), through151)).applied).deep.equals([
      migration.name
    ])
    expect(await tables()).deep.equals([
      'game_stats_recount',
      'game_team_stats'
    ])
    expect(await listed()).deep.equals([IPRIDE_PLAYED])
  })

  it('deletes a team line with its game, and with its team', async function () {
    const OTHER = 'tem_recount_other'
    await live().query(
      `insert into teams (id, name, league_id) values ($1, 'Demo Other', $2)`,
      [OTHER, LEAGUE]
    )
    await live().query(
      `insert into game_team_stats (game_id, team_id, pitch_r, pitch_er)
      values ($1, $2, 1, 0), ($1, $3, 2, 1), ($4, $3, 0, 0)`,
      [IPRIDE_UNPLAYED, HOME, OTHER, BASEBALL_PLAYED]
    )
    const left = async (): Promise<string[]> =>
      (
        await rows<{ game_id: string; team_id: string }>(
          'select game_id, team_id from game_team_stats order by game_id, team_id'
        )
      ).map(row => `${row.game_id} ${row.team_id}`)
    expect(await left()).has.length(3)
    await live().query('delete from games where id = $1', [IPRIDE_UNPLAYED])
    expect(await left()).deep.equals([`${BASEBALL_PLAYED} ${OTHER}`])
    await live().query('delete from teams where id = $1', [OTHER])
    expect(await left()).deep.equals([])
  })
})
