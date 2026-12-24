import React, { useEffect, useLayoutEffect, useRef } from 'react'
import { Platform, View } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { useRevealAtRest } from '../components/Reveal'
import { useMotionPreference } from '../components/useMotionPreference'
import { eased, useDrawn } from './chatMotion'

type HostView = React.ComponentRef<typeof View>

/** The width of a view that is as wide as what it holds. */
const AUTO = -1

interface AsideProps {
  shown: boolean
  /** The gap its row leaves beside it, which comes and goes with it. */
  gap: number
  /** The side of it that gap is on. */
  side: 'left' | 'right'
  children: React.ReactNode
}

/**
 * Controls beside something in a row: they fade in and out as the room they
 * take opens and closes, moving what is beside them. What is on show when this
 * first draws stands there.
 */
export function ChatAside(props: AsideProps): React.ReactElement | null {
  const rest = useRevealAtRest()
  const { drawn, gone } = useDrawn(props.shown)
  const first = useRef(true)
  useEffect(() => {
    first.current = false
  }, [])
  // On a phone a row that has never shown or hidden them pays for no motion;
  // the browser's keep their hover through it.
  const stood = useRef(Platform.OS !== 'web' && props.shown)
  const last = useRef(props.children)
  if (props.shown) last.current = props.children
  else stood.current = false
  if (stood.current)
    return <View style={{ flexShrink: 0 }}>{props.children}</View>
  if (!drawn || (rest && !props.shown)) return null
  return (
    <Aside
      {...props}
      comes={props.shown && !first.current && !rest}
      onGone={gone}
    >
      {last.current}
    </Aside>
  )
}

function Aside(
  props: AsideProps & { comes: boolean; onGone: () => void }
): React.ReactElement {
  const { shown, gap, side, comes, onGone } = props
  const reduced = useMotionPreference(true)
  const inner = useRef<HostView>(null)
  const opens = comes && !reduced
  const width = useSharedValue(opens ? 0 : AUTO)
  // How much of its room it has: the gap comes and goes with it.
  const part = useSharedValue(opens ? 0 : 1)
  const opacity = useSharedValue(comes ? 0 : 1)
  const animated = useAnimatedStyle(() => {
    const margin = -gap * (1 - part.value)
    const beside =
      side === 'left' ? { marginLeft: margin } : { marginRight: margin }
    return width.value === AUTO
      ? { opacity: opacity.value, width: 'auto', ...beside }
      : { opacity: opacity.value, width: width.value, ...beside }
  })
  const kept = useRef(props.children)
  if (shown) kept.current = props.children
  const was = useRef(!comes)
  useLayoutEffect(() => {
    if (was.current === shown) return
    was.current = shown
    const natural = inner.current?.getBoundingClientRect().width ?? 0
    if (!reduced) {
      if (width.value === AUTO) width.value = natural
      width.value = withTiming(shown ? natural : 0, eased(220), done => {
        if (done !== true) return
        if (shown) width.value = AUTO
        else scheduleOnRN(onGone)
      })
      part.value = withTiming(shown ? 1 : 0, eased(220))
    }
    opacity.value = withTiming(
      shown ? 1 : 0,
      eased(shown ? 160 : 120),
      done => {
        if (done === true && reduced && !shown) scheduleOnRN(onGone)
      }
    )
  }, [shown, reduced, width, part, opacity, onGone])
  return (
    <Animated.View
      aria-hidden={!shown}
      style={[
        { flexDirection: 'row' },
        !shown && { pointerEvents: 'none' as const },
        animated
      ]}
    >
      <View ref={inner} style={{ flexShrink: 0 }}>
        {kept.current}
      </View>
    </Animated.View>
  )
}
