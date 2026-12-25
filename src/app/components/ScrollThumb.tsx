import React, { useLayoutEffect } from 'react'
import Animated, {
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { useTheme } from '../theme/ThemeContext'
import { EASE_OUT } from './presenceMotion'

// The fade is the same with Reduce Motion on: it moves nothing.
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

/**
 * The bar's track along a scroll view `view` tall holding `all`, `inset`
 * from either end, and its length there, never under `shortest`.
 */
function thumbGeometry(
  view: number,
  all: number,
  inset: number,
  shortest: number
): { track: number; length: number } {
  'worklet'
  const track = Math.max(0, view - 2 * inset)
  const length =
    all > 0 ? Math.min(track, Math.max(shortest, (track * view) / all)) : track
  return { track, length }
}

export interface ScrollThumbProps {
  /** The scroll view's vertical offset, from its scroll handler. */
  offset: SharedValue<number>
  /** The scroll view's height as drawn, frame by frame. */
  viewport: SharedValue<number>
  /** The height of everything the scroll view holds, as it is laid out. */
  content: SharedValue<number>
  /** Whether the content overflows: the bar fades in, and out once it fits. */
  shown: boolean
  /** Room kept from the scroll view's top and bottom edges, for its corners. */
  inset: number
  /** Room kept from its right edge, past its border. */
  edge: number
}

/**
 * A scroll view's place in what it holds, drawn as a thin bar along its
 * right edge in the card's detail colour, for a list that must show it
 * scrolls. Android draws its own bar in the colour of the phone's system
 * theme, not the app's: a dark phone's light bar vanishes on a light card.
 * It is drawn in the scroll view's parent, at the scroll view's origin, and
 * takes no touches.
 */
export function ScrollThumb(props: ScrollThumbProps): React.ReactElement {
  const theme = useTheme()
  const { offset, viewport, content, inset, edge } = props
  const opacity = useSharedValue(0)
  useLayoutEffect(() => {
    opacity.value = withTiming(props.shown ? 1 : 0, props.shown ? SHOW : HIDE)
  }, [props.shown, opacity])
  const width = theme.rem(0.25)
  const shortest = theme.rem(2)
  // Each style reads the shared values itself, so that its mapper follows
  // them; the geometry is a module worklet, the same function every render.
  // Two styles: a scroll frame moves the bar by a transform alone, never its
  // height, which would send it through a layout commit on every frame.
  const sized = useAnimatedStyle(() => ({
    height: thumbGeometry(viewport.value, content.value, inset, shortest).length
  }))
  const placed = useAnimatedStyle(() => {
    const view = viewport.value
    const all = content.value
    const { track, length } = thumbGeometry(view, all, inset, shortest)
    const range = all - view
    const at = range > 0 ? Math.min(1, Math.max(0, offset.value / range)) : 0
    return {
      opacity: opacity.value,
      transform: [{ translateY: inset + (track - length) * at }]
    }
  })
  return (
    <Animated.View
      testID="scroll-thumb"
      pointerEvents="none"
      style={[
        {
          position: 'absolute',
          top: 0,
          right: edge,
          width,
          borderRadius: width / 2,
          backgroundColor: theme.cardDetailColor
        },
        sized,
        placed
      ]}
    />
  )
}
