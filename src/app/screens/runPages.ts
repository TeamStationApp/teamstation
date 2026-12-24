import { useEffect } from 'react'

/** How many draft and assessment pages have been opened since the start. */
let opened = 0

/**
 * Called by each page of a draft or an assessment: what Home shows of them
 * may have changed there, whichever way the page was reached.
 */
export function useRunPage(): void {
  useEffect(() => {
    opened++
  }, [])
}

/** The count `useRunPage` keeps: another than before, a page was opened. */
export const runPagesOpened = (): number => opened
