/**
 * Makes one fully migrated database on the test cluster and drops it again,
 * before any test's clock starts:
 *
 *     node -r sucrase/register src/migrate/warmTestDatabase.ts
 *
 * The first database made on a machine reads about a thousand pieces of
 * Postgres's own files from disk, and every one after it next to nothing. On
 * a slow disk those reads take half a minute and more: made by the first test
 * that needs a database, they ran that test out of its time.
 *
 * The integration tier runs it before its first group (`tierOptions`). Run it
 * before one integration file on a new machine too, and then
 * `sweepTestTemplates.ts`: a run that was stopped midway leaves its templates,
 * and the first test to make one would drop them on its own time.
 */
import { randomBytes } from 'node:crypto'

import { Pool } from 'pg'

import { migrations } from './migrations'
import type { Migration } from './runner'
import { migrateUp } from './runner'
import {
  dropDatabases,
  dropScratchDatabase,
  host,
  orphans,
  testDatabaseUrl
} from './testDatabase'

/** The start of the name of every database this makes. */
export const WARM_PREFIX = 'teamstation_warm_'

/**
 * Resolves with the milliseconds it took. It rejects with the database's own
 * error when the database cannot be made or a migration fails; what it made
 * is dropped either way, and a drop that fails is logged, never put in that
 * error's place. Its name is its own, so two runs on one cluster never meet;
 * one a killed run left is dropped by the next run on this host.
 */
export async function warmTestDatabase(
  connectionString: string = testDatabaseUrl,
  schema: Migration[] = migrations
): Promise<number> {
  const startedAt = performance.now()
  const name = `${WARM_PREFIX}${randomBytes(4).toString('hex')}_${host}_${process.pid}`
  const url = new URL(connectionString)
  url.pathname = `/${name}`
  const admin = new Pool({ connectionString, max: 1 })
  const left = (database: string, error: unknown): void => {
    console.error(`Could not drop ${database}:`, error)
  }
  try {
    await dropDatabases(admin, await orphans(admin, WARM_PREFIX), 1, left)
    await admin.query(`create database ${name}`)
    const pool = new Pool({ connectionString: url.href })
    try {
      await migrateUp(pool, schema)
    } finally {
      await pool.end()
      // The pool ends before Postgres has closed its sessions, and a forced
      // drop would end this process with them.
      await dropScratchDatabase(admin, name, { timeoutMs: 60000 }).catch(
        (error: unknown) => {
          left(name, error)
        }
      )
    }
  } finally {
    await admin.end()
  }
  return performance.now() - startedAt
}

if (require.main === module)
  warmTestDatabase().then(
    ms => {
      console.log(`test database warmed in ${(ms / 1000).toFixed(1)} s`)
    },
    (error: unknown) => {
      console.error('The test database could not be warmed:', error)
      process.exitCode = 1
    }
  )
