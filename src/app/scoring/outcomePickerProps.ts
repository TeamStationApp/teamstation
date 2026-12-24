import type { DoublePlayKind, DoublePlayRow } from './doublePlay'
import type { ContactKind, Outcome } from './scoringContract'
export interface OutcomePickerProps {
  contactKind?: ContactKind
  hasRunners?: boolean
  disabled: boolean
  /**
   * The Double Play submenu's rows that apply now (`doublePlayRows`); with
   * none, the menu has no Double Play row.
   */
  doublePlays?: readonly DoublePlayRow[]
  onChoose: (outcome: Outcome) => void
  /** A Double Play submenu row was chosen. */
  onDoublePlay?: (kind: DoublePlayKind) => void
  onActive: (active: boolean) => void
  /**
   * Whether any of the web menu's panels is still drawn: said with `onActive`
   * as it opens, and outlasting it while they shrink away. The phone's menu is a modal, above
   * everything as it is, and does not say.
   */
  onPanels?: (drawn: boolean) => void
}
