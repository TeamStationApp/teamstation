import { useCallback, useEffect, useRef } from 'react'

/**
 * One read, `number` counting those sent on this screen from 1. Once its
 * outcome is in hand, `lands` says whether it still counts: not after a later
 * read's answer landed, nor once the screen has gone. With `answered` false
 * (it failed, or the phone's stored copy came) it only says so: an earlier
 * read's answer, still on its way, lands after it. A read that throws is let
 * go.
 */
export type SpacedRead = (
  number: number,
  lands: (answered: boolean) => boolean
) => Promise<void>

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
    // Never longer than a period, though the device's clock was set back.
    const wait =
      lastAt.current == null
        ? 0
        : Math.min(everyMs, Math.max(0, lastAt.current + everyMs - Date.now()))
    waiting.current = setTimeout(() => {
      waiting.current = undefined
      lastAt.current = Date.now()
      const number = ++sent.current
      read(number, answered => {
        if (number <= landed.current) return false
        if (answered) landed.current = number
        return true
      }).catch(() => undefined)
    }, wait)
  }, [read, everyMs])
}
