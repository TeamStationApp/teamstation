import type { Kysely } from 'kysely'

import { isSoftball } from '../../common/gameRules/types'
import type { Stoppable } from '../backgroundJobs'
import type { Database } from '../db/database'
import { readSnapshot } from '../db/readSnapshot'
import { loadGameRules } from '../gameRules/loadGameRules'
import { modelSettings } from '../modelSettings'
import { runSpoken } from '../users/readerNames'
import { type RecapInput, recapMaterial } from './input'
import type { RecapWriter } from './model'
import {
  type ClaimedRecap,
  claimRecaps,
  dropRecap,
  failRecap,
  finishRecap,
  returnRecap
} from './queue'
import { recapVersion, scopeOf, type StoredScope, storedScope } from './version'

/** The most calls to the model at once. */
export const RECAP_CALLS = 3
const TICK_MS = 1000
/** The wait after a busy provider that names none, and the most it grows to. */
const FIRST_PAUSE_MS = 30_000
const LONGEST_PAUSE_MS = 10 * 60_000
/** The longest wait a provider is taken at its word for. */
const LONGEST_RETRY_AFTER_MS = 24 * 60 * 60_000

export interface RecapWorkerOptions {
  db: Kysely<Database>
  write: RecapWriter
  log?: (line: string) => void
  now?: () => number
  /** How often it looks for due rows. */
  tickMs?: number
}

/** What a recap is written from, read at one moment. */
interface RecapJob {
  input: RecapInput
  /** Whether the game is played under a softball set. */
  softball: boolean
  version: string
  scope: StoredScope
}

/**
 * Null for a game that is no longer final, holds a forfeit, or holds no play
 * to tell of.
 */
async function readJob(
  db: Kysely<Database>,
  gameId: string
): Promise<RecapJob | null> {
  return await runSpoken(
    async () =>
      await readSnapshot(db, async trx => {
        const game = await trx
          .selectFrom('games')
          .select('id')
          .where('id', '=', gameId)
          .where('status', '=', 'final')
          .where('official_result', 'is', null)
          .executeTakeFirst()
        const material = game == null ? null : await recapMaterial(trx, gameId)
        if (material == null) return null
        const scope = storedScope(material.scope)
        return {
          input: material.input,
          softball: isSoftball((await loadGameRules(trx, gameId)).rules),
          scope,
          version: await recapVersion(trx, gameId, scopeOf(scope))
        }
      })
  )
}

/** Where something went wrong, and never what it said: it may quote a name. */
function placeOf(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown'
  const frame = error.stack?.split('\n').find(line => /^\s+at /.test(line))
  return `${error.name}${frame == null ? '' : ` ${frame.trim()}`}`
}

/**
 * Writes the recaps that are due, on the node's primary. Each tick it takes
 * as many due rows as it has calls free. Its own queries run one after
 * another, so it holds one of the primary's few connections at most, and none
 * while a model is writing.
 *
 * A provider with no room is no game's failure: the attempt is given back,
 * and nothing is taken until the provider said to ask again.
 */
export function startRecapWorker(options: RecapWorkerOptions): Stoppable {
  const {
    db,
    write,
    log = line => {
      console.error(line)
    },
    now = Date.now,
    tickMs = TICK_MS
  } = options
  const stopping = new AbortController()
  const { signal } = stopping
  const jobs = new Set<Promise<void>>()
  let turn: Promise<unknown> = Promise.resolve()
  let taking: Promise<void> | undefined
  let pausedUntil = 0
  /** Counts the pauses, so a call knows of one begun while it was out. */
  let pauses = 0
  /** The last pause this worker chose itself; 0 once the provider answers. */
  let backoffMs = 0

  /** Runs one read or write after every one before it. */
  const inTurn = async <T>(step: () => Promise<T>): Promise<T> => {
    const result = turn.then(step)
    turn = result.catch(() => undefined)
    return await result
  }

  /**
   * The provider is busy. Calls that were out together are answered so
   * together: only the first of them begins a pause.
   */
  const pause = (retryAfterMs: number | null, pausesBefore: number): void => {
    const together = pauses !== pausesBefore
    if (retryAfterMs == null) {
      if (together) return
      backoffMs =
        backoffMs === 0
          ? FIRST_PAUSE_MS
          : Math.min(backoffMs * 2, LONGEST_PAUSE_MS)
    }
    const wait = Math.min(retryAfterMs ?? backoffMs, LONGEST_RETRY_AFTER_MS)
    pausedUntil = Math.max(pausedUntil, now() + wait)
    if (!together) pauses++
  }

  const work = async (claimed: ClaimedRecap): Promise<void> => {
    const { gameId, attempt } = claimed
    const giveBack = async (): Promise<void> => {
      const waitMs = signal.aborted ? 0 : Math.max(0, pausedUntil - now())
      await inTurn(async () => {
        await returnRecap(db, claimed, waitMs)
      })
    }
    let job: RecapJob | null
    let model: string
    try {
      job = await inTurn(async () => await readJob(db, gameId))
      // Read for each attempt: a node administrator may have changed it.
      model = (await inTurn(async () => await modelSettings(db))).recapSlug
    } catch (error) {
      log(`recap ${gameId}: its game would not read: ${placeOf(error)}`)
      await inTurn(async () => {
        await failRecap(db, claimed, 'outside')
      })
      return
    }
    if (job == null) {
      await inTurn(async () => {
        await dropRecap(db, claimed)
      })
      return
    }
    // The provider said to wait, or the server to stop, while it was read.
    if (signal.aborted || now() < pausedUntil) {
      await giveBack()
      return
    }
    const pausesBefore = pauses
    const { input, softball, version, scope } = job
    const outcome = await write({
      gameId,
      attempt,
      input,
      softball,
      model,
      signal
    })
    if (outcome.kind === 'busy') {
      pause(outcome.retryAfterMs, pausesBefore)
      await giveBack()
      return
    }
    if (pauses === pausesBefore) backoffMs = 0
    if (outcome.kind === 'written') {
      const { document } = outcome
      const stored = await inTurn(
        async () => await finishRecap(db, claimed, { document, version, scope })
      )
      if (!stored) log(`recap ${gameId}: dropped, its game has moved on`)
    } else if (signal.aborted) await giveBack()
    else {
      const { cause } = outcome
      await inTurn(async () => {
        await failRecap(db, claimed, cause)
      })
    }
  }

  const take = async (): Promise<void> => {
    const free = RECAP_CALLS - jobs.size
    if (free <= 0 || now() < pausedUntil) return
    const claimed = await inTurn(async () => await claimRecaps(db, free))
    for (const row of claimed) {
      const job = work(row)
        // Its lease runs out, and the row is taken again.
        .catch((error: unknown) => {
          log(`recap ${row.gameId}: left to its lease: ${placeOf(error)}`)
        })
        .finally(() => {
          jobs.delete(job)
        })
      jobs.add(job)
    }
  }

  const tick = (): void => {
    taking ??= take()
      .catch((error: unknown) => {
        log(`recaps: none taken: ${placeOf(error)}`)
      })
      .finally(() => {
        taking = undefined
      })
  }
  const timer = setInterval(tick, tickMs)
  timer.unref()
  tick()

  return {
    // Ends each call under way and gives its attempt back.
    stop: async () => {
      clearInterval(timer)
      stopping.abort()
      await taking
      await Promise.all(jobs)
    }
  }
}
