import React, { useEffect, useRef, useState } from 'react'
import { View } from 'react-native'
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { EASE_OUT } from '../components/presenceMotion'
import { useStill } from '../components/Reveal'
import { useMotionPreference } from '../components/useMotionPreference'
import { swipeOffset, swipeReplies } from './chatModel'
import { eased } from './chatMotion'

export interface SwipeToReplyProps {
  /** On a phone; the web has no swipe, only the long press. */
  enabled: boolean
  /**
   * Whether it ever is: the message stays in the gesture's view while a swipe
   * is not allowed, since taken out of it, it would be made again and what
   * changed in it would not ease.
   */
  swipes?: boolean
  onReply: () => void
  onStart?: () => void
  children: React.ReactNode
}

/**
 * A message dragged to the right far enough is replied to, as in every
 * phone's messages app, and eases back once let go. Vertical drags stay the
 * list's, so scrolling never replies to anything.
 */
export function SwipeToReply(props: SwipeToReplyProps): React.ReactElement {
  const still = useStill()
  // In a browser it never is: a long history would pay for a gesture a row.
  if (!props.enabled && props.swipes !== true) return <>{props.children}</>
  return still ? <Stepped {...props} /> : <Eased {...props} />
}

type SwipedProps = Omit<SwipeToReplyProps, 'swipes'>

/** How long it takes back to its place. */
const back = (reduced: boolean): number => (reduced ? 80 : 200)

/**
 * For a row a phone only scrolls past, most often: the drag comes through JS
 * as it is, so its way back can too, and the row draws no animated view.
 */
function Stepped(props: SwipedProps): React.ReactElement {
  const reduced = useMotionPreference(true)
  const [dx, setDx] = useState(0)
  const now = useRef(0)
  const from = useRef<number | undefined>(undefined)
  const frame = useRef<number | undefined>(undefined)
  const stop = (): void => {
    if (frame.current != null) cancelAnimationFrame(frame.current)
    frame.current = undefined
  }
  useEffect(() => stop, [])
  const to = (at: number): void => {
    now.current = at
    setDx(at)
  }
  return (
    <Swiped
      {...props}
      move={at => {
        stop()
        from.current ??= now.current
        to(swipeOffset(from.current + at))
      }}
      goBack={() => {
        from.current = undefined
        const start = now.current
        if (start === 0) return
        let began: number | undefined
        const step = (at: number): void => {
          began ??= at
          const left = 1 - EASE_OUT((at - began) / back(reduced))
          to(start * left)
          frame.current = left > 0 ? requestAnimationFrame(step) : undefined
        }
        stop()
        frame.current = requestAnimationFrame(step)
      }}
    >
      <View style={{ transform: [{ translateX: dx }] }}>{props.children}</View>
    </Swiped>
  )
}

function Eased(props: SwipedProps): React.ReactElement {
  const reduced = useMotionPreference(true)
  const dx = useSharedValue(0)
  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: dx.value }]
  }))
  // Where it was when this drag began: still on its way back from the last.
  const from = useRef<number | undefined>(undefined)
  return (
    <Swiped
      {...props}
      move={at => {
        from.current ??= dx.value
        dx.value = swipeOffset(from.current + at)
      }}
      goBack={() => {
        from.current = undefined
        dx.value = withTiming(0, eased(back(reduced)))
      }}
    >
      <Animated.View style={style}>{props.children}</Animated.View>
    </Swiped>
  )
}

function Swiped(
  props: SwipedProps & {
    move: (by: number) => void
    goBack: () => void
    /** The message in the view that moves. */
    children: React.ReactElement<{ children: React.ReactNode }>
  }
): React.ReactElement {
  const { enabled, onReply, children } = props
  const swipe = swipeHandlers(props.move, onReply, props.goBack)
  // Each callback written out: the worklets Babel plugin refuses a spread
  // in a gesture hook's options.
  const pan = usePanGesture({
    runOnJS: true,
    enabled,
    activeOffsetX: 16,
    failOffsetY: [-12, 12],
    onUpdate: event => {
      props.onStart?.()
      swipe.onUpdate(event)
    },
    onDeactivate: event => {
      swipe.onDeactivate(event)
    },
    onFinalize: () => {
      swipe.onFinalize()
    }
  })
  return <GestureDetector gesture={pan}>{children}</GestureDetector>
}

/** What the pan does: follow the finger, reply past the threshold, go back. */
export function swipeHandlers(
  setDx: (dx: number) => void,
  onReply: () => void,
  goBack: () => void
): {
  onUpdate: (event: { translationX: number }) => void
  onDeactivate: (event: { translationX: number; canceled: boolean }) => void
  onFinalize: () => void
} {
  return {
    onUpdate: event => {
      setDx(swipeOffset(event.translationX))
    },
    onDeactivate: event => {
      if (!event.canceled && swipeReplies(event.translationX)) onReply()
    },
    onFinalize: goBack
  }
}
