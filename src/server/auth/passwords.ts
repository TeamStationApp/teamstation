import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

import { argon2id, hash } from 'argon2'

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
/** The process's one hasher: every route shares its slots. */
export const passwordHasher = new PasswordHasher()
/**
 * The server parameters for a record with these client parameters: the same
 * costs at four times the iterations, a salt of its own, and no mark (the
 * mark says how the client hashed).
 */
function serverParameters(
  client: ArgonParameters,
  salt = passwordSalt()
): ArgonParameters {
  const { normalized: _mark, ...costs } = client
  return { ...costs, iterations: client.iterations * 4, salt }
}
/**
 * A stored record of a newly set password's client hash. The parameters must
 * meet today's minimum for new passwords. `accountId` names whose hasher slot
 * this is (`PasswordHasher`).
 */
export async function createPasswordRecord(
  clientHash: string,
  parameters: ArgonParameters,
  { accountId }: { accountId?: string } = {}
): Promise<string> {
  const client = asNewPasswordParameters(parameters)
  const input = Buffer.from(asClientHash(clientHash), 'hex')
  const server = serverParameters(client)
  try {
    const digest = await passwordHasher.run(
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
 * in `accountKey`'s slot of `hasher` (the account's id, or for an unknown
 * address the address; by default the record's own salt).
 */
export async function clientHashDigest(
  clientHash: string,
  record: PasswordRecord,
  accountKey?: string,
  hasher = passwordHasher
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

/**
 * The client hashes a sign-in or password change verifies: the canonical one,
 * then each legacy one that differs from it (a request carries at most
 * MAX_LEGACY_CLIENT_HASHES). A record known to be `marked` holds the
 * canonical hash, so there the canonical one alone. A sign-in never says it
 * is: what it checks and charges must not tell a marked record, an unmarked
 * one and an unknown address apart.
 */
export function passwordCandidates(
  clientHash: string,
  legacyClientHashes: string[],
  marked: boolean
): string[] {
  if (marked) return [clientHash]
  return [clientHash, ...legacyClientHashes.filter(hash => hash !== clientHash)]
}

/** The candidate a record matched. */
export interface PasswordMatch {
  /** Its place among the candidates: 0 for the canonical one. */
  found: number
  /**
   * The canonical candidate's digest under the record's server parameters,
   * which a sign-in's upgrade stores with no further Argon2.
   */
  canonicalDigest: string
}

/**
 * Which of `candidates` (the canonical client hash first, then legacy ones)
 * `record` matches, or undefined when none does. They are checked in order
 * until one matches. A marked record holds the canonical hash, so only that
 * candidate can match it; a legacy one is still checked, and refused.
 * `beforeFurther` runs before each candidate after the first, and ends the
 * check by throwing. `digestOf` derives one candidate's digest.
 */
export async function matchingClientHash(
  candidates: string[],
  record: PasswordRecord,
  {
    digestOf = clientHashDigest,
    beforeFurther = async () => {}
  }: {
    digestOf?: (clientHash: string, record: PasswordRecord) => Promise<string>
    beforeFurther?: () => Promise<void>
  } = {}
): Promise<PasswordMatch | undefined> {
  let canonicalDigest = ''
  for (const [found, candidate] of candidates.entries()) {
    if (found > 0) await beforeFurther()
    const digest = await digestOf(candidate, record)
    if (found === 0) canonicalDigest = digest
    if (
      digestMatches(digest, record) &&
      (found === 0 || record.client.normalized !== true)
    )
      return { found, canonicalDigest }
  }
  return undefined
}

/**
 * The record a sign-in leaves when the client hashed the NFC form: `current`
 * marked, and holding `canonicalDigest`, the canonical hash's digest under
 * its own server parameters. After a canonical match that is the digest it
 * already holds. Costs, salts and iterations are kept, and no Argon2 runs.
 * Undefined when the record is already marked, or is not readable.
 */
export function canonicalUpgrade(
  current: string | null,
  canonicalDigest: string
): string | undefined {
  const record = readPasswordRecord(current)
  if (record == null || record.client.normalized === true) return undefined
  return JSON.stringify({
    ...record,
    client: normalizedParameters(record.client),
    hash: canonicalDigest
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
 * The iterations unknown addresses are answered with: the range calibrated
 * passwords usually land in, on a recent phone and in a desktop browser.
 */
export const DECOY_ITERATIONS = { least: 160, most: 250 }

/** An address's own bytes for one `purpose`, which only the server can work out. */
function decoyBytes(purpose: string, email: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(`${purpose}:${email}`).digest()
}

/**
 * The parameters an unknown address is answered with: the same ones each
 * time, with iterations in `DECOY_ITERATIONS`. They are keyed by the server's
 * secret, so nobody can work them out and recognise a made-up answer.
 */
export function decoyParameters(
  email: string,
  secret: string
): ArgonParameters {
  const bytes = decoyBytes('password-parameters', email, secret)
  const { least, most } = DECOY_ITERATIONS
  return clientParameters(bytes.subarray(0, 16).toString('hex'), {
    ...DEFAULT_PASSWORD_COSTS,
    iterations: least + (bytes.readUInt32BE(16) % (most - least + 1))
  })
}

/**
 * The record a sign-in to an unknown address is checked against, so it takes
 * the work of an account with the parameters the address was answered. Its
 * digest is no Argon2 output, so no client hash is known to match it, and the
 * sign-in route signs nobody in without an account.
 */
export function decoyRecord(email: string, secret: string): PasswordRecord {
  const client = decoyParameters(email, secret)
  return {
    schema: 1,
    client,
    server: serverParameters(
      client,
      decoyBytes('password-server-salt', email, secret)
        .subarray(0, 16)
        .toString('hex')
    ),
    hash: decoyBytes('password-digest', email, secret).toString('hex')
  }
}

/** Only local development seeds accept plaintext; HTTP routes accept clientHash exclusively. */
export async function hashPassword(password: string): Promise<string> {
  const client = normalizedParameters(
    clientParameters(passwordSalt(), DEFAULT_PASSWORD_COSTS)
  )
  const bytes = passwordBytes(password)
  try {
    return await createPasswordRecord(
      await passwordHasher.run(bytes, client),
      client
    )
  } finally {
    bytes.fill(0)
  }
}
