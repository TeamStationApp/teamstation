import { expect } from 'chai'
import { type Kysely, type KyselyPlugin, sql } from 'kysely'
import { after, before, describe, it } from 'mocha'

import type { SearchAsk, SearchGroupResult } from '../../common/search/types'
import { type FakeJev, fakeJev } from '../../test/fakeJev'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { makeNonce } from '../dev/fixtures/accounts'
import { runSearch } from '../dev/fixtures/search'
import { type SearchDeps, searchJev, searchOnce } from './engine'
import { warmLocations } from './locations'
import { READER_CACHE_MS, type ReaderCache, readerCache } from './readerCache'

/**
 * How many queries a search reads, and how many of them wait on another:
 * the e2e `search` world, searched by its coach, signed in, in mode `all`.
 * Its queries run in lockstep rounds: every query in flight answers
 * together, then the next round starts. So the round trips a search waits,
 * its `rounds`, are its longest chain of queries that wait on one another,
 * however slow the database or the machine. `TS_QUERY_REPORT=1` prints what
 * each search took.
 *
 * A search socket keeps what it reads about the reader alone
 * (`readerCache`): its first search reads it beside the rest (`cold`), a
 * second within `READER_CACHE_MS` reads none of it (`warm`). With no socket,
 * as Add Existing Player's route searches, every search reads it
 * (`uncached`). What is left of a search that finds people is naming the
 * people found (`readerNaming`) and their affiliation lines
 * (`personAffiliations`), read side by side, each a fixed number of reads
 * however many people are found.
 */

interface Bound {
  queries: number
  rounds: number
}

/**
 * Each search, whether it finds people, and the most queries and round
 * trips its lexicographic answer (`searchOnce`) and Jev's facts
 * (`searchJev`) may take.
 */
const CASES: Array<{
  text: string
  people: boolean
  uncached: Bound
  cold: Bound
  warm: Bound
  jev: Bound
}> = [
  {
    text: 'hawk ',
    people: true,
    uncached: { queries: 57, rounds: 21 },
    cold: { queries: 60, rounds: 21 },
    warm: { queries: 40, rounds: 10 },
    jev: { queries: 9, rounds: 5 }
  },
  {
    text: 'hawks ',
    people: false,
    uncached: { queries: 10, rounds: 5 },
    cold: { queries: 17, rounds: 5 },
    warm: { queries: 7, rounds: 4 },
    jev: { queries: 2, rounds: 3 }
  }
]

interface Counted {
  db: Kysely<Database>
  queries: () => number
  rounds: () => number
  /** Resolves when the next answer or failure is held. */
  held: () => Promise<void>
}

/**
 * `db`, counting each query it answers and running its queries in lockstep
 * rounds: an answer, or a failure, is held until every query asked is
 * answered or has failed, then all of them are given out together and the
 * round is counted. A branch thus moves one database round trip per round,
 * a query that fails included, whatever the real latency, CPU or GC. Only
 * answers count as queries.
 *
 * A query counts as asked where it is executed, not in `transformQuery`:
 * Kysely calls `transformQuery` for subqueries too, which are never answered
 * on their own. Every builder of the returned db executes through its one
 * executor, so the executor's `executeQuery` is wrapped, and each ask is
 * kept under its query's id (a builder executed twice keeps its id). An
 * executor derived from it later keeps the plugin but not the wrapper: the
 * db's or a builder's `withPlugin()` or `withSchema()`, a raw builder with
 * plugins of its own, `transaction()` and `connection()`; `stream()` is the
 * same executor's own method, which the wrapper leaves alone (each chunk is
 * an answer). The search opens none. An answer to a query whose ask is not
 * pending fails that query at once, naming them, rather than closing a round
 * early. `withoutPlugins()` keeps neither the plugin nor the wrapper: its
 * queries go uncounted, with no error.
 */
function counted(db: Kysely<Database>): Counted {
  let queries = 0
  let rounds = 0
  let checking = false
  let held: Array<() => void> = []
  let waiting: Array<() => void> = []
  // The asks not yet answered or failed, by query id.
  const asked = new Map<string, number>()
  const take = (id: string): boolean => {
    const pending = asked.get(id) ?? 0
    if (pending === 0) return false
    if (pending === 1) asked.delete(id)
    else asked.set(id, pending - 1)
    return true
  }
  const check = (): void => {
    if (asked.size !== 0 || held.length === 0 || checking) return
    checking = true
    // After this turn's microtasks and I/O: a query asked meanwhile keeps
    // the round open, and its own answer checks again.
    setImmediate(() => {
      checking = false
      if (asked.size !== 0 || held.length === 0) return
      rounds++
      const release = held
      held = []
      for (const resolve of release) resolve()
    })
  }
  const hold = async (): Promise<void> => {
    await new Promise<void>(resolve => {
      held.push(resolve)
      const woken = waiting
      waiting = []
      for (const wake of woken) wake()
      check()
    })
  }
  const plugin: KyselyPlugin = {
    transformQuery: args => args.node,
    transformResult: async args => {
      if (!take(args.queryId.queryId))
        throw new Error(
          'counted(): a query was answered that its executor never asked; it ran outside the counted executor (withPlugin, withSchema, a raw builder with plugins, transaction, connection or stream)'
        )
      queries++
      await hold()
      return args.result
    }
  }
  const lockstep = db.withPlugin(plugin)
  const executor = lockstep.getExecutor()
  const run = executor.executeQuery.bind(executor)
  executor.executeQuery = async (query, options) => {
    const id = query.queryId.queryId
    asked.set(id, (asked.get(id) ?? 0) + 1)
    try {
      return await run(query, options)
    } catch (error) {
      // A failure after its answer was taken has had its round.
      if (take(id)) await hold()
      throw error
    }
  }
  return {
    db: lockstep,
    queries: () => queries,
    rounds: () => rounds,
    held: async () => {
      await new Promise<void>(resolve => waiting.push(resolve))
    }
  }
}

describe('search engine queries', function () {
  this.timeout(120000)

  let f: GroupFixture
  let jev: FakeJev
  let deps: SearchDeps
  let coach: Actor
  let nonce: string
  let ids: Record<string, string>

  before(async function () {
    // The server warms its place catalog at startup. Measure database waits
    // with that index ready and each test's per-reader cache still cold.
    await warmLocations()
    f = await groupFixture()
    jev = await fakeJev()
    deps = {
      space: f.h.space,
      log: () => undefined,
      jevBaseUrl: jev.baseUrl
    }
    nonce = makeNonce()
    const world = await runSearch({
      db: f.h.db,
      mailbox: 'testmailbox@example.test',
      nonce
    })
    ids = world.ids
    coach = {
      userId: world.accounts.coach.userId,
      isAdmin: false,
      scopes: []
    }
  })

  after(async function () {
    await jev.close()
    await f.h.close()
  })

  const ask = (text: string, more: Partial<SearchAsk> = {}): SearchAsk => ({
    text,
    location: null,
    mode: 'all',
    ...more
  })

  /** The queries a search reads and the round trips it waits, in turn. */
  async function measure(
    run: (db: Kysely<Database>, counter: Counted) => Promise<unknown>
  ): Promise<{ queries: number; rounds: number }> {
    const counter = counted(f.h.db)
    await run(counter.db, counter)
    return { queries: counter.queries(), rounds: counter.rounds() }
  }

  const peopleIn = (answer: Awaited<ReturnType<typeof searchOnce>>): string[] =>
    answer.results.flatMap(result =>
      result.kind === 'person' ? [result.name] : []
    )

  const within = (measured: Bound, bound: Bound): void => {
    expect(measured.queries).lessThanOrEqual(bound.queries)
    expect(measured.rounds).lessThanOrEqual(bound.rounds)
  }

  for (const { text, people, uncached, cold, warm, jev } of CASES) {
    it(`"${text}<nonce>" signed in reads at most ${warm.queries} queries in ${warm.rounds} round trips once the socket keeps the reader's reads, ${cold.queries} in ${cold.rounds} before, ${uncached.queries} in ${uncached.rounds} with no socket, and Jev's facts ${jev.queries} in ${jev.rounds}`, async function () {
      const typed = ask(`${text}${nonce}`)
      let answer: Awaited<ReturnType<typeof searchOnce>> | undefined
      const none = await measure(async db => {
        answer = await searchOnce(db, coach, typed, deps)
      })
      const unkept = answer!
      const cache = readerCache()
      const socket: SearchDeps = { ...deps, reader: cache }
      const first = await measure(async db => {
        answer = await searchOnce(db, coach, typed, socket)
      })
      const read = cache.reads()
      const second = await measure(async db => {
        answer = await searchOnce(db, coach, typed, socket)
      })
      // The second search read nothing of the reader's again.
      expect(cache.reads()).equals(read)
      expect(peopleIn(answer!).length > 0).equals(people)
      expect(answer!.results).deep.equals(unkept.results)
      let ranked: unknown
      const ranking = await measure(async db => {
        ranked = await searchJev(db, coach, typed, answer!.context, socket)
      })
      expect(ranked).not.equals(null)
      if (process.env.TS_QUERY_REPORT === '1')
        console.log(
          `      searchOnce ${none.queries} queries, ${none.rounds} round trips with no socket; ${first.queries}, ${first.rounds} first on a socket; ${second.queries}, ${second.rounds} after; searchJev ${ranking.queries}, ${ranking.rounds}`
        )
      within(none, uncached)
      within(first, cold)
      within(second, warm)
      within(ranking, jev)
    })
  }

  /** One fast read of `users`. */
  const user = async (db: Kysely<Database>): Promise<unknown> =>
    await db.selectFrom('users').select('id').limit(1).execute()

  it('counts a round once every query in it is answered, however long the slowest takes', async function () {
    const measured = await measure(async (db, counter) => {
      await Promise.all([
        (async () => {
          // Asked once the other branch's first answer is held, so it is
          // the round's slowest query however slow that answer was.
          await counter.held()
          await sql`select pg_sleep(0.3)`.execute(db)
          await user(db)
        })(),
        (async () => {
          await user(db)
          await user(db)
        })()
      ])
    })
    expect(measured).deep.equals({ queries: 4, rounds: 2 })
  })

  it('counts the rounds of the longest chain beside a branch that holds the CPU', async function () {
    const measured = await measure(async db => {
      await Promise.all([
        (async () => {
          await user(db)
          const until = Date.now() + 200
          while (Date.now() < until) {
            // The machine is busy: nothing else runs.
          }
          await user(db)
        })(),
        (async () => {
          await user(db)
          await user(db)
          await user(db)
        })()
      ])
    })
    expect(measured).deep.equals({ queries: 5, rounds: 3 })
  })

  it('counts no round for a pause with no query', async function () {
    const measured = await measure(async db => {
      await Promise.all([user(db), user(db), user(db)])
      await new Promise(resolve => setTimeout(resolve, 300))
      await user(db)
    })
    expect(measured).deep.equals({ queries: 4, rounds: 2 })
  })

  it('counts a subquery as part of its query, not a query of its own', async function () {
    const measured = await measure(async db => {
      await Promise.all([
        db
          .selectFrom('users')
          .select('id')
          .where(eb => eb.exists(db.selectFrom('users').select('id')))
          .limit(1)
          .execute(),
        user(db)
      ])
    })
    expect(measured).deep.equals({ queries: 2, rounds: 1 })
  })

  it('closes a round when a query in it fails, and gives the failure to its caller', async function () {
    let failed: unknown
    const measured = await measure(async (db, counter) => {
      await Promise.all([
        (async () => {
          try {
            // Asked once the other branch's answer is held, so the failure
            // is the round's last to arrive and must close it.
            await counter.held()
            await sql`select 1 / 0 as x`.execute(db)
          } catch (error) {
            failed = error
          }
        })(),
        (async () => {
          await user(db)
          await user(db)
        })()
      ])
    })
    expect(String(failed)).includes('division by zero')
    expect(measured).deep.equals({ queries: 2, rounds: 2 })
  })

  it('counts a query that fails as a round trip of its branch', async function () {
    const measured = await measure(async db => {
      await Promise.all([
        user(db),
        (async () => {
          try {
            await sql`select 1 / 0 as x`.execute(db)
          } catch {
            // Waits on the failing query: the branch's second round.
            await user(db)
          }
        })()
      ])
    })
    expect(measured).deep.equals({ queries: 2, rounds: 2 })
  })

  it('keeps a round open for a query asked after its last answer, in the same turn', async function () {
    const measured = await measure(async (db, counter) => {
      await Promise.all([
        user(db),
        (async () => {
          // Asked in the turn the other branch's answer, the round's last,
          // is held, before the round would close.
          await counter.held()
          await user(db)
        })()
      ])
    })
    expect(measured).deep.equals({ queries: 2, rounds: 1 })
  })

  /** A second search world, whose coach the next case changes. */
  async function otherCoach(): Promise<{ coach: Actor; nonce: string }> {
    const other = makeNonce()
    const world = await runSearch({
      db: f.h.db,
      mailbox: 'testmailbox@example.test',
      nonce: other
    })
    return {
      coach: {
        userId: world.accounts.coach.userId,
        isAdmin: false,
        scopes: []
      },
      nonce: other
    }
  }

  it(`keeps the reader's reads for ${READER_CACHE_MS / 1000} s: a membership taken away loses the people it found once they are that old`, async function () {
    const { coach: reader, nonce: other } = await otherCoach()
    let clock = 1_000_000
    const cache: ReaderCache = readerCache({ now: () => clock })
    const socket: SearchDeps = { ...deps, reader: cache }
    const typed = ask(`hawk ${other}`)
    const hawkins = (names: string[]): boolean =>
      names.some(name => name.includes('Hawkins'))
    expect(
      hawkins(peopleIn(await searchOnce(f.h.db, reader, typed, socket)))
    ).equals(true)
    const read = cache.reads()

    // The coach leaves every team and gives up every role.
    await f.h.db
      .deleteFrom('memberships')
      .where('user_id', '=', reader.userId)
      .execute()
    await f.h.db
      .deleteFrom('scope_roles')
      .where('user_id', '=', reader.userId)
      .execute()

    clock += READER_CACHE_MS - 1
    expect(
      hawkins(peopleIn(await searchOnce(f.h.db, reader, typed, socket)))
    ).equals(true)
    expect(cache.reads()).equals(read)

    clock += 1
    expect(
      peopleIn(await searchOnce(f.h.db, reader, typed, socket))
    ).deep.equals([])
    expect(cache.reads()).greaterThan(read)
  })

  it(`reads the leagues a reader administers once in ${READER_CACHE_MS / 1000} s, and finds those alone`, async function () {
    const { coach: reader, nonce: other } = await otherCoach()
    const ids = ['kept', 'taken', 'foreign'].map(name => `lea_${name}_${other}`)
    await f.h.db
      .insertInto('leagues')
      .values(ids.map((id, index) => ({ id, name: `Side ${index} ${other}` })))
      .execute()
    await f.h.db
      .insertInto('scope_roles')
      .values(
        ids.slice(0, 2).map(id => ({
          id: `srl_${id}`,
          user_id: reader.userId,
          scope_type: 'league' as const,
          scope_id: id,
          role: 'admin' as const,
          granted_by: reader.userId
        }))
      )
      .execute()
    let clock = 1_000_000
    const cache: ReaderCache = readerCache({ now: () => clock })
    const found = async (person: Actor = reader): Promise<string[]> => {
      const answer = await searchOnce(
        f.h.db,
        person,
        ask(`side ${other}`, { mode: 'adminLeagues' }),
        { ...deps, reader: cache }
      )
      return answer.results.map(row => (row.kind === 'league' ? row.id : ''))
    }
    await f.h.db
      .insertInto('seasons')
      .values({
        id: `szn_${other}`,
        league_id: ids[0],
        name: 'Spring',
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        timezone: 'UTC'
      })
      .execute()
    const told = await searchOnce(
      f.h.db,
      reader,
      ask(`side ${other}`, { mode: 'adminLeagues' }),
      { ...deps, reader: cache }
    )
    expect(
      told.results.map(row => (row.kind === 'league' ? row.hasSeason : null))
    ).deep.equals([true, false])
    // Only this mode says it.
    const all = await searchOnce(f.h.db, reader, ask(`side ${other}`), deps)
    expect(all.results.some(row => 'hasSeason' in row)).equals(false)
    expect(await found()).deep.equals(ids.slice(0, 2))
    const read = cache.reads()
    await f.h.db
      .deleteFrom('scope_roles')
      .where('scope_id', '=', ids[1])
      .execute()
    clock += READER_CACHE_MS - 1
    for (let key = 0; key < 4; key++)
      expect(await found()).deep.equals(ids.slice(0, 2))
    expect(cache.reads()).equals(read)
    clock += 1
    expect(await found()).deep.equals([ids[0]])
    expect(cache.reads()).greaterThan(read)
  })

  it("keeps one reader's reads at a time, and none that failed", async function () {
    const cache = readerCache()
    const failing = f.h.db.withPlugin({
      transformQuery: () => {
        throw new Error('the database is gone')
      },
      transformResult: async args => await Promise.resolve(args.result)
    })
    let failed = false
    await cache
      .of(failing, coach)
      .scopes()
      .catch(() => {
        failed = true
      })
    expect(failed).equals(true)
    // The failed read was not kept: it is read again.
    const scopes = await cache.of(f.h.db, coach).scopes()
    expect(scopes.teamIds.size).greaterThan(0)
    expect(cache.reads()).equals(2)
    await cache.of(f.h.db, coach).scopes()
    expect(cache.reads()).equals(2)

    // Another reader, or the same one as an admin, starts again.
    const { coach: other } = await otherCoach()
    await cache.of(f.h.db, other).guarded()
    await cache.of(f.h.db, { ...other, isAdmin: true }).guarded()
    await cache.of(f.h.db, coach).scopes()
    expect(cache.reads()).equals(5)

    cache.clear()
    await cache.of(f.h.db, coach).scopes()
    expect(cache.reads()).equals(6)
  })

  it('shows a Follow made over REST on the next search, inside the cache window', async function () {
    const { coach: reader, nonce: other } = await otherCoach()
    const clock = 2_000_000
    const socket: SearchDeps = {
      ...deps,
      reader: readerCache({ now: () => clock })
    }
    const typed = ask(`desert hawks ${other}`)
    const desert = async (): Promise<SearchGroupResult | undefined> =>
      (await searchOnce(f.h.db, reader, typed, socket)).results.find(
        (result): result is SearchGroupResult =>
          result.kind === 'league' && result.name.startsWith('Desert Hawks')
      )
    const before = await desert()
    expect(before?.follow).equals('follow')

    // The reader taps Follow; the clock has not moved.
    await f.h.db
      .insertInto('follows')
      .values({
        user_id: reader.userId as never,
        group_type: 'league',
        group_id: before!.id
      })
      .execute()
    expect((await desert())?.follow).equals('following')

    await f.h.db
      .deleteFrom('follows')
      .where('user_id', '=', reader.userId as never)
      .execute()
    expect((await desert())?.follow).equals('follow')
  })

  it('answers each division with its season and its end, read in the query that finds it', async function () {
    const typed = ask(`hawks spring ${nonce}`)
    const hawks = [ids.division, ids.pastDivision]
    const found = async (): Promise<SearchGroupResult[]> =>
      (await searchOnce(f.h.db, coach, typed, deps)).results.filter(
        (result): result is SearchGroupResult =>
          result.kind === 'division' && hawks.includes(result.id)
      )
    const before = await found()
    expect(before.map(division => division.endsOn)).members([
      '2024-12-31',
      '2026-12-31'
    ])
    for (const division of before) {
      // In no season, as a league division is made: its league alone.
      expect(division.season).equals(null)
      expect(division.associations).not.includes(' · ')
    }
    // Each put in a season of its league named as it is, on its dates.
    const placed = [
      { division: ids.division, season: `szn_now${nonce}`, year: 2026 },
      { division: ids.pastDivision, season: `szn_past${nonce}`, year: 2024 }
    ]
    for (const { division, season, year } of placed) {
      const { name } = await f.h.db
        .selectFrom('divisions')
        .select('name')
        .where('id', '=', division)
        .executeTakeFirstOrThrow()
      await f.h.db
        .insertInto('seasons')
        .values({
          id: season,
          league_id: ids.league,
          name,
          starts_on: `${year}-01-01`,
          ends_on: `${year}-12-31`,
          timezone: 'UTC'
        })
        .execute()
      await f.h.db
        .updateTable('divisions')
        .set({ season_id: season })
        .where('id', '=', division)
        .execute()
    }
    try {
      const divisions = await found()
      expect(divisions.map(division => division.endsOn)).members([
        '2024-12-31',
        '2026-12-31'
      ])
      for (const division of divisions) {
        // Each the season its league gave it, named as it is, so its line
        // names its league alone.
        expect(division.season?.name).equals(division.name)
        expect(division.associations).not.includes(' · ')
      }
    } finally {
      for (const { division, season } of placed) {
        await f.h.db
          .updateTable('divisions')
          .set({ season_id: null })
          .where('id', '=', division)
          .execute()
        await f.h.db.deleteFrom('seasons').where('id', '=', season).execute()
      }
    }
  })
})
