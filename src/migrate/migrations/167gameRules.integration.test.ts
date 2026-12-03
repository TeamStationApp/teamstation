import { expect } from 'chai'
import { Kysely, PostgresDialect } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import {
  asGameRulesForGame,
  BASEBALL_GAME_RULES
} from '../../common/gameRules/forGame'
import type { Database } from '../../server/db/database'
import { loadGameRules } from '../../server/gameRules/loadGameRules'
import { migrateDown, migrateUp } from '../runner'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../testDatabase'
import { migration165GameRules as migration } from './165gameRules'
import { migrations as all } from './index'

const through165 = all.slice(
  0,
  all.findIndex(m => m.name === migration.name) + 1
)

const LEAGUE = 'lea_rules_league'
const DIVISION = 'div_rules_division'
const HOME = 'tem_rules_home'
const AWAY = 'tem_rules_away'
/** One game with a stored play, one with only an at-bat, one with only lineups. */
const PLAYED = 'gam_rules_played'
const PITCHED = 'gam_rules_pitched'
const UNSCORED = 'gam_rules_unscored'

const COLUMNS = [
  ['divisions', 'game_rules', 'jsonb'],
  ['games', 'away_division_class', 'text'],
  ['games', 'away_division_id', 'text'],
  ['games', 'game_rules', 'jsonb'],
  ['games', 'home_division_class', 'text'],
  ['games', 'home_division_id', 'text'],
  ['games', 'locked_at', 'timestamp with time zone'],
  ['games', 'locked_rules', 'jsonb'],
  ['leagues', 'game_rules', 'jsonb'],
  ['seasons', 'division_pairs', 'jsonb'],
  ['seasons', 'game_rules', 'jsonb'],
  ['teams', 'game_rules', 'jsonb']
]
const INDEXES = ['games_away_division_id_idx', 'games_home_division_id_idx']

interface Lock {
  id: string
  locked_rules: unknown
  locked: boolean
  home_division_id: string | null
  away_division_id: string | null
  home_division_class: string | null
  away_division_class: string | null
}

describe('165: Game Rules are stored, and games already scored lock Baseball', function () {
  this.timeout(120000)
  const name = `teamstation_game_rules_${process.pid}_${Date.now()}`
  let admin: Pool | undefined
  let pool: Pool | undefined
  let db: Kysely<Database> | undefined

  const live = (): Pool => {
    if (pool == null) throw new Error('no database')
    return pool
  }
  const rows = async <T>(text: string, values: unknown[] = []): Promise<T[]> =>
    (await live().query(text, values)).rows as T[]
  const columns = async (): Promise<string[][]> =>
    (
      await rows<{
        table_name: string
        column_name: string
        data_type: string
      }>(
        `select table_name, column_name, data_type from information_schema.columns
        where table_schema = 'public'
          and (column_name in ('game_rules', 'division_pairs', 'locked_rules', 'locked_at')
            or column_name like '%\\_division\\_id' or column_name like '%\\_division\\_class')
          and column_name <> 'cross_division_id'
          and table_name in ('leagues', 'seasons', 'divisions', 'teams', 'games')
        order by table_name, column_name`
      )
    ).map(row => [row.table_name, row.column_name, row.data_type])
  const indexes = async (): Promise<string[]> =>
    (
      await rows<{ indexname: string }>(
        `select indexname from pg_indexes
        where tablename = 'games' and indexname = any($1::text[])
        order by indexname`,
        [INDEXES]
      )
    ).map(row => row.indexname)
  const lock = async (id: string): Promise<Lock> =>
    (
      await rows<Lock>(
        `select id, locked_rules, locked_at is not null as locked,
          home_division_id, away_division_id, home_division_class, away_division_class
        from games where id = $1`,
        [id]
      )
    )[0]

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
    await createMigratedDatabase(admin, name, through165.slice(0, -1))
    pool = new Pool({ connectionString: testDatabaseUrlOf(name), max: 4 })
    db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) })
    await live().query(
      `insert into leagues (id, name) values ($1, 'Demo Rules League')`,
      [LEAGUE]
    )
    await live().query(
      `insert into divisions (id, league_id, name, year, starts_on, ends_on, timezone)
      values ($1, $2, 'Demo Rules', 2027, '2027-03-01', '2027-05-31', 'UTC')`,
      [DIVISION, LEAGUE]
    )
    await live().query(
      `insert into teams (id, name, league_id) values
        ($1, 'Demo Home', $3), ($2, 'Demo Away', $3)`,
      [HOME, AWAY, LEAGUE]
    )
    for (const id of [PLAYED, PITCHED, UNSCORED]) {
      await live().query(
        `insert into games (id, home_team_id, away_team_id, division_id, start_at)
        values ($1, $2, $3, $4, '2027-04-01T18:00:00Z')`,
        [id, HOME, AWAY, DIVISION]
      )
    }
    await live().query(
      'insert into events (id, "gameId", gumbo) values ($1, $2, $3)',
      [
        'evt_rules_played',
        PLAYED,
        JSON.stringify({
          about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
          result: { eventType: 'single', awayScore: 0, homeScore: 0 }
        })
      ]
    )
    await live().query('update games set "currentPlay" = $2 where id = $1', [
      PITCHED,
      JSON.stringify({ about: { atBatIndex: 0 }, playEvents: [] })
    ])
    await live().query('update games set pregame = $2 where id = $1', [
      UNSCORED,
      JSON.stringify({ actions: [] })
    ])
  })
  after(async function () {
    await db?.destroy()
    pool = undefined
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  it('applies only 165, and nothing on a second run', async function () {
    expect((await migrateUp(live(), through165)).applied).deep.equals([
      migration.name
    ])
    expect((await migrateUp(live(), through165)).applied).deep.equals([])
  })

  it('adds every rules column and both snapshot indexes', async function () {
    expect(await columns()).deep.equals(COLUMNS)
    expect(await indexes()).deep.equals(INDEXES)
  })

  it('locks a game with a stored play, and one with only an at-bat, as Baseball with no snapshot', async function () {
    for (const id of [PLAYED, PITCHED]) {
      const row = await lock(id)
      expect(asGameRulesForGame(row.locked_rules), id).deep.equals(
        BASEBALL_GAME_RULES
      )
      expect(row, id).to.include({
        locked: true,
        home_division_id: null,
        away_division_id: null,
        home_division_class: null,
        away_division_class: null
      })
    }
  })

  it('leaves a game with only its pregame lineups unlocked', async function () {
    expect(await lock(UNSCORED)).to.include({
      locked_rules: null,
      locked: false
    })
  })

  it('keeps a scored game Baseball once its league sets iPride, and gives an unscored one the league’s rules', async function () {
    await live().query('update leagues set game_rules = $2 where id = $1', [
      LEAGUE,
      JSON.stringify({ preset: 'ipride.C' })
    ])
    expect(await loadGameRules(db!, PLAYED)).deep.equals(BASEBALL_GAME_RULES)
    expect(await loadGameRules(db!, PITCHED)).deep.equals(BASEBALL_GAME_RULES)
    const unscored = await loadGameRules(db!, UNSCORED)
    expect(unscored.presetId).equals('ipride.C')
    expect(unscored.homeRunLimit).deep.equals({ home: 1, away: 1 })
  })

  it('drops every column and index it added on the way down', async function () {
    expect(await migrateDown(live(), through165)).deep.equals([migration.name])
    expect(await columns()).deep.equals([])
    expect(await indexes()).deep.equals([])
  })
})
