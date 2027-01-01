import type React from 'react'
import { createContext } from 'react'
import type { View } from 'react-native'

/**
 * Told by a pinned head's card, or by the content under it, as one of its
 * boxes starts to ease its height: `change` is how far it will grow (or
 * shrink, below 0) by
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

/**
 * Told by content under a pinned head once one of its boxes has got `by`
 * shorter at once, in the same commit and before anything measures it: a
 * browser's head then gives the page the room, so it is not pulled up to its
 * new end. Absent, the head is told ahead of the change (`ContentEase`).
 */
export type ShrankContent = (by: number) => void

export const ContentShrank = createContext<ShrankContent | undefined>(undefined)

/**
 * Scrolls a view of the content back to where the content starts under the
 * head, if its top has gone up under it: for what it says to be read once it
 * has changed. `animated`, the page eases there; otherwise it is there at
 * once. Absent, there is no head to scroll it to.
 */
export type ShowView = (
  view: React.ComponentRef<typeof View>,
  animated: boolean
) => void

export const ContentShow = createContext<ShowView | undefined>(undefined)
