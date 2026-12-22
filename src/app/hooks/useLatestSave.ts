import { useEffect, useReducer, useRef } from 'react'

export interface LatestSaveOptions<Item extends object, Change extends object> {
  /**
   * Sends one request carrying `change`, every change it holds joined, over
   * `record`, the record as last answered, and answers the record as saved.
   * It is called as the request goes, so its body is built from the answer
   * to the request before it, never from the record when the change was
   * asked.
   */
  send: (change: Change, record: Item) => Promise<Item>
  /** How `record` reads with `change` made, as the host shows it. */
  apply: (record: Item, change: Change) => Item
  /**
   * The parts of the record the queue writes. An answer to the queue sets
   * only these and `outside` only the rest, so neither puts the other's
   * older parts back. Every part, and each answer taken whole, when not
   * given.
   */
  keys?: ReadonlyArray<keyof Item>
  /** A request goes: the host clears its notice and its error. */
  onSend?: () => void
  /** A request answered: the host shows the notice it carried. */
  onAnswer?: (notice: string) => void
  /**
   * A request failed: the host shows the one error a failed save shows. The
   * change it carried was `refused`, and one waiting behind it, never sent,
   * is `dropped` with it.
   */
  onFailure?: (
    failure: unknown,
    refused: Change,
    dropped: Change | null
  ) => void
}

export interface LatestSave<Item, Change> {
  /**
   * The record as last answered with every unanswered change made, in the
   * order asked: what the host shows and what its controls build on.
   */
  latest: Item | undefined
  /** The change in flight and the change waiting, joined; null with neither. */
  pending: Change | null
  /**
   * Asks a change, shown at once. It goes when the request in flight
   * answers, joined with any change asked meanwhile; the promise resolves
   * when the request carrying it answers and rejects when that fails.
   */
  save: (change: Change, notice?: string) => Promise<void>
  /**
   * Where the queue stands as a request that is not one of its own (a load,
   * a claim) goes out: give it to `outside` with that request's answer.
   */
  mark: () => number
  /**
   * Takes the answer to a request that is not a change of the record (a
   * load, a claim), sent at `since` from `mark`. With no save in flight at
   * any time while it was out, the answer is the record as it stands and is
   * taken whole. Otherwise it may have been read before a save committed:
   * it sets every part but the queue's keys, keeping those and every
   * unanswered change. While no record is held, it is taken whole.
   */
  outside: (answer: Item, since: number) => void
  /** `latest` as it is now, for a handler that runs after its render. */
  snapshot: () => Item | undefined
}

/** A change asked and not answered, with those asked after it while it waited. */
interface Asked<Change> {
  change: Change
  notice: string
  waiters: Array<{ resolve: () => void; reject: (failure: unknown) => void }>
}

/**
 * One request in flight for a record and one change waiting behind it, so
 * every write of the record is ordered and none is dropped. It keeps sending
 * once its host has gone (a change asked as the host unmounts, or one waiting
 * then), and from then on only stops drawing and calling the host's answers.
 */
export function useLatestSave<Item extends object, Change extends object>(
  options: LatestSaveOptions<Item, Change>
): LatestSave<Item, Change> {
  const host = useRef(options)
  host.current = options
  const mounted = useRef(true)
  const [, redraw] = useReducer((count: number) => count + 1, 0)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const queue =
    useRef<Omit<LatestSave<Item, Change>, 'latest' | 'pending'>>(undefined)
  const state = useRef<{
    answered: Item | undefined
    sending: Asked<Change> | null
    waiting: Asked<Change> | null
    /** How many requests have answered or failed. */
    settled: number
  }>({ answered: undefined, sending: null, waiting: null, settled: 0 })
  if (queue.current == null) {
    const now = state.current
    const shown = (): void => {
      if (mounted.current) redraw()
    }
    const send = (asked: Asked<Change>): void => {
      now.sending = asked
      if (mounted.current) host.current.onSend?.()
      host.current.send(asked.change, now.answered!).then(
        answer => {
          const { keys } = host.current
          now.answered =
            keys == null ? answer : { ...now.answered!, ...pick(answer, keys) }
          now.sending = null
          now.settled++
          for (const waiter of asked.waiters) waiter.resolve()
          if (mounted.current) host.current.onAnswer?.(asked.notice)
          const next = now.waiting
          now.waiting = null
          if (next != null) send(next)
          shown()
        },
        (failure: unknown) => {
          // What waited was built on the failed change: it goes too.
          const dropped = now.waiting
          now.sending = null
          now.waiting = null
          now.settled++
          for (const waiter of [...asked.waiters, ...(dropped?.waiters ?? [])])
            waiter.reject(failure)
          if (mounted.current)
            host.current.onFailure?.(
              failure,
              asked.change,
              dropped?.change ?? null
            )
          shown()
        }
      )
    }
    queue.current = {
      save: async (change, notice = '') => {
        await new Promise<void>((resolve, reject) => {
          const waiter = { resolve, reject }
          if (now.sending == null) send({ change, notice, waiters: [waiter] })
          else
            now.waiting =
              now.waiting == null
                ? { change, notice, waiters: [waiter] }
                : {
                    change: { ...now.waiting.change, ...change },
                    notice,
                    waiters: [...now.waiting.waiters, waiter]
                  }
          shown()
        })
      },
      // A request in flight at the mark settles after it, or is still in
      // flight; one sent since is either too.
      mark: () => now.settled,
      outside: (answer, since) => {
        const { keys } = host.current
        const saved = now.sending != null || now.settled !== since
        if (now.answered == null || !saved) now.answered = answer
        else if (keys != null)
          now.answered = { ...answer, ...pick(now.answered, keys) }
        shown()
      },
      snapshot: () => {
        let record = now.answered
        for (const asked of [now.sending, now.waiting])
          if (record != null && asked != null)
            record = host.current.apply(record, asked.change)
        return record
      }
    }
  }
  const { sending, waiting } = state.current
  return {
    ...queue.current,
    latest: queue.current.snapshot(),
    pending:
      sending == null
        ? null
        : waiting == null
          ? sending.change
          : { ...sending.change, ...waiting.change }
  }
}

/** The parts of `record` named by `keys`, each one even when it is unset. */
function pick<Item extends object>(
  record: Item,
  keys: ReadonlyArray<keyof Item>
): Partial<Item> {
  const part: Partial<Item> = {}
  for (const key of keys) part[key] = record[key]
  return part
}
