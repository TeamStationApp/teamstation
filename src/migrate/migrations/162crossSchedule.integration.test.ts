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
import { migration162CrossSchedule as migration } from './162crossSchedule'
import { migrations } from './index'

describe('cross schedule migration', function () {
  this.timeout(120000)
  const name = `teamstation_cross_schedule_${process.pid}_${Date.now()}`
  const catalog = migrations.slice(
    0,
    migrations.findIndex(step => step.name === migration.name) + 1
  )
  let admin: Pool
  let pool: Pool
  const columns = async (): Promise<string[]> =>
    (
      await pool.query<{ table_name: string }>(
        `select table_name from information_schema.columns
           where column_name = 'cross_schedule'`
      )
    ).rows.map(row => row.table_name)
  const previewLeagues = async (): Promise<unknown> =>
    (await pool.query('select id, run_league_ids from schedule_previews')).rows

  before(async () => {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, catalog.slice(0, -1))
    pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
    await pool.query(`insert into leagues (id, name) values ('lea_a', 'West')`)
    await pool.query(
      `insert into league_schedule_setups (league_id, division_ids)
         values ('lea_a', '{div_a}')`
    )
    await pool.query(
      `insert into users (id, display_name)
         values ('usr_1111111111111111111112', 'A')`
    )
    await pool.query(
      `insert into schedule_previews (id, league_id, created_by, mode, input)
         values ('spv_a', 'lea_a', 'usr_1111111111111111111112', 'full', '{}')`
    )
  })
  after(async () => {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  it('gives a saved setup a run that takes in nothing, then keeps the one stored', async () => {
    expect(await columns()).deep.equals([])
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    expect(await columns()).deep.equals(['league_schedule_setups'])
    const stored = async (): Promise<unknown> =>
      (await pool.query('select cross_schedule from league_schedule_setups'))
        .rows
    expect(await stored()).deep.equals([{ cross_schedule: {} }])
    const run = {
      leagues: [{ leagueId: 'lea_b', seasonId: 'szn_b' }],
      groups: [],
      countInBoth: false
    }
    await pool.query('update league_schedule_setups set cross_schedule = $1', [
      JSON.stringify(run)
    ])
    expect(await stored()).deep.equals([{ cross_schedule: run }])
    let refused = ''
    await pool
      .query('update league_schedule_setups set cross_schedule = null')
      .catch((error: unknown) => {
        refused = String(error)
      })
    expect(refused).includes('not-null constraint')
  })

  it('leaves a stored preview its own league’s alone, and keeps the leagues of a run’s', async () => {
    expect(await previewLeagues()).deep.equals([
      { id: 'spv_a', run_league_ids: null }
    ])
    await pool.query(`update schedule_previews set run_league_ids = $1`, [
      ['lea_a', 'lea_b']
    ])
    expect(await previewLeagues()).deep.equals([
      { id: 'spv_a', run_league_ids: ['lea_a', 'lea_b'] }
    ])
  })

  it('takes both columns away again and leaves the setup and the preview', async () => {
    expect(await migrateDown(pool, catalog)).deep.equals([migration.name])
    expect(await columns()).deep.equals([])
    expect(
      (
        await pool.query(
          'select league_id, division_ids from league_schedule_setups'
        )
      ).rows
    ).deep.equals([{ league_id: 'lea_a', division_ids: ['div_a'] }])
    expect(
      (await pool.query('select * from schedule_previews')).rows.map(row => [
        row.id,
        'run_league_ids' in row
      ])
    ).deep.equals([['spv_a', false]])
  })
})
