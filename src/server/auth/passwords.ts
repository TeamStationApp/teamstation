import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

import { argon2id, hash } from 'argon2'
import { type Kysely, sql } from 'kysely'

import { unavailable } from '../../common/errors'
import {
  type ArgonParameters,
  asArgonParameters,
  asClientHash,
  asNewPasswordParameters,
  clientParameters,
  DEFAULT_PASSWORD_COSTS,
  normalizedParameters,
  passwordBytes
} from '../../common/passwordProtocol'
import type { Database } from '../db/database'

export interface PasswordRecord {
  schema: 1
  client: ArgonParameters
  server: ArgonParameters
  hash: string
}
export const passwordSalt = (): string => randomBytes(16).toString('hex')
export function readPasswordRecord(
  stored: string | null
): PasswordRecord | null {
  try {
    const raw = JSON.parse(stored ?? '') as PasswordRecord
    if (raw.schema !== 1) return null
    const client = asArgonParameters(raw.client)
    const server = asArgonParameters(raw.server, true)
    if (
      server.memoryKiB !== client.memoryKiB ||
      server.parallelism !== client.parallelism ||
      server.iterations !== client.iterations * 4 ||
      server.salt === client.salt
    )
      return null
    return { schema: 1, client, server, hash: asClientHash(raw.hash) }
  } catch {
    return null
  }
}

/**
 * Two native jobs per worker (at most 128 MiB of Argon2 memory), one per
 * account. A costly account cannot monopolize verification for other accounts.
 * Overload fails promptly instead of queuing password-equivalent input.
 */
export class PasswordHasher {
  private readonly active = new Set<string>()
  constructor(private readonly derive = nativeArgon) {}
  async run(
    input: Uint8Array,
    parameters: ArgonParameters,
    accountKey = parameters.salt
  ): Promise<string> {
    if (this.active.size >= 2 || this.active.has(accountKey))
      throw unavailable('Password verification is busy. Please try again')
    this.active.add(accountKey)
    try {
      return await this.derive(input, parameters)
    } finally {
      this.active.delete(accountKey)
    }
  }
}
export async function nativeArgon(
  input: Uint8Array,
  p: ArgonParameters
): Promise<string> {
  const result = await hash(Buffer.from(input), {
    type: argon2id,
    version: p.version,
    memoryCost: p.memoryKiB,
    timeCost: p.iterations,
    parallelism: p.parallelism,
    hashLength: p.hashLength,
    salt: Buffer.from(p.salt, 'hex'),
    raw: true
  })
  return result.toString('hex')
}
const hasher = new PasswordHasher()
/**
 * The server parameters for a record with these client parameters: the same
 * costs at four times the iterations, a salt of its own, and no mark (the
 * mark says how the client hashed).
 */
function serverParameters(client: ArgonParameters): ArgonParameters {
  const { normalized: _mark, ...costs } = client
  return { ...costs, iterations: client.iterations * 4, salt: passwordSalt() }
}
/**
 * A stored record of a client hash. `keepCosts` writes it with the client
 * parameters a record already has, which may be below today's minimum for new
 * passwords (an upgrade from a legacy hash on sign-in); otherwise the
 * parameters must meet that minimum. `accountId` names whose hasher slot this
 * is (`PasswordHasher`).
 */
export async function createPasswordRecord(
  clientHash: string,
  parameters: ArgonParameters,
  {
    accountId,
    keepCosts = false
  }: { accountId?: string; keepCosts?: boolean } = {}
): Promise<string> {
  const client = keepCosts
    ? asArgonParameters(parameters)
    : asNewPasswordParameters(parameters)
  const input = Buffer.from(asClientHash(clientHash), 'hex')
  const server = serverParameters(client)
  try {
    const digest = await hasher.run(
      input,
      server,
      accountId == null ? client.salt : `account:${accountId}`
    )
    return JSON.stringify({
      schema: 1,
      client,
      server,
      hash: digest
    } satisfies PasswordRecord)
  } finally {
    input.fill(0)
  }
}
/**
 * The server digest of a client hash under a record's server parameters, run
 * in `accountKey`'s hasher slot (the account's id, or for an unknown one the
 * address asked about; by default the record's own salt).
 */
export async function clientHashDigest(
  clientHash: string,
  record: PasswordRecord,
  accountKey?: string
): Promise<string> {
  const input = Buffer.from(asClientHash(clientHash), 'hex')
  try {
    return await hasher.run(
      input,
      record.server,
      accountKey == null ? record.client.salt : `account:${accountKey}`
    )
  } finally {
    input.fill(0)
  }
}
function digestMatches(digest: string, record: PasswordRecord): boolean {
  return timingSafeEqual(
    Buffer.from(digest, 'hex'),
    Buffer.from(record.hash, 'hex')
  )
}
export async function passwordMatches(
  clientHash: string,
  stored: string | null,
  accountId?: string
): Promise<boolean> {
  const record = readPasswordRecord(stored)
  if (record == null) return false
  return digestMatches(
    await clientHashDigest(clientHash, record, accountId),
    record
  )
}
/**
 * A record no client hash matches, for verifying a sign-in against when the
 * account is unknown, disabled or has no readable password, so that path does
 * the same Argon2 work as a real account's at the default costs. Its digest is
 * random bytes, not an Argon2 output, so making it needs no hasher slot and
 * cannot fail. Made once per process.
 */
let decoyRecord: PasswordRecord | undefined
export function passwordDecoy(): PasswordRecord {
  if (decoyRecord == null) {
    const client = clientParameters(passwordSalt(), DEFAULT_PASSWORD_COSTS)
    decoyRecord = {
      schema: 1,
      client,
      server: serverParameters(client),
      hash: randomBytes(32).toString('hex')
    }
  }
  return decoyRecord
}

/**
 * The client hashes a sign-in or password change verifies: the canonical one,
 * then, only for a record not yet marked canonical (`normalized`), the legacy
 * ones it may hold (a request carries at most MAX_LEGACY_CLIENT_HASHES). A
 * marked record holds
 * the canonical hash, so a legacy one can only cost work there.
 */
export function passwordCandidates(
  clientHash: string,
  legacyClientHashes: string[],
  marked: boolean
): string[] {
  if (marked) return [clientHash]
  return [clientHash, ...legacyClientHashes.filter(hash => hash !== clientHash)]
}

/**
 * Which of `candidates` (the canonical client hash first, then legacy ones)
 * the stored record matches (`found`, or -1), with the canonical candidate's
 * digest under the record's server parameters (`canonicalDigest`, from a real
 * record only), which a legacy match is upgraded to with no further Argon2.
 * Candidates are verified in order until one matches; against a decoy record
 * when `stored` is unreadable, every one, so a wrong password and an unknown
 * account take `candidates.length` verifications. `accountKey` names whose
 * verification this is (`clientHashDigest`), so one account's or address's
 * attempts run one at a time, as a real account's do, and never hold up
 * another's.
 */
export async function matchingClientHash(
  candidates: string[],
  stored: string | null,
  accountKey?: string,
  digestOf: typeof clientHashDigest = clientHashDigest
): Promise<{ found: number; canonicalDigest?: string }> {
  const real = readPasswordRecord(stored)
  const record = real ?? passwordDecoy()
  let canonicalDigest: string | undefined
  for (const [i, candidate] of candidates.entries()) {
    const digest = await digestOf(candidate, record, accountKey)
    if (i === 0 && real != null) canonicalDigest = digest
    if (digestMatches(digest, record) && real != null)
      return { found: i, canonicalDigest }
  }
  return { found: -1 }
}

/**
 * The record a sign-in leaves when the client hashed the NFC form and the
 * stored record is not yet marked: the same record marked, when the canonical
 * hash matched; when a legacy one did, marked and holding `canonicalDigest`
 * under the same server parameters, so no Argon2 runs and the server salt is
 * kept. Undefined when the record is already marked.
 */
export function canonicalUpgrade(
  stored: string,
  found: number,
  canonicalDigest: string
): string | undefined {
  const record = readPasswordRecord(stored)
  if (record == null || record.client.normalized === true) return undefined
  return JSON.stringify({
    ...record,
    client: normalizedParameters(record.client),
    hash: found === 0 ? record.hash : canonicalDigest
  } satisfies PasswordRecord)
}

/**
 * The same record marked canonical (`normalized`): its salts and digest are
 * kept, so the credential is unchanged and no Argon2 runs. For a record whose
 * canonical hash already matched.
 */
export function withNormalizedMark(stored: string): string {
  const record = readPasswordRecord(stored)
  if (record == null) throw new TypeError('Not a password record')
  return JSON.stringify({
    ...record,
    client: normalizedParameters(record.client)
  } satisfies PasswordRecord)
}

/**
 * What identifies a stored password as a credential: a record's server salt.
 * Every newly set password gets a fresh random one (`createPasswordRecord`,
 * the only way a password is set, changed or reset), and a sign-in's upgrade
 * keeps it (`canonicalUpgrade`), so marking or upgrading a record is not a
 * password change. An unreadable value (none, or a legacy format) is itself.
 */
export function credentialKey(stored: string | null): string {
  const record = readPasswordRecord(stored)
  return record == null ? (stored ?? '') : `record:${record.server.salt}`
}
/** Whether two stored passwords are the same credential (`credentialKey`). */
export function sameCredential(a: string | null, b: string | null): boolean {
  return credentialKey(a) === credentialKey(b)
}

/**
 * The parameters an unknown address is answered with, stable for that address.
 * Marked canonical (`normalized`) as often as real records are: an address is
 * marked when its own HMAC value falls below `markedFraction`, the share of
 * real password records already marked. So a handshake does not tell an
 * account from an unknown address by its mark, and an address once marked
 * stays marked as the share grows, as a real account does once it signs in.
 */
export function decoyParameters(
  email: string,
  secret: string,
  markedFraction = 0
): ArgonParameters {
  const salt = createHmac('sha256', secret)
    .update(`password-parameters:${email}`)
    .digest('hex')
    .slice(0, 32)
  const draw =
    parseInt(
      createHmac('sha256', secret)
        .update(`password-mark:${email}`)
        .digest('hex')
        .slice(0, 8),
      16
    ) / 0x100000000
  return draw < markedFraction
    ? normalizedParameters(clientParameters(salt))
    : clientParameters(salt)
}

/** How often a process counts the share of marked records again. */
const MARKED_SHARE_MS = 10 * 60_000

/**
 * The share of the password records a sign-in can reach (not merged away,
 * sign-in enabled) that are marked canonical.
 */
export async function countMarkedShare(db: Kysely<Database>): Promise<number> {
  const { rows } = await sql<{ total: string; marked: string }>`
    select count(*) as total,
      count(*) filter (where password_hash::jsonb #>> '{client,normalized}' = 'true') as marked
    from users
    where password_hash like '{%' and merged_into is null and login_enabled`.execute(
    db
  )
  const total = Number(rows[0]?.total ?? 0)
  return total === 0 ? 0 : Number(rows[0]?.marked ?? 0) / total
}

/** Where the marked share is counted and kept for every process. */
export interface MarkedShareStore {
  /** Counts the share afresh (`countMarkedShare`). */
  count: () => Promise<number>
  /** The share kept: what every process answers with. */
  read: () => Promise<number>
  /** Raises the kept share to at least `share`. */
  raise: (share: number) => Promise<void>
}

const MARKED_SHARE_SETTING = 'password.markedShare'
/** The share kept in one system_settings row, which only ever rises. */
export function databaseShareStore(db: Kysely<Database>): MarkedShareStore {
  return {
    count: async () => await countMarkedShare(db),
    read: async () => {
      const row = await db
        .selectFrom('system_settings')
        .select('value')
        .where('key', '=', MARKED_SHARE_SETTING)
        .executeTakeFirst()
      const value = row?.value
      return typeof value === 'number' && Number.isFinite(value) ? value : 0
    },
    raise: async share => {
      await sql`
        insert into system_settings (key, value, updated_at)
        values (${MARKED_SHARE_SETTING}, to_jsonb(${share}::float8), now())
        on conflict (key) do update set
          value = to_jsonb(greatest(
            coalesce((system_settings.value #>> '{}')::float8, 0),
            ${share}::float8)),
          updated_at = now()`.execute(db)
    }
  }
}

/**
 * The share of password records marked canonical, for decoys to match. One
 * kept value is the truth for every process: each answer reads it from the
 * store, so no process answers an address below what another has answered,
 * and it only rises, as records are marked and never unmarked, so a decoy,
 * like an account, never loses its mark. A failed read is thrown: the caller
 * reads for every address alike, so every handshake fails alike. Each process
 * counts again in the background every MARKED_SHARE_MS, one count at a time,
 * and raises the kept value; no request waits on a count or sees one fail.
 * Between counts decoys lag the real records' marks.
 */
export class MarkedShare {
  private countedAt = -Infinity
  private counting: Promise<void> | undefined
  constructor(
    private readonly store: MarkedShareStore,
    private readonly now: () => number = Date.now
  ) {}

  /** The kept share, read now. */
  async current(): Promise<number> {
    if (
      this.counting == null &&
      this.now() - this.countedAt >= MARKED_SHARE_MS
    ) {
      this.countedAt = this.now()
      this.counting = this.store
        .count()
        .then(async share => {
          await this.store.raise(share)
        })
        .catch((error: unknown) => {
          console.error('counting marked password records failed', error)
        })
        .finally(() => {
          this.counting = undefined
        })
    }
    return await this.store.read()
  }

  /** Settles once a count in progress has (for tests). */
  async counted(): Promise<void> {
    await this.counting
  }

  /** Counts again on the next answer (in a test, after the kept share was removed). */
  async forget(): Promise<void> {
    await this.counting
    this.countedAt = -Infinity
  }
}

/** Only local development seeds accept plaintext; HTTP routes accept clientHash exclusively. */
export async function hashPassword(password: string): Promise<string> {
  const client = normalizedParameters(
    clientParameters(passwordSalt(), DEFAULT_PASSWORD_COSTS)
  )
  const bytes = passwordBytes(password)
  try {
    return await createPasswordRecord(await hasher.run(bytes, client), client)
  } finally {
    bytes.fill(0)
  }
}
