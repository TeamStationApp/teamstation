import { SAVED_PLAY, type Settlement } from './gameWrites'

/**
 * What the server works out from a save of the rosters with nothing scored:
 * a saved play's fields but the newest play's id and time, which a save of
 * the rosters stores none of.
 */
export const SAVED_ROSTERS: Settlement['changes'] & object = Object.fromEntries(
  Object.entries(SAVED_PLAY).filter(
    ([path]) => path !== 'events.scoringMutation'
  )
)
