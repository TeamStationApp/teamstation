import React, { useEffect, useLayoutEffect, useRef } from 'react'
import { Platform, type StyleProp, View, type ViewStyle } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { useMotionPreference } from '../components/useMotionPreference'
import { eased } from './chatMotion'

type HostView = React.ComponentRef<typeof View>

/** Where it is from its container's left, and from its top and bottom edges. */
interface Place {
  x: number
  top: number
  bottom: number
  height: number
}

function cutBy(hidden: number): string {
  'worklet'
  return hidden > 0 ? `inset(0px 0px ${hidden}px 0px)` : 'none'
}

/**
 * Moves over to the place a render gives it within `container`, rather than
 * jumping there. It reads places within the container, not the window, so
 * whatever moves the container moves it along and nothing more. With Reduce
 * Motion on it fades out where it was and in where it goes. What it grows by
 * in a render comes into sight as what is below it slides away from there,
 * never drawn over it. For the web only:
 * on a phone the box a view reports may or may not hold the move it is making,
 * and there it is a plain view, which stands where it is laid out.
 */
export function ChatSlide(props: SlideProps): React.ReactElement {
  if (Platform.OS === 'web') return <Slide {...props} />
  return <View style={props.style}>{props.children}</View>
}

interface SlideProps {
  container: React.RefObject<HostView | null>
  /** Only up and down, for one beside something that opens its own way. */
  vertical?: boolean
  /**
   * Its container stands on its bottom edge. With Reduce Motion on, a
   * container that grows takes its new height at once, from its top, and
   * carries what is in it up the screen: that is a move too.
   */
  standing?: boolean
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}

function Slide(props: SlideProps): React.ReactElement {
  const { container, vertical = false, standing = false } = props
  const reduced = useMotionPreference(true)
  const node = useRef<HostView>(null)
  const last = useRef<Place | undefined>(undefined)
  const x = useSharedValue(0)
  const y = useSharedValue(0)
  const seen = useSharedValue(1)
  /** How much of its foot is out of sight. */
  const cut = useSharedValue(0)

  const moved = useAnimatedStyle(() => ({
    opacity: seen.value,
    transform: [{ translateX: x.value }, { translateY: y.value }],
    clipPath: cutBy(cut.value)
  }))
  /** Its place within the container, less the move it is making. */
  const place = useRef<() => Place | undefined>(() => undefined)
  place.current = () => {
    const box = node.current?.getBoundingClientRect()
    const around = container.current?.getBoundingClientRect()
    if (box == null || around == null) return undefined
    if (box.height === 0 || around.height === 0) return undefined
    return {
      x: box.left - around.left - x.value,
      top: box.top - around.top - y.value,
      bottom: box.top - around.bottom - y.value,
      height: box.height
    }
  }
  useEffect(() => {
    // Its container was not in the page yet in the commit that drew both.
    last.current ??= place.current()
  }, [])
  useLayoutEffect(() => {
    const next = place.current()
    if (next == null) return
    const before = last.current
    last.current = next
    if (before == null) return
    const edge = reduced && standing ? 'bottom' : 'top'
    const by = {
      x: vertical && !reduced ? 0 : before.x - next.x,
      y: before[edge] - next[edge]
    }
    const grew = next.height - before.height
    if (Math.abs(by.x) < 1 && Math.abs(by.y) < 1 && Math.abs(grew) < 1) return
    const from = { x: x.value + by.x, y: y.value + by.y }
    const hidden = Math.max(0, cut.value + grew)
    // What the shared values hold is drawn only in the next frame.
    const element = node.current as unknown as HTMLElement
    element.style.transform = `translateX(${from.x}px) translateY(${from.y}px)`
    element.style.clipPath = cutBy(hidden)
    x.value = from.x
    y.value = from.y
    cut.value = hidden
    if (reduced) {
      seen.value = withTiming(0, eased(75), done => {
        if (done !== true) return
        x.value = 0
        y.value = 0
        cut.value = 0
        seen.value = withTiming(1, eased(75))
      })
      return
    }
    x.value = withTiming(0, eased(220))
    y.value = withTiming(0, eased(220))
    cut.value = withTiming(0, eased(220))
  })
  return (
    <Animated.View ref={node} style={[props.style, moved]}>
      {props.children}
    </Animated.View>
  )
}
