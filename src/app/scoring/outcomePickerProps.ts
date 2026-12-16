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
  /** The picker is the deck's only contact control: it fills the column. */
  fill?: boolean
}
