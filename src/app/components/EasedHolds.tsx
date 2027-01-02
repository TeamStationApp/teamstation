import React, {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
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

type EasedOpacity = ReturnType<typeof useAnimatedStyle<{ opacity: number }>>

/**
 * The style of what is faint while it is held: `to` is its opacity now, 1
 * once it is free, and a new one is eased to. First drawn, it stands there,
 * or eases there `from` another.
 */
export function useEasedOpacity(to: number, from = to): EasedOpacity {
  const opacity = useSharedValue(from)
  const headed = useRef(from)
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

/** Exported for its test. */
export const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

/** A `Pressable` that eases to the opacity its `style` gives it. */
function EasedPressable({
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

/** Whether the buttons of a `HeldTogether` are held, and their one style. */
const Together = createContext<{ held: boolean; faint?: EasedOpacity }>({
  held: false
})

/**
 * Holds every `HeldPressable` inside it at once, for a page that draws
 * hundreds of them: they ease to `faint` and back by one style, so there is one
 * ease to run however many there are.
 */
export function HeldTogether({
  held,
  faint: to,
  children
}: {
  held: boolean
  /** Their opacity while held. */
  faint: number
  children: React.ReactNode
}): React.ReactElement {
  const faint = useEasedOpacity(held ? to : 1)
  const together = useMemo(() => ({ held, faint }), [held, faint])
  return <Together.Provider value={together}>{children}</Together.Provider>
}

/**
 * A button of a `HeldTogether`, which takes no press while that is held. What
 * it draws eases to `pressedTo` and back as it is pressed, with an ease of its
 * own that it has from its first press on.
 */
export function HeldPressable({
  label,
  pressedTo,
  style,
  onPress,
  children
}: {
  label: string
  /** The opacity of what it draws while it is pressed. */
  pressedTo: number
  style: ViewStyle
  onPress: () => void
  children: React.ReactNode
}): React.ReactElement {
  const { held, faint } = useContext(Together)
  const [pressed, setPressed] = useState(false)
  const [ease, setEase] = useState<EasedOpacity>()
  return (
    <AnimatedPressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={held}
      onPressIn={() => {
        setPressed(true)
      }}
      onPressOut={() => {
        setPressed(false)
      }}
      onPress={onPress}
      style={[style, faint]}
    >
      {(pressed || ease != null) && (
        <PressEase to={pressed && !held ? pressedTo : 1} onMade={setEase} />
      )}
      <Animated.View style={ease}>{children}</Animated.View>
    </AnimatedPressable>
  )
}

/** Makes the ease of a press, in a component of its own: few are pressed. */
function PressEase({
  to,
  onMade
}: {
  to: number
  onMade: (ease: EasedOpacity) => void
}): null {
  const ease = useEasedOpacity(to, 1)
  useLayoutEffect(() => {
    onMade(ease)
  }, [ease, onMade])
  return null
}
