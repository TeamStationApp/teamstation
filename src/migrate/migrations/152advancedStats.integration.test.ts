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
import { migration152AdvancedStats as migration } from './152advancedStats'
import { migrations as all } from './index'

const through152 = all.slice(
  0,
  all.findIndex(m => m.name === migration.name) + 1
)

const LEAGUE = 'lea_counting_league'
const DIVISION = 'div_counting_division'
const HOME = 'tem_counting_home'
const AWAY = 'tem_counting_away'
/** Built and owed games; one with plays and no state row; one with neither. */
const BUILT = 'gam_counting_built'
const OWED = 'gam_counting_owed'
const STATELESS = 'gam_counting_stateless'
const UNPLAYED = 'gam_counting_unplayed'

describe('152: what each game was counted by, and a division’s hard-hit speed', function () {
  this.timeout(120000)
  const name = `teamstation_counting_${process.pid}_${Date.now()}`
  let admin: Pool | undefined
  let pool: Pool | undefined

  const live = (): Pool => {
    if (pool == null) throw new Error('no database')
    return pool
  }
  const rows = async <T>(text: string, values: unknown[] = []): Promise<T[]> =>
    (await live().query(text, values)).rows as T[]
  const states = async (): Promise<unknown[]> =>
    await rows(
      `select game_id, requested_generation::int as requested,
        built_generation::int as built, status
      from game_stats_state order by game_id`
    )
  const columns = async (): Promise<string[]> =>
    (
      await rows<{ it: string }>(
        `select table_name || '.' || column_name as it
        from information_schema.columns
        where table_schema = 'public' and (
          (table_name = 'game_stats_state'
            and column_name in ('counting', 'counted_generation', 'hard_hit_mph'))
          or (table_name = 'divisions' and column_name like 'hard_hit_%')
          or (table_name = 'game_player_stats' and column_name = 'advanced'))
        order by 1`
      )
    ).map(row => row.it)
  const indexes = async (): Promise<string[]> =>
    (
      await rows<{ indexname: string }>(
        `select indexname from pg_indexes
        where indexname in ('game_stats_state_counting', 'game_stats_state_hard_hit')
        order by indexname`
      )
    ).map(row => row.indexname)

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
    await createMigratedDatabase(admin, name, through152.slice(0, -1))
    pool = new Pool({ connectionString: testDatabaseUrlOf(name), max: 4 })
    await live().query(
      `insert into leagues (id, name) values ($1, 'Demo Counting League')`,
      [LEAGUE]
    )
    await live().query(
      `insert into divisions (id, league_id, name, year, starts_on, ends_on, timezone)
      values ($1, $2, 'Demo Counting', 2027, '2027-03-01', '2027-05-31', 'UTC')`,
      [DIVISION, LEAGUE]
    )
    await live().query(
      `insert into teams (id, name, league_id) values
        ($1, 'Demo Home', $3), ($2, 'Demo Away', $3)`,
      [HOME, AWAY, LEAGUE]
    )
    for (const id of [BUILT, OWED, STATELESS, UNPLAYED])
      await live().query(
        `insert into games (id, home_team_id, away_team_id, division_id, start_at)
        values ($1, $2, $3, $4, '2027-04-01T18:00:00Z')`,
        [id, HOME, AWAY, DIVISION]
      )
    for (const id of [BUILT, OWED, STATELESS])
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
    await live().query(
      `insert into game_stats_state (game_id, requested_generation, built_generation, status)
      values ($1, 4, 4, 'built'), ($2, 3, 2, 'pending')`,
      [BUILT, OWED]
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

  it('applies only 152, and nothing on a second run', async function () {
    expect((await migrateUp(live(), through152)).applied).deep.equals([
      migration.name
    ])
    expect((await migrateUp(live(), through152)).applied).deep.equals([])
    expect(await columns()).deep.equals([
      'divisions.hard_hit_choice',
      'divisions.hard_hit_mph',
      'divisions.hard_hit_page',
      'game_player_stats.advanced',
      'game_stats_state.counted_generation',
      'game_stats_state.counting',
      'game_stats_state.hard_hit_mph'
    ])
    expect(await indexes()).deep.equals([
      'game_stats_state_counting',
      'game_stats_state_hard_hit'
    ])
  })

  it('leaves every stored game counted by nothing, and asks for none', async function () {
    expect(await states()).deep.equals([
      { game_id: BUILT, requested: 4, built: 4, status: 'built' },
      { game_id: OWED, requested: 3, built: 2, status: 'pending' },
      // It has plays and had no row: now one, that is not owed.
      { game_id: STATELESS, requested: 0, built: 0, status: 'pending' }
    ])
    expect(
      await rows(
        `select distinct counting, counted_generation::int as counted, hard_hit_mph
        from game_stats_state`
      )
    ).deep.equals([{ counting: 0, counted: 0, hard_hit_mph: null }])
    expect(
      await rows('select hard_hit_mph from divisions where id = $1', [DIVISION])
    ).deep.equals([{ hard_hit_mph: null }])
  })

  it('takes a hard-hit speed from 30 to 120 and no other', async function () {
    const set = async (mph: number | null): Promise<unknown> =>
      await live().query(
        'update divisions set hard_hit_mph = $1 where id = $2',
        [mph, DIVISION]
      )
    for (const mph of [30, 120, null]) await set(mph)
    for (const mph of [29, 121]) {
      let refused = false
      await set(mph).catch(() => {
        refused = true
      })
      expect(refused, String(mph)).equals(true)
    }
  })

  it('finds the games to count again by its index', async function () {
    const client = await live().connect()
    try {
      await client.query('begin')
      await client.query('set local enable_seqscan = off')
      const { rows: plan } = await client.query(
        `explain select game_id from game_stats_state
        where (case when counted_generation = built_generation then counting else 0 end) < 1`
      )
      expect(JSON.stringify(plan)).includes('game_stats_state_counting')
    } finally {
      await client.query('rollback')
      client.release()
    }
  })

  it('goes down to what was there, keeping a game built since, and up again', async function () {
    expect(await migrateDown(live(), through152)).deep.equals([migration.name])
    expect(await columns()).deep.equals([])
    expect(await indexes()).deep.equals([])
    expect(await states()).deep.equals([
      { game_id: BUILT, requested: 4, built: 4, status: 'built' },
      { game_id: OWED, requested: 3, built: 2, status: 'pending' }
    ])
    expect((await migrateUp(live(), through152)).applied).deep.equals([
      migration.name
    ])
    expect(await states()).to.have.length(3)
  })
})
