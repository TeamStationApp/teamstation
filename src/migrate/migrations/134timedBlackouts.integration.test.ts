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
import { migration134TimedBlackouts as migration } from './134timedBlackouts'
import { migrations as all } from './index'

describe('stored timed blackouts', function () {
  this.timeout(120000)
  const name = `teamstation_timed_blackouts_${process.pid}_${Date.now()}`
  const catalog = all.slice(
    0,
    all.findIndex(m => m.name === migration.name) + 1
  )
  let admin: Pool
  let pool: Pool
  before(async () => {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, catalog.slice(0, -1))
    pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
    await pool.query(
      "insert into venues(id,google_place_id,name,latitude,longitude,timezone,default_blackouts) values ('ven_demo','demo','Demo Park',0,0,'UTC',array['2027-03-06']::date[])"
    )
  })
  after(async () => {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })
  const columns = async (): Promise<string[]> =>
    (
      await pool.query<{ table_name: string }>(
        "select table_name from information_schema.columns where column_name in ('timed_blackouts','default_timed_blackouts') and data_type='jsonb' and is_nullable='NO' and column_default = $$'[]'::jsonb$$ order by table_name"
      )
    ).rows.map(r => r.table_name)
  it('adds empty timed spans to existing data and rolls back without losing whole-day dates', async () => {
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    expect(await columns()).deep.equals([
      'season_schedule_settings',
      'venue_fields',
      'venues'
    ])
    expect(
      (
        await pool.query(
          'select default_timed_blackouts from venues where id=$1',
          ['ven_demo']
        )
      ).rows[0].default_timed_blackouts
    ).deep.equals([])
    expect(await migrateDown(pool, catalog)).deep.equals([migration.name])
    expect(await columns()).deep.equals([])
    expect(
      (
        await pool.query(
          'select default_blackouts[1]::text as day from venues where id=$1',
          ['ven_demo']
        )
      ).rows[0].day
    ).equals('2027-03-06')
  })
})
