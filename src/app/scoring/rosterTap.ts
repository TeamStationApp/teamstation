import { createContext, type ReactNode } from 'react'

/**
 * What a change did to one slot of the lists the editor draws: another card in
 * the same slot (`swap`), a slot that is new there (`open`), slots closed just
 * before it (`close`), or a card dropped into a place already there, which did
 * not need the room the drag opened (`fill`).
 */
export interface RosterMove {
  kind: 'swap' | 'open' | 'close' | 'fill'
  /** `rosterSlotId` of the slot, once the change is drawn. */
  slot: string
  /**
   * The height a `close` takes back, gaps included; how much taller than its
   * own the place is that a `fill` takes.
   */
  room?: number
  /** What stood in the place before, fading out where it was. */
  was?: ReactNode
}

/** One tap's or drop's moves, which the slots it names make together. */
export interface RosterChange {
  moves: RosterMove[]
  /** Set once it has been drawn: a slot mounted later has no part in it. */
  done: boolean
}

export interface RosterTaps {
  /** The editor's last change. */
  change: RosterChange | null
  /** The height of the lineup card last measured. */
  cardHeight: { current: number }
  /** The height of each slot, by its id. */
  heights: Map<string, number>
  /** What each slot last drew, by its id. */
  contents: Map<string, ReactNode>
  /** The room a drag last opened. */
  room: { current: number }
}

export const RosterTapContext = createContext<RosterTaps | null>(null)

/** A slot's id: its drop target, or for a card on the bench its player. */
export function rosterSlotId(
  target: string | undefined,
  player: number | undefined
): string | undefined {
  return target ?? (player == null ? undefined : `bench-${player}`)
}

/** The list a slot stands in. */
const listOf = (slot: string): string => slot.split('-')[0]

/** A change that moves other cards of the list `slot` stands in. */
export function movesListOf(change: RosterChange, slot: string): boolean {
  return change.moves.some(
    move => move.kind !== 'swap' && listOf(move.slot) === listOf(slot)
  )
}
