import { appBug } from '../../core/spec'

// App bugs that switch streaming scenarios off (`disabled` on a targeted
// spec). Re-enabling a scenario is deleting its `disabled` once the issue is
// fixed.

/** A paused seek into a camera's missing footage shows a white tile, not the notice. */
export const GAP_SEEK_WHITE_TILE = appBug(
  631,
  "a paused seek into a camera's missing footage shows a white tile instead of its notice, on Android, iPhone and iPad; on iOS a tile's notice is not readable either (app-testability:ios-tile-notice, a fix requirement on #631)"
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

/**
 * A camera that is out freezes with no notice on Android and Chrome (#631,
 * Case 2), and on iOS its notice is not readable at all (#631's iOS tile
 * notice requirement). The disabled map is per scenario, so this switches
 * off publisher-outage#45s as a whole, not only its during-outage check.
 */
export const OUTAGE_TILE_FREEZES = appBug(
  631,
  'a camera that is out freezes with no notice instead of saying so (#631 Case 2), and its notice is not readable on iOS; the whole scenario is switched off, as the disabled map cannot single out its during-outage check'
)
