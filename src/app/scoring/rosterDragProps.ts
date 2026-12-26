import type React from 'react'
export interface RosterDragProps {
  targetId?: string
  playerId?: number
  label?: string
  /** Player information announced with the control action. */
  value?: string
  disabled?: boolean
  /**
   * Mouse dragging starts immediately anywhere on the card; touch still holds
   * to preserve scrolling. Without it, only a press on the card's RosterGrip
   * picks it up at once.
   */
  immediateMouseDrag?: boolean
  /**
   * No hold on any pointer: a contact that travels 10 px drags at once and a
   * shorter one is a tap.
   */
  immediate?: boolean
  /** A drop target at a fixed spot, which a lifted card never shifts. */
  fixed?: boolean
  onTap?: () => void
  onReorder?: (delta: number) => void
  insertion?: 'row' | 'end'
  /**
   * What a screen reader calls a reorderable card on the web, in place of
   * "draggable lineup row", for a list that is not a lineup.
   */
  roleDescription?: string
  /**
   * What a screen reader calls the insertion line, in place of "Lineup
   * insertion point".
   */
  insertionLabel?: string
  /** Takes a dropped card; `false` when it did not, so the card goes back. */
  onDropPlayer?: (id: number, edge?: 'before' | 'after') => unknown
  /**
   * For a list whose rows hold the gap between them (`RosterKeptCards`): told
   * as a drag lifts the card and puts it down, so its row gives that gap
   * back. Without it the lifted card takes it back by its own margin.
   */
  onLifted?: (lifted: boolean) => void
  children: React.ReactNode
}

/** The props of a card on its way out: drawn as it was, and of no use. */
export const rosterCardOut = (props: RosterDragProps): RosterDragProps => ({
  ...props,
  targetId: undefined,
  playerId: undefined,
  onTap: undefined,
  onReorder: undefined,
  onDropPlayer: undefined
})

export interface RosterGripProps {
  /** "Drag <name>", what a screen reader calls the grip. */
  label: string
  color: string
}
