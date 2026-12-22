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
import { migration147TessChat as migration } from './147tessChat'
import { migrations } from './index'

/** Lou Gehrig. */
const GEHRIG = userIdOfGumbo(102)

describe('the migration for what Tess asks of chats', function () {
  this.timeout(120000)
  const name = `teamstation_tess_chat_${process.pid}_${Date.now()}`
  const before147 = migrations.slice(
    0,
    migrations.findIndex(step => step.name === migration.name)
  )
  const catalog = [...before147, migration]
  let admin: Pool
  let pool: Pool

  before(async () => {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, name, before147)
    pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
    await pool.query(
      `insert into users (id, display_name) values ($1, 'Lou Gehrig')`,
      [GEHRIG]
    )
  })
  after(async () => {
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  const insert = async (
    table: 'tess_changes' | 'tess_chat_asks',
    values: Record<string, unknown>
  ): Promise<string> => {
    const row: Record<string, unknown> = {
      id: randomUUID(),
      user_id: GEHRIG,
      expires_at: new Date(),
      ...values
    }
    const keys = Object.keys(row)
    await pool.query(
      `insert into ${table} (${keys.join(', ')})
         values (${keys.map((_, at) => `$${at + 1}`).join(', ')})`,
      Object.values(row)
    )
    return row.id as string
  }
  const addChange = async (values: Record<string, unknown>): Promise<string> =>
    await insert('tess_changes', {
      method: 'PUT',
      path: '/events/evt_demo/info',
      summary: 'Change the notes',
      ...values
    })
  const refused = async (work: Promise<unknown>): Promise<string> => {
    try {
      await work
    } catch (error) {
      return (error as { constraint?: string }).constraint ?? 'refused'
    }
    return 'taken'
  }

  it('takes older changes as changes to the API, and on the way down keeps nothing that may quote a chat', async function () {
    const old = await addChange({ body: '{"notes":"Bring water"}' })
    await migrateUp(pool, catalog)
    expect(
      (await pool.query('select id, kind, after_chat from tess_changes')).rows
    ).deep.equals([{ id: old, kind: 'api', after_chat: false }])

    const sends = await addChange({
      kind: 'chat',
      body: '{"action":"send","text":"On our way"}',
      clears: true
    })
    const waiting = await addChange({
      after_chat: true,
      clears: true,
      body: '{"notes":"He said six"}'
    })
    const failed = await addChange({
      after_chat: true,
      status: 'failed',
      result: '{"status":409,"body":"He said six"}'
    })
    expect(await refused(addChange({ kind: 'mail' }))).equals(
      'tess_changes_kind'
    )
    const turn = randomUUID()
    await insert('tess_chat_asks', { turn })
    await insert('tess_chat_asks', {
      turn,
      outcome: 'done',
      box: Buffer.from('sealed')
    })
    // A box is an answer, so it never stands without its outcome.
    expect(
      await refused(
        insert('tess_chat_asks', { turn, box: Buffer.from('sealed') })
      )
    ).equals('tess_chat_asks_box')

    await migrateDown(pool, catalog, 1)
    const kept = new Map(
      (
        await pool.query<{ id: string }>(
          'select id, status, body, result, clears from tess_changes'
        )
      ).rows.map(({ id, ...row }) => [id, row])
    )
    expect(kept.get(old)).deep.equals({
      status: 'pending',
      body: { notes: 'Bring water' },
      result: null,
      clears: false
    })
    expect(kept.has(sends)).equals(false)
    // Without its body, one that waited can no longer be confirmed.
    expect(kept.get(waiting)).deep.equals({
      status: 'expired',
      body: null,
      result: null,
      clears: false
    })
    expect(kept.get(failed)).deep.equals({
      status: 'failed',
      body: null,
      result: null,
      clears: false
    })
    const left = await pool.query(
      `select table_name from information_schema.columns
        where table_name = 'tess_chat_asks'
          or (table_name = 'tess_changes'
            and column_name in ('kind', 'after_chat'))`
    )
    expect(left.rows).deep.equals([])

    await migrateUp(pool, catalog)
    expect(
      (await pool.query('select id from tess_chat_asks')).rows
    ).deep.equals([])
  })

  it('goes with its person', async function () {
    const person = userIdOfGumbo(103)
    await pool.query(
      `insert into users (id, display_name) values ($1, 'Bob Feller')`,
      [person]
    )
    await insert('tess_chat_asks', { user_id: person, turn: randomUUID() })
    await pool.query('delete from users where id = $1', [person])
    expect(
      (await pool.query('select id from tess_chat_asks')).rows
    ).deep.equals([])
  })
})
