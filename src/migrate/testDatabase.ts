/**
 * The cluster every database test makes its scratch databases on:
 * `TS_TEST_DATABASE_URL` when it is set, and otherwise localhost:5433, the
 * local Postgres 18 cluster, never the older server on 5432 beside it.
 * `requirePostgres18.js` runs under plain Node before the tests, so it keeps
 * the one other copy of this rule.
 */
import { createHash } from 'node:crypto'
import { hostname } from 'node:os'

import { Pool } from 'pg'

import { migration143SeasonsToDivisions } from './migrations/143seasonsToDivisions'
import { migration144ThinSeasons } from './migrations/144thinSeasons'
import { migration145PracticeWindows } from './migrations/145practiceWindows'
import { migration146FieldRanks } from './migrations/146fieldRanks'
import { migration147CrossSchedule } from './migrations/147crossSchedule'
import { migration148CrossDivisionGames } from './migrations/148crossDivisionGames'
import { migration149ScheduleIndexes } from './migrations/149scheduleIndexes'
import type { Migration } from './runner'
import { migrateUp } from './runner'

export const testDatabaseUrl =
  process.env.TS_TEST_DATABASE_URL ?? 'postgres://localhost:5433/postgres'

/**
 * Today's read code on an older schema: what a test of an old migration needs
 * to read its result as the server does. That code reads the division tables
 * 143 renamed, so each it reads is a view of its season table here.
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
 * Runs `fn` with 149's indexes, 148's games between divisions, 147's cross
 * schedule, 146's field ranks, 145's practice windows, 144's thin seasons and
 * 143's renames undone, for a test that replays an older migration's own SQL
 * on the full schema: that SQL meets the season tables it was written for, and every row
 * goes back through 143 to 149 afterwards, which wraps its league divisions
 * in seasons again. 149 to 146 go first, so a table that SQL makes anew
 * gets its columns back, then 145, since 143's `down` renames what it
 * dropped, and then 144, since that `down` names its divisions `seasons`.
 * `run` executes one SQL text on the test's connection or transaction.
 */
export async function withSeasonNames<T>(
  run: (text: string) => Promise<unknown>,
  fn: () => Promise<T>
): Promise<T> {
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

async function waitForNoSessions(
  admin: Pool,
  name: string,
  options: { timeoutMs?: number; onWait?: (sessions: number) => void } = {}
): Promise<void> {
  const deadline = Date.now() + (options.timeoutMs ?? 5000)
  for (;;) {
    const result = await admin.query<{ sessions: number }>(
      'select count(*)::int as sessions from pg_stat_activity where datname=$1',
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
const host = createHash('sha256').update(hostname()).digest('hex').slice(0, 6)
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
  const { rows } = await admin.query<{ datname: string }>(
    'select datname from pg_database where starts_with(datname, $1)',
    [TEMPLATE_PREFIX]
  )
  const orphans = rows
    .map(row => row.datname)
    .filter(datname => {
      const match = /_([0-9a-f]{6})_(\d+)$/.exec(datname)
      return match?.[1] === host && !processIsAlive(Number(match[2]))
    })
  // Every test process that has exited leaves its templates here.
  await dropDatabases(admin, orphans)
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
  atOnce = 8
): Promise<void> {
  const queue = [...names]
  await Promise.all(
    Array.from({ length: Math.min(atOnce, queue.length) }, async () => {
      for (let name = queue.shift(); name != null; name = queue.shift())
        await admin.query(`drop database if exists ${name} with (force)`)
    })
  )
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}
