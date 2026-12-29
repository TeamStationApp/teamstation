import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'
import { Pool } from 'pg'

import type { Migration } from './runner'
import { host, orphans, testDatabaseUrl } from './testDatabase'
import { WARM_PREFIX, warmTestDatabase } from './warmTestDatabase'

const run = promisify(execFile)

/** The error `promise` rejects with; it fails when the promise resolves. */
const errorOf = async (promise: Promise<unknown>): Promise<Error> => {
  let error: unknown
  try {
    await promise
  } catch (caught) {
    error = caught
  }
  expect(error).instanceOf(Error)
  return error as Error
}

describe('warming the test cluster', function () {
  this.timeout(60000)
  let admin: Pool
  /** The warm databases this process has on the cluster now. */
  const own = async (): Promise<string[]> =>
    (
      await admin.query<{ datname: string }>(
        `select datname from pg_database
          where starts_with(datname, $1) and datname like $2`,
        [WARM_PREFIX, `%\\_${host}\\_${process.pid}`]
      )
    ).rows.map(row => row.datname)
  /** A schema whose step looks at the cluster while its database exists. */
  const looking = (look: () => Promise<void>): Migration[] => [
    {
      name: '001look',
      up: 'create table looked (id int)',
      down: 'drop table looked',
      steps: look
    }
  ]

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    try {
      await admin.query('select 1')
    } catch {
      await admin.end()
      this.skip()
    }
    // A run killed while its database was marked as a template (below) left
    // one that no sweep can drop.
    for (const name of await orphans(admin, WARM_PREFIX))
      // Another run may have dropped it since it was listed.
      await admin
        .query(`alter database ${name} is_template false`)
        .catch(() => {})
  })
  after(async function () {
    if (!admin.ended) await admin.end()
  })

  it('migrates a database of its own, and drops it', async () => {
    let during: string[] = []
    const ms = await warmTestDatabase(
      testDatabaseUrl,
      looking(async () => {
        during = await own()
      })
    )
    expect(ms).greaterThan(0)
    expect(during).lengthOf(1)
    expect(await own()).deep.equals([])
  })

  it('makes two at once without their meeting', async () => {
    const seen: string[][] = []
    let bothHere = (): void => {}
    const both = new Promise<void>(resolve => {
      bothHere = resolve
    })
    let here = 0
    const schema = looking(async () => {
      if (++here === 2) bothHere()
      await both
      seen.push(await own())
    })
    await Promise.all([
      warmTestDatabase(testDatabaseUrl, schema),
      warmTestDatabase(testDatabaseUrl, schema)
    ])
    expect(Math.max(...seen.map(names => new Set(names).size))).equals(2)
    expect(await own()).deep.equals([])
  })

  it('fails with a broken migration’s own error, and still drops its database', async () => {
    const error = await errorOf(
      warmTestDatabase(testDatabaseUrl, [
        { name: '001broken', up: 'select * from no_such_table', down: '' }
      ])
    )
    expect(error.message).includes('001broken')
    expect(error.message).includes('relation "no_such_table" does not exist')
    expect(await own()).deep.equals([])
  })

  it('keeps a migration’s error when the drop fails too, and logs the drop', async () => {
    const logged: unknown[][] = []
    const log = console.error
    console.error = (...line: unknown[]) => {
      logged.push(line)
    }
    let name = ''
    try {
      const error = await errorOf(
        warmTestDatabase(
          testDatabaseUrl,
          looking(async () => {
            ;[name] = await own()
            // Postgres refuses to drop a database marked as a template.
            await admin.query(`alter database ${name} is_template true`)
            throw new Error('the migration broke')
          })
        )
      )
      expect(error.message).includes('the migration broke')
      // Only this case's lines: a sweep in the background logs its own.
      const ours = logged.filter(line => String(line[0]).includes(name))
      expect(ours).lengthOf(1)
      expect(ours[0][0]).equals(`Could not drop ${name}:`)
      expect(String(ours[0][1])).includes('cannot drop a template database')
    } finally {
      console.error = log
      if (name !== '') {
        await admin.query(`alter database ${name} is_template false`)
        await admin.query(`drop database ${name}`)
      }
    }
  })

  it('drops what a run that was killed left on the cluster', async () => {
    // A process that has exited: its number ends the name it left.
    const gone = await run(process.execPath, ['-p', 'process.pid'])
    const left = `${WARM_PREFIX}killed_${host}_${gone.stdout.trim()}`
    await admin.query(`create database ${left}`)
    await warmTestDatabase(testDatabaseUrl, [])
    const { rows } = await admin.query(
      'select datname from pg_database where datname = $1',
      [left]
    )
    expect(rows).deep.equals([])
  })

  it('fails as a command with the database’s own error when it cannot make one', async () => {
    const url = new URL(testDatabaseUrl)
    url.pathname = '/teamstation_no_such_database'
    const failed = (await errorOf(
      run(
        process.execPath,
        ['-r', 'sucrase/register', 'src/migrate/warmTestDatabase.ts'],
        { env: { ...process.env, TS_TEST_DATABASE_URL: url.href } }
      )
    )) as Error & { code: number; stderr: string }
    expect(failed.code).equals(1)
    expect(failed.stderr).includes('The test database could not be warmed')
    expect(failed.stderr).includes(
      'database "teamstation_no_such_database" does not exist'
    )
  })

  it('stops the integration tier before any group when it fails', async () => {
    const url = new URL(testDatabaseUrl)
    url.pathname = '/teamstation_no_such_database'
    const failed = (await errorOf(
      run(
        process.execPath,
        ['scripts/run-unit-tests.mjs', '--tier', 'integration'],
        // A runner that goes on builds bundles and starts groups: end it.
        {
          env: { ...process.env, TS_TEST_DATABASE_URL: url.href },
          timeout: 50000
        }
      )
    )) as Error & { code: number; stdout: string; stderr: string }
    expect(failed.code).equals(1)
    expect(failed.stderr).includes(
      'database "teamstation_no_such_database" does not exist'
    )
    // Not a bundle built, nor a group's `── <group>, <n> s`.
    expect(failed.stdout).equals('')
  })

  it('says as a command how long the whole schema took', async () => {
    const { stdout } = await run(process.execPath, [
      '-r',
      'sucrase/register',
      'src/migrate/warmTestDatabase.ts'
    ])
    expect(stdout).matches(/^test database warmed in \d+\.\d s$/m)
  })
})
