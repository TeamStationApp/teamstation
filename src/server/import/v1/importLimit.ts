import type { RequestHandler, Response } from 'express'

import { type HttpError, rateLimited } from '../../../common/errors'
import type { Bucket, Spend } from '../../middleware/apiRateLimits'
import { withAsync } from '../../middleware/withErrors'
import type { RateMetrics } from '../../observability/apiRateMetrics'
import { localBudgets } from '../../valkey/apiBudgets'
import { IMPORT_LEASE_MS, IMPORT_RATE } from './limits'

/** What an account may ask of the import's plays routes, however many keys it has. */
export interface ImportLimit {
  /**
   * Counts a request for a game's plays against its account before its body is
   * read: a dry run, a refused one and a failed one each count the same.
   */
  admit: RequestHandler
  /** Runs `work` as the account's one replay, or answers 429 while it has one. */
  run: <T>(res: Response, userId: string, work: () => Promise<T>) => Promise<T>
}

/** How soon to ask again while another replay of the account's runs. */
const BUSY_RETRY_SEC = 2

/**
 * The import's own limits, kept in every `apiRateLimitMode`. The counts are
 * the ones every worker shares through `spend`, or each worker's own where the
 * shared store is off or away.
 */
export function importLimit(
  spend: Spend = localBudgets(),
  metrics?: RateMetrics
): ImportLimit {
  const take = async (bucket: Bucket): Promise<number> => {
    const start = performance.now()
    const result = await spend([bucket])
    metrics?.record(
      [bucket],
      'import',
      'http',
      result,
      performance.now() - start
    )
    return result.retryAfterSec
  }
  const refuse = (res: Response, message: string, wait: number): HttpError => {
    res.set('Retry-After', String(wait))
    res.set('Cache-Control', 'no-store')
    return rateLimited(message, wait)
  }
  return {
    admit: withAsync(async (req, res, next) => {
      const userId = req.actor?.userId
      const wait =
        userId == null
          ? 0
          : await take({
              key: `account:${userId}:import-plays`,
              budget: IMPORT_RATE,
              scope: 'account',
              tier: 'import'
            })
      if (wait > 0)
        throw refuse(res, 'Too many imports. Try again shortly.', wait)
      next()
    }),
    run: async (res, userId, work) => {
      const lease: Bucket = {
        key: `account:${userId}:import-running`,
        budget: [IMPORT_LEASE_MS, 1],
        scope: 'account',
        tier: 'import'
      }
      if ((await take(lease)) > 0)
        throw refuse(
          res,
          'Another import of yours is still running. Try again shortly.',
          BUSY_RETRY_SEC
        )
      const start = performance.now()
      try {
        return await work()
      } finally {
        // Past its time the place has lapsed, and may be another replay's.
        if (performance.now() - start < IMPORT_LEASE_MS)
          await spend([{ ...lease, units: -1 }])
      }
    }
  }
}
