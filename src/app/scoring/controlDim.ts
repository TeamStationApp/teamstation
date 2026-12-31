import { Platform, type ViewStyle } from 'react-native'

import {
  EASE_OUT_CSS,
  GROW_IN_MS,
  GROW_OUT_MS
} from '../components/presenceMotion'

/** How long what comes and goes with a scoring menu takes, for a transition. */
export const menuTime = (coming: boolean): string =>
  `${coming ? GROW_IN_MS : GROW_OUT_MS}ms ${EASE_OUT_CSS}`

/**
 * A scoring control that takes no press is drawn dimmed. In a browser it dims
 * as a menu opens over the field, and comes back as the menu goes, with the
 * menu's own timing. It is a fade, so it runs under reduced motion too. On the
 * phones the `DisabledFade` around it dims it, and this gives nothing.
 */
export function controlDim(dimmed: boolean): ViewStyle {
  if (Platform.OS !== 'web') return {}
  const style: ViewStyle & Record<string, unknown> = {
    opacity: dimmed ? 0.5 : 1,
    transitionProperty: 'opacity',
    transitionDuration: `${dimmed ? GROW_IN_MS : GROW_OUT_MS}ms`,
    transitionTimingFunction: EASE_OUT_CSS
  }
  return style
}
