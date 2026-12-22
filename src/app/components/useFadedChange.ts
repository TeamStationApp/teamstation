import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { afterDrawn } from './afterDrawn'
import { EASE_OUT } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'

// As fast as what comes and goes in place fades (`FADE_IN`, `FADE_OUT`). The
// viewer's setting chose this motion already, so Reanimated's own reading of
// it must not skip it as well.
const SHOW = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const HIDE = {
  duration: 120,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/** What to draw now, and the fade of the view that draws it. */
export interface FadedChange<T> {
  value: T
  /** The key of what is drawn, which waits for the fade as `value` does. */
  key: string
  /** For the view that holds it; none with motion on. */
  style: ReturnType<typeof useAnimatedStyle> | undefined
}

/**
 * With Reduce Motion on, a change that moves what a view holds happens while
 * the view cannot be seen: when `key` changes, it goes on answering the old
 * value while `style` fades the view out, then answers the new one as it
 * fades back in. The views are the same mounted ones throughout, so a button
 * inside keeps its focus, which drawing the old and the new side by side
 * (`CrossFade`, `ReducedCrossFade`) would lose. A second change on the way
 * starts from the opacity it has. A new `value` under the same `key` is
 * answered at once, as is everything with motion on.
 *
 * `of` names what the style is on (the tab on show): a change of `key` that
 * comes with a change of it is something else on show rather than a change of
 * what was there, and is answered at once.
 */
export function useFadedChange<T>(
  value: T,
  key: string,
  of?: string
): FadedChange<T> {
  const reduced = useMotionPreference(true)
  const [, redraw] = useState(0)
  // What the last commit drew.
  const last = useRef({ value, key, of })
  // Whether it has faded out, for what comes next to be drawn unseen.
  const empty = useRef(false)
  const waits =
    reduced &&
    !empty.current &&
    key !== last.current.key &&
    of === last.current.of
  const drawn = waits ? last.current : { value, key, of }
  const waiting = useRef(waits)
  const opacity = useSharedValue(1)
  // Whether it is less than whole, or may be: it keeps its style until it is,
  // should the viewer turn motion back on meanwhile.
  const dim = useRef(false)
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const faded = useCallback(() => {
    // Back to what it draws before it had gone: it is coming back already.
    if (!waiting.current) return
    empty.current = true
    redraw(count => count + 1)
  }, [])
  const whole = useCallback(() => {
    if (!waiting.current) dim.current = false
  }, [])
  // Whether what this commit draws is what was there, changed.
  const same = useRef(true)
  useLayoutEffect(() => {
    same.current = drawn.of === last.current.of
    last.current = drawn
    waiting.current = waits
    empty.current = false
  })
  const { of: drawnOf } = drawn
  useEffect(() => {
    if (waits) {
      dim.current = true
      opacity.value = withTiming(0, HIDE, done => {
        if (done === true) scheduleOnRN(faded)
      })
      return
    }
    if (!dim.current) return
    if (!same.current) {
      // Something else is on show: whole, at once.
      opacity.value = 1
      dim.current = false
      return
    }
    return afterDrawn(() => {
      opacity.value = withTiming(1, SHOW, done => {
        if (done === true) scheduleOnRN(whole)
      })
    })
  }, [waits, drawnOf, faded, opacity, whole])
  return {
    value: drawn.value,
    key: drawn.key,
    style: reduced || dim.current ? style : undefined
  }
}
