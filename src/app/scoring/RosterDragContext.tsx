import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState
} from 'react'
import {
  type LayoutChangeEvent,
  Platform,
  ScrollView,
  View
} from 'react-native'
import Animated, {
  type AnimatedRef,
  cancelAnimation,
  type FrameInfo,
  ReduceMotion,
  scrollTo,
  type SharedValue,
  useAnimatedRef,
  useAnimatedStyle,
  useFrameCallback,
  useScrollOffset,
  useSharedValue,
  withSequence,
  withTiming
} from 'react-native-reanimated'

import { useMotionPreference } from '../components/useMotionPreference'
import { advanceEdgeScroll } from './edgeScroll'
import { lightHaptic } from './lightHaptic'
import { RosterFeedback } from './rosterFeedback'
import {
  RosterGesture,
  type RosterPreview,
  type RosterRect,
  type RosterScroll
} from './rosterGesture'
import { ROSTER_CARD_GAP } from './rosterLayout'
export const RosterContext = createContext<RosterGesture | null>(null)
export const RosterClipContext = createContext<
  (() => Promise<RosterRect>) | undefined
>(undefined)
/**
 * Told by a phone's RosterGrip that a touch has started on it, just before
 * the touch reaches the grip's card, which then picks the card up at once.
 */
export const RosterGripContext = createContext<() => void>(() => undefined)
export function useRosterGesture(): RosterGesture {
  const value = useContext(RosterContext)
  if (value == null) throw new Error('RosterDrag requires RosterDragGroup')
  return value
}
export const measureRosterView = async (
  view: React.ComponentRef<typeof View> | null
): Promise<RosterRect> =>
  await new Promise(resolve => {
    if (view == null) resolve({ x: -10000, y: -10000, width: 0, height: 0 })
    else
      view.measureInWindow((x, y, width, height) => {
        resolve({ x, y, width, height })
      })
  })
/**
 * A page that scrolls a drag list along with the rest of its content, such
 * as draft setup's team order. Its `scrollProps` go on the page's Reanimated
 * `Animated.ScrollView`, and the page itself to the list's
 * `RosterDragGroup` as `pageScroll`.
 */
export interface RosterPageScroll {
  name: string
  scrollProps: {
    ref: AnimatedRef<Animated.ScrollView>
    onLayout: (event: LayoutChangeEvent) => void
    onContentSizeChange: (width: number, height: number) => void
    /** False while a row is held: the page stays still under the drag. */
    scrollEnabled: boolean
    scrollEventThrottle: number
  }
  /** What the gesture engine drives: an edge scroll `past` the page's edges. */
  scroll: RosterScroll
  /** Told when a row is lifted and put down. */
  setHeld: (held: boolean) => void
  /** How far the page has scrolled, kept on the UI thread. */
  offset: SharedValue<number>
}

/**
 * A page scroll for a drag list. While a row is held the page cannot be
 * swiped, and when the row reaches the page's top or bottom edge the engine
 * gives it a speed, which a frame callback applies on the UI thread, so the
 * page glides at frame rate under the finger.
 */
export function useRosterPageScroll(name: string): RosterPageScroll {
  const ref = useAnimatedRef<Animated.ScrollView>()
  // Read from the scroller itself, not from an onScroll a screen may
  // compose with its own: the glide starts from where the page really is.
  const offset = useScrollOffset(ref)
  const velocity = useSharedValue(0)
  // Unknown until the page and its content have both been laid out; the
  // scroller then clamps on its own.
  const max = useSharedValue(Number.POSITIVE_INFINITY)
  const sizes = useRef({ content: 0, visible: 0 })
  const [held, setHeld] = useState(false)
  /**
   * On the web, the page's own scroll element, from the instance `scrollTo`
   * moves: its position, room and box are read from it, as a screen's
   * onScroll and layout events can speak for another element.
   */
  const webNode = useCallback((): HTMLElement | null => {
    if (Platform.OS !== 'web') return null
    const view = ref.current as unknown as {
      getScrollableNode?: () => HTMLElement | null
    } | null
    return view?.getScrollableNode?.() ?? null
  }, [ref])
  // Where the glide has the page, to the fraction of a pixel the element
  // would round away.
  const glide = useSharedValue(0)
  // On the UI thread a worklet that reads shared values only; on the web,
  // where frame callbacks run in JavaScript, one that reads the element.
  const nativeStep = (info: FrameInfo): void => {
    'worklet'
    const v = velocity.value
    if (v === 0) return
    const next = advanceEdgeScroll(
      offset.value,
      v,
      info.timeSincePreviousFrame ?? 0,
      max.value
    )
    if (next === offset.value) return
    offset.value = next
    scrollTo(ref, 0, next, false)
  }
  const webStep = (info: FrameInfo): void => {
    const v = velocity.value
    const node = webNode()
    if (v === 0 || node == null) return
    // Taken up again where something else has moved the page.
    const from =
      Math.abs(node.scrollTop - glide.value) > 2 ? node.scrollTop : glide.value
    const next = advanceEdgeScroll(
      from,
      v,
      info.timeSincePreviousFrame ?? 0,
      node.scrollHeight - node.clientHeight
    )
    glide.value = next
    offset.value = next
    node.scrollTop = next
  }
  const frame = useFrameCallback(
    Platform.OS === 'web' ? webStep : nativeStep,
    false
  )
  useEffect(() => {
    frame.setActive(held)
    if (!held) velocity.value = 0
  }, [frame, held, velocity])
  const resize = (): void => {
    const { content, visible } = sizes.current
    if (content > 0 && visible > 0) max.value = Math.max(0, content - visible)
  }
  const hold = useCallback(
    (next: boolean): void => {
      // A lift starts the glide where the page really stands.
      const node = webNode()
      if (next && node != null) {
        offset.value = node.scrollTop
        glide.value = node.scrollTop
      }
      setHeld(next)
    },
    [glide, offset, webNode]
  )
  const [scroll] = useState<RosterScroll>(() => ({
    edge: 'past',
    measure: async () => {
      const node = webNode()
      if (node == null) return await measureRosterView(ref.current)
      const box = node.getBoundingClientRect()
      return { x: box.x, y: box.y, width: box.width, height: box.height }
    },
    offset: () => webNode()?.scrollTop ?? offset.value,
    scroll: delta => {
      const next = Math.max(0, Math.min(max.value, offset.value + delta))
      offset.value = next
      ref.current?.scrollTo({ y: next, animated: false })
    },
    setVelocity: pxPerSecond => {
      velocity.value = pxPerSecond
    }
  }))
  return {
    name,
    scrollProps: {
      ref,
      onLayout: event => {
        sizes.current.visible = event.nativeEvent.layout.height
        resize()
      },
      onContentSizeChange: (_, height) => {
        sizes.current.content = height
        resize()
      },
      scrollEnabled: !held,
      scrollEventThrottle: 16
    },
    scroll,
    setHeld: hold,
    offset
  }
}

export function RosterDragGroup({
  children,
  pageScroll
}: {
  children: React.ReactNode
  /**
   * The page the list scrolls with, from `useRosterPageScroll`: it stops
   * scrolling while a row is held and scrolls under a row taken to its edge.
   */
  pageScroll?: RosterPageScroll
}): React.ReactElement {
  const [preview, setPreview] = useState<RosterPreview | null>(null)
  const [engine] = useState(() => new RosterGesture(setPreview))
  const root = useRef<React.ComponentRef<typeof View>>(null)
  const reduced = useMotionPreference()
  const preference = useRef(reduced)
  preference.current = reduced
  const scale = useSharedValue(1)
  // The lifted card is drawn inside the page, which carries it as it scrolls
  // between two of the engine's ticks: it is moved back by what the page has
  // scrolled since the group was last measured, so it stays under the finger.
  const still = useSharedValue(0)
  const pageOffset = pageScroll?.offset ?? still
  const measuredOffset = useSharedValue(0)
  const paged = pageScroll != null
  const feedbackStyle = useAnimatedStyle(() => ({
    transform: paged
      ? [
          { translateY: pageOffset.value - measuredOffset.value },
          { scale: scale.value }
        ]
      : [{ scale: scale.value }]
  }))
  useEffect(() => {
    const reset = (): void => {
      cancelAnimation(scale)
      scale.value = 1
    }
    const feedback = new RosterFeedback({
      ready: () => {
        lightHaptic(root.current)
        if (!preference.current) {
          cancelAnimation(scale)
          scale.value = withSequence(
            withTiming(1.05, {
              duration: 80,
              reduceMotion: ReduceMotion.Never
            }),
            withTiming(1, { duration: 120, reduceMotion: ReduceMotion.Never })
          )
        }
      },
      hover: () => {
        lightHaptic(root.current)
      },
      reset
    })
    const listen = (value: RosterPreview | null): void => {
      feedback.update(
        value,
        value?.source != null && engine.sources.has(value.source)
      )
    }
    engine.listeners.add(listen)
    return () => {
      engine.listeners.delete(listen)
      feedback.reset()
    }
  }, [engine, scale])
  const pageName = pageScroll?.name
  const pageRoll = pageScroll?.scroll
  const pageHeld = pageScroll?.setHeld
  useEffect(() => {
    if (pageName == null || pageRoll == null || pageHeld == null) return
    engine.scrolls.set(pageName, pageRoll)
    engine.heldListeners.add(pageHeld)
    return () => {
      engine.scrolls.delete(pageName)
      engine.heldListeners.delete(pageHeld)
      pageHeld(false)
    }
  }, [engine, pageName, pageRoll, pageHeld])
  useEffect(() => {
    if (reduced) {
      cancelAnimation(scale)
      scale.value = 1
    }
  }, [reduced, scale])
  const [origin, setOrigin] = useState({ x: 0, y: 0 })
  useEffect(() => {
    const timer = setInterval(() => {
      engine.tick().catch(() => {
        engine.cancel()
      })
    }, 80)
    return () => {
      clearInterval(timer)
      engine.cancel()
    }
  }, [engine])
  useEffect(() => {
    if (preview == null) return
    let current = true
    measureRosterView(root.current)
      .then(position => {
        if (!current) return
        measuredOffset.value = pageOffset.value
        setOrigin(previous =>
          previous.x === position.x && previous.y === position.y
            ? previous
            : position
        )
      })
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [preview, measuredOffset, pageOffset])
  return (
    <RosterContext.Provider value={engine}>
      <View
        ref={root}
        collapsable={false}
        style={{ flex: 1, minHeight: 0 }}
        onLayout={() => {
          measureRosterView(root.current)
            .then(position => {
              measuredOffset.value = pageOffset.value
              setOrigin(position)
            })
            .catch(() => undefined)
        }}
      >
        {children}
        {preview != null && (
          <Animated.View
            testID="Roster dragged card"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            aria-hidden
            pointerEvents="none"
            style={[
              feedbackStyle,
              {
                position: 'absolute',
                left: preview.x - origin.x - (preview.grab?.x ?? 0),
                top: preview.y - origin.y - (preview.grab?.y ?? 0),
                width: preview.cardRect?.width,
                height: preview.cardRect?.height,
                zIndex: 100
              }
            ]}
          >
            {preview.source == null
              ? null
              : (engine.sources.get(preview.source)
                  ?.content as React.ReactNode)}
          </Animated.View>
        )}
      </View>
    </RosterContext.Provider>
  )
}
export function RosterScrollArea({
  name,
  height,
  inset = 8,
  children
}: {
  name: string
  height?: number
  /** The space either side of the cards. */
  inset?: number
  children: React.ReactNode
}): React.ReactElement {
  const engine = useRosterGesture()
  const port = useRef<React.ComponentRef<typeof View>>(null)
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const [held, setHeld] = useState(false)
  useEffect(() => {
    engine.heldListeners.add(setHeld)
    return () => {
      engine.heldListeners.delete(setHeld)
    }
  }, [engine])
  const offset = useRef(0)
  const content = useRef(0)
  const visible = useRef(height ?? 0)
  const measure = useRef(
    async () => await measureRosterView(port.current)
  ).current
  useEffect(() => {
    engine.scrolls.set(name, {
      measure,
      offset: () => offset.current,
      scroll: delta => {
        offset.current = Math.max(
          0,
          Math.min(content.current - visible.current, offset.current + delta)
        )
        scroll.current?.scrollTo({ y: offset.current, animated: false })
      }
    })
    return () => {
      engine.scrolls.delete(name)
    }
  }, [engine, name, measure])
  return (
    <View
      ref={port}
      style={height == null ? { flex: 1, minHeight: 0 } : { height }}
      onLayout={event => {
        visible.current = event.nativeEvent.layout.height
      }}
    >
      <RosterClipContext.Provider value={measure}>
        <ScrollView
          ref={scroll}
          scrollEnabled={!held}
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
          accessibilityLabel={name}
          onContentSizeChange={(_, h) => {
            content.current = h
          }}
          onScroll={event => {
            offset.current = event.nativeEvent.contentOffset.y
          }}
          scrollEventThrottle={16}
          contentContainerStyle={{
            paddingHorizontal: inset,
            paddingVertical: 8,
            gap: ROSTER_CARD_GAP
          }}
        >
          {children}
        </ScrollView>
      </RosterClipContext.Provider>
    </View>
  )
}
