import { randomUUID } from 'node:crypto'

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
import { migration146TessClearing as migration } from './146tessClearing'
import { migrations } from './index'

/** Babe Ruth. */
const RUTH = userIdOfGumbo(101)

describe("the migration that clears Tess's changes", function () {
  this.timeout(120000)
  const name = `teamstation_tess_clearing_${process.pid}_${Date.now()}`
  const before146 = migrations.slice(
    0,
    migrations.findIndex(step => step.name === migration.name)
  )
  const catalog = [...before146, migration]
  let admin: Pool
  let pool: Pool

  before(async () => {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, before146)
    pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
    await pool.query(
      `insert into users (id, display_name) values ($1, 'Babe Ruth')`,
      [RUTH]
    )
  })
  after(async () => {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  const addChange = async (extra: Record<string, unknown>): Promise<string> => {
    const id = randomUUID()
    const values: Record<string, unknown> = {
      id,
      user_id: RUTH,
      method: 'POST',
      path: '/me/merges',
      summary: 'Merge your other account',
      expires_at: new Date(),
      ...extra
    }
    const keys = Object.keys(values)
    await pool.query(
      `insert into tess_changes (${keys.join(', ')})
         values (${keys.map((_, at) => `$${at + 1}`).join(', ')})`,
      Object.values(values)
    )
    return id
  }
  const stored = async (): Promise<
    Map<string, { body: unknown; status: string }>
  > =>
    new Map(
      (
        await pool.query<{ id: string; body: unknown; status: string }>(
          'select id, body, status from tess_changes'
        )
      ).rows.map(({ id, ...row }) => [id, row])
    )
  const added = async (): Promise<string[]> =>
    (
      await pool.query<{ found: string }>(
        `select table_name || '.' || column_name as found
           from information_schema.columns
          where table_name in ('tess_changes', 'tess_attachments')
            and column_name in ('plays', 'clears')
          union all
         select indexname from pg_indexes where indexname = 'tess_changes_clears'
          order by found`
      )
    ).rows.map(row => row.found)

  it('marks no change already stored, and on the way down clears only marked bodies and expires those still waiting', async function () {
    const old = await addChange({ body: '{"name":"Demo Hawks"}' })
    await migrateUp(pool, catalog)
    expect(await added()).deep.equals([
      'tess_attachments.plays',
      'tess_changes.clears',
      'tess_changes.plays',
      'tess_changes_clears'
    ])
    expect(
      (await pool.query('select clears, plays from tess_changes')).rows
    ).deep.equals([{ clears: false, plays: null }])

    const code = await addChange({ body: '{"code":"482913"}', clears: true })
    const game = await addChange({
      body: '{"plays":[1]}',
      plays: 1,
      clears: true
    })
    const running = await addChange({
      body: '{"code":"482913"}',
      clears: true,
      status: 'running'
    })
    const ended = await addChange({
      body: '{"code":"[hidden]"}',
      status: 'done'
    })
    await migrateDown(pool, catalog, 1)
    expect(await added()).deep.equals([])
    const kept = await stored()
    expect(kept.get(old)).deep.equals({
      body: { name: 'Demo Hawks' },
      status: 'pending'
    })
    expect(kept.get(ended)).deep.equals({
      body: { code: '[hidden]' },
      status: 'done'
    })
    for (const id of [code, game])
      expect(kept.get(id)).deep.equals({ body: null, status: 'expired' })
    expect(kept.get(running)).deep.equals({ body: null, status: 'running' })

    await migrateUp(pool, catalog)
    expect((await added()).length).equals(4)
  })
})
