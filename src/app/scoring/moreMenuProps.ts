import type { MoreInput } from './moreActions'
import type { ScoringState } from './scoringTypes'
export interface MoreMenuProps {
  state: ScoringState
  disabled: boolean
  onActive: (active: boolean) => void
  /**
   * Whether any of the web menu's panels is still drawn: said with `onActive`
   * as it opens, and outlasting it while they shrink away. The phone's menu
   * does not say.
   */
  onPanels?: (drawn: boolean) => void
  onChoose: (input: MoreInput) => void
}
