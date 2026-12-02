import { expect } from 'chai'
import { CompiledQuery, type Kysely } from 'kysely'
import { after, before, describe, it } from 'mocha'
import { Client, Pool } from 'pg'

import { userIdOfGumbo } from '../../common/userId'
import { type Database, makeDatabase } from '../../server/db/database'
import {
  holdingBadgeNotices,
  USER_NOTICES_CHANNEL
} from '../../server/socket/userNotices'
import { migrateDown, migrateUp } from '../runner'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../testDatabase'
import { migration133BadgeNoticesHold as migration } from './133badgeNoticesHold'
import { migrations as all } from './index'

const migrations = all.slice(
  0,
  all.findIndex(m => m.name === migration.name) + 1
)

const BARRIER = 'badge_hold_test_barrier'

describe('133: holding the bell notices of a bulk write', function () {
  this.timeout(120000)
  const name = `teamstation_badge_hold_${process.pid}_${Date.now()}`
  const reader = userIdOfGumbo(900101)
  const sender = userIdOfGumbo(900102)
  let admin: Pool | undefined
  let pool: Pool | undefined
  let db: Kysely<Database> | undefined
  let listener: Client | undefined
  let heard: unknown[] = []
  let barrier: (() => void) | undefined

  const live = (): Pool => {
    if (pool == null) throw new Error('no database')
    return pool
  }
  const the = (): Kysely<Database> => {
    if (db == null) throw new Error('no database')
    return db
  }

  /** Every `user_notices` notice the transactions `write` commits send. */
  const heardFrom = async (
    write: () => Promise<unknown>
  ): Promise<unknown[]> => {
    const settle = async (): Promise<void> => {
      const arrived = new Promise<void>(resolve => {
        barrier = resolve
      })
      // Delivered in commit order: once it arrives, so has every notice before it.
      await live().query(`select pg_notify('${BARRIER}', '')`)
      await arrived
    }
    await settle()
    heard = []
    await write().catch(() => undefined)
    await settle()
    return heard
  }

  type Run = (text: string, values: unknown[]) => Promise<unknown>
  const onPool: Run = async (text, values) => await live().query(text, values)
  const onTrx =
    (trx: Kysely<Database>): Run =>
    async (text, values) =>
      await trx.executeQuery(CompiledQuery.raw(text, values))

  /** A request, its side and its notification event, as a writer makes them. */
  let made = 0
  const request = async (run: Run): Promise<string> => {
    made += 1
    const id = `hold-request-${made}`
    await run(
      `insert into group_requests (id, kind, sender_id, terms, status, sent_at, expires_at)
      values ($1, 'membership', $2, $3, 'pending', now(), now() + interval '1 day')`,
      [id, sender, JSON.stringify({ kind: 'membership', teamId: 'hold-team' })]
    )
    await run(
      `insert into group_request_sides (request_id, scope_type, scope_id)
      values ($1, 'team', 'hold-team')`,
      [id]
    )
    await run(
      `insert into notification_events (id, source_type, source_id, revision, recorded_recipients)
      values ($1, 'groupRequest', $1, 1, $2::text[])`,
      [id, [reader]]
    )
    return id
  }

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    try {
      await admin.query('select 1')
    } catch {
      await admin.end()
      admin = undefined
      this.skip()
      return
    }
    await createMigratedDatabase(admin, name, migrations)
    pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
    db = makeDatabase(testDatabaseUrlOf(name))
    await pool.query(
      `insert into users (id, display_name) values ($1, 'Synthetic reader'), ($2, 'Synthetic sender')`,
      [reader, sender]
    )
    listener = new Client({ connectionString: testDatabaseUrlOf(name) })
    await listener.connect()
    listener.on('notification', message => {
      if (message.channel === BARRIER) barrier?.()
      else if (message.payload != null) heard.push(JSON.parse(message.payload))
    })
    await listener.query(`listen ${USER_NOTICES_CHANNEL}`)
    await listener.query(`listen ${BARRIER}`)
  })

  after(async function () {
    await listener?.end()
    await db?.destroy()
    await pool?.end()
    if (admin != null) {
      await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  it('tells row by row when nothing holds the notices', async function () {
    const notices = await heardFrom(async () => await request(onPool))
    // The request, its side and its notification event, one notice each.
    expect(notices).to.have.length(3)
    expect(notices[0]).deep.include({ t: 'badge', u: [sender] })
    expect(notices[1]).deep.include({ s: [['team', 'hold-team']] })
    expect(notices[2]).deep.equals({ t: 'badge', u: [reader] })
  })

  it('tells the held rows’ people once, when the transaction commits', async function () {
    const notices = await heardFrom(async () => {
      await the()
        .transaction()
        .execute(async trx => {
          await holdingBadgeNotices(
            trx,
            {
              users: [reader, sender, reader],
              sides: [['team', 'hold-team']]
            },
            async () => {
              for (let i = 0; i < 50; i++) await request(onTrx(trx))
            }
          )
          // The hold ends with its work: a later write tells as usual.
          await request(onTrx(trx))
        })
    })
    expect(notices).deep.equals([
      { t: 'badge', u: [reader, sender], s: [['team', 'hold-team']] },
      ...notices.slice(1)
    ])
    expect(notices.slice(1)).to.have.length(3)
  })

  it('tells nobody when the held transaction rolls back, and refuses a hold outside one', async function () {
    const notices = await heardFrom(async () => {
      await the()
        .transaction()
        .execute(async trx => {
          await holdingBadgeNotices(trx, { users: [reader] }, async () => {
            await request(onTrx(trx))
            throw new Error('rolled back for the test')
          })
        })
    })
    expect(notices).deep.equals([])
    const refused = await holdingBadgeNotices(
      the(),
      { users: [reader] },
      async () => undefined
    ).catch((error: unknown) => String(error))
    expect(refused).includes('lasts for a transaction')
  })

  it('rolls back to a notice a row, held or not', async function () {
    expect(await migrateDown(live(), migrations)).deep.equals([migration.name])
    const notices = await heardFrom(async () => {
      const client = await live().connect()
      try {
        await client.query('begin')
        await client.query(
          "select set_config('teamstation.badge_notices_held', 'on', true)"
        )
        await request(async (text, values) => await client.query(text, values))
        await client.query('commit')
      } finally {
        client.release()
      }
    })
    expect(notices).to.have.length(3)
    expect((await migrateUp(live(), migrations)).applied).deep.equals([
      migration.name
    ])
  })
})
