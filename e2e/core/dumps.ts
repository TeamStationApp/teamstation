import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

import {
  HARNESS_MAILBOX,
  splitMailbox
} from '../../src/server/dev/fixtures/address'
import { BASELINE_ROLES } from '../../src/server/dev/fixtures/baselineRoles'
import type { FixtureManifest } from './fixtures'
import { HarnessError } from './result'
import type { DumpAccount } from './spec'

/**
 * Dump worlds: a PostgreSQL dump (`pg_dump -Fc`) committed beside the
 * testing accounts it holds, `e2e/fixtures/dumps/<world>.dump` and
 * `<world>.accounts.json`. The runner restores one on the stack and runs
 * the ref's migrations forward; a test reads an account with
 * `ctx.account(role)`. Every value in them is invented.
 */
export const DUMPS_DIR = join('e2e', 'fixtures', 'dumps')

/** The cap on a world's size. A world that needs more is split, or seeds its bulk. */
export const MAX_DUMP_BYTES = 10 * 1024 * 1024

/** How far a dump may fall behind the newest migration before it is regenerated. */
export const DUMP_MAX_MIGRATIONS_BEHIND = 20

/** The log and transient tables: a dump keeps their schema and none of their rows. */
export const EXCLUDED_TABLES = [
  'analytics.events',
  'audit_log',
  'scoreboard_log',
  'chat_membership_log',
  'rate_events',
  'notification_events',
  'sync_idempotency',
  'creation_idempotency'
] as const

/**
 * The mailbox a dump world's accounts are made on. It is reserved and
 * invented, so a committed accounts file names no real mailbox, and no
 * mail sent to it can reach anyone.
 */
export const DUMP_MAILBOX = 'dumps@example.test'

export interface DumpAccounts {
  world: string
  /** The scripted world it was seeded from. */
  source: string
  /** The newest migration the dumped database had. */
  migration: string
  accounts: Record<string, DumpAccount>
}

/** What a dump world is made from, and what each account holds that tests rely on. */
export interface DumpWorld {
  source: string
  holds: (
    manifest: FixtureManifest
  ) => Record<string, Pick<DumpAccount, 'teams' | 'games' | 'people'>>
}

export const DUMP_WORLDS: Record<string, DumpWorld> = {
  /** `coach-game`'s home team, its coaches and its game, as a dump. */
  'coach-division-dump': {
    source: 'coach-game',
    holds: manifest => {
      const team = { id: manifest.ids.homeTeam, name: 'Hosts' }
      const game = { id: manifest.ids.game, name: 'Visitors at Hosts' }
      const lineup = Object.entries(manifest.ids)
        .filter(([name]) => name.startsWith('homePlayer'))
        .map(([name, id]) => ({ id, name }))
      return {
        coach: { teams: [team], games: [game], people: lineup },
        assistant: { teams: [team], games: [game], people: [] },
        scorekeeper: { teams: [team], games: [game], people: [] }
      }
    }
  }
}

export function dumpPath(root: string, world: string): string {
  return join(root, DUMPS_DIR, `${world}.dump`)
}

export function accountsPath(root: string, world: string): string {
  return join(root, DUMPS_DIR, `${world}.accounts.json`)
}

/** Whether `world` is a dump world: it has a committed dump. */
export function isDumpWorld(root: string, world: string): boolean {
  return existsSync(dumpPath(root, world))
}

export function readDumpAccounts(root: string, world: string): DumpAccounts {
  const path = accountsPath(root, world)
  if (!existsSync(path)) {
    throw new HarnessError(`dump world ${world} has no accounts file`)
  }
  return JSON.parse(readFileSync(path, 'utf8')) as DumpAccounts
}

/** A role's account from the dump worlds a spec names, or why there is none. */
export function dumpAccount(
  root: string,
  worlds: string[],
  role: string
): DumpAccount {
  for (const world of worlds) {
    if (!existsSync(accountsPath(root, world))) continue
    const found = readDumpAccounts(root, world).accounts[role]
    if (found != null) return found
  }
  throw new HarnessError(
    `no account for role "${role}" in the dump worlds ${worlds.length === 0 ? '(none)' : worlds.join(', ')}`
  )
}

/** The accounts file `e2e dump` writes from a world's manifest. */
export function accountsFrom(
  world: string,
  definition: DumpWorld,
  manifest: FixtureManifest,
  migration: string
): DumpAccounts {
  const holds = definition.holds(manifest)
  const accounts: Record<string, DumpAccount> = {}
  for (const [role, account] of Object.entries(manifest.accounts)) {
    accounts[role] = {
      ...account,
      ...(holds[role] ?? { teams: [], games: [], people: [] })
    }
  }
  return { world, source: definition.source, migration, accounts }
}

/** `pg_dump`'s arguments: the custom format, rows of the excluded tables left out. */
export function dumpArgs(databaseUrl: string, out: string): string[] {
  return [
    '--format=custom',
    '--no-owner',
    '--no-privileges',
    ...EXCLUDED_TABLES.map(table => `--exclude-table-data=${table}`),
    `--file=${out}`,
    `--dbname=${databaseUrl}`
  ]
}

/** Runs a PostgreSQL client tool and answers what it printed. */
export type PgTool = (tool: string, args: string[]) => string

export const runPgTool: PgTool = (tool, args) =>
  execFileSync(tool, args, {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  })

/** The `schema.table` of each table a dump's listing carries rows for. */
export function tablesWithData(listing: string): string[] {
  const tables: string[] = []
  for (const line of listing.split('\n')) {
    const match = /^\d+; \d+ \d+ TABLE DATA (\S+) (\S+) /.exec(line)
    if (match != null) tables.push(`${match[1]}.${match[2]}`)
  }
  return tables
}

/** Whether a listing's `schema.table` is the excluded `table` (`public` when bare). */
function isTable(qualified: string, table: string): boolean {
  return qualified === (table.includes('.') ? table : `public.${table}`)
}

/**
 * Every problem of the committed dump worlds, for `validate --strict`: a
 * dump over the cap, one carrying rows of an excluded table, one too far
 * behind the newest migration, and an accounts file naming a role whose
 * account is not in the dump.
 */
export function dumpProblems(
  root: string,
  files: string[],
  migrations: string[],
  options: { pg?: PgTool; maxBehind?: number } = {}
): string[] {
  const pg = options.pg ?? runPgTool
  const maxBehind = options.maxBehind ?? DUMP_MAX_MIGRATIONS_BEHIND
  const problems: string[] = []
  const prefix = `${DUMPS_DIR}/`
  const worlds = files
    .filter(file => file.startsWith(prefix) && file.endsWith('.dump'))
    .map(file => file.slice(prefix.length, -'.dump'.length))
  for (const world of worlds) {
    const file = `${DUMPS_DIR}/${world}.dump`
    const dump = dumpPath(root, world)
    const size = statSync(dump).size
    if (size > MAX_DUMP_BYTES) {
      problems.push(
        `${file}: ${size} bytes is over the ${MAX_DUMP_BYTES}-byte cap on a dump world`
      )
    }
    let listing: string
    try {
      listing = pg('pg_restore', ['--list', dump])
    } catch (error) {
      problems.push(`${file}: pg_restore cannot list it: ${String(error)}`)
      continue
    }
    const carried = tablesWithData(listing)
    for (const table of EXCLUDED_TABLES) {
      if (carried.some(qualified => isTable(qualified, table))) {
        problems.push(
          `${file}: carries rows of ${table}, which a dump leaves out`
        )
      }
    }
    if (!existsSync(accountsPath(root, world))) {
      problems.push(`${file}: has no ${world}.accounts.json beside it`)
      continue
    }
    let accounts: DumpAccounts
    try {
      accounts = readDumpAccounts(root, world)
    } catch (error) {
      problems.push(
        `${file}: its accounts file is unreadable: ${String(error)}`
      )
      continue
    }
    const at = migrations.indexOf(accounts.migration)
    if (at < 0) {
      problems.push(
        `${file}: its migration ${accounts.migration} is not one of this checkout's`
      )
    } else if (migrations.length - 1 - at > maxBehind) {
      problems.push(
        `${file}: ${migrations.length - 1 - at} migrations behind the newest, more than ${maxBehind}: run e2e dump ${world}`
      )
    }
    const users = pg('pg_restore', [
      '--data-only',
      '--table=users',
      '--file=-',
      dump
    ])
    for (const [role, account] of Object.entries(accounts.accounts)) {
      if (account.userId == null || !users.includes(account.userId)) {
        problems.push(
          `${world}.accounts.json: role "${role}" has no account in the dump`
        )
      }
    }
  }
  for (const file of files) {
    if (!file.startsWith(prefix) || !file.endsWith('.accounts.json')) continue
    const world = file.slice(prefix.length, -'.accounts.json'.length)
    if (!worlds.includes(world)) {
      problems.push(`${file}: names a world with no dump`)
    }
  }
  return problems
}

/** Each account with its names, its admin flag and its addresses, one a line. */
export const ACCOUNTS_SQL = `select concat_ws(chr(31), u.id, u.first_name, u.last_name, u.is_admin::text, coalesce(string_agg(e.email, chr(30) order by e.email), '')) from users u left join user_emails e on e.user_id = u.id group by u.id order by u.id`

/**
 * The ids of a stack's accounts when every one is an account `stack up`'s
 * baseline seed made, else null. Each must be the one baseline makes for a
 * role: that role's person and admin flag, and its one address,
 * `e2e+baseline-<role>-<nonce>@example.test`, with one nonce for them all and
 * no role twice. Anything else, however like them, is not proved and stays.
 */
export function baselineAccounts(listed: string): string[] | null {
  const lines = listed.split('\n').filter(line => line !== '')
  if (lines.length === 0) return null
  const roles = new Set<string>()
  const nonces = new Set<string>()
  const ids: string[] = []
  for (const line of lines) {
    const fields = line.split('\u001f')
    if (fields.length !== 5) return null
    const [id, first, last, admin, emails] = fields
    if (!/^[A-Za-z0-9_-]+$/.test(id)) return null
    const role = Object.entries(BASELINE_ROLES).find(
      ([, { person, isAdmin }]) =>
        person.first === first &&
        person.last === last &&
        String(isAdmin) === admin
    )?.[0]
    if (role == null || roles.has(role)) return null
    const address = emails.split('\u001e')
    if (address.length !== 1) return null
    const nonce = baselineNonce(role, address[0])
    if (nonce == null) return null
    roles.add(role)
    nonces.add(nonce)
    ids.push(id)
  }
  return nonces.size === 1 ? ids : null
}

/**
 * Each single-column foreign key onto `users` or `gumbo_ids`, as the table,
 * the column and the table it names, one a line.
 */
export const REFERENCES_SQL = `select concat_ws(chr(31), c.conrelid::regclass::text, quote_ident(a.attname), c.confrelid::regclass::text) from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1] where c.contype = 'f' and cardinality(c.conkey) = 1 and c.confrelid in ('users'::regclass, 'gumbo_ids'::regclass) order by 1`

/**
 * Columns that name an account with no foreign key to say so, in
 * REFERENCES_SQL's form. A reminder outlives the registration it was sent to.
 */
export const UNKEYED_REFERENCES = [
  'push_reminders_sent\u001fuser_id\u001fusers'
]

/**
 * Columns that name an account by its address, not its id: a sign-in or
 * reset code asked for it, an invitation sent to it. The account's deletion
 * consumes its codes the same way.
 */
export const ADDRESS_REFERENCES = [
  'email_codes\u001femail',
  'invites\u001ffor_email'
]

/** Tables that name accounts with no key a lock on `users` holds back. */
const UNKEYED_TABLES = [
  ...new Set(
    [...UNKEYED_REFERENCES, ...ADDRESS_REFERENCES].map(
      line => line.split('\u001f')[0]
    )
  )
]

/**
 * The addresses of the accounts ACCOUNTS_SQL listed, once baselineAccounts
 * has proved each holds exactly one of baseline's (so each is safe to quote).
 */
export function baselineAddresses(listed: string): string[] {
  return listed
    .split('\n')
    .filter(line => line !== '')
    .map(line => line.split('\u001f')[4])
}

/** Settings only a test writes (a lowered rate-limit scale, say), by key. */
export const TEST_SETTINGS_SQL = `select key from system_settings where key like 'test.%' order by 1`

/**
 * The tables with a row for every account: runBaseline fills `user_emails`,
 * and triggers the other two. Each row goes with its account.
 */
const EVERY_ACCOUNT_TABLES = ['user_emails', 'gumbo_ids', 'slugs']

/**
 * A query naming each table, other than EVERY_ACCOUNT_TABLES, that holds a
 * row for one of the accounts `ids`, through `users` or their gumbo ids; null
 * when nothing references them. `references` is REFERENCES_SQL's answer;
 * UNKEYED_REFERENCES are asked too, and ADDRESS_REFERENCES for `addresses`.
 */
export function heldSql(
  references: string,
  ids: string[],
  addresses: string[] = []
): string | null {
  const list = ids.map(id => `'${id}'`).join(', ')
  const byAddress = addresses.map(address => `'${address}'`).join(', ')
  const parts = [...references.split('\n'), ...UNKEYED_REFERENCES]
    .filter(line => line !== '')
    .map(line => line.split('\u001f'))
    .filter(([table]) => !EVERY_ACCOUNT_TABLES.includes(table))
    .map(([table, column, target]) => {
      const named = `${table}.${column}`.replace(/'/g, "''")
      const which =
        target === 'gumbo_ids'
          ? `${column} in (select gumbo_id from gumbo_ids where user_id::text in (${list}))`
          : `${column}::text in (${list})`
      return `select '${named}' as held from ${table} where ${which}`
    })
  if (addresses.length > 0) {
    for (const [table, column] of ADDRESS_REFERENCES.map(line =>
      line.split('\u001f')
    )) {
      parts.push(
        `select '${table}.${column}' as held from ${table} where lower(${column}) in (${byAddress})`
      )
    }
  }
  if (parts.length === 0) return null
  return `select distinct held from (${parts.join(' union all ')}) h order by 1`
}

/** What a failed psql or pg_dump said, without the command that ran it. */
export function pgFailure(error: unknown): string {
  const stderr = (error as { stderr?: unknown } | null)?.stderr
  const said = (
    typeof stderr === 'string'
      ? stderr
      : Buffer.isBuffer(stderr)
        ? stderr.toString('utf8')
        : ''
  ).trim()
  if (said !== '') return said
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/\/\/[^\s/@]*@/g, '//')
}

/**
 * Deletes the accounts `ids` (as `baselineAccounts` proved them, so each is
 * safe to quote) and their addresses in one transaction: all go, or none does.
 * The accounts and their gumbo ids are locked first, and the tables that name
 * accounts with no key are held from writes, so no row can come to name them
 * while `held` (heldSql's query) is asked again inside it: one that did is
 * refused.
 */
export function deleteAccountsSql(ids: string[], held: string | null): string {
  const list = ids.map(id => `'${id}'`).join(', ')
  const guard =
    held == null
      ? ''
      : ` do $guard$ declare named text; begin select string_agg(held, ', ') into named from (${held}) g; if named is not null then raise exception 'baseline''s accounts hold rows in %', named; end if; end $guard$;`
  const locks = `select id from users where id in (${list}) for update; select gumbo_id from gumbo_ids where user_id::text in (${list}) for update; lock table ${UNKEYED_TABLES.join(', ')} in share mode;`
  return `begin; ${locks}${guard} delete from user_emails where user_id in (${list}); delete from users where id in (${list}); commit`
}

/**
 * The nonce of `role`'s baseline address, `e2e+baseline-<role>-<nonce>@example.test`
 * on the harness's mailbox as runBaseline writes it, or null for any other.
 */
function baselineNonce(role: string, address: string): string | null {
  const { local, domain } = splitMailbox(HARNESS_MAILBOX)
  const prefix = `${local}+baseline-${role}-`.toLowerCase()
  const suffix = `@${domain}`.toLowerCase()
  if (!address.startsWith(prefix) || !address.endsWith(suffix)) return null
  const nonce = address.slice(prefix.length, address.length - suffix.length)
  return /^[0-9a-f]{8}$/.test(nonce) ? nonce : null
}

export interface MakeDumpOptions {
  root: string
  world: string
  /** The pool stack's database, which this machine reaches. */
  databaseUrl: string
  /** Seeds the source world on the stack's database, on `DUMP_MAILBOX`. */
  seed: (world: string, mailbox: string) => Promise<FixtureManifest>
  /** This checkout's migrations, oldest first. */
  migrations: string[]
  /** Where the dump is written before it replaces the committed one. */
  scratch: string
  pg?: PgTool
  write?: (path: string, data: string | Buffer) => void
}

/**
 * `e2e dump <world>`: seeds the world's scripted source on a pool stack,
 * dumps that database there, and writes the dump and its accounts file into
 * the working tree to commit. Nothing touches this machine's own Postgres.
 * The accounts `stack up`'s baseline seed made are taken off first, when they
 * are all the stack holds, nothing else names them and no test setting is
 * set; any other stack is refused. That proves the accounts and what names
 * them, not every write a test can make, so dump from a stack nothing else
 * has run on. Baseline's node settings (`NODE_SETTINGS`) stay, so a restored
 * stack has them as every deployed node does.
 */
export async function makeDump(
  options: MakeDumpOptions
): Promise<{ dump: string; accounts: string; bytes: number }> {
  const definition = DUMP_WORLDS[options.world]
  if (definition == null) {
    throw new HarnessError(
      `no dump world "${options.world}": one of ${Object.keys(DUMP_WORLDS).join(', ')}`
    )
  }
  const run = options.pg ?? runPgTool
  const pg: PgTool = (tool, args) => {
    try {
      return run(tool, args)
    } catch (error) {
      // A failed command's message repeats its arguments, the database URL
      // with its password among them: say what the tool said, and no more.
      throw new HarnessError(`${tool} failed: ${pgFailure(error)}`)
    }
  }
  const psql = (sql: string): string =>
    pg('psql', [
      '--no-psqlrc',
      '--tuples-only',
      '--no-align',
      '--set=ON_ERROR_STOP=1',
      `--command=${sql}`,
      `--dbname=${options.databaseUrl}`
    ]).trim()
  const users = Number(psql('select count(*) from users'))
  if (users !== 0) {
    // `stack up` seeds baseline's accounts on every stack. They go, and only
    // when every account the stack holds proves to be one of them.
    const listed = psql(ACCOUNTS_SQL)
    const baseline = baselineAccounts(listed)
    if (baseline == null) {
      throw new HarnessError(
        `the stack's database already holds ${users} accounts, not only baseline's: dump on a fresh stack`
      )
    }
    // Rows anywhere else that name them (a scenario signed in as baseline's
    // admin, say) would go with them or keep them: either way that stack's
    // data is not the dump world's alone.
    const tests = psql(TEST_SETTINGS_SQL)
    if (tests !== '') {
      throw new HarnessError(
        `the stack holds test settings (${tests.split('\n').join(', ')}): dump on a fresh stack`
      )
    }
    const held = heldSql(
      psql(REFERENCES_SQL),
      baseline,
      baselineAddresses(listed)
    )
    const holding = held == null ? '' : psql(held)
    if (holding !== '') {
      throw new HarnessError(
        `baseline's accounts already hold rows in ${holding.split('\n').join(', ')}: dump on a fresh stack`
      )
    }
    try {
      psql(deleteAccountsSql(baseline, held))
    } catch (error) {
      throw new HarnessError(
        `baseline's ${baseline.length} accounts could not be taken off the stack: ${error instanceof Error ? error.message : String(error)}`
      )
    }
    const left = Number(psql('select count(*) from users'))
    if (left !== 0) {
      throw new HarnessError(
        `the stack's database still holds ${left} accounts after baseline's went: dump on a fresh stack`
      )
    }
  }
  const manifest = await options.seed(definition.source, DUMP_MAILBOX)
  const applied = psql('select name from schema_migrations')
    .split('\n')
    .filter(Boolean)
  const unknown = applied.filter(name => !options.migrations.includes(name))
  if (unknown.length > 0) {
    throw new HarnessError(
      `the stack ran migrations this checkout lacks: ${unknown.join(', ')}`
    )
  }
  const newest = options.migrations
    .filter(name => applied.includes(name))
    .at(-1)
  if (newest == null) throw new HarnessError('the stack ran no migrations')
  const out = join(options.scratch, `${options.world}.dump`)
  pg('pg_dump', dumpArgs(options.databaseUrl, out))
  const bytes = readFileSync(out)
  if (bytes.length > MAX_DUMP_BYTES) {
    throw new HarnessError(
      `${options.world} dumps to ${bytes.length} bytes, over the ${MAX_DUMP_BYTES}-byte cap: split it, or seed its bulk`
    )
  }
  const write =
    options.write ??
    ((path: string, data: string | Buffer) => {
      writeFileSync(path, data)
    })
  const dump = dumpPath(options.root, options.world)
  const accounts = accountsPath(options.root, options.world)
  mkdirSync(join(options.root, DUMPS_DIR), { recursive: true })
  write(dump, bytes)
  write(
    accounts,
    JSON.stringify(
      accountsFrom(options.world, definition, manifest, newest),
      null,
      2
    ) + '\n'
  )
  return { dump, accounts, bytes: bytes.length }
}
