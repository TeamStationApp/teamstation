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
 * A stored record of a client hash. `keepCosts` writes it with the client
 * parameters a record already has, which may be below today's minimum for new
 * passwords (an upgrade from a legacy hash on sign-in); otherwise the
 * parameters must meet that minimum.
 */
export async function createPasswordRecord(
  clientHash: string,
  parameters: ArgonParameters,
  accountId?: string,
  keepCosts = false
): Promise<string> {
  const client = keepCosts
    ? asArgonParameters(parameters)
    : asNewPasswordParameters(parameters)
  const input = Buffer.from(asClientHash(clientHash), 'hex')
  const server = {
    ...client,
    iterations: client.iterations * 4,
    salt: passwordSalt()
  }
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
export async function passwordMatches(
  clientHash: string,
  stored: string | null,
  accountId?: string
): Promise<boolean> {
  const record = readPasswordRecord(stored)
  if (record == null) return false
  const input = Buffer.from(asClientHash(clientHash), 'hex')
  try {
    const actual = await hasher.run(
      input,
      record.server,
      accountId == null ? record.client.salt : `account:${accountId}`
    )
    return timingSafeEqual(
      Buffer.from(actual, 'hex'),
      Buffer.from(record.hash, 'hex')
    )
  } finally {
    input.fill(0)
  }
}
/**
 * A record no client hash matches, for verifying a sign-in against when the
 * account is unknown, disabled or has no readable password, so that path does
 * the same Argon2 work as a real account's. Made once per process.
 */
let decoyRecord: Promise<string> | undefined
async function decoy(): Promise<string> {
  decoyRecord ??= createPasswordRecord(
    randomBytes(32).toString('hex'),
    clientParameters(passwordSalt(), DEFAULT_PASSWORD_COSTS)
  )
  return await decoyRecord
}

/**
 * Which of `candidates` (the canonical client hash first, then legacy ones)
 * the stored record matches, or -1. Every candidate is verified, against a
 * decoy record when `stored` is unreadable, so a match, a wrong password and an
 * unknown account all take `candidates.length` verifications. `accountKey`
 * names whose verification this is (the account's id, or for an unknown one
 * the address asked about), so one account's or address's attempts run one at
 * a time, as a real account's do, and never hold up another's.
 */
export async function matchingClientHash(
  candidates: string[],
  stored: string | null,
  accountKey?: string,
  verify: typeof passwordMatches = passwordMatches
): Promise<number> {
  const record = readPasswordRecord(stored) == null ? await decoy() : stored
  let found = -1
  for (const [i, candidate] of candidates.entries()) {
    const matches = await verify(candidate, record, accountKey)
    if (matches && found < 0 && record === stored) found = i
  }
  return found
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
    ? { ...clientParameters(salt), normalized: true }
    : clientParameters(salt)
}

/** How long the share of marked records is reused before it is counted again. */
const MARKED_FRACTION_MS = 10 * 60_000
let markedFractionCache: { value: number; at: number } | undefined

/**
 * The share of password records marked canonical, for decoys to match: a count
 * over users, kept for MARKED_FRACTION_MS, read outside any lock.
 */
export async function markedFraction(
  db: Kysely<Database>,
  now = Date.now()
): Promise<number> {
  if (
    markedFractionCache != null &&
    now - markedFractionCache.at < MARKED_FRACTION_MS
  )
    return markedFractionCache.value
  const { rows } = await sql<{ total: string; marked: string }>`
    select count(*) as total,
      count(*) filter (where password_hash::jsonb #>> '{client,normalized}' = 'true') as marked
    from users where password_hash like '{%'`.execute(db)
  const total = Number(rows[0]?.total ?? 0)
  const value = total === 0 ? 0 : Number(rows[0]?.marked ?? 0) / total
  markedFractionCache = { value, at: now }
  return value
}

/** Counts the marked share afresh on the next handshake (after a bulk change, or in a test). */
export function forgetMarkedFraction(): void {
  markedFractionCache = undefined
}

/** Only local development seeds accept plaintext; HTTP routes accept clientHash exclusively. */
export async function hashPassword(password: string): Promise<string> {
  const client = {
    ...clientParameters(passwordSalt(), DEFAULT_PASSWORD_COSTS),
    normalized: true as const
  }
  const bytes = passwordBytes(password)
  try {
    return await createPasswordRecord(await hasher.run(bytes, client), client)
  } finally {
    bytes.fill(0)
  }
}
