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
import { migration146FieldRanks as migration } from './146fieldRanks'
import { migrations } from './index'

const TABLES = ['division_practice_settings', 'division_schedule_settings']

describe('field ranks migration', function () {
  this.timeout(120000)
  const name = `teamstation_field_ranks_${process.pid}_${Date.now()}`
  const catalog = migrations.slice(
    0,
    migrations.findIndex(step => step.name === migration.name) + 1
  )
  let admin: Pool
  let pool: Pool
  const tablesWithRanks = async (): Promise<string[]> =>
    (
      await pool.query<{ table_name: string }>(
        `select table_name from information_schema.columns
           where column_name = 'field_ranks' order by table_name`
      )
    ).rows.map(row => row.table_name)

  before(async () => {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, catalog.slice(0, -1))
    pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
    await pool.query(
      `insert into divisions (id, name, year, starts_on, ends_on, timezone)
         values ('div_a', 'Majors', 2027, '2027-03-01', '2027-07-31', 'UTC')`
    )
    await pool.query(
      `insert into division_schedule_settings
         (division_id, field_size, game_minutes, buffer_minutes, regular_games,
          exhibition_games, doubleheaders, starts_on, ends_on)
         values ('div_a', '46/60', 90, 15, 8, 0, 'never', '2027-03-01', '2027-07-31')`
    )
    await pool.query(
      `insert into division_practice_settings (division_id) values ('div_a')`
    )
  })
  after(async () => {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  it('gives saved game and practice settings no numbers of their own, then keeps those stored', async () => {
    expect(await tablesWithRanks()).deep.equals([])
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    expect(await tablesWithRanks()).deep.equals(TABLES)
    for (const table of TABLES) {
      const ranks = async (): Promise<unknown> =>
        (await pool.query(`select field_ranks from ${table}`)).rows
      expect(await ranks()).deep.equals([{ field_ranks: {} }])
      await pool.query(`update ${table} set field_ranks = $1`, [
        JSON.stringify({ fld_a: 4.9 })
      ])
      expect(await ranks()).deep.equals([{ field_ranks: { fld_a: 4.9 } }])
      let refused = ''
      await pool
        .query(`update ${table} set field_ranks = null`)
        .catch((error: unknown) => {
          refused = String(error)
        })
      expect(refused).includes('not-null constraint')
    }
  })

  it('takes both columns away again and leaves the settings', async () => {
    expect(await migrateDown(pool, catalog)).deep.equals([migration.name])
    expect(await tablesWithRanks()).deep.equals([])
    for (const table of TABLES)
      expect(
        (await pool.query(`select division_id from ${table}`)).rows
      ).deep.equals([{ division_id: 'div_a' }])
  })
})
