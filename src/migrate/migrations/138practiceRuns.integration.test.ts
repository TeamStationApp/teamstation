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
import { migration138PracticeRuns as migration } from './138practiceRuns'
import { migrations } from './index'

describe('practice run and warning migration', function () {
  this.timeout(120000)
  const name = `teamstation_practice_runs_${process.pid}_${Date.now()}`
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
      insert into seasons(id,league_id,name,year,starts_on,ends_on) values ('season','league','Spring',2027,'2027-03-01','2027-05-31');
      insert into teams(id,name) values ('home','Hawks'),('away','Owls');
      insert into games(id,home_team_id,away_team_id,season_id,start_at) values ('game','home','away','season','2027-03-13T14:00Z');
      insert into team_events(id,team_id,title,start_at) values ('event','home','Hand-made practice','2027-03-02T17:00Z');
      insert into venues(id,google_place_id,name,latitude,longitude,timezone) values ('venue','practice','Park',0,0,'UTC');
      insert into venue_fields(id,venue_id,name,sizes) values ('field','venue','Practice area','{}');`)
  })
  after(async () => {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })
  it('preserves existing events, links new practices and removes only the new warning kinds on rollback', async () => {
    const warning = async (kind: string): Promise<void> => {
      await pool.query(
        "insert into game_field_warnings(game_id,kind,other_ref) values ('game',$1,'event')",
        [kind]
      )
    }
    for (const kind of ['practiceConflict', 'bookedOver', 'outsideOwnerTimes'])
      await assert.rejects(warning(kind), { code: '23514' })
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    expect(
      (
        await pool.query(
          "select field_id,season_id,practice_preview_id from team_events where id='event'"
        )
      ).rows
    ).deep.equals([
      { field_id: null, season_id: null, practice_preview_id: null }
    ])
    await pool.query(
      "insert into practice_previews(id,league_id,created_by,season_ids,input) values ('preview','league',$1,'{season}','{}')",
      [staff]
    )
    await pool.query(
      "update team_events set field_id='field',season_id='season',practice_preview_id='preview' where id='event'"
    )
    await assert.rejects(
      pool.query("update team_events set practice_preview_id='missing'"),
      { code: '23503' }
    )
    await assert.rejects(
      pool.query("update practice_previews set status='published'"),
      { code: '23514' }
    )
    await pool.query(
      "update practice_previews set status='published',published_at=now()"
    )
    await warning('practiceConflict')
    await warning('conflict')
    await warning('bookedOver')
    await warning('outsideOwnerTimes')
    // Which game came later is unknown for a row stored without saying.
    expect(
      (
        await pool.query(
          "select kind,other_later from game_field_warnings where game_id='game' order by kind"
        )
      ).rows
    ).deep.equals([
      { kind: 'bookedOver', other_later: false },
      { kind: 'conflict', other_later: false },
      { kind: 'outsideOwnerTimes', other_later: false },
      { kind: 'practiceConflict', other_later: false }
    ])
    await pool.query(
      "update game_field_warnings set other_later=true where kind='bookedOver'"
    )
    expect(await migrateDown(pool, catalog)).deep.equals([migration.name])
    expect(
      (
        await pool.query(
          "select kind from game_field_warnings where game_id='game'"
        )
      ).rows
    ).deep.equals([{ kind: 'conflict' }])
    expect(
      (await pool.query("select title from team_events where id='event'")).rows
    ).deep.equals([{ title: 'Hand-made practice' }])
    expect(
      (await pool.query("select to_regclass('practice_previews') as removed"))
        .rows
    ).deep.equals([{ removed: null }])
    for (const kind of ['practiceConflict', 'bookedOver', 'outsideOwnerTimes'])
      await assert.rejects(warning(kind), { code: '23514' })
    expect(
      (
        await pool.query(
          "select column_name from information_schema.columns where table_name='game_field_warnings' and column_name='other_later'"
        )
      ).rows
    ).deep.equals([])
  })
})
