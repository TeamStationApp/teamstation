import { useCallback, useLayoutEffect, useRef } from 'react'

/**
 * A signal for the reads made for `key`, aborted once the key is another or
 * the screen is gone: a search typed over is not downloaded to be dropped.
 * It aborts before the next key's own reads begin.
 */
export function useReadSignal(key: string): () => AbortSignal {
  const reads = useRef<AbortController>(undefined)
  useLayoutEffect(
    () => () => {
      reads.current?.abort()
      reads.current = undefined
    },
    [key]
  )
  return useCallback(() => {
    reads.current ??= new AbortController()
    return reads.current.signal
  }, [])
}
