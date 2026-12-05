import {
  entryDefinition,
  type RatingDefinition
} from '../../common/assessmentRubric'
import { HttpError } from '../../common/errors'

export type EntryValue = number | string | null
export interface EntryCell {
  playerId: string
  ratingId: string
  version: number
  value: EntryValue
  phase: 'saving' | 'saved' | 'error'
  error?: string
  reviewedDefinition?: string
  changedRating?: RatingDefinition
  serverValue?: EntryValue
}
interface Job {
  cell: EntryCell
  pending?: Pick<EntryCell, 'value' | 'version' | 'reviewedDefinition'>
  running?: Promise<void>
  timer?: ReturnType<typeof setTimeout>
}

/** A queued edit follows the original player and station, even after sorting or navigating away. */
export interface EntryQueue {
  get: (playerId: string, ratingId: string) => EntryCell | undefined
  change: (
    playerId: string,
    ratingId: string,
    value: EntryValue,
    version: number,
    reviewedDefinition?: string
  ) => void
  subscribe: (listener: (definitionChanged?: boolean) => void) => () => void
  acceptSaved: (playerId: string, ratingId: string) => void
  retry: (playerId: string, ratingId: string) => void
  flushAll: () => Promise<void>
}
// A visit may finish while its write is still in flight. Keep unfinished
// cells in the signed-in client's scope until a later visit can retry them.
const sessions = new WeakMap<object, Map<string, EntryQueue>>()
export function entryQueue(
  write: (cell: EntryCell) => Promise<{ version: number }>,
  scope: { owner: object; assessmentId: string; userId: string },
  delay = 140
): EntryQueue {
  const queues = sessions.get(scope.owner) ?? new Map<string, EntryQueue>()
  sessions.set(scope.owner, queues)
  const scopeKey = JSON.stringify([scope.assessmentId, scope.userId])
  const held = queues.get(scopeKey)
  if (held != null) return held
  const jobs = new Map<string, Job>()
  const listeners = new Set<(definitionChanged?: boolean) => void>()
  const retain = (): void => {
    if (
      listeners.size > 0 ||
      [...jobs.values()].some(j => j.cell.phase !== 'saved')
    ) {
      queues.set(scopeKey, queue)
    } else if (queues.get(scopeKey) === queue) {
      queues.delete(scopeKey)
    }
  }
  const notify = (definitionChanged?: boolean): void => {
    retain()
    for (const listener of listeners) listener(definitionChanged)
  }
  const key = (p: string, r: string): string => JSON.stringify([p, r])
  async function send(job: Job): Promise<void> {
    try {
      // A timeout after a successful write replays that exact value/expected version before any newer edit.
      do {
        const pending = job.pending ?? {
          version: job.cell.version,
          value: job.cell.value,
          reviewedDefinition: job.cell.reviewedDefinition
        }
        job.pending = pending
        try {
          const reply = await write({ ...job.cell, ...pending })
          job.cell.version = reply.version
        } catch (e) {
          // A validation rejection cannot have landed. Send an edit made while
          // waiting, or allow the next correction to replace this attempt.
          if (e instanceof HttpError && e.status === 400) {
            job.pending = undefined
            if (pending.value !== job.cell.value) continue
          }
          throw e
        }
        job.pending = undefined
        if (
          job.cell.value === pending.value &&
          job.cell.reviewedDefinition === pending.reviewedDefinition
        )
          break
      } while (true)
      job.cell.phase = 'saved'
      delete job.cell.error
    } catch (e) {
      job.cell.phase = 'error'
      job.cell.error = e instanceof Error ? e.message : 'Could not save rating.'
      if (e instanceof HttpError && e.code === 'conflict') {
        const detail = e.details as {
          reason?: string
          rating?: RatingDefinition
          version?: number
          value?: EntryValue
        } | null
        if (
          (detail?.reason === 'entryVersion' ||
            detail?.reason === 'entryDefinition') &&
          typeof detail.version === 'number' &&
          detail.value !== undefined
        ) {
          job.pending = undefined
          job.cell.version = detail.version
          job.cell.serverValue = detail.value
          job.cell.changedRating = detail.rating
          if (detail.rating != null) notify(true)
        }
      }
    }
  }
  async function flush(job: Job): Promise<void> {
    clearTimeout(job.timer)
    if (job.running != null) {
      await job.running
      return
    }
    if (job.cell.phase !== 'saving') {
      await Promise.resolve()
      return
    }
    job.running = send(job).finally(() => {
      job.running = undefined
      notify()
    })
    await job.running
  }
  const queue: EntryQueue = {
    subscribe: listener => {
      listeners.add(listener)
      retain()
      return () => {
        listeners.delete(listener)
        retain()
      }
    },
    acceptSaved: (p, r) => {
      const job = jobs.get(key(p, r))
      if (job?.cell.serverValue === undefined) return
      job.cell.value = job.cell.serverValue
      job.cell.phase = 'saved'
      delete job.cell.error
      delete job.cell.serverValue
      delete job.cell.changedRating
      notify()
    },
    get: (p: string, r: string) => jobs.get(key(p, r))?.cell,
    change: (
      playerId: string,
      ratingId: string,
      value: EntryValue,
      version: number,
      reviewedDefinition?: string
    ) => {
      const id = key(playerId, ratingId)
      const job: Job = jobs.get(id) ?? {
        cell: { playerId, ratingId, value, version, phase: 'saving' }
      }
      jobs.set(id, job)
      delete job.cell.changedRating
      job.cell.reviewedDefinition = reviewedDefinition
      delete job.cell.serverValue
      job.cell.value = value
      job.cell.phase = 'saving'
      delete job.cell.error
      clearTimeout(job.timer)
      job.timer = setTimeout(() => {
        flush(job).catch(() => undefined)
      }, delay)
      notify()
    },
    retry: (p: string, r: string) => {
      const job = jobs.get(key(p, r))
      if (job == null || job.running != null) return
      if (job.cell.changedRating != null) {
        job.cell.reviewedDefinition = entryDefinition(job.cell.changedRating)
        delete job.cell.changedRating
      }
      delete job.cell.serverValue
      job.cell.phase = 'saving'
      notify()
      flush(job).catch(() => undefined)
    },
    flushAll: async () => {
      await Promise.all(
        [...jobs.values()]
          .filter(j => j.cell.phase === 'saving')
          .map(async j => {
            await flush(j)
          })
      )
    }
  }
  return queue
}
