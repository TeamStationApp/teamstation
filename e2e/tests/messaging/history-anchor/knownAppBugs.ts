import type { Disabled } from '../../../core/spec'

// App bugs that switch history-anchor scenarios off (`disabled` on a spec).
// Each spec lists the scenarios it switches off; re-enabling one is deleting
// its entry there once the issue is fixed.

/** "Load earlier messages" stays enabled but does nothing once the whole history is loaded. */
export const LOAD_EARLIER_INERT: Disabled = {
  issue: 'https://github.com/TeamStationApp/teamstation/issues/626',
  reason:
    '"Load earlier messages" stays enabled but loads nothing once the whole history is loaded, so paging to the reader anchor never ends'
}

/** The last attention jump lands past its target. */
export const LAST_ATTENTION_JUMP: Disabled = {
  issue: 'https://github.com/TeamStationApp/teamstation/issues/627',
  reason:
    'the last attention jump leaves the reader past its target, which never enters the reading band'
}
