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
import { migration148CrossDivisionGames as migration } from './148crossDivisionGames'
import { migrations } from './index'

describe('games between divisions migration', function () {
  this.timeout(120000)
  const name = `teamstation_cross_games_${process.pid}_${Date.now()}`
  const catalog = migrations.slice(
    0,
    migrations.findIndex(step => step.name === migration.name) + 1
  )
  let admin: Pool
  let pool: Pool
  const columns = async (): Promise<string[]> =>
    (
      await pool.query<{ column_name: string }>(
        `select column_name from information_schema.columns
           where table_name = 'games'
             and column_name in ('cross_division_id', 'counts_in_both')
           order by column_name`
      )
    ).rows.map(row => row.column_name)
  const index = async (): Promise<string[]> =>
    (
      await pool.query<{ indexdef: string }>(
        `select indexdef from pg_indexes
           where indexname = 'games_cross_division_id_idx'`
      )
    ).rows.map(row => row.indexdef)
  const games = async (): Promise<unknown> =>
    (
      await pool.query(
        'select division_id, cross_division_id, counts_in_both from games'
      )
    ).rows

  before(async () => {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, catalog.slice(0, -1))
    pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
    await pool.query(
      `insert into divisions (id, name, year, starts_on, ends_on, timezone)
         select id, id, 2027, '2027-03-01', '2027-06-30', 'UTC'
           from unnest(array['div_a', 'div_b']) as id`
    )
    await pool.query(
      `insert into teams (id, name) values ('tem_a', 'A'), ('tem_b', 'B')`
    )
    await pool.query(
      `insert into games (id, home_team_id, away_team_id, division_id, start_at)
         values ('gam_a', 'tem_a', 'tem_b', 'div_a', '2027-04-03T17:00:00Z')`
    )
  })
  after(async () => {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  it('leaves every stored game in its one division, and lets go of a division that is deleted', async () => {
    expect(await columns()).deep.equals([])
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    expect(await columns()).deep.equals(['counts_in_both', 'cross_division_id'])
    expect((await index())[0]).includes('WHERE (cross_division_id IS NOT NULL)')
    const alone = {
      division_id: 'div_a',
      cross_division_id: null,
      counts_in_both: false
    }
    expect(await games()).deep.equals([alone])
    await pool.query(
      `update games set cross_division_id = 'div_b', counts_in_both = true`
    )
    await pool.query(`delete from divisions where id = 'div_b'`)
    expect(await games()).deep.equals([{ ...alone, counts_in_both: true }])
  })

  it('takes both columns and their index away again, and keeps the game', async () => {
    expect(await migrateDown(pool, catalog)).deep.equals([migration.name])
    expect(await columns()).deep.equals([])
    expect(await index()).deep.equals([])
    expect(
      (await pool.query('select id, division_id from games')).rows
    ).deep.equals([{ id: 'gam_a', division_id: 'div_a' }])
  })
})
