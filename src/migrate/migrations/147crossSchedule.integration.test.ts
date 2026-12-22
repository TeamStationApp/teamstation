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
import { migration147CrossSchedule as migration } from './147crossSchedule'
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

  before(async () => {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, catalog.slice(0, -1))
    pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
    await pool.query(`insert into leagues (id, name) values ('lea_a', 'West')`)
    await pool.query(
      `insert into league_schedule_setups (league_id, division_ids)
         values ('lea_a', '{div_a}')`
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

  it('takes the column away again and leaves the setup', async () => {
    expect(await migrateDown(pool, catalog)).deep.equals([migration.name])
    expect(await columns()).deep.equals([])
    expect(
      (
        await pool.query(
          'select league_id, division_ids from league_schedule_setups'
        )
      ).rows
    ).deep.equals([{ league_id: 'lea_a', division_ids: ['div_a'] }])
  })
})
