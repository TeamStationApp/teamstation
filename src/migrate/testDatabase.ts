/**
 * The cluster every database test makes its scratch databases on:
 * `TS_TEST_DATABASE_URL` when it is set, and otherwise localhost:5433, the
 * local Postgres 18 cluster, never the older server on 5432 beside it.
 * `requirePostgres18.js` runs under plain Node before the tests, so it keeps
 * the one other copy of this rule.
 */
import { createHash } from 'node:crypto'
import { hostname } from 'node:os'

import { Client, Pool } from 'pg'

<<<<<<< origin/develop
import { migration156SeasonsToDivisions } from './migrations/156seasonsToDivisions'
import { migration157ThinSeasons } from './migrations/157thinSeasons'
import { migration158SeasonPlayers } from './migrations/158seasonPlayers'
import { migration159SeasonDraftsAssessments } from './migrations/159seasonDraftsAssessments'
=======
import { migration143SeasonsToDivisions } from './migrations/143seasonsToDivisions'
import { migration144ThinSeasons } from './migrations/144thinSeasons'
import { migration145PracticeWindows } from './migrations/145practiceWindows'
import { migration146FieldRanks } from './migrations/146fieldRanks'
import { migration147CrossSchedule } from './migrations/147crossSchedule'
import { migration148CrossDivisionGames } from './migrations/148crossDivisionGames'
import { migration149ScheduleIndexes } from './migrations/149scheduleIndexes'
>>>>>>> paul/schedulingImprovements
import type { Migration } from './runner'
import { migrateUp } from './runner'

export const testDatabaseUrl =
  process.env.TS_TEST_DATABASE_URL ?? 'postgres://localhost:5433/postgres'

/**
 * Today's read code on an older schema: what a test of an old migration needs
 * to read its result as the server does. That code reads the division tables
 * 156 renamed, so each it reads is a view of its season table here.
 */
export async function addPlayerNamePrivacy(pool: Pool): Promise<void> {
  await pool.query(`
    alter table leagues add column player_name_privacy text;
    alter table seasons add column player_name_privacy text;
    alter table teams add column player_name_privacy text;
    create view divisions as select * from seasons;
    create view division_team_parents as
      select season_id as division_id, team_id, created_at
      from season_team_parents`)
}

/**
<<<<<<< origin/develop
 * Runs `fn` with 157's thin seasons and 156's renames undone, for a test that
 * replays an older migration's own SQL on the full schema: that SQL meets the
 * season tables it was written for, and every row goes back through 156 and
 * 157 afterwards, each division in no season. 157 goes first, since 156's
 * `down` names its divisions `seasons`, and 159 and 158 before 157, whose
 * seasons their rows name: 158's table comes back empty. `run` executes one SQL text on the
 * test's connection or transaction.
=======
 * Runs `fn` with 149's indexes, 148's games between divisions, 147's cross
 * schedule, 146's field ranks, 145's practice windows, 144's thin seasons and
 * 143's renames undone, for a test that replays an older migration's own SQL
 * on the full schema: that SQL meets the season tables it was written for, and every row
 * goes back through 143 to 149 afterwards, which wraps its league divisions
 * in seasons again. 149 to 146 go first, so a table that SQL makes anew
 * gets its columns back, then 145, since 143's `down` renames what it
 * dropped, and then 144, since that `down` names its divisions `seasons`.
 * `run` executes one SQL text on the test's connection or transaction.
>>>>>>> paul/schedulingImprovements
 */
export async function withSeasonNames<T>(
  run: (text: string) => Promise<unknown>,
  fn: () => Promise<T>
): Promise<T> {
<<<<<<< origin/develop
  await run(migration159SeasonDraftsAssessments.down)
  await run(migration158SeasonPlayers.down)
  await run(migration157ThinSeasons.down)
  await run(migration156SeasonsToDivisions.down)
  try {
    return await fn()
  } finally {
    await run(migration156SeasonsToDivisions.up)
    await run(migration157ThinSeasons.up)
    await run(migration158SeasonPlayers.up)
    await run(migration159SeasonDraftsAssessments.up)
=======
  await run(migration149ScheduleIndexes.down)
  await run(migration148CrossDivisionGames.down)
  await run(migration147CrossSchedule.down)
  await run(migration146FieldRanks.down)
  await run(migration145PracticeWindows.down)
  await run(migration144ThinSeasons.down)
  await run(migration143SeasonsToDivisions.down)
  try {
    return await fn()
  } finally {
    await run(migration143SeasonsToDivisions.up)
    await run(migration144ThinSeasons.up)
    await run(migration145PracticeWindows.up)
    await run(migration146FieldRanks.up)
    await run(migration147CrossSchedule.up)
    await run(migration148CrossDivisionGames.up)
    await run(migration149ScheduleIndexes.up)
>>>>>>> paul/schedulingImprovements
  }
}

/** Waits for graceful client shutdown; never terminates a leaked test session. */
export async function dropScratchDatabase(
  admin: Pool,
  name: string,
  options: { timeoutMs?: number; onWait?: (sessions: number) => void } = {}
): Promise<void> {
  if (!/^teamstation_[a-z0-9_]+$/.test(name))
    throw new Error('Expected a generated scratch database name')
  await waitForNoSessions(admin, name, options)
  // Pool.end can resolve before the socket's end/remove acknowledgement.
  // A normal DROP now succeeds without killing an ending client.
  await admin.query(`drop database if exists "${name}"`)
}

/**
 * Waits until database `name` has no client session, and fails once
 * `timeoutMs` (5 s) passes with one still open: a test that leaked a client
 * fails in its own hook, not later in another test's. Only client backends
 * count: DROP DATABASE and CREATE DATABASE … TEMPLATE end an autovacuum
 * worker in the database themselves, and a freshly filled harness database
 * is just the one autovacuum picks.
 */
export async function waitForNoSessions(
  admin: Pool,
  name: string,
  options: { timeoutMs?: number; onWait?: (sessions: number) => void } = {}
): Promise<void> {
  const deadline = Date.now() + (options.timeoutMs ?? 5000)
  for (;;) {
    const result = await admin.query<{ sessions: number }>(
      `select count(*)::int as sessions from pg_stat_activity
        where datname = $1 and backend_type = 'client backend'`,
      [name]
    )
    const sessions = result.rows[0].sessions
    if (sessions === 0) return
    if (Date.now() >= deadline)
      throw new Error('Scratch database still has open sessions')
    options.onWait?.(sessions)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

/** The URL of database `name` on the test cluster. */
export function testDatabaseUrlOf(name: string): string {
  return testDatabaseUrl.replace(/\/[^/]*$/, `/${name}`)
}

const TEMPLATE_PREFIX = 'teamstation_template_'
/** This host's mark in the names of the databases a test process owns. */
export const host = createHash('sha256')
  .update(hostname())
  .digest('hex')
  .slice(0, 6)
const templates = new Map<string, Promise<string>>()
/** Numbers this process's templates; never reused, even after a failure. */
let templatesMade = 0

/**
 * Creates database `name` on the test cluster already migrated through
 * `schema`. The first call in a process for a schema migrates a template
 * database; every call after it copies that template, which takes a fraction
 * of the time the migrations do, so a fixture can afford a database per test.
 */
export async function createMigratedDatabase(
  admin: Pool,
  name: string,
  schema: Migration[]
): Promise<void> {
  const template = await templateFor(admin, schema)
  // WAL_LOG, Postgres's default, copies through the WAL. FILE_COPY forces two
  // checkpoints of the whole cluster for each copy, and on a cluster the other
  // test workers keep busy each one takes seconds: a copy of the migrated
  // schema took 6 s there (15 s at worst) against WAL_LOG's 0.35 s, and 0.11 s
  // against 0.08 s on an idle one.
  await admin.query(`create database ${name} template ${template}`)
  // A copy holds its template's rows, the roster cache's epoch among them, as
  // a restored database does. Like one, it gets an epoch of its own
  // (`roster-cache-epoch`), or two copies would read each other's cache.
  const copy = new Pool({ connectionString: testDatabaseUrlOf(name), max: 1 })
  try {
    await copy.query(
      `do $$ begin
        if to_regclass('roster_cache_epoch') is not null then
          update roster_cache_epoch set epoch = gen_random_uuid()::text;
        end if;
      end $$`
    )
  } finally {
    await copy.end()
  }
}

async function templateFor(admin: Pool, schema: Migration[]): Promise<string> {
  const key = schemaKey(schema)
  let template = templates.get(key)
  if (template == null) {
    template = makeTemplate(admin, templatesMade++, schema)
    templates.set(key, template)
    template.catch(() => templates.delete(key))
  }
  return await template
}

/**
 * The schema in full: every migration's name, SQL and steps. Two schemas share
 * a template only when all of it is the same.
 */
function schemaKey(schema: Migration[]): string {
  return JSON.stringify(
    schema.map(migration => [
      migration.name,
      migration.up,
      migration.down,
      migration.steps?.toString() ?? ''
    ])
  )
}

/**
 * Templates are named for this host and process, so parallel test workers
 * never copy one another's half-built template, and one left by a process
 * that has since exited is found and dropped by the next run on this host.
 */
async function makeTemplate(
  admin: Pool,
  index: number,
  schema: Migration[]
): Promise<string> {
  await dropOrphanTemplates(admin)
  const name = `${TEMPLATE_PREFIX}${index}_${host}_${process.pid}`
  // A recycled pid can find its predecessor's template.
  await admin.query(`drop database if exists ${name}`)
  await admin.query(`create database ${name}`)
  const pool = new Pool({ connectionString: testDatabaseUrlOf(name) })
  try {
    await migrateUp(pool, schema)
  } finally {
    await pool.end()
  }
  // A template with a session still open cannot be copied.
  await waitForNoSessions(admin, name)
  return name
}

async function dropOrphanTemplates(admin: Pool): Promise<void> {
  // Every test process that has exited leaves its templates here.
  await dropDatabases(admin, await orphans(admin, TEMPLATE_PREFIX))
}

/**
 * The databases starting with `prefix` that a process on this host made and
 * that process has since exited: each name ends `_<host>_<pid>`. Only a name
 * a test could have generated (`[a-z0-9_]`) is one: the drops put the name in
 * their SQL as it is.
 */
export async function orphans(admin: Pool, prefix: string): Promise<string[]> {
  const { rows } = await admin.query<{ datname: string }>(
    'select datname from pg_database where starts_with(datname, $1)',
    [prefix]
  )
  return rows
    .map(row => row.datname)
    .filter(datname => {
      const match = /^[a-z0-9_]+_([0-9a-f]{6})_(\d+)$/.exec(datname)
      return match?.[1] === host && !processIsAlive(Number(match[2]))
    })
}

/**
 * Drops these databases, terminating their sessions, a few at a time. Each
 * DROP DATABASE waits for a checkpoint of its own, and on a cluster the other
 * test workers keep busy one takes seconds: one after another, a dozen drops
 * outlasted a 30 s hook. Asked for together, they wait on the same few
 * checkpoints, and a few at a time leave the cluster's connections to the
 * other workers.
 */
export async function dropDatabases(
  admin: Pool,
  names: readonly string[],
  atOnce = 8,
  failed?: (name: string, error: unknown) => void
): Promise<void> {
  const queue = [...names]
  await Promise.all(
    Array.from({ length: Math.min(atOnce, queue.length) }, async () => {
      await dropEach(admin, queue, failed)
    })
  )
}

/**
 * Drops the queue's names one after another until it is empty; `failed`, when
 * given, takes a failed drop and the loop goes on.
 */
async function dropEach(
  admin: Pool,
  queue: string[],
  failed?: (name: string, error: unknown) => void
): Promise<void> {
  for (let name = queue.shift(); name != null; name = queue.shift()) {
    try {
      await admin.query(`drop database if exists ${name} with (force)`)
    } catch (error) {
      if (failed == null) throw error
      failed(name, error)
    }
  }
}

/** At most this many of the queue's drops run at once in one process. */
const DROPS_AT_ONCE = 8
const dropQueue: string[] = []
/** The queue's admin pool and the drops running on it, while it is open. */
let draining: { admin: Pool; running: number; ended: () => void } | undefined
let drained: Promise<void> = Promise.resolve()

/**
 * Drops database `name` later, without anyone waiting for it: a DROP
 * DATABASE waits for a checkpoint of its own, which on a busy cluster takes
 * seconds, and a test's hook must not wait for that. The queue drops through
 * `dropDatabases`' loop, at most `DROPS_AT_ONCE` at a time, on one admin pool
 * it ends when it empties and opens again for the next name. A failed drop is
 * logged with its name; the next process's orphan sweep finds the database
 * again, as it finds one this process exited before dropping.
 */
export function dropLater(name: string): void {
  dropQueue.push(name)
  if (draining == null) {
    let ended = (): void => {}
    const done = new Promise<void>(resolve => {
      ended = resolve
    })
    drained = Promise.all([drained, done]).then(() => {})
    draining = {
      admin: new Pool({
        connectionString: testDatabaseUrl,
        max: DROPS_AT_ONCE
      }),
      running: 0,
      ended
    }
  }
  if (draining.running === DROPS_AT_ONCE) return
  draining.running++
  // drainDrops logs its failures and never rejects.
  drainDrops(draining).catch(() => {})
}

async function drainDrops(run: NonNullable<typeof draining>): Promise<void> {
  do
    await dropEach(run.admin, dropQueue, (name, error) => {
      console.error(
        `test database ${name} was not dropped: ${(error as Error).message}`
      )
    })
  while (dropQueue.length > 0)
  // Checked and counted in one turn: a name queued after this finds the
  // drops still running, or none and a new pool.
  if (--run.running > 0) return
  if (draining === run) draining = undefined
  try {
    await run.admin.end()
  } finally {
    run.ended()
  }
}

const HARNESS_PREFIX = 'account_test_'
let harnessSweep: Promise<void> | undefined

/**
 * Drops every account harness database a process on this host left when it
 * exited, once per process: the first call starts the sweep and every later
 * one waits for that one.
 */
export async function sweepOrphanHarnesses(): Promise<void> {
  harnessSweep ??= sweepOrphans(HARNESS_PREFIX)
  await harnessSweep
}

/**
 * Drops every orphan starting with `prefix`, `DROPS_AT_ONCE` at a time; never
 * throws. The test processes that start together on a host would each find
 * the same orphans and drop them at once, so one sweeps at a time: each holds
 * an advisory lock on the cluster, named for the prefix and the host, from
 * reading the orphans until its drops end, and the next reads only the
 * orphans still left. A process that exits mid-sweep releases the lock with
 * its session.
 */
export async function sweepOrphans(prefix: string): Promise<void> {
  const lock = new Client({ connectionString: testDatabaseUrl })
  const admin = new Pool({
    connectionString: testDatabaseUrl,
    max: DROPS_AT_ONCE
  })
  try {
    await lock.connect()
    await lock.query('select pg_advisory_lock(hashtext($1))', [prefix + host])
    await dropDatabases(
      admin,
      await orphans(admin, prefix),
      DROPS_AT_ONCE,
      (name, error) => {
        console.error(
          `test database ${name} was not dropped: ${(error as Error).message}`
        )
      }
    )
  } catch (error) {
    console.error(
      `orphan ${prefix} databases were not swept: ${(error as Error).message}`
    )
  } finally {
    await lock.end().catch(() => {})
    await admin.end()
  }
}

/**
 * Resolves once every queued drop has run and the queue's pool is ended, and
 * this process's harness sweep, if it started one, has ended.
 */
export async function dropsDone(): Promise<void> {
  await Promise.all([drained, harnessSweep])
}

/**
 * Resolves once every queued drop has run and the queue's pool is ended; a
 * harness sweep still running is not waited for.
 */
export async function queueDrained(): Promise<void> {
  await drained
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}
