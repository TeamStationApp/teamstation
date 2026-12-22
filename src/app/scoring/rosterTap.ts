import { createContext } from 'react'

/**
 * What a tap did to one place of a list the editor draws: another card in the
 * same slot, a new slot, or one closed just before it. That slot alone moves
 * for it (`RosterCardSlot`); a drag has already made its room.
 */
export interface RosterTap {
  kind: 'swap' | 'open' | 'close'
  /** The drop target of the slot, once the change is drawn. */
  target: string
  /** Set by the slot that has moved for it, which nothing repeats. */
  played: boolean
}

/** The editor's last tap, and the height of the card last measured in a list. */
export interface RosterTaps {
  tap: RosterTap | null
  cardHeight: { current: number }
}

export const RosterTapContext = createContext<RosterTaps | null>(null)
