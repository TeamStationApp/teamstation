import React, { useEffect, useRef, useState } from 'react'
import type { StyleProp, ViewStyle } from 'react-native'
import Animated, {
  type CSSAnimationKeyframes,
  cubicBezier
} from 'react-native-reanimated'

import { FADE_IN_MS, FADE_OUT_MS } from './presenceMotion'

const FADING_IN: CSSAnimationKeyframes = {
  from: { opacity: 0 },
  to: { opacity: 1 }
}
const FADING_OUT: CSSAnimationKeyframes = {
  from: { opacity: 1 },
  to: { opacity: 0 }
}

/** `EASE_OUT`'s curve: the app's screen transitions' ease to a stop. */
const EASING = cubicBezier(0.2, 0.9, 0.3, 1)

/**
 * How long past its fade a view that went is still drawn if the fade never
 * reported its end (a screen hidden as it went, where nothing animates).
 */
const LATE_MS = 400

/**
 * A view that fades in where it stands as `shown` turns on and fades out where
 * it stands as it turns off, never changing its size or place: the same view
 * throughout, so what it holds stays drawn as it was until its fade ends
 * (`onHidden`), read by nobody and taking no touch while it goes.
 *
 * The fade is a Reanimated CSS animation: CSS keyframes on the web, which the
 * browser starts with the first frame it draws, however long that frame takes
 * to come, and Reanimated's own on the UI thread natively. It is the motion
 * with Reduce Motion on as well: it only fades.
 */
export function FadeView({
  shown,
  from,
  onHidden,
  style,
  testID,
  pointerEvents,
  accessibilityLiveRegion,
  children
}: {
  shown: boolean
  /** The opacity it is first drawn at; where `shown` puts it by default. */
  from?: number
  /** Once it has faded out, after `shown` turned off. */
  onHidden?: () => void
  style?: StyleProp<ViewStyle>
  testID?: string
  /** The touches it takes while shown; going, it takes none. */
  pointerEvents?: ViewStyle['pointerEvents']
  accessibilityLiveRegion?: 'none' | 'polite' | 'assertive'
  children?: React.ReactNode
}): React.ReactElement {
  // It moves once `shown` changes, or from its first drawing if `from` is not
  // where `shown` puts it.
  const [moving, setMoving] = useState(from != null && from !== (shown ? 1 : 0))
  const [was, setWas] = useState(shown)
  if (was !== shown) {
    setWas(shown)
    setMoving(true)
  }
  const hidden = useRef(onHidden)
  hidden.current = onHidden
  const going = useRef(false)
  going.current = moving && !shown
  const ended = (): void => {
    if (!going.current) return
    going.current = false
    hidden.current?.()
  }
  useEffect(() => {
    if (shown || !moving) return
    const late = setTimeout(ended, FADE_OUT_MS + LATE_MS)
    return () => {
      clearTimeout(late)
    }
  }, [shown, moving])
  return (
    <Animated.View
      testID={testID}
      accessibilityLiveRegion={accessibilityLiveRegion}
      aria-hidden={!shown}
      accessibilityElementsHidden={!shown}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      // A prop, not a style: the web compiles `box-none` only from a prop or
      // a created sheet, and drops it from an inline style, so the view's own
      // box would take every tap over what lies under it.
      pointerEvents={shown ? pointerEvents : 'none'}
      style={[
        style,
        { opacity: shown ? 1 : 0 },
        moving && {
          animationName: shown ? FADING_IN : FADING_OUT,
          animationDuration: shown ? FADE_IN_MS : FADE_OUT_MS,
          animationTimingFunction: EASING
        }
      ]}
      onCSSAnimationEnd={ended}
    >
      {children}
    </Animated.View>
  )
}
