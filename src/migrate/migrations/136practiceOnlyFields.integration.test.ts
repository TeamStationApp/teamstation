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
import { migration136PracticeOnlyFields as migration } from './136practiceOnlyFields'
import { migrations } from './index'

describe('practice-only fields migration', function () {
  this.timeout(120000)
  const name = `teamstation_practice_only_${process.pid}_${Date.now()}`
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
    await pool.query(`insert into venues(id,google_place_id,name,latitude,longitude,timezone) values ('ven_one','practice','Park',0,0,'UTC');
       insert into venue_fields(id,venue_id,name,sizes) values('fld_one','ven_one','Diamond','{50/70}');`)
  })
  after(async () => {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })
  it('keeps the valid size list, allows empty fields and refuses rollback until the data fits', async () => {
    const setSizes = async (sizes: string[]): Promise<void> => {
      await pool.query('update venue_fields set sizes=$1 where id=$2', [
        sizes,
        'fld_one'
      ])
    }
    await assert.rejects(setSizes([]), { code: '23514' })
    expect((await migrateUp(pool, catalog)).applied).deep.equals([
      migration.name
    ])
    await setSizes([])
    await assert.rejects(setSizes(['invalid']), { code: '23514' })
    await assert.rejects(
      migrateDown(pool, catalog),
      /Practice-only fields exist/
    )
    expect(
      (await pool.query("select sizes from venue_fields where id='fld_one'"))
        .rows[0].sizes
    ).deep.equals([])
    await setSizes(['50/70'])
    expect(await migrateDown(pool, catalog)).deep.equals([migration.name])
    await assert.rejects(setSizes([]), { code: '23514' })
    await setSizes(['T-ball', '46/60 MP'])
  })
})
