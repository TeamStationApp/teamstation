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
  type SharedValue,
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
 * The opacity of what is faint while it is held: `to` is where it is now, 1
 * once it is free, and a new one is eased to. First drawn, it stands there,
 * or eases there `from` another.
 */
function useEasedValue(to: number, from: number): SharedValue<number> {
  const opacity = useSharedValue(from)
  const headed = useRef(from)
  useEffect(() => {
    // Where it heads already: on the web an ease to there would still run.
    if (headed.current === to) return
    headed.current = to
    opacity.value = fromFirstFrame(withTiming(to, to < 1 ? HOLD : FREE))
  }, [to, opacity])
  return opacity
}

/** The same as a style, for one view or a few that are drawn together. */
export function useEasedOpacity(to: number, from = to): EasedOpacity {
  const opacity = useEasedValue(to, from)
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

/** Whether the buttons of a `HeldTogether` are held, and their one opacity. */
const Together = createContext<{
  held: boolean
  opacity?: SharedValue<number>
}>({ held: false })

/** The same for the buttons of a `HeldRow`, with the one style they share. */
const Row = createContext<{
  held: boolean
  opacity?: SharedValue<number>
  faint?: EasedOpacity
}>({ held: false })

/**
 * Holds every `HeldPressable` in its `HeldRow`s at once, for a page that draws
 * hundreds of them: they ease to `faint` and back by one value, so there is one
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
  const at = held ? to : 1
  const opacity = useEasedValue(at, at)
  const together = useMemo(() => ({ held, opacity }), [held, opacity])
  return <Together.Provider value={together}>{children}</Together.Provider>
}

/**
 * A few buttons of a `HeldTogether` that are drawn together, as a row is. They
 * share a style of their own: Reanimated writes a style to every view it has
 * each time one more takes it, so with one style for the whole page each row a
 * scroll draws would be written to all those drawn before it.
 */
export function HeldRow({
  children
}: {
  children: React.ReactNode
}): React.ReactElement {
  const { held, opacity } = useContext(Together)
  const faint = useAnimatedStyle(() => ({
    opacity: opacity == null ? 1 : opacity.value
  }))
  const row = useMemo(() => ({ held, opacity, faint }), [held, opacity, faint])
  return <Row.Provider value={row}>{children}</Row.Provider>
}

/**
 * A button of a `HeldRow`, which takes no press while that is held. It eases
 * to `pressedTo` and back as it is pressed, by a style of its own that takes
 * the row's place at its first press.
 *
 * It is one view around what it draws, and eases itself. With a view between
 * the two that took the press's ease, a tap on an iPhone was once seen to do
 * nothing; why is not known.
 */
export function HeldPressable({
  label,
  pressedTo,
  style,
  onPress,
  children
}: {
  label: string
  /** Its opacity while it is pressed. */
  pressedTo: number
  style: ViewStyle
  onPress: () => void
  children: React.ReactNode
}): React.ReactElement {
  const { held, opacity, faint } = useContext(Row)
  const [pressed, setPressed] = useState(false)
  const [own, setOwn] = useState<EasedOpacity>()
  return (
    <>
      {(pressed || own != null) && (
        <PressEase
          to={pressed && !held ? pressedTo : 1}
          row={opacity}
          onMade={setOwn}
        />
      )}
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
        style={[style, own ?? faint]}
      >
        {children}
      </AnimatedPressable>
    </>
  )
}

/**
 * Makes the style of a button that has been pressed, over the opacity of its
 * `row`, in a component of its own: few are pressed.
 */
function PressEase({
  to,
  row,
  onMade
}: {
  to: number
  row?: SharedValue<number>
  onMade: (own: EasedOpacity) => void
}): null {
  const press = useEasedValue(to, 1)
  const own = useAnimatedStyle(() => ({
    opacity: press.value * (row == null ? 1 : row.value)
  }))
  useLayoutEffect(() => {
    onMade(own)
  }, [own, onMade])
  return null
}
