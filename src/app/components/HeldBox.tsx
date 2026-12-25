import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import {
  type LayoutChangeEvent,
  Platform,
  type StyleProp,
  View,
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
import {
  atPlace,
  JUMP,
  landing,
  type LayoutValues,
  MOVE_IN,
  MOVE_OUT
} from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'

type Node = React.ComponentRef<typeof View>

/** The height of a box that stands at its children's own. */
const AUTO = -1

/** How long a hold and what then fades in take, in ms. */
const TURN = MOVE_OUT.duration + MOVE_IN.duration

export interface HeldBoxProps {
  /**
   * What stands below it, which moves as it takes another height. On the
   * phones, none where that hides itself (`MovedView`, `carried`).
   */
  below?: HeldTurn
  style?: StyleProp<ViewStyle>
  testID?: string
  children?: React.ReactNode
}

/** Takes what stands below a `HeldBox` out of sight as it moves, and back. */
export interface HeldTurn {
  /**
   * For the web, called in the commit that makes the box shorter: it moves
   * `MOVE_OUT.duration` later, and is to be unseen by then. Answers whether
   * the box is to be held that long.
   */
  hold: () => boolean
  /**
   * For the phones, called on the UI thread in the frame that gives the box
   * another height, which this then has.
   */
  land: (height: number) => void
}

/**
 * A card whose rows come and go, with Reduce Motion on. Moving, it follows its
 * children, which ease.
 *
 * On the web a render that makes it shorter leaves it, and so all below it, at
 * the height it had until what it holds has faded out where it was; it then
 * takes the new one at once, and what moved fades in. On the phones it takes
 * the new one at once, with all below it unseen.
 *
 * Until what it holds is back in sight it takes no tap: one meant for what
 * stood there would press what has come in its stead.
 */
export function HeldBox({
  below,
  style,
  testID,
  children
}: HeldBoxProps): React.ReactElement {
  const Box = Platform.OS === 'web' ? OnWeb : below == null ? Untold : OnPhone
  return (
    <Box below={below} style={style} testID={testID}>
      {children}
    </Box>
  )
}

/**
 * For what stands below a `HeldBox`: its `below`, and the opacity that takes
 * all of it out of sight and back. On the web, where `unseen` answers true, the
 * box is not held and nothing fades.
 */
export function useHeldTurn(unseen: () => boolean): {
  fade: SharedValue<number>
  below: HeldTurn
} {
  const fade = useSharedValue(1)
  const latest = useRef(unseen)
  latest.current = unseen
  const below = useMemo(
    () => ({
      hold: () => {
        if (latest.current()) return false
        fade.value = fromFirstFrame(
          withSequence(
            ReduceMotion.Never,
            withTiming(0, MOVE_OUT),
            withTiming(1, MOVE_IN)
          )
        )
        return true
      },
      land: () => {
        'worklet'
        fade.value = 0
        fade.value = landing()
      }
    }),
    [fade]
  )
  return { fade, below }
}

/**
 * On the web only one that gets shorter is held: what comes there fades in at
 * once, and would be drawn past the edge of one held short.
 */
function OnWeb({
  below,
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
    if (node == null || before == null || below == null) return
    const holding = height.value !== AUTO
    if (holding) node.style.height = 'auto'
    const now = node.offsetHeight
    if (holding && next.current === now) {
      node.style.height = `${before}px`
      return
    }
    if (before - now < 1 || !below.hold()) {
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

/** On the phones, one that only takes no tap as it takes another height. */
function Untold({ style, testID, children }: HeldBoxProps): React.ReactElement {
  const reduced = useMotionPreference(true)
  const last = useRef<number | undefined>(undefined)
  const since = useRef(-TURN)
  return (
    <View
      testID={testID}
      style={style}
      onLayout={event => {
        const { height } = event.nativeEvent.layout
        const was = last.current
        last.current = height
        if (reduced && was != null && Math.abs(height - was) >= 1)
          since.current = performance.now()
      }}
      onStartShouldSetResponderCapture={() =>
        performance.now() - since.current < TURN
      }
    >
      {children}
    </View>
  )
}

/**
 * On the phones the view around it stands at its height in pixels, which
 * Reanimated holds through a render that changes it, and all below it with it.
 * Its own `layout` then gives that view the new height and takes what is below
 * out of sight, in one frame.
 */
function OnPhone({
  below,
  style,
  testID,
  children
}: HeldBoxProps): React.ReactElement {
  const reduced = useMotionPreference(true)
  const box = useRef<Node>(null)
  const height = useSharedValue(AUTO)
  const last = useRef<number | undefined>(undefined)
  /** When it last took another height. */
  const since = useRef(-TURN)
  const land = below?.land
  const layout = useMemo(
    () =>
      reduced
        ? (values: LayoutValues) => {
            'worklet'
            const { currentHeight, targetHeight } = values
            if (Math.abs(targetHeight - currentHeight) >= 1) {
              land?.(targetHeight)
              height.value = targetHeight
            }
            return atPlace(values)
          }
        : undefined,
    [height, land, reduced]
  )
  /** It ends at its height also where no `layout` ran, as one unseen. */
  const settle = (now: number): void => {
    last.current = now
    height.value = withDelay(TURN, withTiming(now, JUMP), ReduceMotion.Never)
  }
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
    if (before == null) {
      last.current = now
      height.value = now
      return
    }
    if (Math.abs(now - before) < 1) return
    since.current = performance.now()
    settle(now)
  })
  // A height it takes between renders, as the phone is turned. One whose
  // screen is hidden is laid out at none.
  const onLayout = (event: LayoutChangeEvent): void => {
    const now = event.nativeEvent.layout.height
    if (!reduced || now === 0) return
    if (Math.abs(now - (last.current ?? AUTO)) >= 1) settle(now)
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
