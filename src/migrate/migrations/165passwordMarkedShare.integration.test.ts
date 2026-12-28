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
import { migration165PasswordMarkedShare as migration } from './165passwordMarkedShare'
import { migrations } from './index'

describe('password marked share migration', function () {
  this.timeout(120000)
  const name = `teamstation_marked_share_${process.pid}_${Date.now()}`
  const catalog = migrations.slice(
    0,
    migrations.findIndex(step => step.name === migration.name) + 1
  )
  let admin: Pool
  let pool: Pool
  const settings = async (): Promise<unknown> =>
    (await pool.query('select key, value from system_settings order by key'))
      .rows

  before(async () => {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, catalog.slice(0, -1))
    pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
    await pool.query('delete from system_settings')
    await pool.query(
      `insert into system_settings (key, value)
         values ('password.markedShare', '0.5'), ('test.rateLimitScale', '2')`
    )
  })
  after(async () => {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  it('removes the share and no other setting, and its rollback runs', async () => {
    const kept = [{ key: 'test.rateLimitScale', value: 2 }]
    expect(await settings()).deep.equals([
      { key: 'password.markedShare', value: 0.5 },
      ...kept
    ])
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    expect(await settings()).deep.equals(kept)
    expect(await migrateDown(pool, catalog)).deep.equals([migration.name])
    expect(await settings()).deep.equals(kept)
  })
})
