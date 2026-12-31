import React, {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState
} from 'react'
import {
  type GestureResponderEvent,
  Pressable,
  type PressableProps,
  StyleSheet,
  type ViewStyle
} from 'react-native'
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { EASE_OUT, fromFirstFrame } from './presenceMotion'

// Opacity alone, so it is the same with Reduce Motion.
const HOLD = {
  duration: 160,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
const FREE = { ...HOLD, duration: 120 }

/**
 * The style of what is faint while it is held: `to` is its opacity now, 1
 * once it is free, and a new one is eased to. First drawn, it stands there.
 */
export function useEasedOpacity(
  to: number
): ReturnType<typeof useAnimatedStyle<{ opacity: number }>> {
  const opacity = useSharedValue(to)
  const headed = useRef(to)
  useEffect(() => {
    // Where it heads already: on the web an ease to there would still run.
    if (headed.current === to) return
    headed.current = to
    opacity.value = fromFirstFrame(withTiming(to, to < 1 ? HOLD : FREE))
  }, [to, opacity])
  return useAnimatedStyle(() => ({ opacity: opacity.value }))
}

const Eases = createContext(false)

/**
 * Has the buttons and red text actions inside it ease to faint and back as
 * they are held and let go, with the setting rows' own timings. Outside it
 * they change at once.
 */
export function EasedHolds({
  children
}: {
  children: React.ReactNode
}): React.ReactElement {
  return <Eases.Provider value>{children}</Eases.Provider>
}

/** The view a button is: its own `Pressable`, or in `EasedHolds` one that eases. */
export function useHoldPressable(): React.ComponentType<
  PressableProps & React.RefAttributes<React.ComponentRef<typeof Pressable>>
> {
  return useContext(Eases) ? EasedPressable : Pressable
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

/** A `Pressable` that eases to the opacity its `style` gives it. */
export function EasedPressable({
  style,
  onPressIn,
  onPressOut,
  ...props
}: PressableProps &
  React.RefAttributes<
    React.ComponentRef<typeof Pressable>
  >): React.ReactElement {
  // An animated view takes no style that is a function, so what it would be
  // told of the press is kept here, from the same two events.
  const [pressed, setPressed] = useState(false)
  const { opacity, ...look }: ViewStyle =
    StyleSheet.flatten(
      typeof style === 'function' ? style({ pressed }) : style
    ) ?? {}
  const eased = useEasedOpacity(typeof opacity === 'number' ? opacity : 1)
  return (
    <AnimatedPressable
      {...props}
      onPressIn={(event: GestureResponderEvent) => {
        setPressed(true)
        onPressIn?.(event)
      }}
      onPressOut={(event: GestureResponderEvent) => {
        setPressed(false)
        onPressOut?.(event)
      }}
      style={[look, eased]}
    />
  )
}
