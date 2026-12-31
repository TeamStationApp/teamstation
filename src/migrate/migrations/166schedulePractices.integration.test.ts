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
import { migration166SchedulePractices as migration } from './166schedulePractices'
import { migrations } from './index'

describe('a schedule preview’s practices migration', function () {
  this.timeout(120000)
  const name = `teamstation_schedule_practices_${process.pid}_${Date.now()}`
  const catalog = migrations.slice(
    0,
    migrations.findIndex(step => step.name === migration.name) + 1
  )
  let admin: Pool
  let pool: Pool
  /** The columns it adds, as `table.column`. */
  const columns = async (): Promise<string[]> =>
    (
      await pool.query<{ name: string }>(
        `select table_name || '.' || column_name as name
           from information_schema.columns
          where (table_name = 'schedule_previews'
                 and column_name in
                   ('practice_input', 'practices', 'removed_practices'))
             or (table_name = 'team_events'
                 and column_name = 'schedule_preview_id')
          order by name`
      )
    ).rows.map(row => row.name)

  before(async () => {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, catalog.slice(0, -1))
    pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
    await pool.query("insert into users(id,display_name) values ($1,'Staff')", [
      userIdOfGumbo(900001)
    ])
    await pool.query(`insert into leagues(id,name) values ('league','League');
      insert into teams(id,name) values ('hawks','Hawks');
      insert into team_events(id,team_id,title,start_at) values ('event','hawks','Hand-made practice','2027-03-02T17:00Z');`)
  })
  after(async () => {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  it('adds the columns empty, clears a deleted preview’s marker, and takes them away again', async () => {
    expect(await columns()).deep.equals([])
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    expect(await columns()).deep.equals([
      'schedule_previews.practice_input',
      'schedule_previews.practices',
      'schedule_previews.removed_practices',
      'team_events.schedule_preview_id'
    ])
    await pool.query(
      `insert into schedule_previews(id,league_id,created_by,mode,input,options,edits)
         values ('preview','league',$1,'full','{}','[]','{}')`,
      [userIdOfGumbo(900001)]
    )
    expect(
      (
        await pool.query(
          'select practice_input, practices, removed_practices from schedule_previews'
        )
      ).rows
    ).deep.equals([
      { practice_input: null, practices: null, removed_practices: null }
    ])
    const marker = async (): Promise<unknown[]> =>
      (await pool.query('select id, schedule_preview_id from team_events')).rows
    expect(await marker()).deep.equals([
      { id: 'event', schedule_preview_id: null }
    ])
    await assert.rejects(
      pool.query("update team_events set schedule_preview_id='missing'"),
      { code: '23503' }
    )
    await pool.query("update team_events set schedule_preview_id='preview'")
    await pool.query("delete from schedule_previews where id='preview'")
    // The practice stays on the calendar.
    expect(await marker()).deep.equals([
      { id: 'event', schedule_preview_id: null }
    ])
    expect(await migrateDown(pool, catalog)).deep.equals([migration.name])
    expect(await columns()).deep.equals([])
  })
})
