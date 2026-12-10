import type { Disabled } from '../../core/spec'

// App bugs that switch streaming scenarios off (`disabled` on a targeted
// spec). Re-enabling a scenario is deleting its `disabled` once the issue is
// fixed.

/** A paused seek into a camera's missing footage shows a white tile, not the notice. */
export const GAP_SEEK_WHITE_TILE: Disabled = {
  issue: 'https://github.com/TeamStationApp/teamstation/issues/631',
  reason:
    "a paused seek into a camera's missing footage shows a white tile instead of its notice, on Android, iPhone and iPad"
}
