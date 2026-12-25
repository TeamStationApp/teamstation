import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import {
  type LayoutChangeEvent,
  Platform,
  type StyleProp,
  type View,
  type ViewStyle
} from 'react-native'
import Animated, {
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming
} from 'react-native-reanimated'

import { fromFirstFrame } from './fromFirstFrame'
import { JUMP, MOVE_IN, MOVE_OUT, useHeldLayout } from './presenceMotion'
import { beginTurn } from './turnClock'
import { useMotionPreference } from './useMotionPreference'

type Node = React.ComponentRef<typeof View>

/** The height of a box that stands at its children's own. */
const AUTO = -1

/** How long a hold and what then fades in take, in ms. */
const TURN = MOVE_OUT.duration + MOVE_IN.duration

export interface HeldBoxProps {
  /**
   * Called in the commit that gives it another height, with Reduce Motion on:
   * what stands below it moves `MOVE_OUT.duration` later, and is to be unseen
   * by then (`useHeldTurn`). Told how much shorter it gets (below 0, taller);
   * answers whether it is to be held. On the web it is held only for one who
   * asks to be told.
   */
  onHold?: (shorter: number) => boolean
  style?: StyleProp<ViewStyle>
  testID?: string
  children?: React.ReactNode
}

/**
 * A card whose rows come and go. With Reduce Motion on, a render that changes
 * its height leaves it, and so all below it, at the height it had until what
 * it holds has faded out where it was; it then takes the new one at once, and
 * what moved fades in. Moving, it follows its children, which ease.
 *
 * Held, it takes no tap: what comes lies unseen where what goes is still seen,
 * and would be pressed in its stead.
 */
export function HeldBox({
  onHold,
  style,
  testID,
  children
}: HeldBoxProps): React.ReactElement {
  const Box = Platform.OS === 'web' ? OnWeb : OnPhone
  return (
    <Box onHold={onHold} style={style} testID={testID}>
      {children}
    </Box>
  )
}

/**
 * For what stands below a `HeldBox`: its `onHold`, and the opacity that takes
 * all of it out of sight while the box is held, and back once it is let go.
 * Where `unseen` answers true, the box is not held and nothing fades.
 */
export function useHeldTurn(unseen: () => boolean): {
  fade: SharedValue<number>
  hold: () => boolean
} {
  const fade = useSharedValue(1)
  const latest = useRef(unseen)
  latest.current = unseen
  const hold = useCallback((): boolean => {
    if (latest.current()) return false
    fade.value = fromFirstFrame(
      withSequence(
        ReduceMotion.Never,
        withTiming(0, MOVE_OUT),
        withTiming(1, MOVE_IN)
      )
    )
    return true
  }, [fade])
  return { fade, hold }
}

/**
 * On the web only one that gets shorter is held: what comes there fades in at
 * once, and would be drawn past the edge of one held short.
 */
function OnWeb({
  onHold,
  style,
  testID,
  children
}: HeldBoxProps): React.ReactElement {
  const reduced = useMotionPreference(true)
  const box = useRef<Node>(null)
  const height = useSharedValue(AUTO)
  /** The height it takes once let go. */
  const next = useRef<number | undefined>(undefined)
  const was = useRef<number | undefined>(undefined)
  // As it is drawn before the render now being committed.
  was.current = reduced ? heightOf(box.current) : undefined
  useLayoutEffect(() => {
    const node = box.current as unknown as HTMLElement | null
    const before = was.current
    was.current = undefined
    if (node == null || before == null || onHold == null) return
    const holding = height.value !== AUTO
    if (holding) node.style.height = 'auto'
    const now = node.offsetHeight
    if (holding && next.current === now) {
      node.style.height = `${before}px`
      return
    }
    if (before - now < 1 || !onHold(before - now)) {
      if (holding) height.value = AUTO
      return
    }
    next.current = now
    node.style.height = `${before}px`
    height.value = before
    height.value = fromFirstFrame(
      withDelay(
        MOVE_OUT.duration,
        withTiming(now, JUMP, done => {
          if (done === true) height.value = AUTO
        }),
        ReduceMotion.Never
      )
    )
  })
  // A press that began or ended while it was held is no click.
  useEffect(() => {
    const node = box.current as unknown as HTMLElement | null
    if (node == null) return
    let pressed = false
    const down = (): void => {
      pressed = height.value !== AUTO
    }
    const click = (event: MouseEvent): void => {
      // One from a keyboard or a screen reader counts no presses.
      if (!(pressed && event.detail > 0) && height.value === AUTO) return
      event.preventDefault()
      event.stopPropagation()
    }
    node.addEventListener('pointerdown', down, true)
    node.addEventListener('click', click, true)
    return () => {
      node.removeEventListener('pointerdown', down, true)
      node.removeEventListener('click', click, true)
    }
  }, [height])
  const held = useAnimatedStyle(() => ({
    height: height.value === AUTO ? 'auto' : height.value
  }))
  return (
    <Animated.View ref={box} testID={testID} style={[style, held]}>
      {children}
    </Animated.View>
  )
}

function heightOf(view: Node | null): number | undefined {
  const node = view as unknown as HTMLElement | null
  return node?.offsetParent == null ? undefined : node.offsetHeight
}

/**
 * On the phones the view around it stands at its height in pixels, which
 * Reanimated holds through a render that changes it, and it is itself drawn
 * at the size it had (`useHeldLayout`).
 */
function OnPhone({
  onHold,
  style,
  testID,
  children
}: HeldBoxProps): React.ReactElement {
  const reduced = useMotionPreference(true)
  const layout = useHeldLayout()
  const box = useRef<Node>(null)
  const height = useSharedValue(AUTO)
  const last = useRef<number | undefined>(undefined)
  /** When the latest hold began. */
  const since = useRef(-TURN)
  useLayoutEffect(() => {
    if (!reduced) {
      if (last.current != null) height.value = AUTO
      last.current = undefined
      return
    }
    const node = box.current as unknown as HTMLElement | null
    if (node?.offsetParent == null) return
    const now = node.getBoundingClientRect().height
    const before = last.current
    if (before != null && Math.abs(now - before) < 1) return
    last.current = now
    if (before == null || onHold?.(before - now) === false) {
      height.value = now
      return
    }
    since.current = performance.now()
    beginTurn()
    height.value = withDelay(
      MOVE_OUT.duration,
      withTiming(now, JUMP),
      ReduceMotion.Never
    )
  })
  // A height it takes between renders, as the phone is turned: at once. One
  // whose screen is hidden is laid out at none.
  const onLayout = (event: LayoutChangeEvent): void => {
    if (!reduced || event.nativeEvent.layout.height === 0) return
    // Its height now: the event can be late, and tell of an earlier render's.
    const node = box.current as unknown as HTMLElement | null
    const now = node?.getBoundingClientRect().height ?? 0
    if (now === 0) return
    if (Math.abs(now - (last.current ?? AUTO)) < 1) return
    last.current = now
    height.value = now
  }
  const stands = useAnimatedStyle(() => ({
    height: height.value === AUTO ? 'auto' : height.value
  }))
  return (
    <Animated.View
      style={stands}
      onStartShouldSetResponderCapture={() =>
        performance.now() - since.current < TURN
      }
    >
      <Animated.View
        ref={box}
        testID={testID}
        layout={layout}
        onLayout={onLayout}
        style={style}
      >
        {children}
      </Animated.View>
    </Animated.View>
  )
}
