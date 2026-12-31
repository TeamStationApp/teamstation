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
import { migration167SchedulePracticeIndex as migration } from './167schedulePracticeIndex'
import { migrations } from './index'

describe('schedule practice index migration', function () {
  this.timeout(120000)
  const name = `teamstation_practice_index_${process.pid}_${Date.now()}`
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
           where indexname = 'team_events_schedule_preview'`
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

  it('adds the index in a step of its own, and takes it away again', async () => {
    // 166 only adds its column, so it holds its lock on the table for no scan.
    expect(await indexes()).deep.equals([])
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    const [index] = await indexes()
    expect(index).includes('(schedule_preview_id)')
    expect(index).includes('WHERE (schedule_preview_id IS NOT NULL)')
    expect(await migrateDown(pool, catalog)).deep.equals([migration.name])
    expect(await indexes()).deep.equals([])
  })
})
