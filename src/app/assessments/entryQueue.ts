export type EntryValue = number | string | null
export interface EntryCell {
  playerId: string
  ratingId: string
  version: number
  value: EntryValue
  phase: 'saving' | 'saved' | 'error'
  error?: string
}
interface Job {
  cell: EntryCell
  pending?: { value: EntryValue; version: number }
  running: boolean
  timer?: ReturnType<typeof setTimeout>
}

/** A queued edit follows the original player and station, even after sorting or navigating away. */
export interface EntryQueue {
  get: (playerId: string, ratingId: string) => EntryCell | undefined
  change: (
    playerId: string,
    ratingId: string,
    value: EntryValue,
    version: number
  ) => void
  retry: (playerId: string, ratingId: string) => void
  flushAll: () => Promise<void>
}
export function entryQueue(
  write: (cell: EntryCell) => Promise<{ version: number }>,
  notify: () => void,
  delay = 140
): EntryQueue {
  const jobs = new Map<string, Job>()
  const key = (p: string, r: string): string => JSON.stringify([p, r])
  async function flush(job: Job): Promise<void> {
    if (job.running) return
    clearTimeout(job.timer)
    job.running = true
    try {
      // A timeout after a successful write replays that exact value/expected version before any newer edit.
      do {
        const pending = job.pending ?? {
          version: job.cell.version,
          value: job.cell.value
        }
        job.pending = pending
        const reply = await write({ ...job.cell, ...pending })
        job.cell.version = reply.version
        job.pending = undefined
        if (job.cell.value === pending.value) break
      } while (true)
      job.cell.phase = 'saved'
      delete job.cell.error
    } catch (e) {
      job.cell.phase = 'error'
      job.cell.error = e instanceof Error ? e.message : 'Could not save rating.'
    } finally {
      job.running = false
      notify()
    }
  }
  return {
    get: (p: string, r: string) => jobs.get(key(p, r))?.cell,
    change: (
      playerId: string,
      ratingId: string,
      value: EntryValue,
      version: number
    ) => {
      const id = key(playerId, ratingId)
      const job = jobs.get(id) ?? {
        cell: { playerId, ratingId, value, version, phase: 'saving' },
        running: false
      }
      jobs.set(id, job)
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
      if (job == null || job.running) return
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
}
