import React, {
  createContext,
  type RefObject,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef
} from 'react'
import {
  Platform,
  type StyleProp,
  type View,
  type ViewStyle
} from 'react-native'
import Animated, {
  type AnimatedStyle,
  type BaseAnimationBuilder,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming
} from 'react-native-reanimated'

import { fromFirstFrame } from './fromFirstFrame'
import { EASE_OUT, useMovedTransition } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'

/**
 * Out where it was, then in where it goes: 160 ms in all, as `FADE_IN`. So
 * short, each on `EASE_OUT` would be all but over in its first frame.
 */
export const MOVE_OUT = {
  duration: 70,
  easing: Easing.out(Easing.quad),
  reduceMotion: ReduceMotion.Never
}
export const MOVE_IN = { ...MOVE_OUT, duration: 90 }
const JUMP = { duration: 0, reduceMotion: ReduceMotion.Never }

type Node = React.ComponentRef<typeof View>

/** A moved view as those inside it see it, on the web. */
interface Place {
  node: RefObject<Node | null>
  /** Where it was drawn before the render now being committed moves it. */
  was: RefObject<DOMRect | undefined>
  around: Place | null
}

const Around = createContext<Place | null>(null)

const rectOf = (node: RefObject<Node | null>): DOMRect | undefined =>
  (node.current as unknown as HTMLElement | null)?.getBoundingClientRect()

interface Moved {
  node: RefObject<Node | null>
  place: Place
  layout: BaseAnimationBuilder | undefined
  style: AnimatedStyle<ViewStyle> | undefined
}

/**
 * What an `Animated.View` that is moved by what comes and goes above it
 * carries. With Reduce Motion on, it fades out where it was and in where it
 * goes whenever `arrangement`, which names what is above it, changes.
 * Otherwise it goes along through the layout.
 *
 * The phones do that with `useMovedTransition`. The web's version of that
 * transition stretches a view whose own size changed too, and moves one
 * inside another twice, so here it is drawn from its old place by the
 * distance it moved in the view around it.
 *
 * `carried` is for one that keeps its own place in a parent that moves, as in
 * a pinned band. The phones then see no move of it, and it fades in by
 * itself.
 *
 * `held` says that the page keeps it where it is, moving with what is above
 * (`PinnedHead.holds`), as the browser lays that out: it then makes no move.
 *
 * `whole` is for all that a page holds, which nothing above it moves: the
 * browser does, scrolling a page that gets shorter under a reader at its end.
 * The phones see no move of it.
 */
export function useMoved(
  arrangement: string,
  carried = false,
  held?: () => boolean,
  whole = false
): Moved {
  const web = Platform.OS === 'web'
  const transition = useMovedTransition(arrangement)
  const reduced = useMotionPreference(true)
  const around = useContext(Around)
  const node = useRef<Node>(null)
  const was = useRef<DOMRect | undefined>(undefined)
  const place = useMemo(() => ({ node, was, around }), [around])
  const last = useRef(arrangement)
  const opacity = useSharedValue(1)
  const x = useSharedValue(0)
  const y = useSharedValue(0)
  // Read as it is about to be moved: the page may have scrolled since.
  if (web && reduced && last.current !== arrangement && held?.() !== true)
    was.current = rectOf(node)
  useLayoutEffect(() => {
    const from = was.current
    was.current = undefined
    if (last.current === arrangement) return
    last.current = arrangement
    if (!reduced) return
    if (!web) {
      if (!carried) return
      opacity.value = 0
      opacity.value = fromFirstFrame(
        withTiming(1, { ...MOVE_IN, duration: 160, easing: EASE_OUT })
      )
      return
    }
    const element = node.current as unknown as HTMLElement | null
    if (from == null || element == null) return
    // Its place now, without what was left of an earlier move.
    element.style.transform = ''
    const to = element.getBoundingClientRect()
    let dx = from.left - to.left
    let dy = from.top - to.top
    // One around it that moves in the same commit takes it along: those
    // outside run after it, so theirs is still there to read.
    let outer = around
    while (outer != null && outer.was.current == null) outer = outer.around
    const taken = outer == null ? undefined : rectOf(outer.node)
    if (outer?.was.current != null && taken != null) {
      dx -= outer.was.current.left - taken.left
      dy -= outer.was.current.top - taken.top
    }
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) {
      // Back where it was before an earlier move had carried it off: that
      // move is over, and it is seen again where it stands.
      if (x.value !== 0 || y.value !== 0) {
        x.value = 0
        y.value = 0
        opacity.value = fromFirstFrame(withTiming(1, MOVE_IN))
      }
      return
    }
    // What Reanimated is given now, the web draws only in its next frame.
    element.style.transform = `translateX(${dx}px) translateY(${dy}px)`
    x.value = dx
    y.value = dy
    x.value = fromFirstFrame(
      withDelay(MOVE_OUT.duration, withTiming(0, JUMP), ReduceMotion.Never)
    )
    y.value = fromFirstFrame(
      withDelay(MOVE_OUT.duration, withTiming(0, JUMP), ReduceMotion.Never)
    )
    opacity.value = fromFirstFrame(
      withSequence(
        ReduceMotion.Never,
        withTiming(0, MOVE_OUT),
        withTiming(1, MOVE_IN)
      )
    )
  })
  const animated = useAnimatedStyle(() =>
    x.value === 0 && y.value === 0
      ? { opacity: opacity.value, transform: [] }
      : {
          opacity: opacity.value,
          transform: [{ translateX: x.value }, { translateY: y.value }]
        }
  )
  return {
    node,
    place,
    layout: web || carried || whole ? undefined : transition,
    style: reduced && (web || carried) ? animated : undefined
  }
}

/** A view that what comes and goes above it moves (`useMoved`). */
export function MovedView({
  arrangement,
  carried,
  held,
  whole,
  style,
  testID,
  children
}: {
  arrangement: string
  carried?: boolean
  held?: () => boolean
  whole?: boolean
  style?: StyleProp<ViewStyle>
  testID?: string
  children?: React.ReactNode
}): React.ReactElement {
  const moved = useMoved(arrangement, carried, held, whole)
  return (
    <Around.Provider value={moved.place}>
      <Animated.View
        ref={moved.node}
        testID={testID}
        layout={moved.layout}
        style={[style, moved.style]}
      >
        {children}
      </Animated.View>
    </Around.Provider>
  )
}
