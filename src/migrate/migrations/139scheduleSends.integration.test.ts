import assert from 'node:assert/strict'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import { userIdOfGumbo } from '../../common/userId'
import { migrateDown, migrateUp } from '../runner'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../testDatabase'
import { migration139ScheduleSends as migration } from './139scheduleSends'
import { migrations } from './index'

describe('held schedule requests and send marks migration', function () {
  this.timeout(120000)
  const name = `teamstation_schedule_sends_${process.pid}_${Date.now()}`
  const catalog = migrations.slice(
    0,
    migrations.findIndex(step => step.name === migration.name) + 1
  )
  const staff = userIdOfGumbo(900001)
  let admin: Pool
  let pool: Pool
  before(async () => {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, catalog.slice(0, -1))
    pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
    await pool.query("insert into users(id,display_name) values ($1,'Staff')", [
      staff
    ])
    await pool.query(`insert into leagues(id,name) values ('league','League');
      insert into seasons(id,league_id,name,year,starts_on,ends_on) values ('season','league','Spring',2027,'2027-03-01','2027-05-31')`)
    await pool.query(
      `insert into group_requests(id,kind,sender_id,sender_scope_type,sender_scope_id,terms,status,sent_at,expires_at)
      values ('request','game',$1,'season','season','{}','pending',now(),now()+interval '1 day')`,
      [staff]
    )
  })
  after(async () => {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })
  it('defaults existing requests to visible, supports send marks without settings and protects pending held requests on rollback', async () => {
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    expect(
      (await pool.query("select held from group_requests where id='request'"))
        .rows
    ).deep.equals([{ held: false }])
    await pool.query(
      "insert into season_schedule_sends(season_id,changed_at) values ('season',now())"
    )
    expect(
      (
        await pool.query(
          "select sent_at from season_schedule_sends where season_id='season'"
        )
      ).rows
    ).deep.equals([{ sent_at: null }])
    await assert.rejects(
      pool.query(
        "insert into season_schedule_sends(season_id) values ('missing')"
      ),
      { code: '23503' }
    )
    await pool.query("update group_requests set held=true where id='request'")
    await assert.rejects(
      migrateDown(pool, catalog),
      /Send or clear held schedule requests/
    )
    await pool.query("update group_requests set held=false where id='request'")
    expect(await migrateDown(pool, catalog)).deep.equals([migration.name])
    expect(
      (
        await pool.query(
          "select to_regclass('season_schedule_sends') as removed"
        )
      ).rows
    ).deep.equals([{ removed: null }])
    expect(
      (await pool.query("select status from group_requests where id='request'"))
        .rows
    ).deep.equals([{ status: 'pending' }])
  })
})
