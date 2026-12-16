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
import { migration137OfficialResults as migration } from './137officialResults'
import { migrations as all } from './index'

const through137 = all.slice(
  0,
  all.findIndex(m => m.name === migration.name) + 1
)

const LEAGUE = 'lea_official_league'
const HOME = 'tem_official_home'
const AWAY = 'tem_official_away'
const THIRD = 'tem_official_third'

const COLUMNS = [
  ['forfeiting_team_id', 'text'],
  ['official_away_score', 'integer'],
  ['official_home_score', 'integer'],
  ['official_result', 'text'],
  ['status_before_forfeit', 'text']
]
const CONSTRAINTS = [
  'games_forfeit_opponent',
  'games_official_result_final',
  'games_official_result_kind',
  'games_official_result_shape',
  'games_status_before_forfeit'
]
const TRIGGER = 'games_official_result_follows'

interface Official {
  status: string
  home_team_id: string
  away_team_id: string
  official_result: string | null
  forfeiting_team_id: string | null
  official_home_score: number | null
  official_away_score: number | null
  status_before_forfeit: string | null
}

describe('137: a final game holds an official result, whole, on its own sides', function () {
  this.timeout(120000)
  const name = `teamstation_official_results_${process.pid}_${Date.now()}`
  let admin: Pool | undefined
  let pool: Pool | undefined
  let serial = 0

  const live = (): Pool => {
    if (pool == null) throw new Error('no database')
    return pool
  }
  const rows = async <T>(text: string, values: unknown[] = []): Promise<T[]> =>
    (await live().query(text, values)).rows as T[]
  const columns = async (): Promise<string[][]> =>
    (
      await rows<{ column_name: string; data_type: string }>(
        `select column_name, data_type from information_schema.columns
        where table_schema = 'public' and table_name = 'games'
          and column_name in ('official_result', 'forfeiting_team_id',
            'official_home_score', 'official_away_score',
            'status_before_forfeit')
        order by column_name`
      )
    ).map(row => [row.column_name, row.data_type])
  const constraints = async (): Promise<string[]> =>
    (
      await rows<{ constraint_name: string }>(
        `select constraint_name from information_schema.table_constraints
        where table_schema = 'public' and table_name = 'games'
          and constraint_name = any($1::text[])
        order by constraint_name`,
        [CONSTRAINTS]
      )
    ).map(row => row.constraint_name)
  const triggers = async (): Promise<string[]> =>
    (
      await rows<{ trigger_name: string }>(
        `select distinct trigger_name from information_schema.triggers
        where event_object_table = 'games' and trigger_name = $1`,
        [TRIGGER]
      )
    ).map(row => row.trigger_name)
  const functions = async (): Promise<string[]> =>
    (
      await rows<{ proname: string }>(
        'select proname from pg_proc where proname = $1',
        [TRIGGER]
      )
    ).map(row => row.proname)

  /** Inserts a game with these columns, answering its id. */
  const insertGame = async (
    values: Partial<Official> & Record<string, unknown> = {}
  ): Promise<string> => {
    serial += 1
    const id = `gam_official_${serial}`
    const row: Record<string, unknown> = {
      id,
      home_team_id: HOME,
      away_team_id: AWAY,
      start_at: '2027-04-01T18:00:00Z',
      ...values
    }
    const keys = Object.keys(row)
    await live().query(
      `insert into games (${keys.map(key => `"${key}"`).join(', ')})
      values (${keys.map((_, index) => `$${index + 1}`).join(', ')})`,
      keys.map(key => row[key])
    )
    return id
  }
  /** The constraint an insert or update broke, or null when it passed. */
  const broken = async (write: Promise<unknown>): Promise<string | null> =>
    await write.then(
      () => null,
      (error: unknown) =>
        (error as { constraint?: string }).constraint ??
        (error instanceof Error ? error.message : 'refused')
    )
  const official = async (id: string): Promise<Official> =>
    (
      await rows<Official>(
        `select status, home_team_id, away_team_id, official_result,
          forfeiting_team_id, official_home_score, official_away_score,
          status_before_forfeit
        from games where id = $1`,
        [id]
      )
    )[0]
  const forfeit = {
    status: 'final',
    official_result: 'forfeit',
    forfeiting_team_id: AWAY,
    official_home_score: 7,
    official_away_score: 0
  }
  const cleared = {
    official_result: null,
    forfeiting_team_id: null,
    official_home_score: null,
    official_away_score: null,
    status_before_forfeit: null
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
    await createMigratedDatabase(admin, name, through137.slice(0, -1))
    pool = new Pool({ connectionString: testDatabaseUrlOf(name), max: 4 })
    await live().query(
      `insert into leagues (id, name) values ($1, 'Demo Official League')`,
      [LEAGUE]
    )
    await live().query(
      `insert into teams (id, name, league_id) values
        ($1, 'Demo Home', $4), ($2, 'Demo Away', $4), ($3, 'Demo Third', $4)`,
      [HOME, AWAY, THIRD, LEAGUE]
    )
  })
  after(async function () {
    await pool?.end()
    pool = undefined
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  it('applies only 137, and nothing on a second run', async function () {
    expect((await migrateUp(live(), through137)).applied).deep.equals([
      migration.name
    ])
    expect((await migrateUp(live(), through137)).applied).deep.equals([])
  })

  it('adds the five official columns, the five constraints and the trigger', async function () {
    expect(await columns()).deep.equals(COLUMNS)
    expect(await constraints()).deep.equals(CONSTRAINTS)
    expect(await triggers()).deep.equals([TRIGGER])
    expect(await functions()).deep.equals([TRIGGER])
  })

  it('refuses a result of the wrong shape, even where a check that read null as true would pass it', async function () {
    const shape = 'games_official_result_shape'
    expect(
      await broken(insertGame({ ...forfeit, forfeiting_team_id: null })),
      'a forfeit with no forfeiting team'
    ).equals(shape)
    expect(
      await broken(
        insertGame({
          ...forfeit,
          official_home_score: null,
          official_away_score: null
        })
      ),
      'a forfeit with null official scores'
    ).equals(shape)
    expect(
      await broken(
        insertGame({
          status: 'final',
          official_result: 'doubleForfeit',
          official_home_score: null,
          official_away_score: null
        })
      ),
      'a double forfeit with null official scores'
    ).equals(shape)
    expect(
      await broken(
        insertGame({
          status: 'final',
          official_result: 'doubleForfeit',
          official_home_score: 1,
          official_away_score: 0
        })
      ),
      'a double forfeit scored 1–0'
    ).equals(shape)
    expect(
      await broken(
        insertGame({
          status: 'final',
          forfeiting_team_id: AWAY
        })
      ),
      'a forfeiting team with no official result'
    ).equals(shape)
  })

  it('refuses a third team as the forfeiter, an unknown kind, and a result on a game that is not final', async function () {
    expect(
      await broken(insertGame({ ...forfeit, forfeiting_team_id: THIRD }))
    ).equals('games_forfeit_opponent')
    expect(
      await broken(insertGame({ ...forfeit, official_result: 'walkover' }))
    ).equals('games_official_result_kind')
    expect(
      await broken(insertGame({ ...forfeit, status: 'scheduled' }))
    ).equals('games_official_result_final')
  })

  it('takes a valid forfeit and a valid double forfeit on final games', async function () {
    const single = await insertGame(forfeit)
    expect(await official(single)).to.include({
      status: 'final',
      official_result: 'forfeit',
      forfeiting_team_id: AWAY,
      official_home_score: 7,
      official_away_score: 0
    })
    const double = await insertGame({
      status: 'final',
      official_result: 'doubleForfeit',
      official_home_score: 0,
      official_away_score: 0
    })
    expect(await official(double)).to.include({
      official_result: 'doubleForfeit',
      forfeiting_team_id: null,
      official_home_score: 0,
      official_away_score: 0
    })
  })

  it('holds the status before a forfeit only beside a result, and only a status a forfeit is entered on', async function () {
    const rule = 'games_status_before_forfeit'
    expect(
      await broken(
        insertGame({ status: 'final', status_before_forfeit: 'inProgress' })
      ),
      'a status before a forfeit with no result'
    ).equals(rule)
    expect(
      await broken(
        insertGame({ ...forfeit, status_before_forfeit: 'cancelled' })
      ),
      'a cancelled status before a forfeit'
    ).equals(rule)
    for (const before of ['scheduled', 'inProgress', 'final', null]) {
      const id = await insertGame({ ...forfeit, status_before_forfeit: before })
      expect((await official(id)).status_before_forfeit).equals(before)
    }
  })

  it('drops the result of a game that leaves final, in the same statement', async function () {
    const cancelled = await insertGame({
      ...forfeit,
      status_before_forfeit: 'inProgress'
    })
    const scheduled = await insertGame({
      ...forfeit,
      status_before_forfeit: 'scheduled'
    })
    await live().query(`update games set status = 'cancelled' where id = $1`, [
      cancelled
    ])
    await live().query(`update games set status = 'scheduled' where id = $1`, [
      scheduled
    ])
    expect(await official(cancelled)).to.include({
      status: 'cancelled',
      ...cleared
    })
    expect(await official(scheduled)).to.include({
      status: 'scheduled',
      ...cleared
    })
  })

  it('drops the forfeit’s rules lock with the result only from a game that stores nothing scored', async function () {
    const lock = {
      locked_rules: JSON.stringify({ presetId: 'demo' }),
      locked_at: '2027-04-01T18:00:00Z',
      home_division_class: 'demo'
    }
    const locks = async (id: string): Promise<unknown[]> => {
      const [row] = await rows<Record<string, unknown>>(
        `select locked_rules, locked_at, home_division_class from games
        where id = $1`,
        [id]
      )
      return [row.locked_rules, row.locked_at, row.home_division_class]
    }
    const unplayed = await insertGame({ ...forfeit, ...lock })
    const lineupOnly = await insertGame({
      ...forfeit,
      ...lock,
      currentPlay: JSON.stringify({
        teamStation: { version: 2, actions: [{ type: 'lineup' }] }
      })
    })
    const pitched = await insertGame({
      ...forfeit,
      ...lock,
      currentPlay: JSON.stringify({ playEvents: [{ isPitch: true }] })
    })
    const played = await insertGame({ ...forfeit, ...lock })
    await live().query(
      `insert into events (id, "gameId", gumbo) values ($1, $2, $3)`,
      [
        'evt_official_played',
        played,
        JSON.stringify({ about: { atBatIndex: 0 } })
      ]
    )
    await live().query(
      `update games set status = 'cancelled' where id = any($1::text[])`,
      [[unplayed, lineupOnly, pitched, played]]
    )
    for (const id of [unplayed, lineupOnly, pitched, played])
      expect(await official(id)).to.include({ status: 'cancelled', ...cleared })
    expect(await locks(unplayed)).deep.equals([null, null, null])
    expect(await locks(lineupOnly)).deep.equals([null, null, null])
    for (const id of [pitched, played])
      expect((await locks(id))[0]).deep.equals({ presetId: 'demo' })
  })

  it('moves the forfeit to a team that takes the forfeiting side, and leaves it when the other side changes', async function () {
    const forfeiterReplaced = await insertGame({
      ...forfeit,
      forfeiting_team_id: HOME,
      official_home_score: 0,
      official_away_score: 7
    })
    await live().query(
      `update games set status_before_forfeit = 'inProgress' where id = $1`,
      [forfeiterReplaced]
    )
    await live().query('update games set home_team_id = $2 where id = $1', [
      forfeiterReplaced,
      THIRD
    ])
    expect(await official(forfeiterReplaced)).to.include({
      status: 'final',
      home_team_id: THIRD,
      official_result: 'forfeit',
      forfeiting_team_id: THIRD,
      official_home_score: 0,
      official_away_score: 7,
      status_before_forfeit: 'inProgress'
    })

    const otherReplaced = await insertGame({
      ...forfeit,
      forfeiting_team_id: HOME,
      official_home_score: 0,
      official_away_score: 7
    })
    await live().query('update games set away_team_id = $2 where id = $1', [
      otherReplaced,
      THIRD
    ])
    expect(await official(otherReplaced)).to.include({
      away_team_id: THIRD,
      forfeiting_team_id: HOME
    })
  })

  it('still refuses an update that names a third team as the forfeiter', async function () {
    const id = await insertGame(forfeit)
    expect(
      await broken(
        live().query('update games set forfeiting_team_id = $2 where id = $1', [
          id,
          THIRD
        ])
      )
    ).equals('games_forfeit_opponent')
    expect(await official(id)).to.include({ forfeiting_team_id: AWAY })
  })

  it('leaves an update of a game with no result untouched', async function () {
    const id = await insertGame({ status: 'final' })
    await live().query(
      `update games set status = 'inProgress', home_team_id = $2 where id = $1`,
      [id, THIRD]
    )
    expect(await official(id)).deep.equals({
      status: 'inProgress',
      home_team_id: THIRD,
      away_team_id: AWAY,
      ...cleared
    })
  })

  it('drops every column, constraint, the trigger and its function on the way down', async function () {
    expect(await migrateDown(live(), through137)).deep.equals([migration.name])
    expect(await columns()).deep.equals([])
    expect(await constraints()).deep.equals([])
    expect(await triggers()).deep.equals([])
    expect(await functions()).deep.equals([])
  })
})
