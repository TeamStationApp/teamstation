import { randomUUID } from 'node:crypto'
import { mock } from 'node:test'

import { expect } from 'chai'
import { sql } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'
import type { PoolClient } from 'pg'

import type { PlayerAddTerms } from '../../common/notifications'
import { userIdOfGumbo } from '../../common/userId'
import {
  actor,
  type GroupFixture,
  groupFixture
} from '../../test/groupFixtures'
import type { PooledDatabase } from '../db/database'
import {
  mayAnswerPlayerAdd,
  rejoinedSince,
  supersededPlayerAdd
} from '../groups/noticePolicy'
import { hasPendingNotifications, inbox, notificationDetail } from './inbox'
import { InboxProjection } from './inboxProjection'
import * as wording from './requestInformation'

/**
 * A page is held to the database round trips and rows it costs, never to its
 * time: on a busy machine a page takes longer at the same cost. `queries` (each
 * a round trip), `roleReads`, `maximumWindow`, `classified` and `worded` count
 * what reaches the application, each with a bound of its own. The rows
 * Postgres reads come from the plans it executed for the page: the request
 * cursors together (`scanRead`) and each information select
 * (`informationRead`) are held to READ_MULTIPLE times the rows of the tables
 * the pages read (`fixtureRows`). One pass over each table reads its rows
 * once; the most a 10000-row page's cursors read was 4.0003 passes (120010 of
 * 30000 rows, a held player add's History page, which classifies each request
 * three times), so 5 leaves one pass of room. A candidate-by-candidate scan of
 * sides or events reads them about 10000 times at these fixtures. An
 * information select reads all of the reader's events before its keyset and
 * limit apply, so it is held to the fixture too, not to the rows it returns.
 * Every other statement's rows, the projection's per-window reads among them,
 * are totalled per table (`otherRead`). Those of `notification_events` and
 * `notification_receipts` are held to READ_MULTIPLE times the fixture's rows
 * too: each window reads them by index, so a window that scanned either
 * table would read it about 100 times a page. Only `group_request_sides` is
 * logged and held to nothing: at these fixtures the planner reads a window's
 * sides with a scan of the whole 10000-row table, its index in place (34 to
 * 54 passes a page), so a bound in passes could not tell a lost index from the
 * plan it already picks.
 */
const READ_MULTIPLE = 5

/** A node of an executed plan, as `auto_explain` sends it in JSON. */
interface PlanNode {
  'Node Type': string
  'Relation Name'?: string
  'Actual Rows'?: number
  'Actual Loops'?: number
  'Rows Removed by Filter'?: number
  'Rows Removed by Index Recheck'?: number
  Plans?: PlanNode[]
}

/** The rows an executed plan's scans read: returned or removed, every loop. */
function scanRead(plan: PlanNode): number {
  const own = plan['Node Type'].endsWith('Scan')
    ? ((plan['Actual Rows'] ?? 0) +
        (plan['Rows Removed by Filter'] ?? 0) +
        (plan['Rows Removed by Index Recheck'] ?? 0)) *
      (plan['Actual Loops'] ?? 1)
    : 0
  return (plan.Plans ?? []).reduce((sum, child) => sum + scanRead(child), own)
}

/**
 * Adds an executed plan's scan rows, as `scanRead` counts them, to `read` by
 * the table each scan reads. A bitmap index scan names no table; the heap
 * scan above it counts the rows it returns and rechecks.
 */
function readByTable(plan: PlanNode, read: Record<string, number>): void {
  const table = plan['Relation Name']
  if (table != null && plan['Node Type'].endsWith('Scan'))
    read[table] =
      (read[table] ?? 0) +
      ((plan['Actual Rows'] ?? 0) +
        (plan['Rows Removed by Filter'] ?? 0) +
        (plan['Rows Removed by Index Recheck'] ?? 0)) *
        (plan['Actual Loops'] ?? 1)
  for (const child of plan.Plans ?? []) readByTable(child, read)
}

/** The tables whose per-window reads `heldToRows` holds to the fixture. */
const HELD_TABLES = ['notification_events', 'notification_receipts']

/**
 * Sent on each pooled connection before its first statement, so a statement's
 * executed plan, with the rows it read, can come back as a notice. The plan is
 * the statement's own: a cursor's is the declared cursor's, read as far as the
 * page fetched, never a re-plan of its select. It loads explaining off;
 * `explaining` turns it on for a connection a page holds, and off again for
 * the fixture's inserts, whose row triggers' statements would each send a plan.
 */
const EXPLAIN_EXECUTED = [
  "load 'auto_explain'",
  'set auto_explain.log_min_duration = -1',
  'set auto_explain.log_analyze = on',
  'set auto_explain.log_timing = off',
  'set auto_explain.log_format = json',
  'set auto_explain.log_nested_statements = on',
  'set auto_explain.log_level = notice'
].join('; ')

/** Turns `auto_explain` on (every statement) or off on a connection. */
function explaining(on: boolean): string {
  return `set auto_explain.log_min_duration = ${on ? 0 : -1}`
}

/** Scale is synthetic; each budget counts real PostgreSQL round trips. */
describe('bounded notification tab pages', function () {
  this.timeout(180000)
  let f: GroupFixture
  let maximumWindow = 0
  let classified = 0
  let worded = 0
  /** The plans `auto_explain` sends while a measured page is in flight. */
  let planned:
    ((plan: { 'Query Text'?: string; Plan: PlanNode }) => void) | null = null
  let explainFailed: Error | null = null
  const explained = new WeakSet<object>()
  beforeEach(async () => {
    explainFailed = null
    f = await groupFixture()
    // The wrapper invokes this captured method with .call(this, rows).
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const originalRequests = InboxProjection.prototype.requests
    mock.method(
      InboxProjection.prototype,
      'requests',
      async function (
        this: InboxProjection,
        rows: Parameters<InboxProjection['requests']>[0]
      ) {
        maximumWindow = Math.max(maximumWindow, rows.length)
        classified += rows.length
        return await originalRequests.call(this, rows)
      }
    )
    const originalWords = wording.titleAndDescription
    mock.method(
      wording,
      'titleAndDescription',
      async (...args: Parameters<typeof wording.titleAndDescription>) => {
        worded++
        return await originalWords(...args)
      }
    )
  })
  afterEach(async () => {
    mock.restoreAll()
    await f?.h.close()
  })
  async function requests(
    count: number,
    status: 'pending' | 'accepted',
    hidden = false,
    distinct = false
  ): Promise<string[]> {
    const ids: string[] = []
    for (let at = 0; at < count; at += 100) {
      const batch = Array.from(
        { length: Math.min(100, count - at) },
        (_, i) => ({
          id: randomUUID(),
          kind: 'membership' as const,
          sender_id: userIdOfGumbo(102),
          sender_scope_type: 'division' as const,
          sender_scope_id: f.divisionB,
          terms: JSON.stringify({
            kind: 'membership',
            teamId: f.teamA,
            userId: userIdOfGumbo(102)
          }),
          status,
          sent_at: new Date(f.clock.now().getTime() - 100000 + at + i),
          expires_at: new Date(f.clock.now().getTime() + 86400000)
        })
      )
      await f.h.db.insertInto('group_requests').values(batch).execute()
      await f.h.db
        .insertInto('group_request_sides')
        .values(
          batch.map(r => ({
            request_id: r.id,
            scope_type: 'team' as const,
            scope_id: hidden
              ? distinct
                ? randomUUID()
                : f.standaloneTeam
              : f.teamA
          }))
        )
        .execute()
      if (hidden)
        await f.h.db
          .insertInto('notification_events')
          .values(
            batch.map(r => ({
              id: randomUUID(),
              source_type: 'groupRequest',
              source_id: r.id,
              revision: 1,
              metadata: '{}',
              recorded_recipients: [userIdOfGumbo(101)],
              created_at: r.sent_at
            }))
          )
          .execute()
      ids.push(...batch.map(r => r.id))
    }
    return ids
  }
  async function notices(count: number): Promise<string[]> {
    const ids: string[] = []
    for (let at = 0; at < count; at += 100) {
      const batch = Array.from(
        { length: Math.min(100, count - at) },
        (_, i) => ({
          id: randomUUID(),
          source_type: 'scheduleChanged',
          source_id: randomUUID(),
          revision: 1,
          metadata: JSON.stringify({
            title: 'Synthetic historical notice',
            description: 'Recorded history'
          }),
          recorded_recipients: [userIdOfGumbo(101)],
          created_at: new Date(f.clock.now().getTime() - 100000 + at + i)
        })
      )
      await f.h.db.insertInto('notification_events').values(batch).execute()
      ids.push(...batch.map(r => r.id))
    }
    return ids
  }
  function explainExecuted(): void {
    // The harness's database is a pool of its own; each connection it hands
    // out loads auto_explain once, before the caller's first statement (pg
    // runs a connection's statements in order), and from then on explains
    // only while a measured page is in flight: a connection handed out then
    // turns it on, and one handed out after turns it off. A cluster without
    // the module, or a test role that may not load it or set its settings,
    // fails the load, and so the page, never a skip: the error says what the
    // test role needs.
    const pool = (f.h.db as PooledDatabase).pool
    if (explained.has(pool)) return
    explained.add(pool)
    const explainsNow = new WeakMap<PoolClient, boolean>()
    const failed = (error: unknown): void => {
      const reason = error instanceof Error ? error.message : String(error)
      explainFailed = new Error(
        `auto_explain could not load or be set on the test connection (${reason}). ` +
          "These tests read each page's executed plan through auto_explain, " +
          'which needs a superuser test role (TS_TEST_DATABASE_URL) on a ' +
          'PostgreSQL 18 server whose contrib modules are installed; see ' +
          'CONTRIBUTING.md.',
        { cause: error }
      )
    }
    pool.on('acquire', client => {
      const on = planned != null
      const was = explainsNow.get(client)
      if (was === on) return
      explainsNow.set(client, on)
      if (was == null) {
        client.on('notice', notice => {
          const text = notice.message ?? ''
          const at = text.indexOf('{')
          if (planned == null || at < 0 || !text.includes('plan:')) return
          planned(JSON.parse(text.slice(at)))
        })
        client.query(EXPLAIN_EXECUTED).catch(failed)
        if (!on) return
      }
      client.query(explaining(on)).catch(failed)
    })
  }
  /**
   * The fixture's size, with its statistics fresh. The planner picks a page's
   * plan from them, so a page read before autovacuum's next analyze would be
   * planned on another fixture's statistics; analyzing makes the plan, and so
   * the rows it reads, the same on every run. Only a held page needs that, and
   * `analyzedAt` (the counts at the last analyze) skips the analyze while the
   * three tables' rows are unchanged, so a page read again on the same fixture
   * costs the counts alone.
   */
  async function fixtureRows(analyzedAt: { rows?: string }): Promise<number> {
    const counts = async (): Promise<string> => {
      const { rows } = await sql<{ counts: string }>`select concat_ws(',',
        (select count(*) from group_requests),
        (select count(*) from group_request_sides),
        (select count(*) from notification_events)) as counts`.execute(f.h.db)
      return rows[0].counts
    }
    const now = await counts()
    if (analyzedAt.rows !== now) {
      await sql`analyze`.execute(f.h.db)
      analyzedAt.rows = now
    }
    return now.split(',').reduce((sum, count) => sum + Number(count), 0)
  }
  function measured() {
    let queries = 0
    let roleReads = 0
    // The page's request cursors and information selects, by their SQL, and
    // how many of each it sent.
    const kept = new Map<string, 'cursor' | 'information'>()
    const sent = { cursor: 0, information: 0 }
    let cursorRead = 0
    let cursorPlans = 0
    let informationRead: number[] = []
    let otherRead: Record<string, number> = {}
    const analyzedAt: { rows?: string } = {}
    const db = f.h.db.withPlugin({
      transformQuery: args => {
        queries++
        if (JSON.stringify(args.node).includes('"name":"scope_roles"'))
          roleReads++
        const { sql: text } = f.h.db
          .getExecutor()
          .compileQuery(args.node, args.queryId)
        if (text.startsWith('declare ') && text.includes(' cursor for ')) {
          kept.set(text, 'cursor')
          sent.cursor++
        } else if (
          text.startsWith('select ') &&
          text.includes('from "notification_events"') &&
          text.includes(' limit ')
        ) {
          kept.set(text, 'information')
          sent.information++
        }
        return args.node
      },
      transformResult: async args => await Promise.resolve(args.result)
    })
    explainExecuted()
    /**
     * Reads a page and counts what it cost. `held` reads the fixture's size
     * first, with its statistics fresh, so `heldToRows` can hold the page.
     */
    return async (
      options: Parameters<typeof inbox>[2],
      person = 101,
      phase = 'single',
      held = false
    ) => {
      queries = 0
      roleReads = 0
      maximumWindow = 0
      classified = 0
      worded = 0
      kept.clear()
      sent.cursor = 0
      sent.information = 0
      cursorRead = 0
      cursorPlans = 0
      informationRead = []
      otherRead = {}
      const rows = held ? await fixtureRows(analyzedAt) : undefined
      planned = ({ 'Query Text': text, Plan: plan }) => {
        const kind = text == null ? undefined : kept.get(text)
        if (kind === 'cursor') {
          cursorPlans++
          cursorRead += scanRead(plan)
        } else if (kind === 'information') informationRead.push(scanRead(plan))
        else readByTable(plan, otherRead)
      }
      const start = performance.now()
      let page: Awaited<ReturnType<typeof inbox>>
      try {
        page = await inbox(db, actor(person), options, f.clock)
      } finally {
        planned = null
      }
      if (explainFailed != null) throw explainFailed
      // Every cursor's and information select's executed plan arrived, so
      // none of their reads goes unheld. Every other statement's plan sent
      // while the page was in flight is totalled per table in `otherRead`;
      // `heldToRows` holds its events and receipts, and leaves its sides.
      expect(cursorPlans).equals(sent.cursor)
      expect(informationRead.length).equals(sent.information)
      const result = {
        page,
        queries,
        roleReads,
        classified,
        maximumWindow,
        worded,
        scanRead: cursorRead,
        informationRead,
        otherRead,
        fixtureRows: rows,
        ms: performance.now() - start
      }
      expect(maximumWindow).at.most(100)
      expect(worded).at.most(options?.limit ?? 25)
      expect(roleReads).at.most(10)
      console.log(
        JSON.stringify({
          case: 'tab-page',
          phase,
          options,
          person,
          queries,
          roleReads,
          classified,
          maximumWindow,
          worded,
          scanRead: cursorRead,
          informationRead,
          otherRead,
          fixtureRows: rows,
          // For a person reading the log; no test holds a page to its time.
          ms: Math.round(result.ms),
          items: page.items.length
        })
      )
      return result
    }
  }
  /**
   * The rows Postgres read for a page read `held`: its request cursors
   * together, each information select, and every other statement's reads of
   * each table in HELD_TABLES together, each at most READ_MULTIPLE passes over
   * the fixture.
   */
  function heldToRows(
    result: Awaited<ReturnType<ReturnType<typeof measured>>>
  ): void {
    const rows = result.fixtureRows
    if (rows == null) throw new Error('The page was not read held')
    expect(result.scanRead, 'rows the request cursor read').at.most(
      READ_MULTIPLE * rows
    )
    for (const read of result.informationRead)
      expect(read, 'rows an information select read').at.most(
        READ_MULTIPLE * rows
      )
    for (const table of HELD_TABLES)
      expect(
        result.otherRead[table] ?? 0,
        `rows the other statements read of ${table}`
      ).at.most(READ_MULTIPLE * rows)
  }
  it('keeps first and late History pages bounded through10000 requests, with Sent/Pending independent of resolved rows', async () => {
    await requests(1, 'pending')
    const read = measured()
    const budgets: number[][] = []
    const all: string[] = []
    for (const count of [0, 100, 900, 9000]) {
      all.push(...(await requests(count, 'accepted')))
      const pending = await read({})
      const sent = await read({ sent: true }, 102)
      expect(pending.page.items).length(1)
      expect(sent.page.items).length(1)
      budgets.push([pending.queries, sent.queries])
      if (all.length === 0) continue
      const first = await read({ history: true }, 101, 'single', true)
      expect(first.page.items).length(25)
      expect(first.page.hasPending).equals(true)
      expect(first.queries).at.most(500)
      heldToRows(first)
      const last = await read(
        {
          history: true,
          cursor: `1|${new Date(f.clock.now().getTime() - 100000 + Math.max(0, count - 30)).toISOString()}|`
        },
        101,
        'single',
        true
      )
      expect(last.queries).at.most(500)
      heldToRows(last)
      const http = await f.h.request(
        'GET',
        '/me/notifications?history=1',
        undefined,
        101
      )
      expect(http.status).equals(200)
      expect(await http.json()).deep.equals(first.page)
      expect(
        await notificationDetail(
          f.h.db,
          actor(101),
          first.page.items[0].requestId,
          f.clock
        )
      ).deep.equals(first.page.items[0])
    }
    expect(budgets).deep.equals(budgets.map(() => budgets[0]))
    const past = await read({
      history: true,
      cursor: '1|2999-01-01T00:00:00.000Z|z'
    })
    expect(past.page).deep.equals({
      items: [],
      nextCursor: null,
      hasPending: true
    })
    expect(
      (await hasPendingNotifications(f.h.db, actor(101), f.clock)).hasPending
    ).equals(true)
  })
  it('merges and traverses every row of10000 mixed historical items exactly once', async () => {
    const requestIds = await requests(5000, 'accepted')
    const eventIds = await notices(5000)
    const expected = new Set([...requestIds, ...eventIds])
    const seen: string[] = []
    let cursor: string | null = null
    const read = measured()
    do {
      // The first page and the pages that reach the end are held.
      const held = cursor == null || seen.length >= 9900
      const result = await read(
        {
          history: true,
          limit: 100,
          ...(cursor == null ? {} : { cursor })
        },
        101,
        'single',
        held
      )
      expect(result.queries).at.most(500)
      if (held) heldToRows(result)
      seen.push(...result.page.items.map(r => r.requestId))
      cursor = result.page.nextCursor
    } while (cursor != null)
    console.log(
      JSON.stringify({
        traversalSeen: seen.length,
        requests: seen.filter(id => requestIds.includes(id)).length,
        events: seen.filter(id => eventIds.includes(id)).length
      })
    )
    expect(seen).length(10000)
    expect(new Set(seen)).deep.equals(expected)
    expect((await read({})).page.hasPending).equals(false)
  })
  for (const distinct of [false, true])
    it(`passes10000 inaccessible active candidates in batches (${distinct ? 'distinct' : 'repeated'} scopes)`, async () => {
      await requests(10000, 'pending', true, distinct)
      const visible = await requests(1, 'pending')
      // Move the authorized request behind the whole rejected prefix.
      await f.h.db
        .updateTable('group_requests')
        .set({ sent_at: f.clock.now() })
        .where('id', '=', visible[0])
        .execute()
      const read = measured()
      heldToRows(await read({}, 101, 'cold', true))
      const result = await read({}, 101, 'warm', true)
      expect(result.page.items.map(r => r.requestId)).deep.equals(visible)
      expect(result.page.nextCursor).equals(null)
      expect(result.page.hasPending).equals(true)
      expect(result.queries).lessThan(1600)
      heldToRows(result)
      heldToRows(await read({ sent: true }, 101, 'cold', true))
      const sent = await read({ sent: true }, 101, 'warm', true)
      expect(sent.page).deep.equals({
        items: [],
        nextCursor: null,
        hasPending: true
      })
      expect(sent.queries).lessThan(800)
      heldToRows(sent)
    })
  it('keeps information-only first/late pages and empty Sent reads bounded through10000 events', async () => {
    const read = measured()
    let total = 0
    const budgets: number[] = []
    for (const extra of [0, 100, 900, 9000]) {
      await notices(extra)
      total += extra
      const first = await read({ history: true }, 101, 'single', true)
      expect(first.page.items).length(Math.min(25, total))
      expect(first.queries).at.most(100)
      heldToRows(first)
      if (first.page.nextCursor != null) {
        const next = await read(
          { history: true, cursor: first.page.nextCursor },
          101,
          'single',
          true
        )
        expect(next.page.items).length(25)
        expect(next.queries).at.most(100)
        heldToRows(next)
        expect(
          new Set([...first.page.items, ...next.page.items].map(r => r.id)).size
        ).equals(50)
      }
      const sent = await read({ sent: true })
      budgets.push(sent.queries)
      expect(sent.page).deep.equals({
        items: [],
        nextCursor: null,
        hasPending: false
      })
    }
    expect(budgets).deep.equals(budgets.map(() => budgets[0]))
  })
  it('releases server cursors before returning a page inside an existing transaction', async () => {
    await requests(150, 'accepted')
    await f.h.db.transaction().execute(async db => {
      const first = await inbox(db, actor(101), { history: true }, f.clock)
      expect(first.items).length(25)
      expect(first.nextCursor).not.equals(null)
      const cursors = await sql<{
        name: string
      }>`select name from pg_cursors where name like 'notification_page_%'`.execute(
        db
      )
      expect(cursors.rows).deep.equals([])
      const second = await inbox(
        db,
        actor(101),
        { history: true, cursor: first.nextCursor! },
        f.clock
      )
      expect(second.items).length(25)
      expect(
        new Set([...first.items, ...second.items].map(row => row.id)).size
      ).equals(50)
    })
  })
  it('preserves millisecond ties and legacy cursor spelling across pages', async () => {
    const ids = (await requests(3, 'accepted')).sort()
    const time = new Date(Math.floor(f.clock.now().getTime() / 1000) * 1000)
    for (let i = 0; i < ids.length; i++)
      await f.h.db
        .updateTable('group_requests')
        .set({
          sent_at: sql<Date>`${time.toISOString()}::timestamptz + ${(3 - i) * 200} * interval '1 microsecond'`
        })
        .where('id', '=', ids[i])
        .execute()
    let cursor: string | null = null
    const seen: string[] = []
    do {
      const page = await inbox(
        f.h.db,
        actor(101),
        { history: true, limit: 1, ...(cursor == null ? {} : { cursor }) },
        f.clock
      )
      seen.push(...page.items.map(row => row.requestId))
      cursor = page.nextCursor
    } while (cursor != null)
    expect(seen).deep.equals(ids)
    // The original comparison is textual: omitting milliseconds sorts after
    // these canonical keys even though it describes the same instant.
    const alternate = time.toISOString().replace('.000Z', 'Z')
    const legacy = await inbox(
      f.h.db,
      actor(101),
      { history: true, cursor: `${alternate}|${ids[0]}` },
      f.clock
    )
    expect(legacy.items).deep.equals([])
  })
  it('matches live player-add authority across player, guardian and sender merges and held teams', async () => {
    const template = await f.h.db
      .selectFrom('users')
      .selectAll()
      .where('id', '=', userIdOfGumbo(103))
      .executeTakeFirstOrThrow()
    const player = userIdOfGumbo(300001)
    const guardian = userIdOfGumbo(300002)
    const sender = userIdOfGumbo(300003)
    await f.h.db
      .insertInto('users')
      .values(
        [
          [player, userIdOfGumbo(103)],
          [guardian, userIdOfGumbo(101)],
          [sender, userIdOfGumbo(102)]
        ].map(([id, mergedInto]) => ({
          ...template,
          id,
          merged_into: mergedInto,
          legacyId: null,
          username: null
        }))
      )
      .execute()
    await f.h.db
      .insertInto('user_links')
      .values({
        id: randomUUID(),
        user_id: guardian,
        related_user_id: player,
        kind: 'guardian',
        created_at: f.clock.now()
      })
      .execute()
    const request = await f.h.db
      .insertInto('group_requests')
      .values({
        id: randomUUID(),
        kind: 'playerAdd',
        sender_id: sender,
        sender_scope_type: 'team',
        sender_scope_id: f.teamB,
        terms: JSON.stringify({
          kind: 'playerAdd',
          userId: player,
          teamId: f.teamB,
          mode: 'roster'
        }),
        status: 'pending',
        sent_at: f.clock.now(),
        expires_at: new Date(f.clock.now().getTime() + 86400000)
      })
      .returningAll()
      .executeTakeFirstOrThrow()
    const check = async (expected: boolean, reader = 101): Promise<void> => {
      expect(await mayAnswerPlayerAdd(f.h.db, actor(reader), request)).equals(
        expected
      )
      const states = await new InboxProjection(
        f.h.db,
        actor(reader),
        f.clock
      ).requests([request])
      expect(states.get(request.id)?.canAct ?? false).equals(expected)
    }
    await check(true)
    await f.h.db
      .updateTable('users')
      .set({ merged_into: userIdOfGumbo(101) })
      .where('id', '=', sender)
      .execute()
    await check(false)
    await f.h.db
      .updateTable('users')
      .set({ merged_into: userIdOfGumbo(102) })
      .where('id', '=', sender)
      .execute()
    await f.h.db
      .deleteFrom('user_links')
      .where('user_id', '=', guardian)
      .execute()
    await check(false)
    await f.h.db
      .updateTable('users')
      .set({ login_enabled: false })
      .where('id', '=', userIdOfGumbo(103))
      .execute()
    await f.h.db
      .insertInto('memberships')
      .values({
        id: randomUUID(),
        user_id: player,
        team_id: f.teamA,
        role: 'member',
        is_player: true
      })
      .execute()
    await check(true)
    const hold = await f.h.db
      .insertInto('group_requests')
      .values({
        id: randomUUID(),
        kind: 'playerAdd',
        sender_id: userIdOfGumbo(101),
        sender_scope_type: 'team',
        sender_scope_id: f.teamA,
        initiating_team_id: f.teamA,
        terms: JSON.stringify({
          kind: 'playerAdd',
          userId: player,
          teamId: f.teamA,
          mode: 'roster'
        }),
        status: 'applied',
        sent_at: f.clock.now(),
        expires_at: new Date(f.clock.now().getTime() + 86400000)
      })
      .returningAll()
      .executeTakeFirstOrThrow()
    await check(false)
    await f.h.db
      .updateTable('group_requests')
      .set({ status: 'accepted' })
      .where('id', '=', hold.id)
      .execute()
    await check(true)
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: randomUUID(),
        user_id: userIdOfGumbo(106),
        scope_type: 'division',
        scope_id: f.divisionA,
        role: 'admin',
        granted_by: userIdOfGumbo(101)
      })
      .execute()
    await check(true, 106)
    await f.h.db
      .updateTable('system_settings')
      .set({ value: false })
      .where('key', '=', 'creation.hierarchyReady')
      .execute()
    await check(false, 106)
    await check(true)
    await f.h.db
      .updateTable('system_settings')
      .set({ value: true })
      .where('key', '=', 'creation.hierarchyReady')
      .execute()
    await check(true, 106)
  })
  it('matches rejection policy across merged aliases, rejoining, pool games and exact deadlines', async () => {
    const player = userIdOfGumbo(103)
    const alias = userIdOfGumbo(399999)
    const template = await f.h.db
      .selectFrom('users')
      .selectAll()
      .where('id', '=', player)
      .executeTakeFirstOrThrow()
    await f.h.db
      .insertInto('users')
      .values({
        ...template,
        id: alias,
        legacyId: null,
        username: null,
        merged_into: player
      })
      .execute()
    await f.h.db
      .insertInto('user_links')
      .values({
        id: randomUUID(),
        user_id: userIdOfGumbo(101),
        related_user_id: alias,
        kind: 'guardian',
        created_at: f.clock.now()
      })
      .execute()
    for (const variant of [
      'sameTime',
      'later',
      'accepted',
      'pending',
      'otherTeam',
      'otherMode',
      'otherGame',
      'sameGame',
      'rejoined',
      'ownMembership',
      'expired'
    ] as const) {
      const member = randomUUID()
      const pool = variant === 'sameGame' || variant === 'otherGame'
      const terms = {
        kind: 'playerAdd' as const,
        userId: alias,
        teamId: f.teamB,
        mode: pool ? ('pool' as const) : ('roster' as const),
        gameId: pool ? 'game-one' : undefined,
        membershipId: pool ? undefined : member
      }
      const row = await f.h.db
        .insertInto('group_requests')
        .values({
          id: randomUUID(),
          kind: 'playerAdd',
          sender_id: userIdOfGumbo(102),
          sender_scope_type: 'team',
          sender_scope_id: f.teamB,
          terms: JSON.stringify(terms),
          status: 'applied',
          sent_at: new Date(f.clock.now().getTime() - 10000),
          expires_at: new Date(
            f.clock.now().getTime() + (variant === 'expired' ? 0 : 86400000)
          )
        })
        .returningAll()
        .executeTakeFirstOrThrow()
      if (variant === 'rejoined' || variant === 'ownMembership')
        await f.h.db
          .insertInto('memberships')
          .values({
            id: variant === 'rejoined' ? randomUUID() : member,
            user_id: player,
            team_id: f.teamB,
            role: 'member',
            is_player: true
          })
          .execute()
      else if (variant !== 'expired')
        await f.h.db
          .insertInto('group_requests')
          .values({
            id: randomUUID(),
            kind: 'playerAdd',
            sender_id: userIdOfGumbo(102),
            sender_scope_type: 'team',
            sender_scope_id: f.teamB,
            terms: JSON.stringify({
              ...terms,
              userId: player,
              teamId: variant === 'otherTeam' ? f.teamA : f.teamB,
              mode: variant === 'otherMode' ? 'pool' : terms.mode,
              gameId: variant === 'otherGame' ? 'game-two' : terms.gameId
            }),
            status:
              variant === 'pending'
                ? 'pending'
                : variant === 'accepted'
                  ? 'accepted'
                  : 'applied',
            sent_at: new Date(
              row.sent_at.getTime() + (variant === 'sameTime' ? 0 : 1)
            ),
            expires_at: row.expires_at
          })
          .execute()
      const expected =
        variant !== 'expired' &&
        !(await supersededPlayerAdd(f.h.db, row)) &&
        !(await rejoinedSince(f.h.db, row.terms as PlayerAddTerms))
      const state = (
        await new InboxProjection(f.h.db, actor(101), f.clock).requests([row])
      ).get(row.id)
      expect(state?.canReject, variant).equals(expected)
      expect(expected, variant).equals(
        !['later', 'accepted', 'sameGame', 'rejoined', 'expired'].includes(
          variant
        )
      )
      await f.h.db
        .deleteFrom('group_requests')
        .where('kind', '=', 'playerAdd')
        .execute()
      await f.h.db
        .deleteFrom('memberships')
        .where('user_id', '=', player)
        .where('team_id', '=', f.teamB)
        .execute()
    }
  })
  for (const count of [1000, 10000])
    for (const variant of ['applied', 'email', 'guardian'] as const)
      it(`batches ${count} distinct ${variant} candidates excluded from the tab`, async () => {
        const template = await f.h.db
          .selectFrom('users')
          .selectAll()
          .where('id', '=', userIdOfGumbo(103))
          .executeTakeFirstOrThrow()
        const ids: string[] = []
        for (let at = 0; at < count; at += 100) {
          const players = Array.from({ length: 100 }, (_, i) =>
            userIdOfGumbo(300000 + at + i)
          )
          const memberships = players.map(() => randomUUID())
          if (variant !== 'email') {
            await f.h.db
              .insertInto('users')
              .values(
                players.map(id => ({
                  ...template,
                  id,
                  legacyId: null,
                  username: null
                }))
              )
              .execute()
            await f.h.db
              .insertInto('user_links')
              .values(
                players.map(id => ({
                  id: randomUUID(),
                  user_id: userIdOfGumbo(variant === 'applied' ? 101 : 104),
                  related_user_id: id,
                  kind: 'guardian' as const,
                  created_at: f.clock.now()
                }))
              )
              .execute()
            await f.h.db
              .insertInto('memberships')
              .values(
                players.map((id, i) => ({
                  id: memberships[i],
                  user_id: id,
                  team_id: f.teamB,
                  role: 'member' as const,
                  is_player: true
                }))
              )
              .execute()
          }
          const rows = players.map((id, i) => ({
            id: randomUUID(),
            kind:
              variant === 'applied'
                ? ('playerAdd' as const)
                : variant === 'guardian'
                  ? ('guardian' as const)
                  : ('person' as const),
            sender_id: userIdOfGumbo(102),
            sender_scope_type: 'team' as const,
            sender_scope_id: f.teamB,
            terms: JSON.stringify(
              variant === 'applied'
                ? {
                    kind: 'playerAdd',
                    userId: id,
                    teamId: f.teamB,
                    mode: 'roster',
                    membershipId: memberships[i]
                  }
                : variant === 'guardian'
                  ? {
                      kind: 'guardian',
                      playerUserId: id,
                      guardian: { userId: userIdOfGumbo(102) }
                    }
                  : {
                      kind: 'person',
                      scope: { kind: 'team', id: f.teamB },
                      recipientEmail: `${id}@example.test`,
                      recipientUserId: null,
                      admin: false,
                      flags: []
                    }
            ),
            status:
              variant === 'applied'
                ? ('applied' as const)
                : ('pending' as const),
            sent_at: new Date(f.clock.now().getTime() - 200000 - at - i),
            expires_at: new Date(f.clock.now().getTime() + 86400000)
          }))
          await f.h.db.insertInto('group_requests').values(rows).execute()
          if (variant !== 'applied')
            await f.h.db
              .insertInto('group_request_sides')
              .values(
                rows.map((row, i) => ({
                  request_id: row.id,
                  scope_type: 'user' as const,
                  scope_id:
                    variant === 'email'
                      ? `email:${players[i]}@example.test`
                      : players[i]
                }))
              )
              .execute()
          await f.h.db
            .insertInto('notification_events')
            .values(
              rows.map(row => ({
                id: randomUUID(),
                source_type: 'groupRequest',
                source_id: row.id,
                revision: 1,
                metadata: '{}',
                recorded_recipients: [userIdOfGumbo(101)],
                created_at: row.sent_at
              }))
            )
            .execute()
          ids.push(...rows.map(r => r.id))
        }
        if (variant === 'applied' && count === 10000) {
          // Other inboxes must not make every window rescan global history.
          // This forces the recipient and player-identity index paths to face
          // substantial unrelated data as well as the reader's entire prefix.
          await sql`insert into group_requests
            (id, kind, sender_id, sender_scope_type, sender_scope_id, terms, status, sent_at, expires_at)
            select md5('unrelated-request-' || n::text), 'membership', ${userIdOfGumbo(102)},
              'team', ${f.teamB}, '{}'::jsonb, 'accepted', ${f.clock.now()}, ${new Date(f.clock.now().getTime() + 86400000)}
            from generate_series(1, 100000) n`.execute(f.h.db)
          await sql`insert into notification_events
            (id, source_type, source_id, revision, metadata, recorded_recipients, created_at)
            select md5('unrelated-event-' || n::text), 'scheduleChanged', md5('unrelated-source-' || n::text),
              1, '{}'::jsonb, ${[userIdOfGumbo(104)]}::text[], ${f.clock.now()}
            from generate_series(1, 100000) n`.execute(f.h.db)
        }
        const read = measured()
        const options =
          variant === 'applied' ? { history: true } : { sent: true }
        const cold = await read(options, 101, 'cold', count === 10000)
        const result = await read(options, 101, 'warm', count === 10000)
        expect(result.page).deep.equals({
          items: [],
          nextCursor: null,
          hasPending: variant === 'applied'
        })
        expect(result.queries).lessThan((12 * count) / 100 + 100)
        expect(result.worded).equals(0)
        expect(result.maximumWindow).at.most(100)
        if (count === 10000) for (const page of [cold, result]) heldToRows(page)
        // A dismissed notice behind the entire rejectable prefix remains in
        // History, and independently witnessed Pending remains true.
        if (variant === 'applied') {
          const event = await f.h.db
            .selectFrom('notification_events')
            .select('id')
            .where('source_id', '=', ids[0])
            .executeTakeFirstOrThrow()
          await f.h.db
            .insertInto('notification_receipts')
            .values({
              event_id: event.id,
              user_id: userIdOfGumbo(101),
              viewed_at: f.clock.now(),
              dismissed_at: f.clock.now()
            })
            .execute()
          const page = await inbox(
            f.h.db,
            actor(101),
            { history: true },
            f.clock
          )
          expect(page.items.map(row => row.requestId)).deep.equals([ids[0]])
          expect(page.items[0].canReject).equals(true)
          expect(page.hasPending).equals(true)
          expect(page.nextCursor).equals(null)
        } else if (variant === 'guardian') {
          await f.h.db
            .insertInto('user_links')
            .values({
              id: randomUUID(),
              user_id: userIdOfGumbo(101),
              related_user_id: userIdOfGumbo(300000 + count - 1),
              kind: 'guardian',
              created_at: f.clock.now()
            })
            .execute()
          const page = await inbox(f.h.db, actor(101), undefined, f.clock)
          expect(
            page.items.find(row => row.requestId === ids[count - 1])?.canAct
          ).equals(true)
        } else {
          const email = `${userIdOfGumbo(300000 + count - 1)}@example.test`
          await f.h.db
            .insertInto('user_emails')
            .values({
              id: randomUUID(),
              user_id: userIdOfGumbo(101),
              email: email.toUpperCase(),
              verified_at: null
            })
            .execute()
          expect(
            (await hasPendingNotifications(f.h.db, actor(101), f.clock))
              .hasPending
          ).equals(false)
          await f.h.db
            .updateTable('user_emails')
            .set({ verified_at: f.clock.now() })
            .where('user_id', '=', userIdOfGumbo(101))
            .where('email', '=', email.toUpperCase())
            .execute()
          const page = await inbox(f.h.db, actor(101), undefined, f.clock)
          expect(
            page.items.find(row => row.requestId === ids[count - 1])?.canAct
          ).equals(true)
        }
      })
  for (const variant of [
    'guardian',
    'self',
    'standIn',
    'held',
    'inheritedCoach'
  ] as const)
    for (const count of [1000, 10000])
      it(`batches ${count} distinct inaccessible player adds (${variant})`, async () => {
        const reader = ['held', 'inheritedCoach'].includes(variant) ? 106 : 101
        if (variant === 'held' || variant === 'inheritedCoach')
          await f.h.db
            .insertInto('scope_roles')
            .values({
              id: randomUUID(),
              user_id: userIdOfGumbo(reader),
              scope_type: variant === 'held' ? 'team' : 'division',
              scope_id: variant === 'held' ? f.teamA : f.divisionA,
              role: 'coach',
              granted_by: userIdOfGumbo(101)
            })
            .execute()
        const template = await f.h.db
          .selectFrom('users')
          .selectAll()
          .where('id', '=', userIdOfGumbo(103))
          .executeTakeFirstOrThrow()
        const ids: string[] = []
        for (let at = 0; at < count; at += 100) {
          const players = Array.from({ length: 100 }, (_, i) =>
            userIdOfGumbo(200000 + at + i)
          )
          await f.h.db
            .insertInto('users')
            .values(
              players.map(id => ({
                ...template,
                id,
                legacyId: null,
                username: null,
                login_enabled: variant === 'self'
              }))
            )
            .execute()
          // The reader's team used to stand in. A signing-in guardian now has
          // the say, while the original recipients still select every request.
          await f.h.db
            .insertInto('memberships')
            .values(
              players.map(id => ({
                id: randomUUID(),
                user_id: id,
                team_id: variant === 'standIn' ? f.standaloneTeam : f.teamA,
                role: 'member' as const,
                is_player: true
              }))
            )
            .execute()
          if (variant === 'guardian')
            await f.h.db
              .insertInto('user_links')
              .values(
                players.map(id => ({
                  id: randomUUID(),
                  user_id: userIdOfGumbo(104),
                  related_user_id: id,
                  kind: 'guardian' as const,
                  created_at: f.clock.now()
                }))
              )
              .execute()
          const rows = players.map((id, i) => ({
            id: randomUUID(),
            kind: 'playerAdd' as const,
            sender_id: userIdOfGumbo(102),
            sender_scope_type: 'team' as const,
            sender_scope_id: f.teamB,
            terms: JSON.stringify({
              kind: 'playerAdd',
              userId: id,
              teamId: f.teamB,
              mode: 'roster'
            }),
            status: 'pending' as const,
            sent_at: new Date(f.clock.now().getTime() - 200000 - at - i),
            expires_at: new Date(f.clock.now().getTime() + 86400000)
          }))
          await f.h.db.insertInto('group_requests').values(rows).execute()
          if (variant === 'held')
            await f.h.db
              .insertInto('group_requests')
              .values(
                players.map(id => ({
                  id: randomUUID(),
                  kind: 'playerAdd' as const,
                  sender_id: userIdOfGumbo(101),
                  sender_scope_type: 'team' as const,
                  sender_scope_id: f.teamA,
                  initiating_team_id: f.teamA,
                  terms: JSON.stringify({
                    kind: 'playerAdd',
                    userId: id,
                    teamId: f.teamA,
                    mode: 'roster'
                  }),
                  status: 'applied' as const,
                  sent_at: new Date(f.clock.now().getTime() - 300000),
                  expires_at: new Date(f.clock.now().getTime() + 86400000)
                }))
              )
              .execute()

          await f.h.db
            .insertInto('notification_events')
            .values(
              rows.map(row => ({
                id: randomUUID(),
                source_type: 'groupRequest',
                source_id: row.id,
                revision: 1,
                metadata: '{}',
                recorded_recipients: [userIdOfGumbo(reader)],
                created_at: row.sent_at
              }))
            )
            .execute()
          ids.push(...rows.map(row => row.id))
        }
        const read = measured()
        for (const options of [{ sent: true }, { history: true }]) {
          const cold = await read(options, reader, 'cold', count === 10000)
          const result = await read(options, reader, 'warm', count === 10000)
          expect(result.page).deep.equals({
            items: [],
            nextCursor: null,
            hasPending: false
          })
          // At most 16 reads per 100-row window plus read setup, never per-player
          // identity/guardian queries. History must independently scan Pending.
          expect(result.queries).lessThan((16 * count) / 100 + 100)
          expect(result.classified).equals(
            variant === 'held'
              ? 3 * count
              : 'sent' in options
                ? 2 * count
                : count
          )
          if (count === 10000)
            for (const page of [cold, result]) heldToRows(page)
        }
        if (variant === 'held') return
        // An accessible request at the very end must still be found by Pending
        // existence on an empty History page, without trusting recorded access.
        await f.h.db
          .deleteFrom('user_links')
          .where('related_user_id', '=', userIdOfGumbo(200000 + count - 1))
          .execute()
        await f.h.db
          .insertInto('user_links')
          .values({
            id: randomUUID(),
            user_id: userIdOfGumbo(reader),
            related_user_id: userIdOfGumbo(200000 + count - 1),
            kind: 'guardian',
            created_at: f.clock.now()
          })
          .execute()
        const history = await inbox(
          f.h.db,
          actor(reader),
          { history: true },
          f.clock
        )
        expect(history).deep.equals({
          items: [],
          nextCursor: null,
          hasPending: true
        })
        const pending = await inbox(f.h.db, actor(reader), undefined, f.clock)
        expect(pending.items.map(row => row.requestId)).deep.equals([
          ids[count - 1]
        ])
        expect(pending.items[0].canAct).equals(true)
        if (variant !== 'guardian') return
        // With the guardian removed the original stand-in rule applies again.
        await f.h.db
          .deleteFrom('user_links')
          .where('related_user_id', '=', userIdOfGumbo(200000 + count - 1))
          .execute()
        const standIn = await inbox(f.h.db, actor(reader), undefined, f.clock)
        expect(standIn.items.map(row => row.requestId)).deep.equals([
          ids[count - 1]
        ])
        expect(standIn.items[0].canAct).equals(true)
      })
  for (const count of [1000, 10000])
    it(`batches History eligibility for ${count} distinct guarded players and sees guardian revocation`, async () => {
      const template = await f.h.db
        .selectFrom('users')
        .selectAll()
        .where('id', '=', userIdOfGumbo(103))
        .executeTakeFirstOrThrow()
      for (let at = 0; at < count; at += 100) {
        const players = Array.from({ length: 100 }, (_, i) =>
          userIdOfGumbo(100000 + at + i)
        )
        await f.h.db
          .insertInto('users')
          .values(
            players.map(id => ({
              ...template,
              id,
              legacyId: null,
              username: null
            }))
          )
          .execute()
        await f.h.db
          .insertInto('user_links')
          .values(
            players.map(id => ({
              id: randomUUID(),
              user_id: userIdOfGumbo(104),
              related_user_id: id,
              kind: 'guardian' as const,
              created_at: f.clock.now()
            }))
          )
          .execute()
        const rows = players.map(id => ({
          id: randomUUID(),
          kind: 'guardian' as const,
          sender_id: userIdOfGumbo(102),
          sender_scope_type: null,
          sender_scope_id: null,
          terms: JSON.stringify({
            kind: 'guardian',
            playerUserId: id,
            guardian: { userId: userIdOfGumbo(104) }
          }),
          status: 'accepted' as const,
          sent_at: new Date(f.clock.now().getTime() - 200000),
          expires_at: f.clock.now()
        }))
        await f.h.db.insertInto('group_requests').values(rows).execute()
        await f.h.db
          .insertInto('group_request_sides')
          .values(
            rows.map(row => ({
              request_id: row.id,
              scope_type: 'team' as const,
              scope_id: f.teamA
            }))
          )
          .execute()
      }
      const visible = await requests(1, 'accepted')
      const read = measured()
      const cold = await read({ history: true }, 101, 'cold', count === 10000)
      const result = await read({ history: true }, 101, 'warm', count === 10000)
      expect(result.page.items.map(row => row.requestId)).deep.equals(visible)
      expect(result.page).include({ nextCursor: null, hasPending: false })
      expect(result.queries).lessThan(1300)
      if (count === 10000) for (const page of [cold, result]) heldToRows(page)
      await f.h.db
        .updateTable('users')
        .set({ disabled_at: f.clock.now() })
        .where('id', '=', userIdOfGumbo(104))
        .execute()
      const changed = await inbox(
        f.h.db,
        actor(101),
        { history: true, limit: 1 },
        f.clock
      )
      expect(changed.items[0].type).equals('guardian')
      expect(changed.items[0].requestId).not.equals(visible[0])
      expect(changed.nextCursor).not.equals(null)
    })
})
