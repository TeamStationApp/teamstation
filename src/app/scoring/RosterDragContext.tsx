import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import {
  type LayoutChangeEvent,
  Platform,
  ScrollView,
  View
} from 'react-native'
import Animated, {
  type AnimatedRef,
  type AnimatedScrollViewProps,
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
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import {
  easeOutCubic,
  MOVE_MS,
  REDUCED_MS,
  STALL_MS,
  steadyTiming
} from '../components/stateMotion'
import { useMotionPreference } from '../components/useMotionPreference'
import { advanceEdgeScroll } from './edgeScroll'
import { lightHaptic } from './lightHaptic'
import { RosterFeedback } from './rosterFeedback'
import {
  RosterGesture,
  type RosterPoint,
  type RosterPreview,
  type RosterRect,
  type RosterReturn,
  rosterReturnFades,
  type RosterScroll
} from './rosterGesture'
import { ROSTER_CARD_GAP } from './rosterLayout'
export const RosterContext = createContext<RosterGesture | null>(null)
export const RosterClipContext = createContext<
  (() => Promise<RosterRect>) | undefined
>(undefined)
/**
 * On around a card that has left its list and is still drawn as it goes: it
 * is no drop target, and nothing picks it up.
 */
export const RosterGoingContext = createContext(false)
/**
 * Told by a phone's RosterGrip that a touch has started on it, just before
 * the touch reaches the grip's card, which then picks the card up at once.
 */
export const RosterGripContext = createContext<() => void>(() => undefined)
/**
 * For a list whose rows hold the gap between them (`LeavingCards`): told as a
 * drag lifts the card inside and puts it down, so its row closes that gap and
 * opens it with the card's slot. Without it the lifted card takes the gap
 * back at once, by its own margin.
 */
export const RosterLiftedContext = createContext<
  ((lifted: boolean) => void) | undefined
>(undefined)
export function useRosterGesture(): RosterGesture {
  const value = useContext(RosterContext)
  if (value == null) throw new Error('RosterDrag requires RosterDragGroup')
  return value
}
/**
 * Tells the group that the cards of a list, by `keys`, come, go or move from
 * now, so that a card lifted meanwhile is measured where the list settles. A
 * change made `atOnce` moves none.
 */
export function useListMoves(keys: string, ms: number, atOnce: boolean): void {
  const engine = useContext(RosterContext)
  const drawn = useRef(keys)
  useLayoutEffect(() => {
    if (drawn.current === keys) return
    drawn.current = keys
    if (!atOnce) engine?.listMoves(ms)
  }, [engine, keys, ms, atOnce])
}
/** Where a dragged card would land on a target, if over it. */
export type RosterHover = false | 'before' | 'after' | 'row'
/**
 * Keeps `setHover` to where the engine's preview has this target: told by
 * the engine of every preview, and setting state only when this target's
 * hover changes, so nothing runs while no card is held.
 */
export function useRosterHover(
  engine: RosterGesture,
  token: string | undefined,
  setHover: (hover: RosterHover) => void
): void {
  useEffect(() => {
    let shown: RosterHover | undefined
    const show = (preview: RosterPreview | null): void => {
      const next: RosterHover =
        token != null && preview?.target === token
          ? (preview.edge ?? 'row')
          : false
      if (next === shown) return
      shown = next
      setHover(next)
    }
    show(engine.preview)
    engine.listeners.add(show)
    return () => {
      engine.listeners.delete(show)
    }
  }, [engine, token, setHover])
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
 * `Animated.ScrollView` (or `RosterPageScrollView`, which also stops it
 * scrolling while a row is held), and the page itself to the list's
 * `RosterDragGroup` as `pageScroll`.
 */
export interface RosterPageScroll {
  name: string
  scrollProps: {
    ref: AnimatedRef<Animated.ScrollView>
    onLayout: (event: LayoutChangeEvent) => void
    onContentSizeChange: (width: number, height: number) => void
    scrollEventThrottle: number
  }
  /** What the gesture engine drives: an edge scroll `past` the page's edges. */
  scroll: RosterScroll
  /** Told when a row is lifted and put down. */
  setHeld: (held: boolean) => void
  /**
   * Whether a row is held now. Kept out of the page's state, so a lift
   * re-renders only what reads it through `useRosterPageHeld`.
   */
  isHeld: () => boolean
  subscribeHeld: (listener: () => void) => () => void
  /** How far the page has scrolled, kept on the UI thread. */
  offset: SharedValue<number>
}

/** Whether a row of the page's drag list is held: the page stays still then. */
export function useRosterPageHeld(page: RosterPageScroll): boolean {
  return useSyncExternalStore(page.subscribeHeld, page.isHeld, page.isHeld)
}

/**
 * The page's `Animated.ScrollView`, which cannot be swiped while a row is
 * held. Only this view re-renders at a lift and a drop: its children are the
 * page's own elements, unchanged, so the page below it is not drawn again.
 */
export function RosterPageScrollView({
  page,
  ...props
}: AnimatedScrollViewProps & {
  page: RosterPageScroll
}): React.ReactElement {
  const held = useRosterPageHeld(page)
  return (
    <Animated.ScrollView
      {...props}
      {...page.scrollProps}
      scrollEnabled={!held}
    />
  )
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
  const [held] = useState(() => {
    let value = false
    const listeners = new Set<() => void>()
    return {
      get: (): boolean => value,
      set: (next: boolean): void => {
        if (next === value) return
        value = next
        for (const listener of listeners) listener()
      },
      subscribe: (listener: () => void): (() => void) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      }
    }
  })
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
  // Both keep their identity across renders: the frame callback registers
  // again whenever its function changes, so it registers once per mount.
  const nativeStep = useCallback(
    (info: FrameInfo): void => {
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
    },
    [velocity, offset, max, ref]
  )
  const webStep = useCallback(
    (info: FrameInfo): void => {
      const v = velocity.value
      const node = webNode()
      if (v === 0 || node == null) return
      // Taken up again where something else has moved the page.
      const from =
        Math.abs(node.scrollTop - glide.value) > 2
          ? node.scrollTop
          : glide.value
      const next = advanceEdgeScroll(
        from,
        v,
        info.timeSincePreviousFrame ?? 0,
        node.scrollHeight - node.clientHeight
      )
      glide.value = next
      offset.value = next
      node.scrollTop = next
    },
    [velocity, webNode, glide, offset]
  )
  const frame = useFrameCallback(
    Platform.OS === 'web' ? webStep : nativeStep,
    false
  )
  const resize = useCallback((): void => {
    const { content, visible } = sizes.current
    if (content > 0 && visible > 0) max.value = Math.max(0, content - visible)
  }, [max])
  const hold = useCallback(
    (next: boolean): void => {
      // A lift cancels any drag before it: only a change reaches the frame.
      if (next === held.get()) return
      // A lift starts the glide where the page really stands.
      const node = webNode()
      if (next && node != null) {
        offset.value = node.scrollTop
        glide.value = node.scrollTop
      }
      frame.setActive(next)
      if (!next) velocity.value = 0
      held.set(next)
    },
    [frame, glide, held, offset, velocity, webNode]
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
      const next = Math.max(
        0,
        Math.min(Math.max(max.value, offset.value), offset.value + delta)
      )
      offset.value = next
      ref.current?.scrollTo({ y: next, animated: false })
    },
    setVelocity: pxPerSecond => {
      velocity.value = pxPerSecond
    }
  }))
  const scrollProps = useMemo<RosterPageScroll['scrollProps']>(
    () => ({
      ref,
      onLayout: event => {
        sizes.current.visible = event.nativeEvent.layout.height
        resize()
      },
      onContentSizeChange: (_, height) => {
        sizes.current.content = height
        resize()
      },
      scrollEventThrottle: 16
    }),
    [ref, resize]
  )
  // One object for as long as its parts stand, so a list it is handed to is
  // not drawn again for it.
  return useMemo(
    () => ({
      name,
      scrollProps,
      scroll,
      setHeld: hold,
      isHeld: held.get,
      subscribeHeld: held.subscribe,
      offset
    }),
    [name, scrollProps, scroll, hold, held, offset]
  )
}

/**
 * A card drawn over its list, at its own size: the one held, or one let go
 * and on its way `back`.
 */
interface LiftedCard {
  source?: string
  width?: number
  height?: number
  back?: RosterReturn
}

const sameCards = (
  a: readonly LiftedCard[],
  b: readonly LiftedCard[]
): boolean =>
  a.length === b.length &&
  a.every(
    (card, index) =>
      card.source === b[index].source &&
      card.width === b[index].width &&
      card.height === b[index].height &&
      card.back === b[index].back
  )

/** The cards to draw over the list: those on their way back, then the held. */
const liftedCards = (engine: RosterGesture): LiftedCard[] => {
  const cards: LiftedCard[] = [...engine.returning.values()].map(back => ({
    source: back.source,
    width: back.home.width,
    height: back.home.height,
    back
  }))
  const held = engine.preview
  if (held != null)
    cards.push({
      source: held.source,
      width: held.cardRect?.width,
      height: held.cardRect?.height
    })
  return cards
}

/** Where a preview puts the held card's top left corner, in the window. */
const cornerOf = (preview: RosterPreview): RosterPoint => ({
  x: preview.x - (preview.grab?.x ?? 0),
  y: preview.y - (preview.grab?.y ?? 0)
})

/** The group's own corner in the window, and the page's scroll there. */
interface GroupOrigin extends RosterPoint {
  offset: number
}

/**
 * One card drawn over its list. Held, it follows the finger. Let go with no
 * drop, it travels to its place, or fades out over it where the card there
 * fades in (`rosterReturnFades`), and tells the engine once it has landed.
 * Picked up again on the way, it eases from where it is drawn to the finger.
 */
function LiftedRosterCard({
  engine,
  source,
  width,
  height,
  back,
  origin,
  pageOffset,
  paged,
  scale,
  reduced
}: LiftedCard & {
  engine: RosterGesture
  origin: SharedValue<GroupOrigin>
  pageOffset: SharedValue<number>
  paged: boolean
  scale: SharedValue<number>
  reduced: boolean
}): React.ReactElement {
  // The card's top left corner, in the window.
  const corner = useSharedValue<RosterPoint>(
    engine.preview == null ? { x: 0, y: 0 } : cornerOf(engine.preview)
  )
  // What is left of a change of course: it is drawn `far` of `from` away
  // from its corner.
  const from = useSharedValue<RosterPoint>({ x: 0, y: 0 })
  const far = useSharedValue(0)
  const shown = useSharedValue(1)
  // The page's scroll that `corner` stands for: the page's own as it goes for
  // a held card, which stays under the finger; fixed for one on its way back,
  // which the page carries.
  const settledAt = useSharedValue<number | null>(null)
  const held = back == null
  const cardStyle = useAnimatedStyle(() => ({
    opacity: shown.value,
    // The whole placement in one style on the UI thread: the corner and the
    // page's offset change there, so no frame draws one without the other.
    transform: [
      {
        translateX: corner.value.x + from.value.x * far.value - origin.value.x
      },
      {
        translateY:
          corner.value.y +
          from.value.y * far.value -
          origin.value.y +
          (paged
            ? (settledAt.value ?? pageOffset.value) - origin.value.offset
            : 0)
      },
      { scale: held ? scale.value : 1 }
    ]
  }))
  const land = useCallback(
    (id: number): void => {
      if (source != null) engine.land(source, id)
    },
    [engine, source]
  )
  /**
   * Heads for `to` from where the card is drawn, or from nowhere if it
   * `jumps`, and lands there if it is the end of return `id`. The page's
   * scroll it `settled` at is null for a card that is held.
   */
  const head = useCallback(
    (
      to: RosterPoint,
      settled: number | null,
      jumps: boolean,
      id?: number
    ): void => {
      const turn = (
        next: RosterPoint,
        at: number | null,
        jump: boolean,
        lands?: number
      ): void => {
        'worklet'
        const was = settledAt.value ?? pageOffset.value
        const is = at ?? pageOffset.value
        from.value = jump
          ? { x: 0, y: 0 }
          : {
              x: corner.value.x + from.value.x * far.value - next.x,
              y:
                corner.value.y +
                from.value.y * far.value -
                next.y +
                (paged ? was - is : 0)
            }
        corner.value = next
        settledAt.value = at
        far.value = 1
        far.value = steadyTiming(
          0,
          { duration: MOVE_MS, easing: easeOutCubic },
          finished => {
            'worklet'
            if (finished === true && lands != null) scheduleOnRN(land, lands)
          }
        )
      }
      // On the web shared values are this thread's, and a scheduled worklet
      // would run after the frame that needs it.
      if (Platform.OS === 'web') turn(to, settled, jumps, id)
      else scheduleOnUI(turn, to, settled, jumps, id)
    },
    [corner, far, from, land, pageOffset, paged, settledAt]
  )
  const preference = useRef(reduced)
  preference.current = reduced
  /** The return it is on, if it is on one. */
  const returning = useRef<RosterReturn>(undefined)
  useLayoutEffect(() => {
    const follow = (preview: RosterPreview | null): void => {
      if (preview == null || preview.source !== source) return
      const to = cornerOf(preview)
      if (returning.current == null) {
        corner.value = to
        return
      }
      returning.current = undefined
      head(to, null, preference.current)
      shown.value = steadyTiming(1, {
        duration: REDUCED_MS,
        easing: easeOutCubic
      })
    }
    follow(engine.preview)
    engine.listeners.add(follow)
    return () => {
      engine.listeners.delete(follow)
    }
  }, [engine, source, corner, head, shown])
  useLayoutEffect(() => {
    if (back == null) return
    returning.current = back
    const { id, home, offset } = back
    if (rosterReturnFades(back, preference.current))
      shown.value = steadyTiming(
        0,
        { duration: REDUCED_MS, easing: easeOutCubic },
        finished => {
          'worklet'
          if (finished === true) scheduleOnRN(land, id)
        }
      )
    else head({ x: home.x, y: home.y }, offset, false, id)
    // Only for an end that never comes: its list must draw the card again.
    const timer = setTimeout(() => {
      land(id)
    }, MOVE_MS + STALL_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [back, head, land, shown])
  return (
    <Animated.View
      testID={held ? 'Roster dragged card' : 'Roster returning card'}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      pointerEvents="none"
      style={[
        {
          position: 'absolute',
          left: 0,
          top: 0,
          width,
          height,
          zIndex: 100
        },
        cardStyle
      ]}
    >
      {source == null
        ? null
        : (engine.sources.get(source)?.content as React.ReactNode)}
    </Animated.View>
  )
}

export function RosterDragGroup({
  children,
  pageScroll,
  onBusyChange
}: {
  children: React.ReactNode
  /**
   * Told as one of its cards is held, by a drag or by the keyboard's grab,
   * and as it is let go and back in its place, or goes itself.
   */
  onBusyChange?: (busy: boolean) => void
  /**
   * The page the list scrolls with, from `useRosterPageScroll`: it stops
   * scrolling while a row is held and scrolls under a row taken to its edge.
   */
  pageScroll?: RosterPageScroll
}): React.ReactElement {
  const [engine] = useState(() => new RosterGesture(() => undefined))
  // Which cards are drawn over the list and their sizes: set at a lift, a
  // drop and a landing, not per move. Where each is drawn is in its own
  // shared values.
  const [cards, setCards] = useState<readonly LiftedCard[]>([])
  const shownCards = useRef<readonly LiftedCard[]>([])
  const root = useRef<React.ComponentRef<typeof View>>(null)
  const reduced = useMotionPreference()
  const preference = useRef(reduced)
  preference.current = reduced
  const scale = useSharedValue(1)
  // The group's own corner in the window, and how far the page had scrolled
  // when it was measured. The page carries the card as it scrolls between
  // two measures: the card is moved back by what the page has scrolled
  // since, so it stays under the finger.
  const origin = useSharedValue<GroupOrigin>({ x: 0, y: 0, offset: 0 })
  const still = useSharedValue(0)
  const pageOffset = pageScroll?.offset ?? still
  const paged = pageScroll != null
  // One measure in flight at a time; anything that asks meanwhile gets one
  // more after it, so the last ask is always answered.
  const measuring = useRef<'idle' | 'busy' | 'again'>('idle')
  const measure = useCallback((): void => {
    if (measuring.current !== 'idle') {
      measuring.current = 'again'
      return
    }
    const run = (): void => {
      measuring.current = 'busy'
      measureRosterView(root.current)
        .then(position => {
          // The corner and the page offset it stands for land together.
          scheduleOnUI(
            (x: number, y: number) => {
              'worklet'
              const was = origin.value
              const offset = pageOffset.value
              if (was.x !== x || was.y !== y || was.offset !== offset)
                origin.value = { x, y, offset }
            },
            position.x,
            position.y
          )
        })
        .catch(() => undefined)
        .finally(() => {
          if (measuring.current === 'again') run()
          else measuring.current = 'idle'
        })
    }
    run()
  }, [origin, pageOffset])
  useEffect(() => {
    const draw = (): void => {
      const next = liftedCards(engine)
      if (sameCards(shownCards.current, next)) return
      shownCards.current = next
      setCards(next)
    }
    const place = (value: RosterPreview | null): void => {
      if (value != null) measure()
      draw()
    }
    engine.carries = true
    engine.listeners.add(place)
    engine.returnListeners.add(draw)
    return () => {
      engine.stopCarrying()
      engine.listeners.delete(place)
      engine.returnListeners.delete(draw)
    }
  }, [engine, measure])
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
  const toldBusy = useRef(onBusyChange)
  toldBusy.current = onBusyChange
  useEffect(() => {
    const tell = (busy: boolean): void => {
      toldBusy.current?.(busy)
    }
    engine.busyListeners.add(tell)
    return () => {
      engine.busyListeners.delete(tell)
      // Taken away with a card still held.
      if (engine.busy) tell(false)
    }
  }, [engine])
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
  // The edge scroll's tick runs only while a card is held: from the lift
  // to the drop or cancel, so a group with nothing held runs no timer.
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined
    const stop = (): void => {
      if (timer == null) return
      clearInterval(timer)
      timer = undefined
    }
    const held = (now: boolean): void => {
      if (!now) {
        stop()
        return
      }
      timer ??= setInterval(() => {
        engine.tick().catch(() => {
          engine.cancel()
        })
      }, 80)
    }
    engine.heldListeners.add(held)
    if (engine.active != null) held(true)
    return () => {
      engine.heldListeners.delete(held)
      stop()
      engine.cancel()
    }
  }, [engine])
  return (
    <RosterContext.Provider value={engine}>
      <View
        ref={root}
        collapsable={false}
        style={{ flex: 1, minHeight: 0 }}
        onLayout={measure}
      >
        {children}
        {cards.map(card => (
          <LiftedRosterCard
            // One card from its lift to its landing, and to a lift between.
            key={card.source ?? 'held'}
            {...card}
            engine={engine}
            origin={origin}
            pageOffset={pageOffset}
            paged={paged}
            scale={scale}
            reduced={reduced}
          />
        ))}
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
