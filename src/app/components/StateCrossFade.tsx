import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useReducer,
  useRef,
  useState
} from 'react'
import { Platform, type StyleProp, View, type ViewStyle } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { standsAtOnce } from './InPlaceFade'
import {
  easeOutCubic,
  ENTER_MS,
  EXIT_MS,
  REDUCED_MS,
  STALL_MS,
  steadyTiming,
  useStateMotion
} from './stateMotion'

/**
 * One view that cross-fades in place when `id` changes
 * (`ui-state-animation`): what it showed for the old id stays drawn over the
 * new, fading out, while the new fades in where it lies, in the flow, once
 * its layout holds still. Only opacity moves, under Reduce Motion too, in
 * the cross-fade's shorter time.
 *
 * The old content stays the same mounted view while it leaves, laid over the
 * new from its wrapper's top: on the web it is never copied, so a scroller in
 * it keeps its place and nothing in it moves while it fades. What sits below
 * follows the new content's height; to ease that, put the `StateCrossFade` in an
 * `Expanding open resize`.
 *
 * `sequential` fades the old content out where it is first, and only then
 * draws the new and fades it in: for content in a scroller that the change
 * can narrow or shorten, so the scroller clamps its offset while nothing in
 * it shows. It is one layer that stays mounted, its content swapped while
 * unseen: what the old and the new share by `key` (a long table's rows, a
 * focused heading) is updated in place, not built again.
 *
 * `glass` is for content with Liquid Glass in it, such as a tab strip's pill.
 * iOS never draws glass made under a transparent parent, not even once that
 * parent is opaque, so there the new layer stands at full opacity at once and
 * the old one fades out over it, as `InPlaceFade fill` does.
 */
export function StateCrossFade({
  id,
  fill = false,
  style,
  testID,
  layerTestID,
  sequential = false,
  glass = false,
  onShown,
  children
}: {
  /** What it shows, as one key: a change of it cross-fades. */
  id: string
  /**
   * Its layers fill it, for a `flex: 1` body; else they take their height. On
   * iOS a new one stands at once, under the old one fading out: it is a page,
   * and may hold glass (`standsAtOnce`).
   */
  fill?: boolean
  style?: StyleProp<ViewStyle>
  testID?: string
  /** A test id for the layer that shows `id`. */
  layerTestID?: (id: string) => string
  /** Out, then in, rather than one over the other. */
  sequential?: boolean
  /** Holds glass: on iOS a new layer is never drawn transparent. */
  glass?: boolean
  /** With `sequential`, told the id its layer holds as each is drawn, unseen. */
  onShown?: (id: string) => void
  children?: React.ReactNode
}): React.ReactElement {
  const stands = glass && Platform.OS === 'ios'
  const motion = useStateMotion()
  const enterMs = motion.reducedMotion ? REDUCED_MS : ENTER_MS
  const exitMs = motion.reducedMotion ? REDUCED_MS : EXIT_MS
  /** What each layer last showed, in the order they came. */
  const nodes = useRef(new Map<string, React.ReactNode>())
  /** Set once it has been drawn: a layer made after that fades in. */
  const drawn = useRef(false)
  useEffect(() => {
    drawn.current = true
  }, [])
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  /** With `sequential`, the id drawn: the old one until it has faded out. */
  const [shown, setShown] = useState(id)
  /** With `sequential`, the id its one layer holds. */
  const held = useRef(id)
  const latest = useRef(id)
  latest.current = id
  if (!sequential)
    // An id that comes back while it leaves keeps its place and its view.
    nodes.current.set(id, children)
  else if (id === shown || held.current !== shown) {
    // Shown, or the old content has already gone (it faded out in the same
    // update that asked for this id): nothing is left to fade out first.
    held.current = id
    nodes.current = new Map([[ONE_LAYER, children]])
  }
  // Else the old content stays as it was while it fades out.
  /**
   * A leaving layer goes once its fade has run out, not on a timer that a
   * slow frame can beat, so it is never taken away while it still shows;
   * the timer only stands in for a fade that never reports.
   */
  const left = useCallback(
    (key: string): void => {
      if (sequential) {
        setShown(latest.current)
        return
      }
      if (key === latest.current || !nodes.current.has(key)) return
      nodes.current.delete(key)
      redraw()
    },
    [sequential]
  )
  useEffect(() => {
    if (!sequential || id === shown) return
    const timer = setTimeout(() => {
      setShown(latest.current)
    }, exitMs + STALL_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [sequential, id, shown, exitMs])
  const report = useRef(onShown)
  report.current = onShown
  const holds = held.current
  useEffect(() => {
    if (sequential) report.current?.(holds)
  }, [sequential, holds])
  useEffect(() => {
    if (sequential || nodes.current.size < 2) return
    const timer = setTimeout(() => {
      for (const key of [...nodes.current.keys()])
        if (key !== id) nodes.current.delete(key)
      redraw()
    }, exitMs + STALL_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [sequential, id, exitMs])
  return (
    <View
      testID={testID}
      style={[fill && { flex: 1 }, (fill || stands) && OWN_STACK, style]}
    >
      {[...nodes.current].map(([key, node]) => (
        <Layer
          key={key}
          testID={layerTestID?.(sequential ? held.current : key)}
          holds={sequential ? held.current : key}
          leaving={(sequential ? held.current : key) !== id}
          over={!sequential}
          appear={drawn.current && !stands && !standsAtOnce(fill)}
          onTop={stands}
          fill={fill}
          enterMs={enterMs}
          exitMs={exitMs}
          onLeft={() => {
            left(key)
          }}
        >
          {node}
        </Layer>
      ))}
    </View>
  )
}

/** The key of a `sequential` fade's one layer, whatever it shows. */
const ONE_LAYER = 'layer'

/**
 * The new layers of the `StateCrossFade`s in a `FadeTogether` that wait to fade
 * in: each is shown once none of them is still laying out.
 */
class LayersTogether {
  private readonly layingOut = new Set<() => void>()
  private readonly laidOut = new Set<() => void>()

  /** `show`'s layer is new and laying out. */
  wait(show: () => void): void {
    this.layingOut.add(show)
  }

  /** `show`'s layer has laid out and held still. */
  settle(show: () => void): void {
    this.layingOut.delete(show)
    this.laidOut.add(show)
    this.showAll()
  }

  /** `show`'s layer has gone: the others wait for it no more. */
  leave(show: () => void): void {
    this.layingOut.delete(show)
    this.laidOut.delete(show)
    this.showAll()
  }

  private showAll(): void {
    if (this.layingOut.size > 0) return
    const shown = [...this.laidOut]
    this.laidOut.clear()
    for (const show of shown) show()
  }
}

const Together = createContext<LayersTogether | null>(null)

/**
 * Has the `StateCrossFade`s in it that change at once fade in at once: a
 * heading and the rows under it lay out in their own times, and would
 * otherwise start a frame or two apart, a new column's heading showing over
 * no cells.
 */
export function FadeTogether({
  children
}: {
  children: React.ReactNode
}): React.ReactElement {
  const [layers] = useState(() => new LayersTogether())
  return <Together.Provider value={layers}>{children}</Together.Provider>
}

/** The leaving layer: over the new one, from the wrapper's top. */
const over = { position: 'absolute', top: 0, left: 0, right: 0 } as const
/** On top on a phone too, which draws the new layer after it. */
const overAll = { ...over, bottom: 0, zIndex: 1 } as const

/**
 * Keeps the leaving layer's place in the drawing order inside the wrapper. On
 * a phone it is otherwise sorted among all that is drawn on the page: what
 * comes after the fade, a search field's dock say, is taken out and put back
 * as the layer passes it, and a field in that loses its focus and keyboard.
 */
const OWN_STACK = { zIndex: 0 } as const

/** How long a new layer's layout must hold still before it fades in. */
const SETTLE_MS = 50
/** The longest a new layer waits for that before it fades in anyway. */
const SETTLE_CAP_MS = 200

function Layer({
  holds,
  leaving,
  over: laidOver,
  onTop,
  appear,
  fill,
  enterMs,
  exitMs,
  testID,
  onLeft,
  children
}: {
  /** What it shows: swapped while unseen, it fades in as a new layer does. */
  holds: string
  leaving: boolean
  /** Called once it has faded out, leaving. */
  onLeft: () => void
  /** Whether it leaves laid over the new layer, or alone in the flow. */
  over: boolean
  /** Whether it is drawn above the new layer as it leaves, on a phone too. */
  onTop: boolean
  appear: boolean
  fill: boolean
  enterMs: number
  exitMs: number
  testID?: string
  children: React.ReactNode
}): React.ReactElement {
  const opacity = useSharedValue(appear ? 0 : 1)
  const onLeftNow = useRef(onLeft)
  onLeftNow.current = onLeft
  const reportLeft = useCallback((): void => {
    onLeftNow.current()
  }, [])
  /**
   * Whether its content has laid out and held still: a layer that appears
   * fades in only then (or after `SETTLE_CAP_MS`), so a list in it that
   * measures its rows as it mounts never moves while it shows.
   */
  const settled = useRef(!appear)
  const [ready, setReady] = useState(!appear)
  // Other content in the same layer waits unseen again, as a new layer does.
  const [laid, setLaid] = useState(holds)
  if (laid !== holds) {
    setLaid(holds)
    setReady(false)
    settled.current = false
  }
  const drew = useRef(holds)
  const quiet = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  /**
   * Its width while it showed: leaving, it keeps it rather than stretching
   * to the new content's, so nothing in it rewraps or narrows as it fades.
   */
  const width = useRef<number | undefined>(undefined)
  const together = useContext(Together)
  const show = useCallback((): void => {
    setReady(true)
  }, [])
  const settle = useCallback((): void => {
    if (settled.current) return
    settled.current = true
    clearTimeout(quiet.current)
    if (together == null) show()
    else together.settle(show)
  }, [together, show])
  useEffect(() => {
    if (settled.current) return
    // Its last fade may have been cut short, by a page too slow to end it.
    if (drew.current !== holds) opacity.value = 0
    drew.current = holds
    together?.wait(show)
    const cap = setTimeout(settle, SETTLE_CAP_MS)
    quiet.current = setTimeout(settle, SETTLE_MS)
    return () => {
      clearTimeout(cap)
      clearTimeout(quiet.current)
      together?.leave(show)
    }
  }, [holds, settle, together, show, opacity])
  useEffect(() => {
    if (!leaving && !ready) return
    // On a steady clock, so neither a slow render of the new content nor a
    // slow frame anywhere on the page uses up the fade before it is drawn.
    opacity.value = steadyTiming(
      leaving ? 0 : 1,
      { duration: leaving ? exitMs : enterMs, easing: easeOutCubic },
      finished => {
        'worklet'
        if (finished === true && leaving) scheduleOnRN(reportLeft)
      }
    )
  }, [leaving, ready, opacity, enterMs, exitMs, reportLeft])
  const faded = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return (
    <Animated.View
      testID={testID}
      aria-hidden={leaving}
      accessibilityElementsHidden={leaving}
      importantForAccessibility={leaving ? 'no-hide-descendants' : 'auto'}
      onLayout={event => {
        if (!leaving) width.current = event.nativeEvent.layout.width
        if (settled.current) return
        clearTimeout(quiet.current)
        quiet.current = setTimeout(settle, SETTLE_MS)
      }}
      style={[
        leaving
          ? [
              laidOver
                ? [
                    fill ? overAll : over,
                    width.current != null && {
                      right: undefined,
                      width: width.current
                    },
                    onTop && { zIndex: 1 }
                  ]
                : fill && { flex: 1 },
              // On a phone, `none` switches off the view itself, and iOS takes
              // the focus from a field inside: the keyboard would drop, and
              // rise again with the new content. A layer that stays only keeps
              // touches from what is in it.
              {
                pointerEvents:
                  laidOver || Platform.OS === 'web'
                    ? ('none' as const)
                    : ('box-only' as const)
              }
            ]
          : fill && { flex: 1 },
        faded
      ]}
    >
      {children}
    </Animated.View>
  )
}
