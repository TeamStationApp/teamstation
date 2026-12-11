import { appBug } from '../../core/spec'

// App bugs that switch chat scenarios off (`disabled` on a spec).
// Each spec lists the scenarios it switches off; re-enabling one is deleting
// its entry there once the issue is fixed.

/** "Load earlier messages" stays enabled but does nothing once the whole history is loaded. */
export const LOAD_EARLIER_INERT = appBug(
  626,
  '"Load earlier messages" stays enabled but loads nothing once the whole history is loaded, so paging to the reader anchor never ends'
)

/** The last attention jump lands past its target. */
export const LAST_ATTENTION_JUMP = appBug(
  627,
  'the last attention jump leaves the reader past its target, which never enters the reading band'
)
