import { execFile, execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { promisify } from 'node:util'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'
import { Client, Pool } from 'pg'

import { SWEEP_TEMPLATES } from '../../scripts/testTiers.mjs'
import type { Migration } from './runner'
import {
  createMigratedDatabase,
  dropDatabases,
  dropLater,
  host,
  queueDrained,
  sweepOrphans,
  testDatabaseUrl,
  testDatabaseUrlOf
} from './testDatabase'

/**
 * Watches the drops of the databases `ours` names that a pool sends while
 * `run` runs: how many ran at once at most, and the pool each ran on. The
 * patch is process-wide, so a drop of any other database (this process's
 * harness sweep, another file's queued drop) is passed through uncounted.
 */
async function watchDrops(
  ours: (sql: string) => boolean,
  run: () => Promise<void>
): Promise<{ most: number; pools: Pool[] }> {
  const query = Reflect.get(Pool.prototype, 'query') as (
    this: Pool,
    ...args: unknown[]
  ) => Promise<unknown>
  let now = 0
  let most = 0
  const pools: Pool[] = []
  const watched = async function (
    this: Pool,
    ...args: unknown[]
  ): Promise<unknown> {
    const text = String(args[0])
    if (!text.startsWith('drop database') || !ours(text))
      return await query.apply(this, args)
    pools.push(this)
    most = Math.max(most, ++now)
    try {
      return await query.apply(this, args)
    } finally {
      now--
    }
  }
  Reflect.set(Pool.prototype, 'query', watched)
  try {
    await run()
  } finally {
    Reflect.set(Pool.prototype, 'query', query)
  }
  return { most, pools }
}

describe('migrated scratch databases from a template', function () {
  this.timeout(30000)
  let admin: Pool
  const run = `${Date.now()}_${randomBytes(3).toString('hex')}`
  const made: string[] = []
  const schema = (label: string): Migration[] => [
    {
      name: `001demo_${run}_${label}`,
      up: 'create table demo_rows (id int primary key, label text)',
      down: 'drop table demo_rows'
    },
    {
      name: `002demo_${run}_${label}`,
      up: "insert into demo_rows values (1, 'seeded')",
      down: 'delete from demo_rows'
    }
  ]
  const databases = async (pattern: string): Promise<string[]> =>
    (
      await admin.query<{ datname: string }>(
        'select datname from pg_database where datname like $1 order by 1',
        [pattern]
      )
    ).rows.map(row => row.datname)
  const ownTemplates = async (): Promise<string[]> =>
    await databases(`teamstation\\_template\\_%\\_${process.pid}`)
  const create = async (
    label: string,
    migrations: Migration[]
  ): Promise<string> => {
    const name = `teamstation_tpltest_${run}_${label.toLowerCase()}`
    const existing = new Set(await ownTemplates())
    await createMigratedDatabase(admin, name, migrations)
    // Only the templates these tests made: later files share the others.
    for (const template of await ownTemplates())
      if (!existing.has(template)) made.push(template)
    made.push(name)
    return name
  }
  const read = async (
    name: string
  ): Promise<{ rows: unknown[]; applied: string[] }> => {
    const client = new Client({ connectionString: testDatabaseUrlOf(name) })
    await client.connect()
    try {
      const rows = (await client.query('select id, label from demo_rows')).rows
      const applied = (
        await client.query<{ name: string }>(
          'select name from schema_migrations order by name'
        )
      ).rows.map(row => row.name)
      return { rows, applied }
    } finally {
      await client.end()
    }
  }

  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    try {
      await admin.query('select 1')
    } catch {
      await admin.end()
      this.skip()
    }
  })
  after(async function () {
    if (admin.ended) return
    await dropDatabases(admin, made)
    await admin.end()
  })

  it('gives each copy the migrated schema, its rows and its history', async () => {
    const migrations = schema('copies')
    const first = await create('first', migrations)
    const second = await create('second', migrations)
    for (const name of [first, second])
      expect(await read(name)).deep.equals({
        rows: [{ id: 1, label: 'seeded' }],
        applied: migrations.map(m => m.name)
      })
    // A copy is its own database: writing one leaves the other as it was.
    const client = new Client({ connectionString: testDatabaseUrlOf(first) })
    await client.connect()
    await client.query("update demo_rows set label = 'changed'")
    await client.end()
    expect((await read(second)).rows).deep.equals([{ id: 1, label: 'seeded' }])
  })

  it('migrates one template per schema and reuses it', async () => {
    const before = (await ownTemplates()).length
    const migrations = schema('reuse')
    await create('reuseA', migrations)
    await create('reuseB', migrations)
    expect((await ownTemplates()).length).equals(before + 1)
    const changed = schema('reuse')
    changed[1] = { ...changed[1], up: "insert into demo_rows values (2, 'x')" }
    const other = await create('reuseChanged', changed)
    expect((await ownTemplates()).length).equals(before + 2)
    expect((await read(other)).rows).deep.equals([{ id: 2, label: 'x' }])
  })

  it('keeps the options of the cluster’s URL', () => {
    expect(
      testDatabaseUrlOf('mine', 'postgres://db.example.test/x?sslmode=require')
    ).equals('postgres://db.example.test/mine?sslmode=require')
  })

  it("drops this host's templates whose process has exited, unless the runner does, and keeps the rest", async function () {
    // It drops every template left on this host, not only its own.
    this.timeout(180000)
    await create('hostProbe', schema('hostProbe'))
    const own = await ownTemplates()
    const host = /_([0-9a-f]{6})_\d+$/.exec(own[0])![1]
    const otherHost = host === 'ffffff' ? 'eeeeee' : 'ffffff'
    const exited = Number(
      execFileSync(process.execPath, ['-p', 'process.pid'], {
        encoding: 'utf8'
      })
    )
    const orphan = `teamstation_template_${run.slice(-6)}aaaaaa_${host}_${exited}`
    const elsewhere = `teamstation_template_${run.slice(-6)}bbbbbb_${otherHost}_${exited}`
    for (const name of [orphan, elsewhere])
      await admin.query(`create database ${name}`)
    made.push(elsewhere)
    // A schema this process has not seen makes a template, which sweeps first.
    const swept = process.env.TS_TEST_TEMPLATES_SWEPT
    try {
      process.env.TS_TEST_TEMPLATES_SWEPT = '1'
      // Another run on this host may drop it meanwhile: what counts is that
      // this process does not.
      const { pools } = await watchDrops(
        sql => sql.includes(orphan),
        async () => {
          await create('unswept', schema('unswept'))
        }
      )
      expect(pools.length).equals(0)
      delete process.env.TS_TEST_TEMPLATES_SWEPT
      await create('sweep', schema('sweep'))
    } finally {
      if (swept == null) delete process.env.TS_TEST_TEMPLATES_SWEPT
      else process.env.TS_TEST_TEMPLATES_SWEPT = swept
    }
    expect(await databases(orphan)).deep.equals([])
    expect(await databases(elsewhere)).deep.equals([elsewhere])
  })

  it('drops them as a command, for the runner', async function () {
    this.timeout(180000)
    const exited = Number(
      execFileSync(process.execPath, ['-p', 'process.pid'], {
        encoding: 'utf8'
      })
    )
    const orphan = `teamstation_template_${run.slice(-6)}cccccc_${host}_${exited}`
    // Without the runner a new template sweeps too: made first, it leaves the
    // drop to the command.
    await create('kept', schema('kept'))
    const own = await ownTemplates()
    await admin.query(`create database ${orphan}`)
    await promisify(execFile)(process.execPath, SWEEP_TEMPLATES, {
      timeout: 170000
    })
    expect(await databases(orphan)).deep.equals([])
    expect(await ownTemplates()).deep.equals(own)
  })

  it("drops this host's harness databases whose process has exited, and keeps the rest", async () => {
    const otherHost = host === 'ffffff' ? 'eeeeee' : 'ffffff'
    const exited = Number(
      execFileSync(process.execPath, ['-p', 'process.pid'], {
        encoding: 'utf8'
      })
    )
    const stamp = run.replace('_', 'x')
    const orphan = `account_test_${stamp}_1_${host}_${exited}`
    const live = `account_test_${stamp}_2_${host}_${process.pid}`
    const elsewhere = `account_test_${stamp}_3_${otherHost}_${exited}`
    const old = `account_test_${stamp}_4`
    for (const name of [orphan, live, elsewhere, old])
      await admin.query(`create database ${name}`)
    made.push(live, elsewhere, old)
    // A prefix only this case uses takes a lock of its own, so the case never
    // waits behind another process's harness sweep; sweepOrphans returns once
    // its own drops have ended.
    await sweepOrphans(`account_test_${stamp}_`)
    expect(await databases(`account\\_test\\_${stamp}\\_%`)).deep.equals([
      live,
      elsewhere,
      old
    ])
  })

  it("sweeps this host's orphan harness databases once a process, from its first harness", async function () {
    // Two harnesses in a fresh process, whose first harness starts the sweep:
    // it reads the account_test_ orphans once, and the second reads none.
    this.timeout(180000)
    const script = `
      const { Pool } = require('pg')
      const query = Pool.prototype.query
      let reads = 0
      Pool.prototype.query = function (...args) {
        if (String(args[0]).startsWith('select datname from pg_database') &&
            args[1]?.[0] === 'account_test_') reads++
        return query.apply(this, args)
      }
      const { accountHarness } = require(${JSON.stringify(require.resolve('../test/accountHarness'))})
      const { dropsDone } = require(${JSON.stringify(require.resolve('./testDatabase'))})
      ;(async () => {
        const first = await accountHarness()
        const second = await accountHarness()
        await first.close()
        await second.close()
        await dropsDone()
        console.log('READS ' + reads)
        process.exit(0)
      })().catch(error => {
        console.error(error)
        process.exit(1)
      })`
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['-r', require.resolve('sucrase/register'), '-e', script],
      { encoding: 'utf8', env: process.env, timeout: 170000 }
    )
    expect(/^READS (\d+)$/m.exec(stdout)?.[1]).equals('1')
  })

  it('drops queued databases at most 8 at a time, then ends its pool and opens another for the next', async () => {
    const names = Array.from(
      { length: 12 },
      (_, i) => `teamstation_droptest_${run}_${i}`
    )
    for (const name of names) await admin.query(`create database ${name}`)
    const ours = (sql: string): boolean =>
      sql.includes(`teamstation_droptest_${run}_`)
    const first = await watchDrops(ours, async () => {
      for (const name of names.slice(0, 11)) dropLater(name)
      await queueDrained()
    })
    expect(first.most).lessThanOrEqual(8)
    expect(first.most).greaterThan(1)
    expect(new Set(first.pools).size).equals(1)
    expect(first.pools[0].ended).equals(true)
    const next = await watchDrops(ours, async () => {
      dropLater(names[11])
      await queueDrained()
    })
    expect(next.pools).length(1)
    expect(next.pools[0]).not.equals(first.pools[0])
    expect(next.pools[0].ended).equals(true)
    expect(await databases(`teamstation\\_droptest\\_${run}\\_%`)).deep.equals(
      []
    )
  })

  it('logs a drop that fails with its name, and drops the names after it', async () => {
    const name = `teamstation_droptest_${run}_after`
    await admin.query(`create database ${name}`)
    const error = console.error
    const logged: string[] = []
    console.error = (...args: unknown[]) => {
      logged.push(args.map(String).join(' '))
    }
    try {
      // Not a name Postgres takes: the drop fails.
      dropLater('1_not_a_name')
      dropLater(name)
      await queueDrained()
    } finally {
      console.error = error
    }
    // Only this case's lines: the harness sweep logs its own failures.
    const ours = logged.filter(
      line => line.includes('1_not_a_name') || line.includes(name)
    )
    expect(ours).length(1)
    expect(ours[0]).contains('1_not_a_name')
    expect(await databases(name)).deep.equals([])
  })
})
