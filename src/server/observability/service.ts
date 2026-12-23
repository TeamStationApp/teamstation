import type express from 'express'
import type { Kysely } from 'kysely'

import type { Database } from '../db/database'
import { pruneAnalytics } from './analytics'
import { AnalyticsReader } from './query'
import { analyticsRoutes } from './routes'

/** Calls `run` every `ms` until the returned function cancels it. */
export type Repeat = (run: () => void, ms: number) => () => void

const repeat: Repeat = (run, ms) => {
  const timer = setInterval(run, ms)
  // A server stopping on its own must not wait for its next prune.
  timer.unref()
  return () => {
    clearInterval(timer)
  }
}

/**
 * Runs `prune` every `intervalMs`, one at a time: a tick while a prune runs
 * starts none, so a slow database never piles prunes up. A failed prune is
 * left for the next tick. The returned stop cancels the ticks and resolves
 * once the running prune has settled, so nothing queries after it.
 */
export function pruneOnSchedule(
  prune: () => Promise<void>,
  intervalMs: number,
  every: Repeat = repeat
): () => Promise<void> {
  let running: Promise<void> | undefined
  const cancel = every(() => {
    if (running != null) return
    running = prune()
      .catch(() => {})
      .finally(() => {
        running = undefined
      })
  }, intervalMs)
  return async () => {
    cancel()
    await running
  }
}

/** Own the reader pool and maintenance timer for this server's lifetime. */
export function startAnalytics(
  app: express.Express,
  db: Kysely<Database>,
  readerUrl?: string,
  intervalMs = 3600000
): () => Promise<void> {
  const reader = readerUrl == null ? undefined : new AnalyticsReader(readerUrl)
  app.use('/api/v1', analyticsRoutes(db, reader))
  const stopPrunes = pruneOnSchedule(async () => {
    await pruneAnalytics(db)
  }, intervalMs)
  return async () => {
    await stopPrunes()
    await reader?.close()
  }
}
