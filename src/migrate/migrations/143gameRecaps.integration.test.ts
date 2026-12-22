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
import { migration143GameRecaps as migration } from './143gameRecaps'
import { migrations } from './index'

describe('the game recaps migration', function () {
  this.timeout(120000)
  const name = `teamstation_game_recaps_${process.pid}_${Date.now()}`
  const catalog = migrations.slice(
    0,
    migrations.findIndex(step => step.name === migration.name) + 1
  )
  let admin: Pool
  let pool: Pool
  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, catalog.slice(0, -1))
    pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
    await pool.query(
      `insert into teams (id, name) values ('tem_home', 'Hosts'), ('tem_away', 'Visitors')`
    )
    await pool.query(
      `insert into games (id, home_team_id, away_team_id, start_at)
        values ('gam_one', 'tem_home', 'tem_away', now())`
    )
  })
  after(async function () {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  /** Puts a row in place of the game's, or says which check refused it. */
  const put = async (row: Record<string, unknown>): Promise<string> => {
    await pool.query('delete from game_recaps')
    const full = {
      game_id: 'gam_one',
      request_id: 'one',
      plays_digest: 'digest',
      ...row
    }
    const columns = Object.keys(full)
    try {
      await pool.query(
        `insert into game_recaps (${columns.join(', ')})
          values (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
        Object.values(full)
      )
      return 'stored'
    } catch (error) {
      return (error as { code?: string }).code === '23514'
        ? 'refused'
        : String(error)
    }
  }

  it('makes the table, takes only rows that make sense, and goes back', async function () {
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    const written = {
      document: '{}',
      context_version: 'v',
      names_scope: '{}'
    }
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ status: 'pending' }, 'stored'],
      [{ status: 'pending', attempts: 3, lease_id: 'l' }, 'stored'],
      [{ status: 'pending', attempts: 4 }, 'refused'],
      [{ status: 'pending', attempts: -1 }, 'refused'],
      [{ status: 'pending', document: '{}' }, 'refused'],
      [{ status: 'pending', failure: 'game' }, 'refused'],
      [{ status: 'writing' }, 'refused'],
      [{ status: 'ready', ...written }, 'stored'],
      [{ status: 'ready' }, 'refused'],
      [{ status: 'ready', ...written, context_version: null }, 'refused'],
      [{ status: 'ready', ...written, names_scope: null }, 'refused'],
      [{ status: 'ready', ...written, failure: 'outside' }, 'refused'],
      [{ status: 'failed', failure: 'game' }, 'stored'],
      [{ status: 'failed', failure: 'outside' }, 'stored'],
      [{ status: 'failed' }, 'refused'],
      [{ status: 'failed', failure: 'nobody' }, 'refused']
    ]
    for (const [row, came] of cases)
      expect(await put(row), JSON.stringify(row)).equals(came)

    // A deleted game takes its recap along.
    expect(await put({ status: 'pending' })).equals('stored')
    await pool.query(`delete from games where id = 'gam_one'`)
    expect((await pool.query('select from game_recaps')).rowCount).equals(0)

    expect(await migrateDown(pool, catalog, 1)).deep.equals([migration.name])
    const { rows } = await pool.query<{ there: string | null }>(
      `select to_regclass('game_recaps')::text as there`
    )
    expect(rows[0].there).equals(null)
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
  })
})
