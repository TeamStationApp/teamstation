import type React from 'react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState
} from 'react'
import { Platform, type ViewStyle } from 'react-native'
import type Animated from 'react-native-reanimated'
import {
  type AnimationObject,
  type BaseAnimationBuilder,
  type ComplexAnimationBuilder,
  type CSSTransitionProperties,
  cubicBezier,
  defineAnimation,
  Easing,
  type EasingFunctionFactory,
  FadeIn,
  FadeOut,
  FadingTransition,
  type LayoutAnimationFunction,
  type LayoutAnimationsValues,
  LinearTransition,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import { useDrawnStart } from './drawnStart'
import { ONE_FRAME, paced, standStill } from './pacedMotion'
import { useMotionPreference } from './useMotionPreference'

const easeOut = Easing.bezierFn(0.2, 0.9, 0.3, 1)

/**
 * Eases to a stop, with no overshoot: the app's screen transitions' curve,
 * for `withTiming`. On the web a layout animation's builder eases to a stop
 * only on a curve from `webBezier`, which `FADE_IN` and `FADE_OUT` take. The
 * other builders here do not yet, so the web plays them at a constant rate.
 */
export const EASE_OUT = (progress: number): number => {
  'worklet'
  // A first frame can arrive a moment before the animation's start time, and
  // the curve would carry that negative progress back past the start value,
  // steeply at its start (as `capsuleMotion` clamps its own).
  return easeOut(Math.min(1, Math.max(0, progress)))
}

/** `EASE_OUT` as a CSS timing function, for what the browser itself eases. */
export const EASE_OUT_CSS = 'cubic-bezier(0.2, 0.9, 0.3, 1)'

/**
 * What floats and grows from the control it belongs to (`GrowPresence`, the
 * web's menus): the size it starts at, and how long it comes and goes.
 */
export const GROW_FROM = 0.3
export const GROW_IN_MS = 160
export const GROW_OUT_MS = 120

/** `progress` from 0 to 1, for a curve that would run backwards before 0. */
const within = (progress: number): number => {
  'worklet'
  return Math.min(1, Math.max(0, progress))
}

/**
 * A fade's curve, for `withTiming`: it eases out gently, so a slow frame
 * (many rows drawn at once) still shows what fades part of the way.
 */
export const FADE_EASE = (progress: number): number => {
  'worklet'
  const left = 1 - within(progress)
  return 1 - left * left
}

// The web reads a builder's bezier from the closure the Worklets plugin writes
// on its factory, by these names: Bezier, x1, y1, x2, y2. `Easing.bezier`'s own
// factory is not compiled with the app and has none, so the web plays it at a
// constant rate.
const Bezier = Easing.bezierFn
const webBezier = (
  x1: number,
  y1: number,
  x2: number,
  y2: number
): EasingFunctionFactory => ({
  factory: () => {
    'worklet'
    return Bezier(x1, y1, x2, y2)
  }
})

/** `FADE_EASE` as a bezier, for a builder on the web. */
const WEB_FADE_EASE = webBezier(1 / 3, 2 / 3, 2 / 3, 1)

/**
 * Eases a fade out on the web. On the phones what comes keeps their own default,
 * which already slows to a stop, and what goes takes `ENDS_EARLY`.
 */
const eased = <B extends ComplexAnimationBuilder<{ opacity: number }>>(
  fade: B
): B => (Platform.OS === 'web' ? fade.easing(WEB_FADE_EASE) : fade)

/**
 * The curve what grows, shrinks or moves what is below it takes: a cubic ease
 * out, gentler at its start than `EASE_OUT`, so a slow frame does not take a
 * whole row away.
 */
export const SIZE_EASE = (progress: number): number => {
  'worklet'
  const left = 1 - within(progress)
  return 1 - left * left * left
}

/** What `withTiming` is given here: a length, a curve and Reduce Motion. */
interface TimingConfig {
  duration: number
  easing: (progress: number) => number
  reduceMotion: ReduceMotion
}

/**
 * The most each of an ease's first steps may play, in ms: up to one frame at
 * 60 a second. An ease is steepest as it starts: one whole frame of `EASE_OUT`
 * over 120 ms takes away half of what fades, and with it all of the last
 * button of a card that closes over it, so the first steps are shorter still.
 */
const FIRST_STEPS_MS = [5, 10, 17, 17, 17]

/**
 * Starts a `withTiming`'s clock at the frame that first draws it. The web's
 * own starts as it is given, in the render: one that brings a whole page of
 * content would be nearly over by the time the browser has laid that out and
 * painted it. Not for one given again every frame, which would never get past
 * its start. The phones time it on the thread that draws it.
 */
export function fromFirstFrame(timing: number): number {
  if (Platform.OS !== 'web') return timing
  // Counted in frames, not in time: values given in one render, moments
  // apart, all start at the same frame, so what shrinks and what grows
  // beside it move together. Its first step is taken as it is given.
  const next = timing as unknown as AnimationObject
  let steps = 0
  let clock = 0
  let last = 0
  const held: AnimationObject = {
    isHigherOrder: true,
    current: next.current,
    callback: finished => next.callback?.(finished),
    onStart: (animation: AnimationObject, value: unknown) => {
      animation.current = value as AnimationObject['current']
    },
    onFrame: (animation: AnimationObject, now) => {
      steps++
      if (steps === 1) return false
      if (steps === 2) {
        clock = now
        next.onStart(next, animation.current, clock, null)
      } else {
        // The frames that lay out what came are the slowest: each of these
        // moves it on by its own step at most, so a slow one holds it back
        // rather than skipping its start.
        const passed = now - last
        clock += Math.min(passed, FIRST_STEPS_MS[steps - 3] ?? passed)
      }
      last = now
      const finished = next.onFrame(next, clock)
      animation.current = next.current
      return finished
    }
  }
  return held as unknown as number
}

/** `withTiming` from the frame that first draws it (`fromFirstFrame`). */
export function withFirstFrameTiming(
  to: number,
  config: TimingConfig,
  callback?: (finished?: boolean) => void
): number {
  return fromFirstFrame(withTiming(to, config, callback))
}

/** The most of a paced ease one drawn frame may play, in ms. */
const PACE_MS = 24

/**
 * `withTiming` for what comes and goes in a render heavy enough to hold the
 * page up, such as a whole table's. On the web the ease shares its thread with
 * that render, so by the first frame drawn after it a short ease timed by the
 * clock is over, and is seen as a jump. This one plays no more than a short
 * step in each frame, taking longer on a page that is slow to draw. On the
 * phones it is timed by the clock, and `Reveal` paces it (`byFrames`).
 * `firstSteps` are the most its first frames may play, on the web.
 */
export function withPacedTiming(
  to: number,
  config: TimingConfig,
  callback?: (finished?: boolean) => void,
  firstSteps: readonly number[] = []
): number {
  if (Platform.OS !== 'web') return withTiming(to, config, callback)
  let from = 0
  let last = 0
  let played = 0
  let steps = 0
  const paced: AnimationObject<number> = {
    current: to,
    reduceMotion: false,
    callback,
    onStart: (animation, value, now) => {
      from = value
      last = now
      played = 0
      steps = 0
      animation.current = value
    },
    onFrame: (animation, now) => {
      const passed = Math.max(0, now - last)
      played += Math.min(passed, firstSteps[steps] ?? PACE_MS)
      // The frame it is given in, and one drawn again at once, play nothing.
      if (passed > 0) steps++
      last = now
      const done = played >= config.duration
      animation.current = done
        ? to
        : from + (to - from) * config.easing(played / config.duration)
      return done
    }
  }
  // Given to a shared value as `withTiming`'s own animation is, typed as the
  // value it ends at.
  return defineAnimation(paced, () => paced) as unknown as number
}

/**
 * `withPacedTiming` that also starts as short as `fromFirstFrame` does: for
 * what is steep where it starts, as a tab strip's pill, which would be off one
 * label and over the next in the first frame drawn. Values given together keep
 * together, frame by frame.
 */
export function withGentleTiming(to: number, config: TimingConfig): number {
  return withPacedTiming(to, config, undefined, FIRST_STEPS_MS)
}

// Each builder here is the motion the viewer's Reduce Motion setting already
// chose (`useMotionPreference`), so Reanimated's own reading of that setting
// must not skip it as well.

/** How long `FADE_IN` takes. */
export const FADE_IN_MS = 160
/** How long `FADE_OUT` takes. */
export const FADE_OUT_MS = 120

/**
 * How long a change that waits for its commit takes on the phones, either way:
 * the curve is most of the way in two frames of a shorter one, and a phone
 * that drops the first shows a jump.
 */
const DRAWN_MS = 220

/** A height or a width easing to another, for `withTiming`: a `Reveal`'s. */
export const SIZE_MOTION = {
  duration: 220,
  easing: SIZE_EASE,
  reduceMotion: ReduceMotion.Never
}

/** An opacity as something comes in place, for `withTiming`. */
export const SHOW_MOTION = {
  duration: FADE_IN_MS,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/** An opacity as something goes from its place, for `withTiming`. */
export const HIDE_MOTION = {
  duration: FADE_OUT_MS,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/** What comes in place fades in: an `Animated.View`'s `entering`. */
export const FADE_IN = eased(
  FadeIn.duration(FADE_IN_MS).reduceMotion(ReduceMotion.Never)
)

// Reanimated draws it on the web as a CSS animation of this name, and leaves it
// on the view, where it would play again as the view is moved in the page: into
// the copy that fades out in place of whatever holds the view. Over, it is
// taken off.
if (Platform.OS === 'web' && typeof document !== 'undefined')
  document.addEventListener(
    'animationend',
    ({ animationName, target }) => {
      if (animationName !== FadeIn.presetName) return
      const { style } = target as HTMLElement
      if (style.animationName === animationName) style.animationName = ''
    },
    true
  )

/** Marks a view that its move has out of sight. */
const UNSEEN = 'data-unseen'

/** A move, and the part of it, by its progress, in which its view is unseen. */
interface UnseenMove {
  move: Animation
  from: number
  until: number
}

/**
 * The part of a move its view is unseen in: between the keyframes that have it
 * at no opacity. None for a move that only slides.
 */
function unseenPart(move: Animation): UnseenMove | undefined {
  const unseen = (move.effect as KeyframeEffect)
    .getKeyframes()
    .filter(({ opacity }) => opacity === '0')
    .map(({ computedOffset }) => computedOffset)
  return unseen.length < 2
    ? undefined
    : { move, from: unseen[0], until: unseen[unseen.length - 1] }
}

/** Whether an animation is one of Reanimated's moves: how their names start. */
const isMove = ({ animationName }: { animationName?: string }): boolean =>
  animationName?.startsWith('REA-LAYOUT') === true

/**
 * On the web, a view that moves takes no presses while it can't be seen. For
 * two fifths of a `CROSS_FADE` it is on its way across the page at no opacity,
 * over views that can be seen, and pressed. The whole app's at once, with one
 * look a frame: a long list moves whole, and asking each of its views for its
 * animations, or the page to work out its styles for each, would hold that
 * move up. A move that has ended, or was cut short, has no progress, and its
 * view takes presses again.
 */
function letPressesThrough(): void {
  const moves = new Map<HTMLElement, UnseenMove>()
  const known = new WeakSet<Animation>()
  let looking = false
  let started = false
  const look = (): void => {
    if (started)
      for (const move of document.getAnimations()) {
        if (known.has(move) || !isMove(move as CSSAnimation)) continue
        known.add(move)
        const part = unseenPart(move)
        const view = (move.effect as KeyframeEffect).target as HTMLElement
        if (part != null) moves.set(view, part)
      }
    started = false
    // All are read before any is marked.
    const turned: Array<[HTMLElement, boolean]> = []
    for (const [view, { move, from, until }] of moves) {
      const progress = move.effect?.getComputedTiming().progress
      if (progress == null) moves.delete(view)
      const unseen = progress != null && progress >= from && progress <= until
      if (view.hasAttribute(UNSEEN) !== unseen) turned.push([view, unseen])
    }
    for (const [view, unseen] of turned) view.toggleAttribute(UNSEEN, unseen)
    looking = moves.size > 0
    if (looking) requestAnimationFrame(look)
  }
  const rule = document.createElement('style')
  // Whatever is inside it too, which may take presses by a rule of its own.
  rule.textContent = `[${UNSEEN}], [${UNSEEN}] * { pointer-events: none !important; }`
  document.head.append(rule)
  document.addEventListener(
    'animationstart',
    event => {
      if (!isMove(event)) return
      started = true
      if (looking) return
      // In this very frame, before it is drawn.
      looking = true
      requestAnimationFrame(look)
    },
    true
  )
}

if (Platform.OS === 'web' && typeof document !== 'undefined')
  letPressesThrough()

/**
 * On the phones Reanimated can drop the last frames of an `exiting` and leave
 * the view as it last drew it until the app next draws something, so a fade
 * ends before its time does, with nothing left to see.
 */
export const ENDS_EARLY = (progress: number): number => {
  'worklet'
  return FADE_EASE(Math.min(1, progress * 1.5))
}

const fadeOut = (): FadeOut => {
  const fade = FadeOut.duration(FADE_OUT_MS).reduceMotion(ReduceMotion.Never)
  return Platform.OS === 'web' ? eased(fade) : fade.easing(ENDS_EARLY)
}

/** What goes in place fades out, a little faster than it came: an `exiting`. */
export const FADE_OUT = fadeOut()

/**
 * A `Reveal`'s `onGone` for a row of a virtualized list, called with the
 * row's key. With Reduce Motion on a `Reveal` says it has gone as its fade
 * starts, and a list whose row is dropped then moves the row's place away
 * under what still fades: the row is dropped once the fade is over.
 */
export function useGoneRow(drop: (key: string) => void): (key: string) => void {
  const reduced = useMotionPreference(true)
  const latest = useRef(drop)
  latest.current = drop
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const held = timers.current
    return () => {
      for (const timer of held) clearTimeout(timer)
    }
  }, [])
  return useCallback(
    key => {
      if (!reduced) {
        latest.current(key)
        return
      }
      const timer = setTimeout(
        () => {
          timers.current.delete(timer)
          latest.current(key)
        },
        // A few frames more, for a fade that started late.
        FADE_OUT_MS + 50
      )
      timers.current.add(timer)
    },
    [reduced]
  )
}

/**
 * A look that changes where it stands (a toggle's colours, a row dimmed while
 * its pick is sent): a Reanimated CSS transition of the properties named,
 * `FADE_IN_MS` on `EASE_OUT`'s curve, on the UI thread natively and as a CSS
 * transition on the web. It only blends, so it is the motion with Reduce
 * Motion on as well. For an `Animated` view's style.
 */
export function stateTransition(
  ...properties: Array<'opacity' | 'backgroundColor' | 'borderColor' | 'color'>
): CSSTransitionProperties {
  return {
    // `color` is a text's own, which Reanimated's type of a property common
    // to every style leaves out; it transitions on a text all the same.
    transitionProperty:
      properties as CSSTransitionProperties['transitionProperty'],
    transitionDuration: FADE_IN_MS,
    transitionTimingFunction: cubicBezier(0.2, 0.9, 0.3, 1)
  }
}

/**
 * On the web, before `box` goes by `FADE_OUT`: Reanimated then moves what it
 * holds into a stand-in, where each `FADE_IN` or cross-fade to a new place
 * (`useMovedTransition`), over or still playing, would play over again from
 * its start, so those are taken off first. (Reanimated takes off only the
 * fades in made with values of their own, and one of those, once over, leaves
 * its view out of the page's flow.)
 */
export function settleFades(box: unknown): void {
  if (Platform.OS !== 'web' || box == null) return
  const played = (box as HTMLElement).querySelectorAll<HTMLElement>(
    '[style*="animation-name"]'
  )
  // One of those still playing is Reanimated's to end: cut off here, it would
  // put its view out of the flow.
  for (const node of played)
    if (
      !node.style.animationName.startsWith('REA-ENTERING-') ||
      node.getAnimations?.().length === 0
    )
      node.style.animationName = ''
}

/**
 * With Reduce Motion on, what another change moves fades out where it was and
 * in where it goes: a `layout`. The web fades out over the first fifth of it
 * and in over its last two, the apps over a half each: 68 ms and 80 ms out.
 * Never as long as `MOVE_FADE`, by whose length a page knows what it paces.
 */
export const CROSS_FADE_MS = Platform.OS === 'web' ? 340 : 160
const CROSS_FADE = FadingTransition.duration(CROSS_FADE_MS).reduceMotion(
  ReduceMotion.Never
)

/** How long `MOVE_FADE` takes on a page drawn at its full rate, in ms. */
export const MOVE_FADE_MS = 320

/**
 * The same on the web for a page's cards and lines (`Moved.tsx`), and for rows
 * that go along with something drawn again in the same render. The web
 * fades out in the first fifth, which must outlast two slow frames, or what
 * is redrawn as a whole page changes is seen to vanish. Inside a `MoveScope`
 * the page paces it (`paceMoves`), so there it is given only in a render that
 * changes its arrangement.
 */
export const MOVE_FADE = FadingTransition.duration(MOVE_FADE_MS).reduceMotion(
  ReduceMotion.Never
)

/** How long a view takes to fade out where it was, and again to fade in. */
const HALF = { duration: 80, reduceMotion: ReduceMotion.Never }
/** Its move between the two, unseen. */
const MOVE = { duration: 0, reduceMotion: ReduceMotion.Never }

/**
 * `CROSS_FADE` for the phones. Reanimated's own waits out the fade before it
 * moves the view with a delay that reads the system's setting itself: in an
 * app started with Reduce Motion on, which is when this one is given, there
 * is no wait, and the view is seen to jump and only then to fade.
 */
class PhoneCrossFade extends FadingTransition {
  build = (): LayoutAnimationFunction => (values: LayoutAnimationsValues) => {
    'worklet'
    const moved = (to: number): number =>
      withDelay(HALF.duration, withTiming(to, MOVE), ReduceMotion.Never)
    return {
      initialValues: {
        opacity: 1,
        originX: values.currentOriginX,
        originY: values.currentOriginY,
        width: values.currentWidth,
        height: values.currentHeight
      },
      animations: {
        opacity: withSequence(
          ReduceMotion.Never,
          withTiming(0, HALF),
          withTiming(1, HALF)
        ),
        originX: moved(values.targetOriginX),
        originY: moved(values.targetOriginY),
        width: moved(values.targetWidth),
        height: moved(values.targetHeight)
      }
    }
  }
}
export const PHONE_CROSS_FADE = new PhoneCrossFade()

/**
 * A number behind what changes its look where it stands, an opacity or a mix
 * of two colours: it eases to each new one from where it is, a little faster
 * down than up. Nothing moves, so Reduce Motion keeps it. Given `frames`, as
 * a phone needs where the change comes in a heavy commit, it waits that many,
 * takes longer (`DRAWN_MS`) and is paced by those drawn (`START_FRAMES`).
 * `onDone` hears each number it has reached, and none it turned back from.
 */
export function useEasedValue(
  to: number,
  frames = 0,
  onDone?: (reached: number) => void
): SharedValue<number> {
  const value = useSharedValue(to)
  const heard = useRef(onDone)
  heard.current = onDone
  const tell = useCallback((reached: number) => {
    heard.current?.(reached)
  }, [])
  const start = useDrawnStart()
  const last = useRef(to)
  useLayoutEffect(() => {
    const from = last.current
    if (from === to) return
    last.current = to
    const timing = {
      duration: frames > 0 ? DRAWN_MS : to > from ? FADE_IN_MS : FADE_OUT_MS,
      easing: EASE_OUT,
      reduceMotion: ReduceMotion.Never
    }
    const done = (finished?: boolean): void => {
      'worklet'
      if (finished === true) scheduleOnRN(tell, to)
    }
    if (frames === 0) value.value = withTiming(to, timing, done)
    else {
      standStill(value)
      start.begin(frames, () => {
        value.value = paced(withTiming(to, timing, done), ONE_FRAME)
      })
    }
  }, [value, to, frames, start, tell])
  return value
}

/** The style of a view that stands where it is as it dims and brightens. */
export function useEasedOpacity(
  to: number,
  frames = 0,
  onDone?: (reached: number) => void
): ReturnType<typeof useAnimatedStyle<{ opacity: number }>> {
  const opacity = useEasedValue(to, frames, onDone)
  return useAnimatedStyle(() => ({ opacity: opacity.value }))
}

/**
 * Draws a view nowhere in the very render that gives it, keeping its place in
 * the layout: not an opacity, which would lose to the one Reanimated holds.
 */
const OUT_OF_SIGHT: ViewStyle = { transform: [{ translateX: 100_000 }] }

/**
 * On the phones, the style of a view that what is above it moves, given in
 * place of a `layout`, which there would fade the view for a change of its
 * own size too, and never sees a move of its own parent. With Reduce Motion
 * on, as `arrangement` changes, it fades in where it now stands. `swaps` is
 * `useMovedTransition`'s.
 *
 * Android draws the render that moves the view a frame before the opacity
 * given in its commit, so there that render itself draws it out of sight,
 * and the fade starts once its opacity is known to be 0.
 */
export function useMovedFade(
  arrangement: string,
  swaps = false
): React.ComponentProps<typeof Animated.View>['style'] {
  const reduced = useMotionPreference(true)
  const opacity = useSharedValue(1)
  const [last, setLast] = useState({ arrangement, swaps, fades: 0 })
  const [seen, setSeen] = useState(0)
  let { fades } = last
  if (last.arrangement !== arrangement || last.swaps !== swaps) {
    if (
      last.arrangement !== arrangement &&
      Platform.OS !== 'web' &&
      (reduced || swaps || last.swaps)
    )
      fades += 1
    setLast({ arrangement, swaps, fades })
  }
  const waits = Platform.OS === 'android' && seen !== fades
  useLayoutEffect(() => {
    if (fades === 0) return
    if (!waits) {
      opacity.value = 0
      opacity.value = withTiming(1, SHOW_MOTION)
      return
    }
    scheduleOnUI(() => {
      'worklet'
      opacity.value = 0
      // Drawn in the next frame; it may be in sight again in the one after.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          scheduleOnRN(setSeen, fades)
        })
      })
    })
  }, [fades, waits, opacity])
  const faded = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return waits ? [faded, OUT_OF_SIGHT] : faded
}

/**
 * The `layout` of a view that what comes and goes above it moves, keeping its
 * own size. Moving, it needs none: what comes and goes eases its own height
 * (`Reveal`), and this view goes along through the layout. With Reduce
 * Motion on, it fades out where it was and in where it goes. On the web that
 * transition draws a view whose own size changed squashed, so there it is
 * given only in the render in which `arrangement`, which names what is above
 * it, changed. One that changes again before that fade is over is given no
 * other, which would start by showing the view whole: it comes back at its
 * newest place in the fade under way. `onWeb` is the cross-fade it takes
 * there.
 *
 * `swaps` is for what stands above it while that changes at once with motion
 * on too, by a `Reveal still`: through the render that turns it off, this
 * view fades across as with Reduce Motion.
 */
export function useMovedTransition(
  arrangement: string,
  onWeb: BaseAnimationBuilder = CROSS_FADE,
  swaps = false
): BaseAnimationBuilder | undefined {
  return useMovedTransitions({ only: arrangement }, onWeb, swaps).only
}

/**
 * `useMovedTransition` for several lists at once, each with its own
 * arrangement: for the rows of sections which move themselves. On the web a
 * row that moved along with its section would play the section's move once
 * more on top of it, so it is given one only when its own list changed.
 */
export function useMovedTransitions<K extends string>(
  arrangements: Record<K, string>,
  onWeb: BaseAnimationBuilder = CROSS_FADE,
  swaps = false
): Record<K, BaseAnimationBuilder | undefined> {
  const reduced = useMotionPreference(true)
  const last = useRef({ arrangements, swaps })
  const { arrangements: was, swaps: swapped } = last.current
  const fades = reduced || swaps || swapped
  // By the clock the fades themselves run on, which nobody can set.
  const fadesUntil = useRef<Partial<Record<K, number>>>({})
  const now = performance.now()
  useEffect(() => {
    const { arrangements: before } = last.current
    last.current = { arrangements, swaps }
    if (before === arrangements || !fades) return
    const at = performance.now()
    for (const key of Object.keys(arrangements) as K[])
      if (
        before[key] !== arrangements[key] &&
        at >= (fadesUntil.current[key] ?? 0)
      )
        fadesUntil.current[key] = at + (onWeb.durationV ?? CROSS_FADE_MS)
  })
  const moves: Partial<Record<K, BaseAnimationBuilder>> = {}
  for (const key of Object.keys(arrangements) as K[]) {
    if (!fades) moves[key] = undefined
    else if (Platform.OS !== 'web') moves[key] = PHONE_CROSS_FADE
    else
      moves[key] =
        was[key] === arrangements[key] || now < (fadesUntil.current[key] ?? 0)
          ? undefined
          : onWeb
  }
  return moves as Record<K, BaseAnimationBuilder | undefined>
}

// `EASE_OUT` itself on the phones, not its curve alone: a first frame that came
// before the start time put every row beyond where it stood. `WEB_SLIDE`'s
// `Easing.bezier` does not reach the browser (`webBezier`), which plays that
// slide at a constant rate.
const SLIDE = LinearTransition.duration(200)
  .easing(EASE_OUT)
  .reduceMotion(ReduceMotion.Never)
const WEB_SLIDE = LinearTransition.duration(200)
  .easing(Easing.bezier(0.2, 0.9, 0.3, 1))
  .reduceMotion(ReduceMotion.Never)

// `WEB_SLIDE` on a curve the browser is given (`webBezier`).
const WEB_ACROSS = LinearTransition.duration(200)
  .easing(webBezier(0.2, 0.9, 0.3, 1))
  .reduceMotion(ReduceMotion.Never)

/**
 * `SLIDE` for a view held to its end edge, whose width may change as well. It
 * has its new size at once and slides from where that edge stood, so a change
 * of its width alone does not move it.
 */
class EndSlide extends LinearTransition {
  build = (): LayoutAnimationFunction => (values: LayoutAnimationsValues) => {
    'worklet'
    const timing = {
      duration: 200,
      easing: EASE_OUT,
      reduceMotion: ReduceMotion.Never
    }
    return {
      initialValues: {
        originX:
          values.currentOriginX + values.currentWidth - values.targetWidth,
        originY: values.currentOriginY,
        width: values.targetWidth,
        height: values.targetHeight
      },
      animations: {
        originX: withTiming(values.targetOriginX, timing),
        originY: withTiming(values.targetOriginY, timing)
      }
    }
  }
}
export const END_SLIDE = new EndSlide()

/**
 * The `layout` of a view moved along its row by what comes or goes beside it:
 * a small slide, which Reduce Motion keeps. On the web it is given only in
 * the render in which `arrangement`, which names what is beside it, changed:
 * any other change of the page would slide it too. A phone always has it,
 * since Android misses one given with the move: a view whose width changes
 * there says that it is held to its `end` edge.
 */
export function useSlidAcross(
  arrangement: string,
  held: 'start' | 'end' = 'start'
): BaseAnimationBuilder | undefined {
  const last = useRef(arrangement)
  const moves = last.current !== arrangement
  useEffect(() => {
    last.current = arrangement
  })
  if (Platform.OS !== 'web') return held === 'end' ? END_SLIDE : SLIDE
  return moves ? WEB_ACROSS : undefined
}

/** Whether the keys two orders share (each a line of them) changed places. */
function reordered(before: string, after: string): boolean {
  if (before === after) return false
  const was = before.split(' ')
  const is = after.split(' ')
  const held = new Set(is)
  const had = new Set(was)
  return (
    was.filter(key => held.has(key)).join(' ') !==
    is.filter(key => had.has(key)).join(' ')
  )
}

/** The rows, those `order` names in the order it names them; any other keeps its place. */
function inOrder<T extends { key: string }>(
  rows: readonly T[],
  order: string
): readonly T[] {
  const byKey = new Map(rows.map(row => [row.key, row]))
  const held = order.split(' ').filter(key => byKey.has(key))
  const named = new Set(held)
  let next = 0
  return rows.map(row => (named.has(row.key) ? byKey.get(held[next++])! : row))
}

/**
 * The rows of a list to draw, and their `layout` in the render in which they
 * changed places other than by the reader's own drop: a Cancel putting the
 * rows back slides each to its place, or with Reduce Motion fades it out where
 * it was and in where it goes, unless it `slides` for everyone. Rows that only
 * join or leave move none: their own `Reveal`s do. A drop lands in its own
 * gap, so it is given none: its handler turns `dropped` on, and the commit
 * that draws it turns it off. Not the render, which React may run again before
 * that commit.
 *
 * Android works out what a commit moves before the views it drew have told
 * Reanimated of their `layout`, so one given with the move comes too late and
 * the rows jump. There they are drawn once more in the order they had, with
 * the slide, and take their new places a frame later.
 */
export function useReorderedRows<T extends { key: string; shown: boolean }>(
  rows: readonly T[],
  dropped: { current: boolean },
  slides = false
): { rows: readonly T[]; layout: BaseAnimationBuilder | undefined } {
  const reduced = useMotionPreference(true) && !slides
  const order = rows
    .filter(row => row.shown)
    .map(row => row.key)
    .join(' ')
  const last = useRef(order)
  // Whether the views have been told of the slide, and the frame that waits
  // for that.
  const told = useRef(false)
  const frame = useRef<number>(undefined)
  const [, drawAgain] = useReducer((count: number) => count + 1, 0)
  const moves = reordered(last.current, order) && !dropped.current
  const holds = moves && !reduced && Platform.OS === 'android' && !told.current
  useEffect(() => {
    if (holds) {
      frame.current ??= requestAnimationFrame(() => {
        frame.current = undefined
        told.current = true
        drawAgain()
      })
      return
    }
    last.current = order
    dropped.current = false
    told.current = false
  })
  useEffect(
    () => () => {
      if (frame.current != null) cancelAnimationFrame(frame.current)
      frame.current = undefined
    },
    []
  )
  const slide = Platform.OS === 'web' ? WEB_SLIDE : SLIDE
  const fade = Platform.OS === 'web' ? CROSS_FADE : PHONE_CROSS_FADE
  return {
    rows: holds ? inOrder(rows, last.current) : rows,
    layout: !moves ? undefined : reduced ? fade : slide
  }
}

/** What a row is drawn with, on an `Animated.View`, for it to move. */
export interface RowMotion {
  layout?: BaseAnimationBuilder
  entering?: BaseAnimationBuilder
  exiting?: BaseAnimationBuilder
}

/**
 * The motion of the rows of a box that eases its own height as one joins or
 * leaves (`Reveal` with `resizes`), all of which `order` names: one that
 * joins fades in, one that leaves fades out where it stood, and those below
 * slide to their new places inside the box.
 *
 * Call it in what goes with the rows. On the web Reanimated also fades out
 * the rows of a list that is itself taken away, as copies over whatever came
 * in its place (its `LayoutAnimationConfig` does nothing there), so there
 * the list's own fade is turned off as it goes, before its rows do.
 */
export function useRowMotion(order: string): RowMotion {
  const layout = useSlidAcross(order)
  // The rows of the first draw stand there at once.
  const drawn = useRef(false)
  useEffect(() => {
    drawn.current = true
  }, [])
  const [exiting] = useState(fadeOut)
  useLayoutEffect(() => {
    if (Platform.OS !== 'web') return
    exiting.reduceMotion(ReduceMotion.Never)
    return () => {
      exiting.reduceMotion(ReduceMotion.Always)
    }
  }, [exiting])
  return {
    layout,
    entering: drawn.current ? FADE_IN : undefined,
    exiting
  }
}
