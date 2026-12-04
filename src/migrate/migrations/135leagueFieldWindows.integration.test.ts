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
import { migration135LeagueFieldWindows as migration } from './135leagueFieldWindows'
import { migrations } from './index'

describe('league field hours migration', function () {
  this.timeout(120000)
  const name = `teamstation_league_field_hours_${process.pid}_${Date.now()}`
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
    await pool.query(`
      insert into leagues (id,name) values ('lea_one','First'), ('lea_two','Second');
      insert into venues (id,google_place_id,name,latitude,longitude,timezone)
        values ('ven_one','demo','Park',0,0,'UTC');
      insert into venue_fields(id,venue_id,name,sizes) values ('vfl_one','ven_one','Diamond','{50/70}');
    `)
  })
  after(async () => {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })
  it('stores independent overrides for existing fields and rolls back without changing the venue', async () => {
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    await pool.query(
      `insert into league_field_windows(league_id,field_id) values ('lea_one','vfl_one'),('lea_two','vfl_one')`
    )
    const row = await pool.query(
      "select windows,blackouts,timed_blackouts from league_field_windows where league_id='lea_one'"
    )
    expect(row.rows).deep.equals([
      { windows: null, blackouts: [], timed_blackouts: [] }
    ])
    await pool.query(
      "update league_field_windows set windows='[]', blackouts='{2027-03-04}' where league_id='lea_two'"
    )
    expect(
      (
        await pool.query(
          'select windows from league_field_windows order by league_id'
        )
      ).rows
    ).deep.equals([{ windows: null }, { windows: [] }])
    for (const [league, field, code] of [
      ['lea_one', 'vfl_one', '23505'],
      ['lea_one', 'missing', '23503'],
      ['missing', 'vfl_one', '23503']
    ]) {
      await assert.rejects(
        pool.query(
          'insert into league_field_windows(league_id,field_id) values ($1,$2)',
          [league, field]
        ),
        { code }
      )
    }
    expect(await migrateDown(pool, catalog)).deep.equals([migration.name])
    expect(
      (await pool.query("select to_regclass('league_field_windows') as name"))
        .rows[0].name
    ).equals(null)
    expect(
      (
        await pool.query(
          "select name,sizes from venue_fields where id='vfl_one'"
        )
      ).rows
    ).deep.equals([{ name: 'Diamond', sizes: ['50/70'] }])
  })
})
