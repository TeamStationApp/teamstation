import { createContext } from 'react'

/**
 * Told by a pinned head's card, or by the content under it, as one of its
 * boxes starts to ease its height: `change` is how far it will grow (or
 * shrink, below 0) by
 * the end, `ms` how long that takes. The head then does its work for the
 * change once, rather than on every frame of the ease. Absent, nothing is
 * told.
 */
export type EaseContent = (change: number, ms: number) => void

export const ContentEase = createContext<EaseContent | undefined>(undefined)
