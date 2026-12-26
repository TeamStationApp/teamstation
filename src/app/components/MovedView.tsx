import React, {
  createContext,
  type RefObject,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef
} from 'react'
import { Platform, type StyleProp, View, type ViewStyle } from 'react-native'
import Animated, {
  type AnimatedStyle,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming
} from 'react-native-reanimated'

import { fromFirstFrame } from './fromFirstFrame'
import { JUMP, MOVE_IN, MOVE_OUT } from './presenceMotion'
import { useMotionPreference } from './useMotionPreference'
import type { WebElement, WebRect } from './webElement'

type Node = React.ComponentRef<typeof View>

/** A moved view as those inside it see it, on the web. */
interface Place {
  node: RefObject<Node | null>
  /** Where it was drawn before the render now being committed moves it. */
  was: RefObject<WebRect | undefined>
  around: Place | null
}

const Around = createContext<Place | null>(null)

const rectOf = (node: RefObject<Node | null>): WebRect | undefined =>
  (node.current as unknown as WebElement | null)?.getBoundingClientRect()

interface Move {
  node: RefObject<Node | null>
  place: Place
  style: AnimatedStyle<ViewStyle> | undefined
}

/**
 * What an `Animated.View` that is moved by what comes and goes above it
 * carries. On the web with Reduce Motion on, it fades out where it was and in
 * where it goes whenever `arrangement`, which names what is above it, changes.
 * Otherwise, and on the phones always, it goes along through the layout.
 *
 * `useMovedTransition` would stretch a view whose own size changed too, and
 * move one inside another twice, so here it is drawn from its old place by the
 * distance it moved in the view around it.
 *
 * `held` says that the page keeps it where it is, moving with what is above
 * (`PinnedHead.holds`), as the browser lays that out: it then makes no move.
 */
export function useMoved(arrangement: string, held?: () => boolean): Move {
  const web = Platform.OS === 'web'
  const reduced = useMotionPreference(true)
  const around = useContext(Around)
  const node = useRef<Node>(null)
  const was = useRef<WebRect | undefined>(undefined)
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
    if (!reduced || !web) return
    const element = node.current as unknown as WebElement | null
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
    style: reduced && web ? animated : undefined
  }
}

interface MovedViewProps {
  arrangement: string
  held?: () => boolean
  style?: StyleProp<ViewStyle>
  testID?: string
  children?: React.ReactNode
}

function WebMovedView({
  arrangement,
  held,
  style,
  testID,
  children
}: MovedViewProps): React.ReactElement {
  const moved = useMoved(arrangement, held)
  return (
    <Around.Provider value={moved.place}>
      <Animated.View
        ref={moved.node}
        testID={testID}
        style={[style, moved.style]}
      >
        {children}
      </Animated.View>
    </Around.Provider>
  )
}

/**
 * Never moved but by the layout. It stays a view of its own, so that what is
 * inside it, moved with it, has not moved in the view around it.
 */
export function PhoneMovedView({
  style,
  testID,
  children
}: Omit<MovedViewProps, 'arrangement' | 'held'>): React.ReactElement {
  return (
    <View collapsable={false} testID={testID} style={style}>
      {children}
    </View>
  )
}

/**
 * A view that what comes and goes above it moves (`useMoved`): on the phones a
 * plain one, as a list has one for each of its lines.
 */
export const MovedView: React.ComponentType<MovedViewProps> =
  Platform.OS === 'web' ? WebMovedView : PhoneMovedView
