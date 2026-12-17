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
import { migration140ScheduleSummaryTeams as migration } from './140scheduleSummaryTeams'
import { migrations } from './index'

describe('retained season summary teams migration', function () {
  this.timeout(120000)
  const name = `teamstation_summary_teams_${process.pid}_${Date.now()}`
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
  })
  after(async () => {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })
  it('retains each team once for clearings since the last send and preserves games on rollback', async () => {
    await pool.query(`insert into leagues(id,name) values ('league','League');
      insert into seasons(id,league_id,name,year,starts_on,ends_on)
        values ('season','league','Spring',2027,'2027-03-01','2027-05-31');
      insert into teams(id,name) values ('home','Hosts'),('away','Visitors'),('old','Former visitors');
      insert into season_schedule_sends(season_id,sent_at) values ('season','2027-03-02');
      insert into games(id,home_team_id,away_team_id,season_id,status,start_at,cancellation_reason,updated_at)
        values ('old','home','old','season','cancelled','2027-04-10','cleared','2027-03-01'),
               ('first','home','away','season','cancelled','2027-04-11','cleared','2027-03-02'),
               ('second','away','home','season','cancelled','2027-04-12','cleared','2027-03-03'),
               ('replaced','home','old','season','cancelled','2027-04-13','rescheduled','2027-03-04')`)
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    expect(
      (
        await pool.query(
          'select team_id from pending_schedule_summary_teams order by team_id'
        )
      ).rows
    ).deep.equals([{ team_id: 'away' }, { team_id: 'home' }])
    expect(await migrateDown(pool, catalog)).deep.equals([migration.name])
    expect(
      (await pool.query("select id from games where status='cancelled'")).rows
    ).length(4)
  })
})
