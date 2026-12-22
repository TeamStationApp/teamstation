import React, { useEffect, useRef, useState } from 'react'
import { View } from 'react-native'
import Animated, {
  interpolateColor,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { EASE_OUT } from './presenceMotion'
import { reducedMotionNow } from './useMotionPreference'

/** Chosen; its dot leaves a little quicker than it came (`UNCHOOSE`). */
const CHOOSE = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const UNCHOOSE = { ...CHOOSE, duration: 120 }

export interface RadioMarkProps {
  /** Whether this is the chosen one. */
  on: boolean
  testID?: string
}

/**
 * The ring beside a choice, drawn rather than typed.
 *
 * Both modals wrote `●` and `○` — U+25CF and U+25CB — as literal characters
 * in the app's own font, which has neither. That is the same mistake as the
 * `✉` on the account screen and the `◀` on the quarter-speed pill, and it
 * fails the same way: a browser quietly borrows the glyph from another font
 * and looks right, and iOS draws the missing-glyph box. These two are the
 * radio marks in the only two modals the app has, so both would have shown a
 * square where the selection should be.
 *
 * Two `View`s rather than a Material Symbol, which is what the account screen
 * used: a ring and a dot are a border-radius and a background, they need no
 * font at all, and the filled state is then exactly concentric with the empty
 * one — which a glyph pair is not, because `●` and `○` are drawn at different
 * optical sizes in most faces.
 *
 * The dot grows in and shrinks out as the ring's colour fades; with Reduce
 * Motion it only fades. A mark that has never changed is the two plain views:
 * the time zone list draws hundreds, and one at rest costs no motion.
 */
export function RadioMark(props: RadioMarkProps): React.ReactElement {
  const { on, testID } = props
  const styles = getStyles(useTheme())
  const [first] = useState(on)
  const [moved, setMoved] = useState(false)
  if (!moved && on !== first) setMoved(true)
  if (moved || on !== first)
    return <MovingMark on={on} from={first} testID={testID} />
  return (
    <View testID={testID} style={[styles.ring, on && styles.ringOn]}>
      {on && <View style={styles.dot} />}
    </View>
  )
}

/** A mark that has changed: drawn as it was (`from`), then easing to `on`. */
function MovingMark(
  props: RadioMarkProps & { from: boolean }
): React.ReactElement {
  const { on, from, testID } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const progress = useSharedValue(from ? 1 : 0)
  // Whether the dot keeps its size and only fades, read at each change.
  const still = useSharedValue(reducedMotionNow())
  // The dot is drawn while chosen and while it goes.
  const [dotted, setDotted] = useState(from)
  if (on && !dotted) setDotted(true)
  const chosen = useRef(on)
  chosen.current = on
  useEffect(() => {
    const gone = (): void => {
      // Chosen again as it went: it stays.
      if (!chosen.current) setDotted(false)
    }
    still.value = reducedMotionNow()
    progress.value = withTiming(
      on ? 1 : 0,
      on ? CHOOSE : UNCHOOSE,
      finished => {
        if (finished === true && !on) scheduleOnRN(gone)
      }
    )
  }, [on, progress, still])
  const unchosen = theme.secondaryTextColor
  const active = theme.activeColor
  const ringStyle = useAnimatedStyle(() => ({
    borderColor: interpolateColor(progress.value, [0, 1], [unchosen, active])
  }))
  const dotStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ scale: still.value ? 1 : progress.value }]
  }))
  return (
    <Animated.View testID={testID} style={[styles.ring, ringStyle]}>
      {dotted && <Animated.View style={[styles.dot, dotStyle]} />}
    </Animated.View>
  )
}

const SIZE_REM = 1
/** Half the ring, so the dot reads as filling it rather than sitting in it. */
const DOT_REM = 0.5

const getStyles = cacheStyles((theme: Theme) => ({
  ring: {
    width: theme.rem(SIZE_REM),
    height: theme.rem(SIZE_REM),
    borderRadius: theme.rem(SIZE_REM / 2),
    borderWidth: 1.5,
    borderColor: theme.secondaryTextColor,
    alignItems: 'center',
    justifyContent: 'center'
  },
  ringOn: {
    borderColor: theme.activeColor
  },
  dot: {
    width: theme.rem(DOT_REM),
    height: theme.rem(DOT_REM),
    borderRadius: theme.rem(DOT_REM / 2),
    backgroundColor: theme.activeColor
  }
}))
