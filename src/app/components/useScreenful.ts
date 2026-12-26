import { useEffect, useRef, useState } from 'react'

import { type LeavingEntry, useLeaving } from './Reveal'

/** The rows that fill a tall phone's screen: only these move as a list changes. */
export const SCREENFUL = 10
/** A little past the time a row takes to grow in (`Reveal`). */
export const GROWN_MS = 300

/** One of the items `useScreenful` draws. */
export interface ScreenfulEntry<T> extends LeavingEntry<T> {
  /** Near the top, where it is seen to come: it may grow in. */
  near: boolean
}

/**
 * The items to draw as `useLeaving` gives them, for a list one change can
 * give or take many rows of (a search's results): the rows a screen holds
 * come and go in their own `Reveal`, and those below it wait until these have
 * grown, then stand. A frame of the change draws a screenful, not every row,
 * so it is not a slow one. A row below the screen goes at once.
 *
 * `size` counts the rows from the list's top that may move, for a list that
 * grows from its middle. `stands` draws a change whole and at once: the rows
 * come with the section they are in.
 */
export function useScreenful<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  { size = SCREENFUL, stands = false }: { size?: number; stands?: boolean } = {}
): { entries: Array<ScreenfulEntry<T>>; gone: (key: string) => void } {
  // The items last drawn whole; the first ones are at once.
  const [whole, setWhole] = useState(items)
  const [given, setGiven] = useState(items)
  const [drawn, setDrawn] = useState(items)
  const had = useRef(new Set(items.map(keyOf)))
  if (items !== given || (whole === items && drawn !== items)) {
    setGiven(items)
    // Those already drawn stay, wherever they are now.
    const now =
      stands || whole === items || items.length <= size
        ? items
        : items.filter(
            (item, index) => index < size || had.current.has(keyOf(item))
          )
    // With none held back the change is drawn whole here, and no timer has
    // the host draw it a second time.
    const all = now.length === items.length
    if (all) setWhole(items)
    setDrawn(all ? items : now)
  }
  useEffect(() => {
    had.current = new Set(drawn.map(keyOf))
  }, [drawn, keyOf])
  useEffect(() => {
    if (whole === items) return
    const timer = setTimeout(() => {
      setWhole(items)
    }, GROWN_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [whole, items])
  const { entries, gone } = useLeaving(drawn, keyOf)
  // The rows leaving above one that comes give their room up to it.
  let standing = 0
  const near = entries.map((entry, index) => ({
    ...entry,
    near: (entry.shown ? standing++ : index) < size
  }))
  useEffect(() => {
    for (const entry of near) if (!entry.shown && !entry.near) gone(entry.key)
  })
  return { entries: near.filter(entry => entry.shown || entry.near), gone }
}
