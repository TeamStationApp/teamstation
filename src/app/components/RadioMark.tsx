import React, { useState } from 'react'
import { View } from 'react-native'
import Animated, {
  interpolateColor,
  useAnimatedStyle
} from 'react-native-reanimated'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { useMarked } from './useMarked'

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
 * Two views rather than a Material Symbol, which is what the account screen
 * used: a ring and a dot are a border-radius and a background, they need no
 * font at all, and the filled state is then exactly concentric with the empty
 * one — which a glyph pair is not, because `●` and `○` are drawn at different
 * optical sizes in most faces.
 *
 * Its first draw stands; chosen, the dot and the ring's colour fade in, and
 * out as another is. One never chosen is a plain ring, which animates
 * nothing: a list of every time zone draws hundreds of them.
 */
export function RadioMark(props: RadioMarkProps): React.ReactElement {
  const { on, testID } = props
  const styles = getStyles(useTheme())
  const [first] = useState(on)
  const [chosen, setChosen] = useState(on)
  if (on && !chosen) setChosen(true)
  if (!on && !chosen) return <View testID={testID} style={styles.ring} />
  return <ChosenMark on={on} comes={!first} testID={testID} />
}

/** A mark that is the chosen one, or has been. */
function ChosenMark(
  props: RadioMarkProps & {
    /** Chosen since the ring was drawn: it fades in as it is first drawn. */
    comes: boolean
  }
): React.ReactElement {
  const { on, comes, testID } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const { progress, marked } = useMarked(on, comes)
  const { secondaryTextColor: empty, activeColor: full } = theme
  const ringStyle = useAnimatedStyle(() => ({
    borderColor: interpolateColor(progress.value, [0, 1], [empty, full])
  }))
  const dotStyle = useAnimatedStyle(() => ({ opacity: progress.value }))
  return (
    <Animated.View testID={testID} style={[styles.ring, ringStyle]}>
      {marked && <Animated.View style={[styles.dot, dotStyle]} />}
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
  dot: {
    width: theme.rem(DOT_REM),
    height: theme.rem(DOT_REM),
    borderRadius: theme.rem(DOT_REM / 2),
    backgroundColor: theme.activeColor
  }
}))
