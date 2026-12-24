import { Platform } from 'react-native'

/**
 * For the view of something that is drawn while it goes: on the web it is
 * `inert` from the render that takes it away, so no Tab, key, click or screen
 * reader reaches what is in it. Spread on that view. The phones have no such
 * thing, and need only `pointerEvents` and `aria-hidden`, which the view sets
 * itself.
 */
export function useLeavingCopy(leaving: boolean): { inert?: true } {
  return leaving && Platform.OS === 'web' ? { inert: true } : {}
}
