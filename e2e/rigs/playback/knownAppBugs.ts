import { appBug, type Disabled } from '../../core/spec'

// App bugs that switch phone-playback rows off (`disabled` on its spec).
// Re-enabling a row is deleting its entry once the issue is fixed.

/**
 * In Safari a single-angle grid stays "Waiting for the pictures to catch
 * up…" after a seek: the gate's escape for a paused element wants a second
 * buffered ahead, and a paused Safari element loads less than that.
 */
export const SAFARI_SEEK_HELD: Disabled = {
  ...appBug(
    242,
    'in Safari a single-angle grid stays held after a seek: a paused Safari element buffers 0.4-0.8 s, under the 1 s the gate waits for'
  ),
  surfaces: ['web-safari-ios']
}
