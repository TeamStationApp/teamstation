import { createContext } from 'react'

/**
 * Told by content under a pinned head as one of its boxes starts to ease its
 * height: `change` is how far the content will grow (or shrink, below 0) by
 * the end, `ms` how long that takes. The head then does its work for the
 * change once, rather than on every frame of the ease. Absent, nothing is
 * told.
 *
 * One that can take longer than `ms`, paced by the frames drawn, `holds` the
 * head at that work: `ms` is then the least it lasts, and it goes on until the
 * function answered is called, once the ease has ended or been given up.
 */
export type EaseContent = (
  change: number,
  ms: number,
  holds?: boolean
) => (() => void) | undefined

export const ContentEase = createContext<EaseContent | undefined>(undefined)
