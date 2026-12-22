import React, { useEffect } from 'react'
import { StyleSheet, Text, type TextProps, View } from 'react-native'
import Animated, {
  interpolateColor,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { useTheme } from '../theme/ThemeContext'
import { EASE_OUT } from './presenceMotion'

// A change of colour alone, the same with Reduce Motion on.
const FADE = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/** How muted it is drawn: 0 in full colour, 1 muted, run between the two. */
function useMuted(muted: boolean): SharedValue<number> {
  const progress = useSharedValue(muted ? 1 : 0)
  useEffect(() => {
    progress.value = withTiming(muted ? 1 : 0, FADE)
  }, [muted, progress])
  return progress
}

interface MutedTextProps extends TextProps {
  muted: boolean
  /** Its colour when not muted. */
  color: string
}

/**
 * A row's words, in `color` or muted. With `fades` they run between the two
 * as `muted` changes; without, they are drawn as plain text.
 */
export function MutedText({
  fades,
  ...props
}: MutedTextProps & { fades: boolean }): React.ReactElement {
  const theme = useTheme()
  if (fades) return <FadingText {...props} />
  const { muted, color, style, ...rest } = props
  return (
    <Text
      {...rest}
      style={[style, muted && { color: theme.tertiaryTextColor }]}
    />
  )
}

function FadingText({
  muted,
  color,
  style,
  ...rest
}: MutedTextProps): React.ReactElement {
  const faint = useTheme().tertiaryTextColor
  const progress = useMuted(muted)
  const colors = useAnimatedStyle(
    () => ({
      color: interpolateColor(progress.value, [0, 1], [color, faint])
    }),
    [color, faint, progress]
  )
  return <Animated.Text {...rest} style={[style, colors]} />
}

/**
 * A row's mark, `draw`n in its full or its faint colour. With `fades` the
 * two are drawn one over the other, and one fades as the other comes.
 */
export function MutedMark({
  muted,
  fades,
  draw
}: {
  muted: boolean
  fades: boolean
  draw: (faint: boolean) => React.ReactElement
}): React.ReactElement {
  return fades ? <FadingMark muted={muted} draw={draw} /> : draw(muted)
}

function FadingMark({
  muted,
  draw
}: {
  muted: boolean
  draw: (faint: boolean) => React.ReactElement
}): React.ReactElement {
  const progress = useMuted(muted)
  const full = useAnimatedStyle(() => ({ opacity: 1 - progress.value }))
  const faint = useAnimatedStyle(() => ({ opacity: progress.value }))
  return (
    <View>
      <Animated.View style={full}>{draw(false)}</Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, faint]}>
        {draw(true)}
      </Animated.View>
    </View>
  )
}
