import type { Request } from 'express'
import type { Kysely } from 'kysely'

import { rateLimited } from '../../common/errors'
import { makeId } from '../../common/ids'
import type { Database } from '../db/database'
import { serverConfig } from '../serverConfig'

/**
 * How often one address, or one client, may attempt something.
 *
 * Counted in the database rather than in memory. The server forks a worker per
 * core, so an in-memory counter is silently divided by the worker count and the
 * real limit becomes whatever the load balancer happened to do — a limit that
 * looks enforced and is not is worse than none, because nobody looks again.
 */
export interface LimitRule {
  /** What is being limited, e.g. `emailCode.address`. */
  scope: string
  /** Who is doing it: an e-mail address, or a client IP. */
  key: string
  /** How many attempts the window allows. */
  limit: number
  windowSec: number
  /** A paid provider's budget, which no test setting may loosen. */
  fixed?: boolean
}

/**
 * The client's address, or null when it cannot be believed.
 *
 * The reverse proxy connects from the loopback and sets `X-Forwarded-For`, which Express
 * resolves because `trust proxy` is set to `loopback`. If either of those ever
 * stops being true, every request arrives looking like `127.0.0.1` — and a
 * per-client limit keyed on that would treat the whole world as one person and
 * lock everybody out at once.
 *
 * So a loopback address is read as "unknown" and the per-client rule is skipped
 * rather than applied to everyone. The failure that follows a misconfiguration
 * is then a limit that is too loose, which is noticed in a log, instead of a
 * site that refuses every sign-in, which is noticed by Paul.
 */
export function clientIp(req: Request): string | null {
  const raw = typeof req.ip === 'string' ? req.ip : ''
  const bare = raw.replace(/^::ffff:/, '')
  if (bare === '' || bare === '127.0.0.1' || bare === '::1') return null
  return bare
}

/**
 * The test setting that raises or lowers every limit, read afresh each time so it
 * changes with no restart. Only a seat holding invented data reads it at all.
 */
async function rateLimitScale(db: Kysely<Database>): Promise<number> {
  if (!serverConfig.testSettings) return 1
  const row = await db
    .selectFrom('system_settings')
    .select('value')
    .where('key', '=', 'test.rateLimitScale')
    .executeTakeFirst()
  const value = row?.value
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : 1
}

function scaled(limit: number, scale: number): number {
  return Math.max(1, Math.ceil(limit * scale))
}

/**
 * Throws when any rule has fewer than `cost` attempts left, and says how long
 * to wait. A request that tries several candidates (a password change carrying
 * the current password's legacy hashes) costs one attempt for each, at most
 * the rule's whole limit, so a cost above a scaled-down limit still passes an
 * empty window.
 *
 * Checking is separate from recording because the two are not always wanted
 * together: a wrong password should count against the guesser, while a correct
 * one should not count against a person who simply signs in often.
 */
export async function checkLimits(
  db: Kysely<Database>,
  rules: LimitRule[],
  cost = 1
): Promise<void> {
  const now = Date.now()
  const scale = await rateLimitScale(db)
  for (const rule of rules) {
    const limit = rule.fixed === true ? rule.limit : scaled(rule.limit, scale)
    const since = new Date(now - rule.windowSec * 1000)
    const rows = await db
      .selectFrom('rate_events')
      .select('at')
      .where('scope', '=', rule.scope)
      .where('key', '=', rule.key)
      .where('at', '>=', since)
      .orderBy('at', 'asc')
      .limit(limit)
      .execute()

    const charged = Math.min(cost, limit)
    if (rows.length + charged <= limit) continue

    // The window frees up enough when that many of its oldest attempts fall
    // out of it.
    const oldest = new Date(
      rows[rows.length + charged - limit - 1].at
    ).getTime()
    const retryAfterSec = Math.max(
      1,
      Math.ceil((oldest + rule.windowSec * 1000 - now) / 1000)
    )
    throw rateLimited(
      `Too many attempts. Try again in ${describeWait(retryAfterSec)}.`,
      retryAfterSec
    )
  }
}

/**
 * How many more attempts every rule still has room for now: the least left
 * among them, never below 0. For a caller that does as much as fits instead of
 * refusing (a sign-in's legacy candidates).
 */
export async function attemptsLeft(
  db: Kysely<Database>,
  rules: LimitRule[]
): Promise<number> {
  const now = Date.now()
  const scale = await rateLimitScale(db)
  let left = Infinity
  for (const rule of rules) {
    const limit = rule.fixed === true ? rule.limit : scaled(rule.limit, scale)
    const rows = await db
      .selectFrom('rate_events')
      .select('at')
      .where('scope', '=', rule.scope)
      .where('key', '=', rule.key)
      .where('at', '>=', new Date(now - rule.windowSec * 1000))
      .limit(limit)
      .execute()
    left = Math.min(left, limit - rows.length)
  }
  return Math.max(0, left)
}

/**
 * Records `cost` attempts against each rule, and drops that key's attempts
 * that have fallen out of the window.
 *
 * Pruning here rather than in a sweeper keeps the table proportional to recent
 * traffic with nothing else to run, remember or monitor.
 */
export async function recordAttempts(
  db: Kysely<Database>,
  rules: LimitRule[],
  cost = 1
): Promise<void> {
  for (const rule of rules) {
    await db
      .insertInto('rate_events')
      .values(
        Array.from({ length: cost }, () => ({
          id: makeId('rateEvent'),
          scope: rule.scope,
          key: rule.key
        }))
      )
      .execute()

    await db
      .deleteFrom('rate_events')
      .where('scope', '=', rule.scope)
      .where('key', '=', rule.key)
      .where('at', '<', new Date(Date.now() - rule.windowSec * 1000))
      .execute()
  }
}

/** "3 minutes", "45 seconds" — for a message a person reads. */
function describeWait(seconds: number): string {
  if (seconds < 90) return `${seconds} second${seconds === 1 ? '' : 's'}`
  const minutes = Math.ceil(seconds / 60)
  return `${minutes} minute${minutes === 1 ? '' : 's'}`
}
