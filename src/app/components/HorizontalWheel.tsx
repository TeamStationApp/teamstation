import React, {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  type NativeSyntheticEvent,
  Platform,
  Text,
  useWindowDimensions,
  View
} from 'react-native'
import {
  GestureDetector,
  type PanGestureConfig,
  PointerType,
  usePanGesture
} from 'react-native-gesture-handler'
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withDecay,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { lightHaptic } from '../scoring/lightHaptic'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  directEntryOnRelease,
  dragIndex,
  gestureAxis,
  landingVelocity,
  numberLook,
  restIndex,
  rubberBand,
  WHEEL_DECELERATION,
  WHEEL_PITCH,
  wheelCells,
  type WheelTouch
} from './wheelTouch'

export interface HorizontalWheelProps {
  orientation: 'horizontal'
  label: string
  index: number
  maximumIndex: number
  format: (index: number) => string
  onChange: (index: number) => void
  onActivate: () => void
}

/**
 * Reanimated slows a decay by exp(-(1 - deceleration) · ms / 10): this is
 * UIKit's 0.998 a millisecond in its terms.
 */
const DECAY = 1 + 10 * Math.log(WHEEL_DECELERATION)
/** A release slower than this, in points a second, glides rather than coasts. */
const FLICK = 200
/**
 * A coast aims this far past its number and stops on it, so it arrives
 * barely moving rather than creeping the last fraction of a point.
 */
const LANDING = WHEEL_PITCH / 4
const easeOut = Easing.out(Easing.cubic)
/** A glide to a tapped, stepped or nearest number eases to a stop. */
const GLIDE = {
  duration: 220,
  // A frame a moment before the start would carry the cubic back past it.
  easing: (progress: number): number => {
    'worklet'
    return easeOut(Math.min(1, Math.max(0, progress)))
  },
  // Scrolling is direct manipulation, which Reduce Motion leaves alone.
  reduceMotion: ReduceMotion.Never
}
/** A trackpad's swipe is over once its scroll events stop this long. */
const WHEEL_IDLE_MS = 80
/** Gesture handler's press for Enter and Space, read on the UI thread. */
const KEY_PRESS = PointerType.KEY
/**
 * The on-screen step between numbers, half the wheel's logical pitch. The
 * offset, snapping and decay all stay in `WHEEL_PITCH` units (`wheelTouch`
 * works in those); only the drawing and the finger's points are scaled by
 * `SCALE` between the two.
 */
const STEP = WHEEL_PITCH / 2
const SCALE = WHEEL_PITCH / STEP
/** Half the width of the centre's tap target, in points. */
const CENTRE_HIT = STEP * 0.75
/** Each number out from the centre is 15% smaller again, compounding. */
const STEP_SHRINK = 0.85

/**
 * A number's scale at `distance` numbers from the centre: a fall-off that
 * halves it by two numbers out, times a further 15% a number, compounding.
 * 1 at the centre; continuous, so it eases with the offset and never bounces.
 */
function numberScale(distance: number): number {
  'worklet'
  const d = Math.abs(distance)
  return (1 / (1 + 0.5 * d)) * Math.pow(STEP_SHRINK, d)
}

/** The wheel's fixed width on this screen: seven numbers, or five. */
export function useHorizontalWheelWidth(): number {
  const theme = useTheme()
  const screen = useWindowDimensions()
  return wheelCells(screen.width, theme.rem(1)) * STEP
}

/** A browser's scroll wheel or trackpad event, as the wheel reads it. */
interface WheelScroll {
  deltaX: number
  deltaY: number
  preventDefault: () => void
}
/** The browser element under the wheel, which hears its trackpad. */
interface ScrollTarget {
  addEventListener: (
    type: 'wheel',
    listener: (event: WheelScroll) => void,
    options: { passive: boolean }
  ) => void
  removeEventListener: (
    type: 'wheel',
    listener: (event: WheelScroll) => void
  ) => void
}

interface Latest {
  index: number
  limit: number
  width: number
  onChange: (index: number) => void
  open: () => void
}

/**
 * The wheel's motion once the finger is up, on the JS thread: a release
 * coasts on UIKit's deceleration to the number its decay is projected to
 * reach, and a tap glides the tapped number to the centre. The finger's own
 * drag runs on the UI thread (`HorizontalWheel`'s pan); this hears only where
 * it came down and where it let go. The value is committed once, when the
 * wheel comes to rest, or at once if the wheel stops or unmounts before then,
 * so a released choice always reaches `onChange`.
 *
 * The numbers are drawn animated only while the wheel moves: `onStill(null)`
 * when a drag, a swipe or a glide wakes it, and `onStill(index)` once it
 * has come to rest on `index`, where plain numbers draw the same look. Either
 * way they sit in the strip anchored where the wheel last rested, which alone
 * follows the offset, so the swap never moves them. A finger coming down does
 * not wake it: a tap, or a scroll of the list that starts on the wheel, never
 * swaps its numbers. A move the JS thread starts on a wheel at rest waits
 * until `drawn(true)` says the animated numbers are in, so their first frame
 * is the plain look.
 */
function wheelMotion(
  offset: SharedValue<number>,
  latest: { current: Latest },
  onCross: (index: number, tick: boolean) => void,
  onStill: (index: number | null) => void
): {
  /** A finger came down at `x`, `y`, finding the wheel at offset `at`. */
  down: (x: number, y: number, at: number) => void
  /** The pan took the touch: its drag is moving the wheel. */
  drag: () => void
  release: (x: number, velocityX: number, canceled: boolean) => void
  lift: (x: number, y: number) => void
  scroll: (dx: number, dy: number) => boolean
  follow: (index: number) => void
  cross: (index: number) => void
  stop: () => void
  /** Whether the animated numbers are what the last commit drew. */
  drawn: (animated: boolean) => void
} {
  let touch: WheelTouch | null = null
  let target = latest.current.index
  /** A choice the wheel is gliding to and has yet to commit. */
  let pending: number | null = null
  let ticking = false
  let swipe: {
    offset: number
    timer?: ReturnType<typeof setTimeout>
  } | null = null
  /** Counts each touch, swipe and glide, so only the latest one rests. */
  let run = 0
  /** Whether the numbers are asked to be drawn animated. */
  let awake = false
  /** Whether the last commit drew the animated numbers. */
  let animated = false
  /** A move waiting for the animated numbers. */
  let queued: (() => void) | null = null
  const clamp = (index: number): number =>
    Math.min(latest.current.limit, Math.max(0, index))
  const settle = (to: number): void => {
    pending = null
    if (to !== latest.current.index) latest.current.onChange(to)
  }
  const wake = (): void => {
    run++
    if (awake) return
    awake = true
    onStill(null)
  }
  /** Moves the wheel now, or once the animated numbers are drawn. */
  const whenDrawn = (move: () => void): void => {
    if (animated) move()
    else queued = move
  }
  /** The wheel stopped on `to` at the end of run `at`. */
  const rest = (to: number, at: number): void => {
    if (at !== run || !awake) return
    awake = false
    queued = null
    onStill(to)
  }
  const arrive = (to: number, commit: boolean, at: number): void => {
    if (commit) settle(to)
    rest(to, at)
  }
  const glide = (to: number, velocity: number, commit: boolean): void => {
    const from = offset.value
    const end = to * WHEEL_PITCH
    target = to
    ticking = commit
    pending = commit ? to : null
    if (from === end) {
      // Already there: a wheel at rest (a tap on its centre) stays plain,
      // and only one that was moving comes to rest.
      run++
      cancelAnimation(offset)
      arrive(to, commit, run)
      return
    }
    wake()
    const at = run
    if (Math.abs(velocity) < FLICK) {
      offset.value = withTiming(end, GLIDE, finished => {
        'worklet'
        if (finished === true) scheduleOnRN(arrive, to, commit, at)
      })
      return
    }
    offset.value = withDecay(
      {
        velocity: landingVelocity(end - from + Math.sign(end - from) * LANDING),
        deceleration: DECAY,
        clamp: [Math.min(from, end), Math.max(from, end)],
        reduceMotion: ReduceMotion.Never
      },
      finished => {
        'worklet'
        if (finished === true) scheduleOnRN(land, to, commit, at)
      }
    )
  }
  /**
   * A decay stops on its number, give or take the last frame's fraction of
   * a point. Where frames were dropped it stops short (it moves at most
   * 64 ms a frame), and glides the rest of the way.
   */
  const land = (to: number, commit: boolean, at: number): void => {
    if (at !== run) {
      // A newer touch or glide has the wheel: only the commit stands.
      if (commit) settle(to)
      return
    }
    const end = to * WHEEL_PITCH
    if (Math.abs(offset.value - end) >= 1) {
      glide(to, 0, commit)
      return
    }
    offset.value = end
    arrive(to, commit, at)
  }
  /** Where a touch or a swipe finds the wheel, stopping it there. */
  const grab = (): { at: number; moving: boolean } => {
    const at = offset.value
    cancelAnimation(offset)
    wake()
    ticking = true
    return { at, moving: at !== target * WHEEL_PITCH }
  }
  return {
    down: (x, y, at) => {
      // The pan's own onBegin already stopped the wheel at `at`. Only the
      // touch is noted: the wheel wakes when the pan activates (`drag`), so
      // a tap or a scroll of the list leaves a wheel at rest drawn plain.
      // A newer touch outlives any glide it stopped.
      run++
      ticking = true
      touch = {
        x,
        y,
        time: Date.now(),
        index: at / WHEEL_PITCH,
        centered: Math.abs(x - latest.current.width / 2) <= CENTRE_HIT,
        axis: null,
        moving: at !== target * WHEEL_PITCH
      }
    },
    drag: () => {
      // The strip has followed the finger since the pan's first move; the
      // animated numbers take over inside it, so only their look changes.
      wake()
    },
    release: (x, velocityX, canceled) => {
      // Only a pan that moved the wheel releases it: the pan starts only on
      // a sideways move (`activeOffsetX`) and fails on a vertical one
      // (`failOffsetY`), so the list keeps its scroll.
      if (touch == null) return
      touch.axis = 'horizontal'
      if (canceled) glide(latest.current.index, 0, false)
      else
        glide(
          // The finger's points, in the offset's units.
          dragIndex(
            { ...touch, x: touch.x * SCALE },
            x * SCALE,
            latest.current.limit,
            velocityX * SCALE
          ),
          velocityX,
          true
        )
    },
    lift: (x, y) => {
      const start = touch
      touch = null
      if (start == null || start.axis === 'horizontal') return
      const nearest = clamp(Math.round(start.index))
      // A wheel the touch found at rest was never woken, so `rest` leaves its
      // plain numbers as they are; a glide wakes it, the strip carrying the
      // numbers, plain and then animated, from its first frame.
      if (gestureAxis(start, x, y) != null) {
        // The list scrolled: a wheel the touch stopped comes to rest.
        if (start.moving === true) glide(nearest, 0, true)
        else rest(target, run)
      } else if (directEntryOnRelease(start, x, y, Date.now())) {
        // A wheel at rest when touched, and the touch did not move it.
        rest(target, run)
        latest.current.open()
      } else if (start.moving === true || start.centered) {
        // A tap in the highlighted box is on the number in it, though the
        // box reaches past halfway to the next one.
        glide(nearest, 0, true)
      } else
        glide(
          clamp(
            Math.round(
              start.index + (x - latest.current.width / 2) / STEP
            )
          ),
          0,
          true
        )
    },
    scroll: (dx, dy) => {
      if (touch != null || Math.abs(dx) <= Math.abs(dy)) return false
      swipe ??= { offset: grab().at }
      const active = swipe
      clearTimeout(active.timer)
      active.offset += dx * SCALE
      whenDrawn(() => {
        offset.value = rubberBand(
          active.offset,
          latest.current.limit,
          latest.current.width * SCALE
        )
      })
      // The trackpad's own momentum arrives as more scroll events; once they
      // stop, the wheel comes to rest on the nearest number.
      active.timer = setTimeout(() => {
        swipe = null
        glide(restIndex(offset.value, 0, latest.current.limit), 0, true)
      }, WHEEL_IDLE_MS)
      return true
    },
    follow: index => {
      if (touch != null || swipe != null || index === target) return
      if (animated) glide(index, 0, false)
      else {
        // Target it now, so a repeat waits for the same draw.
        target = index
        wake()
        whenDrawn(() => {
          if (touch == null && swipe == null) glide(index, 0, false)
        })
      }
    },
    cross: index => {
      onCross(index, ticking)
    },
    stop: () => {
      clearTimeout(swipe?.timer)
      swipe = null
      cancelAnimation(offset)
      // A choice released but still gliding is the assessor's: save it.
      if (pending != null) settle(pending)
    },
    drawn: now => {
      animated = now
      if (!animated) return
      const move = queued
      queued = null
      move?.()
    }
  }
}

/** A finite horizontal scale of numbers a fixed pitch apart, which coasts and snaps like a picker. */
export function HorizontalWheel({
  label,
  index,
  maximumIndex: limit,
  format,
  onChange,
  onActivate: open
}: HorizontalWheelProps): React.ReactElement {
  const styles = getStyles(useTheme())
  const width = useHorizontalWheelWidth()
  /** How many numbers out from the centre the wheel's edge is. */
  const edge = (width / STEP - 1) / 2
  const view = useRef<React.ComponentRef<typeof View>>(null)
  const offset = useSharedValue(index * WHEEL_PITCH)
  const [centre, setCentre] = useState(index)
  /**
   * The number the wheel rests on, drawn with plain views, or null while it
   * moves and its numbers' look follows the offset on the UI thread. An
   * animated style keeps its view in Reanimated's registry, cloned on every
   * commit, so a page of wheels at rest holds none (see `WheelStrip`).
   */
  const [still, setStill] = useState<number | null>(index)
  /**
   * The number the strip is anchored to, the one the wheel last rested on,
   * held while it moves, and the strip's key, new at each rest so a strip
   * that moved leaves Reanimated's registry with its view.
   */
  const [anchor, setAnchor] = useState({ base: index, key: 0 })
  const latest = useRef<Latest>({ index, limit, width, onChange, open })
  latest.current = { index, limit, width, onChange, open }
  const motion = useMemo(
    () =>
      wheelMotion(
        offset,
        latest,
        (next, tick) => {
          setCentre(next)
          if (tick) lightHaptic(view.current)
        },
        at => {
          setStill(at)
          if (at == null) return
          setAnchor(last => ({ base: at, key: last.key + 1 }))
          // The last crossing can reach the JS thread after the rest.
          setCentre(at)
        }
      ),
    [offset]
  )
  // After each commit that swaps the numbers, so a move the JS thread
  // starts on a wheel at rest waits for its animated numbers.
  useLayoutEffect(() => {
    motion.drawn(still == null)
  }, [motion, still])
  /** The scale's end and the wheel's width, for the drag on the UI thread. */
  const bounds = useSharedValue({ limit, width })
  useEffect(() => {
    bounds.value = { limit, width }
  }, [bounds, limit, width])
  /** Where the finger came down, and the offset it found the wheel at. */
  const gripX = useSharedValue(0)
  const gripAt = useSharedValue(0)
  /** 0 with no finger down, 1 once down, 2 once it has moved the wheel. */
  const grip = useSharedValue(0)
  useEffect(() => {
    motion.follow(index)
  }, [motion, index])
  // Before the page's own effects clean up, so a choice committed as the
  // wheel unmounts reaches the queue before it flushes.
  useLayoutEffect(() => motion.stop, [motion])
  const { cross, down, drag, release, lift } = motion
  useAnimatedReaction(
    () => Math.min(limit, Math.max(0, Math.round(offset.value / WHEEL_PITCH))),
    (now, before) => {
      if (before != null && now !== before) scheduleOnRN(cross, now)
    },
    [limit, cross]
  )
  useEffect(() => {
    if (Platform.OS !== 'web') return
    const node = view.current as unknown as ScrollTarget | null
    // Not passive, so a sideways swipe does not also scroll the page or
    // swipe the browser back: the wheel's box is not user-scrollable, so an
    // overscroll-behavior on it would not stop the swipe chaining to the
    // page. A browser blocks only a sequence's first event on it.
    const listener = (event: WheelScroll): void => {
      if (motion.scroll(event.deltaX, event.deltaY)) event.preventDefault()
    }
    node?.addEventListener('wheel', listener, { passive: false })
    return () => {
      node?.removeEventListener('wheel', listener)
    }
  }, [motion])
  const change = (next: number): void => {
    const selected = Math.min(limit, Math.max(0, next))
    if (selected !== index) onChange(selected)
  }
  // The drag follows the finger on the UI thread, so a render on the JS
  // thread cannot stall it; only the touch's start and end cross to JS.
  // Each callback written out (the worklets Babel plugin refuses a spread
  // in a gesture hook's options), and kept between renders, as gesture
  // handler reconfigures the gesture whenever its options change.
  const options = useMemo<PanGestureConfig>(() => {
    const follow = (x: number): void => {
      'worklet'
      if (grip.value === 0) return
      // The pan's first move, on its activation: only now does the JS thread
      // swap in the animated numbers, which a tap or a vertical scroll never
      // reaches. The strip carries every number with the offset meanwhile.
      if (grip.value === 1) scheduleOnRN(drag)
      grip.value = 2
      offset.value = rubberBand(
        gripAt.value + (gripX.value - x) * SCALE,
        bounds.value.limit,
        bounds.value.width * SCALE
      )
    }
    return {
      activeOffsetX: [-8, 8],
      failOffsetY: [-8, 8],
      onBegin: event => {
        'worklet'
        // In a browser gesture handler turns Enter and Space into a press
        // at the centre; the wheel answers those keys itself.
        if (event.pointerType === KEY_PRESS) return
        const at = offset.value
        cancelAnimation(offset)
        gripX.value = event.x
        gripAt.value = at
        grip.value = 1
        scheduleOnRN(down, event.x, event.y, at)
      },
      onActivate: event => {
        'worklet'
        follow(event.x)
      },
      onUpdate: event => {
        'worklet'
        follow(event.x)
      },
      onDeactivate: event => {
        'worklet'
        if (grip.value === 2)
          scheduleOnRN(release, event.x, event.velocityX, event.canceled)
      },
      onFinalize: event => {
        'worklet'
        grip.value = 0
        scheduleOnRN(lift, event.x, event.y)
      }
    }
  }, [offset, bounds, gripX, gripAt, grip, down, drag, release, lift])
  const pan = usePanGesture(options)
  const numbers: number[] = []
  const reach = Math.ceil(edge) + 2
  for (
    let i = Math.max(0, centre - reach);
    i <= Math.min(limit, centre + reach);
    i++
  )
    numbers.push(i)
  return (
    <GestureDetector gesture={pan} touchAction="pan-y" userSelect="none">
      <View
        ref={view}
        accessible
        focusable
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityValue={{
          min: 0,
          max: limit,
          now: index,
          text: format(index)
        }}
        accessibilityActions={[
          { name: 'increment' },
          { name: 'decrement' },
          { name: 'activate', label: 'Enter value' }
        ]}
        onAccessibilityAction={event => {
          const action = event.nativeEvent.actionName
          if (action === 'activate') open()
          else if (action === 'increment' || action === 'decrement')
            change(index + (action === 'increment' ? 1 : -1))
        }}
        {...(Platform.OS === 'web'
          ? {
              tabIndex: 0 as const,
              onKeyDown: (event: NativeSyntheticEvent<unknown>) => {
                const key = (event as unknown as { key: string }).key
                if (key === 'Enter' || key === ' ') {
                  event.preventDefault()
                  open()
                  return
                }
                const next = {
                  ArrowLeft: index - 1,
                  ArrowRight: index + 1,
                  Home: 0,
                  End: limit
                }[key]
                if (next != null) {
                  event.preventDefault()
                  change(next)
                }
              }
            }
          : {})}
        style={[styles.wheel, { width }]}
      >
        <View
          pointerEvents="none"
          style={[styles.selected, { left: (width - SELECTED) / 2 }]}
        />
        <WheelStrip key={anchor.key} base={anchor.base} offset={offset}>
          {still == null
            ? numbers.map(i => (
                <MemoWheelNumber
                  key={i}
                  index={i}
                  base={anchor.base}
                  offset={offset}
                  edge={edge}
                  left={(width - WHEEL_PITCH) / 2}
                  current={i === centre}
                  text={format(i)}
                />
              ))
            : numbers.map(i => (
                <MemoRestingNumber
                  key={i}
                  index={i}
                  base={anchor.base}
                  edge={edge}
                  left={(width - WHEEL_PITCH) / 2}
                  current={i === centre}
                  text={format(i)}
                />
              ))}
        </WheelStrip>
      </View>
    </GestureDetector>
  )
}

/**
 * The wheel's numbers, each fixed at `(index - base) · pitch` inside it, slid
 * as one by however far the offset has left `base`, the number the wheel last
 * rested on. Only this strip places the numbers, from its one mapper on the
 * UI thread, which stays the same from the wheel's rest until its next: a
 * drag moves them from its first frame, and the JS thread's swap from the
 * plain numbers to the animated ones, which come in where the plain ones
 * were, changes only their scale and brightness. Nothing the JS thread reads
 * of the offset at render decides where a number is drawn.
 *
 * Always animated rather than only once a wheel has first been woken, which
 * would leave each wheel's first drag standing still until the JS thread
 * caught up. It costs no registry entry at rest: Reanimated writes a mapper's
 * style to the view (and so keeps it in its registry) only when the style is
 * not shallowly equal to the last one, and at rest the style is `{}`, the same
 * as the initial one (a fresh `transform` array would never compare equal).
 * A touch alone does not move the offset and leaves it `{}`, so a tap or a
 * scroll of the list adds no entry either. A strip that has moved is
 * replaced at the next rest (the wheel keys it anew), so it leaves the
 * registry with its view, and its successor starts clean. Its mapper reruns
 * only when this wheel's offset moves.
 */
function WheelStrip(props: {
  base: number
  offset: SharedValue<number>
  children: React.ReactNode
}): React.ReactElement {
  const { base, offset } = props
  const styles = getStyles(useTheme())
  /** Whether this strip has left `base`; it lives only until the next rest. */
  const moved = useSharedValue(false)
  const slide = useAnimatedStyle(() => {
    const shift = (base * WHEEL_PITCH - offset.value) / SCALE
    if (shift === 0 && !moved.value) return {}
    // Once moved it keeps its transform, even passing back through 0, so it
    // never leaves a stale one behind on the view.
    if (!moved.value) moved.value = true
    return { transform: [{ translateX: shift }] }
  })
  return (
    <Animated.View
      pointerEvents="none"
      testID="wheel-strip"
      style={[styles.strip, slide]}
    >
      {props.children}
    </Animated.View>
  )
}

/**
 * One number of a moving wheel, at its fixed place in the strip anchored on
 * `base`, sized and brightened by its distance from the centre.
 */
function WheelNumber(props: {
  index: number
  base: number
  offset: SharedValue<number>
  edge: number
  left: number
  current: boolean
  text: string
}): React.ReactElement {
  const { index, base, offset, edge } = props
  const styles = getStyles(useTheme())
  /** Where the strip carries it: never read from the offset. */
  const place = (index - base) * STEP
  const look = useAnimatedStyle(() => {
    const distance = (index * WHEEL_PITCH - offset.value) / WHEEL_PITCH
    const { opacity } = numberLook(distance, edge)
    const scale = numberScale(distance)
    // The place is in the same transform as the scale, which would
    // otherwise replace it.
    return { opacity, transform: [{ translateX: place }, { scale }] }
  })
  return (
    <Animated.View
      pointerEvents="none"
      testID={'wheel-number-' + index}
      dataSet={MOVING}
      style={[styles.number, { left: props.left }, look]}
    >
      <NumberText text={props.text} current={props.current} />
    </Animated.View>
  )
}

/** A crossing redraws only the two numbers whose brightness it changed. */
const MemoWheelNumber = memo(WheelNumber)

/**
 * One number of a wheel at rest on `base`: the place `WheelNumber` takes in
 * the strip, and the look it draws at that offset, worked out the same way,
 * so the swap between them is unseen.
 */
function RestingNumber(props: {
  index: number
  base: number
  edge: number
  left: number
  current: boolean
  text: string
}): React.ReactElement {
  const { index, base, edge } = props
  const styles = getStyles(useTheme())
  const x = (index - base) * STEP
  const { opacity } = numberLook(index - base, edge)
  const scale = numberScale(index - base)
  return (
    <View
      pointerEvents="none"
      testID={'wheel-number-' + index}
      dataSet={RESTING}
      style={[
        styles.number,
        { left: props.left, opacity, transform: [{ translateX: x }, { scale }] }
      ]}
    >
      <NumberText text={props.text} current={props.current} />
    </View>
  )
}

const MemoRestingNumber = memo(RestingNumber)

function NumberText(props: {
  text: string
  current: boolean
}): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <Text
      numberOfLines={1}
      adjustsFontSizeToFit
      style={[styles.value, props.current && styles.current]}
    >
      {props.text}
    </Text>
  )
}

/** Which way a number is drawn, for the page's tests. */
/** The centre's highlight: room for its full-size number, not a whole pitch. */
const SELECTED = STEP * 1.5

const MOVING = { wheelNumber: 'animated' }
const RESTING = { wheelNumber: 'resting' }

const getStyles = cacheStyles((theme: Theme) => ({
  wheel: {
    height: 48,
    alignSelf: 'center',
    overflow: 'hidden'
  },
  selected: {
    position: 'absolute',
    top: 6,
    width: SELECTED,
    height: 36,
    backgroundColor: theme.containerBackgroundColor,
    borderBottomWidth: 1,
    borderTopWidth: 1,
    borderColor: theme.defaultBorderColor
  },
  strip: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 0
  },
  number: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: WHEEL_PITCH,
    justifyContent: 'center',
    alignItems: 'center'
  },
  value: {
    color: theme.primaryTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(1),
    fontVariant: ['tabular-nums']
  },
  current: {
    fontFamily: theme.semiBoldTextFont,
    color: theme.activeColor
  }
}))
