import { useCallback, useEffect, useRef } from 'react'

/**
 * One read. `first` is true for the first sent on this screen alone. Once
 * the answer is in hand, `lands` says whether to show it: not after a later
 * read's answer landed, nor once the screen has gone. A read that throws is
 * let go.
 */
export type SpacedRead = (first: boolean, lands: () => boolean) => Promise<void>

/**
 * Sends `read` when asked, at most once every `everyMs`: at once when that
 * long has passed since the last, and otherwise at the period's end, once
 * however many ask meanwhile.
 */
export function useSpacedRead(read: SpacedRead, everyMs: number): () => void {
  const lastAt = useRef<number | undefined>(undefined)
  const waiting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  /** How many reads were sent, and which of them landed last. */
  const sent = useRef(0)
  const landed = useRef(0)
  const gone = useRef(false)

  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      clearTimeout(waiting.current)
      waiting.current = undefined
      // The reads still out answer what is no longer on show.
      landed.current = sent.current
    }
  }, [read])

  return useCallback(() => {
    if (gone.current || waiting.current != null) return
    const wait =
      lastAt.current == null
        ? 0
        : Math.max(0, lastAt.current + everyMs - Date.now())
    waiting.current = setTimeout(() => {
      waiting.current = undefined
      const first = lastAt.current == null
      lastAt.current = Date.now()
      const number = ++sent.current
      read(first, () => {
        if (number <= landed.current) return false
        landed.current = number
        return true
      }).catch(() => undefined)
    }, wait)
  }, [read, everyMs])
}
