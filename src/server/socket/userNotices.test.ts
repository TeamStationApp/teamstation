import { expect } from 'chai'
import {
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type QueryResult,
  sql
} from 'kysely'
import { describe, it } from 'mocha'

import type { ChangeFeed, FeedHandlers } from '../changeFeed/feed'
import type { Database } from '../db/database'
import {
  asUserNoticePayload,
  badgeNotices,
  holdingBadgeNotices,
  publishUserNotice,
  USER_NOTICES_CHANNEL,
  type UserNoticePayload
} from './userNotices'
import { UserNoticeListener } from './userNotices'

/** A feed whose one subscription the test speaks for. */
function fakeFeed(): { feed: ChangeFeed; handlers: () => FeedHandlers } {
  let held: FeedHandlers | undefined
  const feed = {
    subscribe: (_channel: string, handlers: FeedHandlers) => {
      held = handlers
      return { listening: Promise.resolve(), stop: () => undefined }
    }
  } as unknown as ChangeFeed
  return {
    feed,
    handlers: () => {
      if (held == null) throw new Error('nothing subscribed')
      return held
    }
  }
}

const settle = async (): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, 0))
}

describe('the user notice listener', function () {
  it('delivers a notice that reads, and logs one that does not or fails to deliver', async () => {
    const { feed, handlers } = fakeFeed()
    const delivered: UserNoticePayload[] = []
    const logged: string[] = []
    let fail = false
    const listener = new UserNoticeListener({
      feed,
      deliver: async payload => {
        if (fail) throw new Error('no socket')
        delivered.push(payload)
      },
      onResync: () => undefined,
      log: message => logged.push(message)
    })
    handlers().onPayload(JSON.stringify({ t: 'badge', u: ['usr_a'] }))
    handlers().onPayload(undefined)
    handlers().onPayload('{"t": 7}')
    fail = true
    handlers().onPayload(JSON.stringify({ t: 'tess', u: ['usr_b'] }))
    await settle()
    expect(delivered.map(payload => [payload.t, payload.u])).deep.equals([
      ['badge', ['usr_a']]
    ])
    expect(logged).to.have.length(2)
    expect(logged[0]).contains('does not read')
    expect(logged[1]).contains('no socket')
    listener.close()
  })

  it('asks for a resync on every listen after the first, and logs to the console by default', async () => {
    const { feed, handlers } = fakeFeed()
    let resyncs = 0
    const listener = new UserNoticeListener({
      feed,
      deliver: async () => undefined,
      onResync: () => {
        resyncs++
      }
    })
    handlers().onListening?.(true)
    handlers().onListening?.(false)
    expect(resyncs).equals(1)
    const error = console.error
    const said: unknown[] = []
    console.error = (...args: unknown[]) => {
      said.push(args.join(' '))
    }
    try {
      handlers().onPayload('not json')
    } finally {
      console.error = error
    }
    expect(String(said[0])).contains('user notices:')
    listener.close()
  })
})

/**
 * A database that answers what a badge notice hold asks: the transaction's
 * settings (`current_setting`, `set_config`) and what it notifies, kept until
 * a commit and dropped by a rollback, as Postgres does.
 */
function settingsDatabase(): {
  db: Kysely<Database>
  setting: (name: string) => string | undefined
  notified: string[]
  /** The next statement is refused, as an aborted transaction refuses one. */
  refuseNext: () => void
} {
  const settings = new Map<string, string>()
  const notified: string[] = []
  let pending: string[] = []
  let refused = false
  const answer = (query: CompiledQuery): QueryResult<unknown> => {
    const [name, parameter] = query.parameters as string[]
    // The value may be a parameter or written into the statement.
    const value = /set_config\(\$1, '([^']*)'/.exec(query.sql)?.[1] ?? parameter
    if (query.sql.includes('set_config')) settings.set(name, value)
    if (query.sql.includes('current_setting'))
      return { rows: [{ held: settings.get(name) ?? null }] }
    if (query.sql.includes('pg_notify')) pending.push(value)
    return { rows: [] }
  }
  const connection: DatabaseConnection = {
    executeQuery: async <R>(query: CompiledQuery) => {
      if (refused) {
        refused = false
        throw new Error('current transaction is aborted')
      }
      return answer(query) as QueryResult<R>
    },
    streamQuery: () => {
      throw new Error('not streamed')
    }
  }
  const driver: Driver = {
    init: async () => undefined,
    acquireConnection: async () => connection,
    beginTransaction: async () => {
      pending = []
    },
    commitTransaction: async () => {
      notified.push(...pending)
      pending = []
      settings.clear()
    },
    rollbackTransaction: async () => {
      pending = []
      settings.clear()
    },
    releaseConnection: async () => undefined,
    destroy: async () => undefined
  }
  const db = new Kysely<Database>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: kysely => new PostgresIntrospector(kysely),
      createQueryCompiler: () => new PostgresQueryCompiler()
    }
  })
  return {
    db,
    setting: name => settings.get(name),
    notified,
    refuseNext: () => {
      refused = true
    }
  }
}

const HELD = 'teamstation.badge_notices_held'

describe('a badge notice hold', function () {
  it('holds the triggers during its work, then tells its audience once on commit', async () => {
    const { db, setting, notified } = settingsDatabase()
    let during: string | undefined
    await db.transaction().execute(async trx => {
      await holdingBadgeNotices(
        trx,
        { users: ['usr_a', 'usr_a'] },
        async () => {
          during = setting(HELD)
        }
      )
      expect(setting(HELD)).not.equals('on')
    })
    expect(during).equals('on')
    expect(notified.map(raw => JSON.parse(raw))).deep.equals([
      { t: 'badge', u: ['usr_a'] }
    ])
  })

  it('ends its hold when its work throws and still tells its audience, since what work wrote may commit', async () => {
    const { db, setting, notified } = settingsDatabase()
    await db.transaction().execute(async trx => {
      const failed = await holdingBadgeNotices(
        trx,
        { users: ['usr_a'] },
        async () => {
          throw new Error('one write refused')
        }
      ).catch((error: unknown) => error)
      expect(String(failed)).contains('one write refused')
      expect(setting(HELD)).not.equals('on')
      await sql`select pg_notify(${USER_NOTICES_CHANNEL}, ${'after'})`.execute(
        trx
      )
    })
    expect(
      notified.map(raw => (raw === 'after' ? raw : JSON.parse(raw)))
    ).deep.equals([{ t: 'badge', u: ['usr_a'] }, 'after'])
  })

  it('ends only when the last of two overlapping holds on a transaction ends', async () => {
    const { db, setting } = settingsDatabase()
    const seen: Array<string | undefined> = []
    await db.transaction().execute(async trx => {
      let finishA = (): void => undefined
      let finishB = (): void => undefined
      const doneA = new Promise<void>(resolve => {
        finishA = resolve
      })
      const doneB = new Promise<void>(resolve => {
        finishB = resolve
      })
      const a = holdingBadgeNotices(trx, { users: ['usr_a'] }, async () => {
        await doneA
      })
      const b = holdingBadgeNotices(trx, { users: ['usr_b'] }, async () => {
        await doneB
      })
      // A ends first, while B still holds.
      finishA()
      await a
      seen.push(setting(HELD))
      finishB()
      await b
      seen.push(setting(HELD))
    })
    expect(seen[0]).equals('on')
    expect(seen[1]).not.equals('on')
  })

  it('holds a hold that starts just as the last one ends, and is put back after both, on an idle transaction', async () => {
    const leftOn: number[] = []
    const unheld: number[] = []
    // A second hold started a varying number of turns after the first's
    // work returns: some start while it holds, some as it ends, some after.
    for (let turns = 0; turns <= 16; turns++) {
      const { db, setting } = settingsDatabase()
      await db.transaction().execute(async trx => {
        let second = Promise.resolve()
        await holdingBadgeNotices(trx, { users: [] }, async () => {
          second = (async () => {
            for (let i = 0; i < turns; i++) await Promise.resolve()
            await holdingBadgeNotices(trx, { users: [] }, async () => {
              if (setting(HELD) !== 'on') unheld.push(turns)
            })
          })()
        })
        await second
        if (setting(HELD) === 'on') leftOn.push(turns)
      })
    }
    expect(leftOn).deep.equals([])
    // And the second hold's own work always ran held.
    expect(unheld).deep.equals([])
  })

  it('is put back after both when another statement of the transaction is in flight as the first hold ends', async () => {
    const leftOn: number[] = []
    const unheld: number[] = []
    for (let turns = 0; turns <= 24; turns++) {
      const { db, setting } = settingsDatabase()
      await db.transaction().execute(async trx => {
        let second = Promise.resolve()
        let other: Promise<unknown> = Promise.resolve()
        await holdingBadgeNotices(trx, { users: [] }, async () => {
          // Sent as the work returns, so the hold's restore waits behind it.
          other = sql`select 1`.execute(trx)
          second = (async () => {
            for (let i = 0; i < turns; i++) await Promise.resolve()
            await holdingBadgeNotices(trx, { users: [] }, async () => {
              if (setting(HELD) !== 'on') unheld.push(turns)
            })
          })()
        })
        await other
        await second
        if (setting(HELD) === 'on') leftOn.push(turns)
      })
    }
    expect(leftOn).deep.equals([])
    expect(unheld).deep.equals([])
  })

  it('leaves nothing behind when it cannot start, so the next hold on the transaction runs', async () => {
    const { db, setting, refuseNext, notified } = settingsDatabase()
    await db.transaction().execute(async trx => {
      refuseNext()
      const failed = await holdingBadgeNotices(
        trx,
        { users: ['usr_never_written_for'] },
        async () => undefined
      ).catch((error: unknown) => String(error))
      expect(failed).contains('current transaction is aborted')
      let during: string | undefined
      await holdingBadgeNotices(trx, { users: [] }, async () => {
        during = setting(HELD)
      })
      expect(during).equals('on')
      expect(setting(HELD)).not.equals('on')
    })
    // Its work never ran, so its audience is told of nothing.
    expect(notified).deep.equals([])
  })

  it('leaves an outer hold on when a nested one ends', async () => {
    const { db, setting, notified } = settingsDatabase()
    const seen: Array<string | undefined> = []
    await db.transaction().execute(async trx => {
      await holdingBadgeNotices(trx, { users: ['usr_outer'] }, async () => {
        await holdingBadgeNotices(
          trx,
          { users: ['usr_inner'] },
          async () => undefined
        )
        seen.push(setting(HELD))
        await holdingBadgeNotices(trx, { users: [] }, async () => {
          throw new Error('nested failure')
        }).catch(() => undefined)
        seen.push(setting(HELD))
      })
      seen.push(setting(HELD))
    })
    expect(seen.slice(0, 2)).deep.equals(['on', 'on'])
    expect(seen[2]).not.equals('on')
    expect(notified.map(raw => JSON.parse(raw).u)).deep.equals([
      ['usr_inner'],
      ['usr_outer']
    ])
  })
})

describe("a badge hold's notices", function () {
  const bytes = (raw: string): number => Buffer.byteLength(raw, 'utf8')

  it("fit under Postgres's NOTIFY limit however many sides they carry, each side once", function () {
    const sides = Array.from(
      { length: 400 },
      (_, n) => ['team', `team_${String(n).padStart(24, '0')}`] as const
    )
    const users = Array.from(
      { length: 250 },
      (_, n) => `usr_${String(n).padStart(28, '0')}`
    )
    const notices = badgeNotices({ users, sides: [...sides, ...sides] })
    for (const raw of notices) expect(bytes(raw)).below(8000)
    const read = notices.map(raw => asUserNoticePayload(JSON.parse(raw)))
    expect(read.every(payload => payload.t === 'badge')).equals(true)
    expect(read.flatMap(payload => payload.u ?? [])).deep.equals(users)
    expect(read.every(payload => (payload.u ?? []).length <= 100)).equals(true)
    expect(read.flatMap(payload => payload.s ?? [])).deep.equals(
      sides.map(side => [...side])
    )
  })

  it("tell each request's own people as the request's trigger notice does", function () {
    const read = badgeNotices({
      users: [],
      requests: ['req_one', 'req_two', 'req_one']
    }).map(raw => JSON.parse(raw) as unknown)
    for (const notice of read) asUserNoticePayload(notice)
    expect(read).deep.equals([
      { t: 'badge', r: 'req_one' },
      { t: 'badge', r: 'req_two' }
    ])
  })

  it('say nothing for an empty audience', function () {
    expect(badgeNotices({ users: [] })).deep.equals([])
  })
})

describe('a user notice', function () {
  it('names everybody, at most a hundred a notice', async () => {
    const { db, notified } = settingsDatabase()
    const users = Array.from({ length: 250 }, (_, n) => `usr_${n}`)
    await db.transaction().execute(async trx => {
      await publishUserNotice(trx, users, 'badge')
    })
    const read = notified.map(raw => asUserNoticePayload(JSON.parse(raw)))
    expect(read.map(payload => (payload.u ?? []).length)).deep.equals([
      100, 100, 50
    ])
    expect(read.flatMap(payload => payload.u ?? [])).deep.equals(users)
  })

  it('is held only inside a transaction, which the type says', function () {
    const { db } = settingsDatabase()
    // Never called: tsc is the check.
    const outside = async (): Promise<void> => {
      // @ts-expect-error a badge notice hold lasts for a transaction
      await holdingBadgeNotices(db, { users: [] }, async () => undefined)
    }
    expect(outside).to.be.a('function')
  })
})
