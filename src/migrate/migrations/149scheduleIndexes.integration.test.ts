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
import { migration149ScheduleIndexes as migration } from './149scheduleIndexes'
import { migrations } from './index'

describe('schedule indexes migration', function () {
  this.timeout(120000)
  const name = `teamstation_schedule_indexes_${process.pid}_${Date.now()}`
  const catalog = migrations.slice(
    0,
    migrations.findIndex(step => step.name === migration.name) + 1
  )
  let admin: Pool
  let pool: Pool
  const indexes = async (): Promise<string[]> =>
    (
      await pool.query<{ indexdef: string }>(
        `select indexdef from pg_indexes
           where indexname in
             ('games_cross_division_id_idx', 'schedule_preview_games_division')
           order by indexname`
      )
    ).rows.map(row => row.indexdef)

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

  it('adds both indexes in a step of their own, and takes them away again', async () => {
    // 148 only adds its columns, so it holds its lock on games for no scan.
    expect(await indexes()).deep.equals([])
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    const [cross, preview] = await indexes()
    expect(cross).includes('(cross_division_id)')
    expect(cross).includes('WHERE (cross_division_id IS NOT NULL)')
    expect(preview).includes('(division_id)')
    expect(preview).includes('WHERE (resolved_at IS NULL)')
    expect(await migrateDown(pool, catalog)).deep.equals([migration.name])
    expect(await indexes()).deep.equals([])
  })
})
