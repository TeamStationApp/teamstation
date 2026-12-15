import assert from 'node:assert/strict'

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
import { migration137PracticeSettings as migration } from './137practiceSettings'
import { migrations } from './index'

describe('season practice settings migration', function () {
  this.timeout(120000)
  const name = `teamstation_practice_settings_${process.pid}_${Date.now()}`
  const catalog = migrations.slice(
    0,
    migrations.findIndex(step => step.name === migration.name) + 1
  )
  let admin: Pool
  let pool: Pool
  before(async () => {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, catalog.slice(0, -1))
    pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
    await pool.query(
      `insert into seasons(id,name,year,starts_on,ends_on) values ('sea_one','Spring',2027,'2027-03-01','2027-05-31')`
    )
  })
  after(async () => {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })
  it('defaults existing seasons, enforces the practice grid, cascades removed seasons and rolls back', async () => {
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    await pool.query(
      "insert into season_practice_settings(season_id) values ('sea_one')"
    )
    const result = await pool.query(
      "select field_ids,practice_minutes,same_slot,blocks,blackouts::text[] as blackouts,timed_blackouts from season_practice_settings where season_id='sea_one'"
    )
    expect(result.rows).deep.equals([
      {
        field_ids: [],
        practice_minutes: 90,
        same_slot: true,
        blocks: [],
        blackouts: [],
        timed_blackouts: []
      }
    ])
    await pool.query(
      `update season_practice_settings set blackouts='{2027-04-12,2027-04-13}',
        timed_blackouts='[{"date":"2027-04-14","start":"16:00","end":"17:30"}]'`
    )
    expect(
      (
        await pool.query(
          'select blackouts::text[] as blackouts,timed_blackouts from season_practice_settings'
        )
      ).rows
    ).deep.equals([
      {
        blackouts: ['2027-04-12', '2027-04-13'],
        timed_blackouts: [{ date: '2027-04-14', start: '16:00', end: '17:30' }]
      }
    ])
    for (const column of ['blackouts', 'timed_blackouts'])
      await assert.rejects(
        pool.query(`update season_practice_settings set ${column}=null`),
        { code: '23502' }
      )
    await assert.rejects(
      pool.query('update season_practice_settings set practice_minutes=45'),
      { code: '23514' }
    )
    await pool.query('update season_practice_settings set practice_minutes=240')
    await assert.rejects(
      pool.query(
        "insert into season_practice_settings(season_id) values ('missing')"
      ),
      { code: '23503' }
    )
    await pool.query("delete from seasons where id='sea_one'")
    expect(
      (await pool.query('select season_id from season_practice_settings')).rows
    ).deep.equals([])
    expect(await migrateDown(pool, catalog)).deep.equals([migration.name])
    expect(
      (
        await pool.query(
          "select to_regclass('season_practice_settings') as removed"
        )
      ).rows
    ).deep.equals([{ removed: null }])
  })
})
