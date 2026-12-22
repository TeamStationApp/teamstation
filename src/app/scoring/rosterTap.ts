import { createContext } from 'react'

/**
 * What a tap did to one place of a list the editor draws: another card in the
 * same slot, a new slot, or one closed just before it. That slot alone moves
 * for it (`RosterCardSlot`). A drag has already made its room, and `fill` is
 * a drop that did not need it: the card took a place already in the list.
 */
export interface RosterTap {
  kind: 'swap' | 'open' | 'close' | 'fill'
  /** The drop target of the slot, once the change is drawn. */
  target: string
  /** Set by the slot that has moved for it, which nothing repeats. */
  played: boolean
}

/**
 * The editor's last tap, the height of the lineup card last measured, the
 * height of each slot by its drop target, and the room a drag last opened.
 */
export interface RosterTaps {
  tap: RosterTap | null
  cardHeight: { current: number }
  heights: Map<string, number>
  room: { current: number }
}

export const RosterTapContext = createContext<RosterTaps | null>(null)
