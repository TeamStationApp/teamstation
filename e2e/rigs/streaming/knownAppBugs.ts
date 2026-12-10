import { appBug } from '../../core/spec'

// App bugs that switch streaming scenarios off (`disabled` on a targeted
// spec). Re-enabling a scenario is deleting its `disabled` once the issue is
// fixed.

/** A paused seek into a camera's missing footage shows a white tile, not the notice. */
export const GAP_SEEK_WHITE_TILE = appBug(
  631,
  "a paused seek into a camera's missing footage shows a white tile instead of its notice, on Android, iPhone and iPad"
)

/**
 * On iPad the camera tiles drift more than 500 ms apart. The disabled map
 * is per scenario, so this switches off drift#30min on every surface, not
 * only the iPad's.
 */
export const IPAD_TILE_DRIFT = appBug(
  635,
  'on iPad the camera tiles stay more than 500 ms apart; the scenario is switched off on every surface, as the disabled map cannot single out one'
)
