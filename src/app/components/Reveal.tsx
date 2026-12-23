import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useInsertionEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import {
  type LayoutChangeEvent,
  Platform,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  type BaseAnimationBuilder,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import { ContentEase } from './contentEase'
import { START_FRAMES, useDrawnStart } from './drawnStart'
import { clippingOn, leastHeightOn } from './Expanding'
import { endInside, useLeavingCopy } from './leavingCopy'
import { ONE_FRAME, paced, standStill } from './pacedMotion'
import {
  FADE_EASE,
  FADE_IN,
  FADE_OUT,
  fromFirstFrame,
  SIZE_EASE
} from './presenceMotion'
import { easeInOutCubic, steadyTiming } from './stateMotion'
import { useMotionPreference } from './useMotionPreference'

/** The height of a view that stands at its children's own. */
const AUTO = -1

/**
 * On the phones, the room a box that stands at its children's height leaves
 * around them, for a card's elevation or a pill's shadow, which it would
 * otherwise cut.
 */
const ROOM = 8

/** That room lies over what is beside the box, and takes none of its touches. */
const { through, wholly } = StyleSheet.create({
  through: { pointerEvents: 'box-none' },
  wholly: { opacity: 1 }
})

// The motion picks itself from the viewer's setting (`useMotionPreference`),
// so Reanimated's own reading of it must not skip the motion as well.
const SIZE = {
  duration: 220,
  easing: SIZE_EASE,
  reduceMotion: ReduceMotion.Never
}
/**
 * `gentle`'s own: slow at both ends, and long enough that a phone which shows
 * none of the first frames, still drawing the block, has missed only its first
 * few points.
 */
const GENTLE = { duration: 320, easing: easeInOutCubic }
// As long as it takes to open, and slower to start: what sits at its foot is
// still faint as the box uncovers it, never drawn whole in one frame.
const SHOW = {
  duration: 220,
  easing: FADE_EASE,
  reduceMotion: ReduceMotion.Never
}
const HIDE = {
  duration: 120,
  easing: FADE_EASE,
  reduceMotion: ReduceMotion.Never
}

/**
 * The height a view has just been laid out at, read in the commit that drew
 * it, before the frame is painted: the browser lays a page out in that commit,
 * and so does React Native's own layout on the phones. None for a view not
 * laid out: its layout comes later.
 */
function heightNow(
  view: React.ComponentRef<typeof View> | null
): number | undefined {
  const node = view as unknown as HTMLElement | null
  if (node?.offsetParent == null) return undefined
  return Platform.OS === 'web'
    ? node.offsetHeight
    : node.getBoundingClientRect().height
}

/**
 * On the web, where the box around a view is drawn now, as a place out of the
 * page's flow: where it was last painted, its parent's own animations since
 * included. None for a box not laid out, and elsewhere.
 */
function placeNow(
  view: React.ComponentRef<typeof View> | null
): Place | undefined {
  if (Platform.OS !== 'web') return undefined
  const box = (view as unknown as HTMLElement | null)?.parentElement
  if (box?.offsetParent == null) return undefined
  return {
    top: box.offsetTop,
    scrolled: scrolledBy(box),
    style: {
      position: 'absolute',
      top: box.offsetTop,
      left: box.offsetLeft,
      // Never the whole pixels below its own width: a line would break in two.
      width: Math.max(box.offsetWidth, box.getBoundingClientRect().width),
      marginTop: 0,
      marginBottom: 0,
      height: 0,
      overflow: 'hidden'
    }
  }
}

/** On the web, how far down the window the box around a view is drawn now. */
function topNow(
  view: React.ComponentRef<typeof View> | null
): number | undefined {
  if (Platform.OS !== 'web') return undefined
  const box = (view as unknown as HTMLElement | null)?.parentElement
  return box?.offsetParent == null ? undefined : box.getBoundingClientRect().top
}

/** Where a box stood as it left, and how it is drawn out of the flow. */
interface Place {
  top: number
  /** How far what it is in was scrolled. */
  scrolled: number
  /** No height of its own, so it does not hold up the end of the page. */
  style: ViewStyle
}

/** How far everything a node is in is scrolled down. */
function scrolledBy(node: HTMLElement): number {
  let sum = 0
  for (let at = node.parentElement; at != null; at = at.parentElement)
    sum += at.scrollTop
  return sum
}

/**
 * Puts the box around `view`, just taken out of the flow, where it stood in
 * the window. A page scrolled to its end is scrolled back as it gets shorter,
 * and would carry the box along. Drawn inside that box, so that it has its
 * place before Reanimated reads it, in the same commit, and first in it: a
 * view in the box that has a `layout` of its own (`Moved`) reads where it is
 * as its turn comes, and before the box was put back would find itself moved,
 * and play that move from where the box now stands.
 */
function Placed({
  view,
  place,
  carried
}: {
  view: React.RefObject<React.ComponentRef<typeof View> | null>
  place: Place
  /** How far what holds the box moved as it left, for it to be drawn back. */
  carried: number
}): null {
  useLayoutEffect(() => {
    const box = (view.current as unknown as HTMLElement).parentElement!
    // Reading it lays the page out at its new height, without this box.
    const top = place.top + scrolledBy(box) - place.scrolled + carried
    box.style.top = `${top}px`
    box.style.height = 'auto'
    box.style.overflow = 'visible'
  }, [view, place, carried])
  return null
}

/**
 * On the web, draws the box around a view at a height (and an opacity) in the
 * frame being laid out: what Reanimated is given now, it draws only in its
 * next frame.
 */
function pin(
  view: React.ComponentRef<typeof View> | null,
  height: number,
  opacity?: number
): void {
  if (Platform.OS !== 'web') return
  const box = (view as unknown as HTMLElement | null)?.parentElement
  if (box == null) return
  box.style.height = `${height}px`
  box.style.overflow = 'hidden'
  if (opacity != null) box.style.opacity = String(opacity)
}

/** What hears each view's height, as the browser lays it out. */
const watched = new Map<Element, (height: number) => void>()
let watcher: ResizeObserver | undefined

/**
 * On the web, tells a view's height as each frame lays it out, before the
 * frame is painted, until the function it answers is called. One observer
 * serves every view: a long list has hundreds of them.
 */
function watchHeight(
  node: Element,
  hear: (height: number) => void
): () => void {
  watcher ??= new ResizeObserver(entries => {
    for (const { target, borderBoxSize, contentRect } of entries)
      watched.get(target)?.(borderBoxSize?.[0]?.blockSize ?? contentRect.height)
  })
  watched.set(node, hear)
  watcher.observe(node, { box: 'border-box' })
  return () => {
    watched.delete(node)
    watcher?.unobserve(node)
    if (watched.size > 0) return
    watcher?.disconnect()
    watcher = undefined
  }
}

/**
 * On the web, keeps the box around a view unseen until the next frame, when
 * Reanimated starts its fade in: a render before then (its parent's, as what
 * it replaces goes) would otherwise show it whole for a moment.
 */
function hideUntilFade(view: React.ComponentRef<typeof View> | null): void {
  if (Platform.OS !== 'web') return
  const box = (view as unknown as HTMLElement | null)?.parentElement
  if (box == null) return
  box.style.opacity = '0'
  requestAnimationFrame(() => {
    box.style.opacity = ''
  })
}

/**
 * How much taller a box that eases stands now than it will once it has:
 * negative while it grows, nothing at rest.
 */
export type ToLose = () => number

export interface RevealProps {
  /**
   * Whether its children are on show; on by default. Turned off, they go,
   * drawn as they last were, and it then draws nothing until it is on again,
   * when they come.
   */
  shown?: boolean
  /** Comes as it is first drawn, rather than standing there at once. */
  appear?: boolean
  /**
   * Comes and goes by fading where it stands, never growing or shrinking:
   * for what takes another's place, as a spinner gives way to what it waited
   * for.
   */
  still?: boolean
  /**
   * With Reduce Motion on too, eases a change of its children's height, by a
   * line or so: for one that is always on show.
   */
  eases?: boolean
  /**
   * The gap its parent leaves before it (the parent's `gap`), which comes
   * and goes with it. Not for its parent's first child.
   */
  gapBefore?: number
  /** The gap its parent leaves after it: for its parent's first child. */
  gapAfter?: number
  /**
   * Its own move: when what is above it comes or goes while it only fades
   * (`useMovedTransition`), or as its list is put back in order
   * (`useReorderedRows`), which slides it while it moves.
   */
  layout?: BaseAnimationBuilder
  /**
   * On the phones too, eases a change of its children's height made in a
   * render (the web always does), standing at their height in pixels so that
   * the render is drawn at the old one: for children a render resizes. A
   * `Reveal` in it that eases its own height it follows a frame late. A
   * `style` with padding of its own takes the place of the room it
   * leaves around them there.
   */
  resizes?: boolean
  /**
   * On the phones, comes and goes easing in and out, on a clock slow frames
   * cannot skip (`steadyTiming`): for a tall block and what it takes the place
   * of. Easing out alone, a week's grid is past the foot of the screen in its
   * first frames, and drawing it can hold the phone for as long as the ease
   * lasts. It fades out for as long as it shrinks, so its place is not left
   * empty meanwhile. Both of the pair take it, so what is below them moves one
   * way.
   */
  gentle?: boolean
  /**
   * On the phones, its coming waits for the commits that bring it to be
   * drawn (`START_FRAMES`), and it comes and goes paced by the frames drawn:
   * for what comes with a keyboard, or in a heavy render, which would
   * otherwise be most of the way when first seen. Its going starts at once.
   */
  waits?: boolean
  /**
   * Turned off or removed, it goes in that same render, with no fade: for
   * children the viewer may no longer be shown. It comes as it otherwise
   * would.
   */
  leavesAtOnce?: boolean
  /** On the web, going still, it fades out under its neighbours. */
  under?: boolean
  /**
   * Its children are an `InPlaceFade` of whole cards, one far shorter than the
   * other perhaps: it shrinks to a shorter one once the old one has faded,
   * rather than cutting it, and on the web the page's scroll goes along as it
   * shrinks, rather than jumping as the shorter one is laid out.
   */
  swaps?: boolean
  /** Once it has gone, after `shown` turned off. */
  onGone?: () => void
  /** Given a function that answers how much of its height it has still to lose. */
  toLose?: React.Ref<ToLose>
  /** The children's own look: padding and gaps. */
  style?: StyleProp<ViewStyle>
  /**
   * Its own place among its siblings, for a box that shares a row with
   * others: how it grows, and how narrow it may be.
   */
  boxStyle?: StyleProp<ViewStyle>
  testID?: string
  children?: React.ReactNode
}

/**
 * Children that come and go on a screen already showing, moving what is
 * below them through the layout, never through a transform. They come by
 * growing from nothing as they fade in, and go by shrinking to nothing as
 * they fade out, quicker, on every platform. It also eases a change of their
 * height made in a render, from their old height to their new one. With
 * Reduce Motion on, or `still`, nothing grows or shrinks: they fade in where
 * they stand, and fade out over the page while what was below them takes
 * their place. Private children leave no such trace (`leavesAtOnce`).
 *
 * Under a pinned head it tells the head of each change of height as it starts
 * (`ContentEase`), as one with any `Reveal`s inside it.
 *
 * One that has never been shown is nothing at all: what moves it is made as
 * it first comes.
 */
export function Reveal(props: RevealProps): React.ReactElement | null {
  const { shown = true, appear = false, onGone } = props
  const [stood] = useState(shown)
  const [come, setCome] = useState(shown)
  if (shown && !come) setCome(true)
  const ended = useRef(onGone)
  ended.current = onGone
  useLayoutEffect(() => {
    // Drawn first already gone (an item that left while its list was not
    // drawn), there is nothing to wait for.
    if (!stood) ended.current?.()
  }, [stood])
  if (!shown && !come) return null
  return <MovingReveal {...props} appear={appear || !stood} />
}

/** A `Reveal` from when it is first shown. */
function MovingReveal({
  shown = true,
  appear = false,
  still = false,
  eases = false,
  resizes = false,
  gentle = false,
  waits = false,
  leavesAtOnce = false,
  swaps = false,
  gapBefore = 0,
  gapAfter = 0,
  layout,
  under = false,
  onGone,
  toLose,
  style,
  boxStyle,
  testID,
  children
}: RevealProps): React.ReactElement | null {
  const reduced = useMotionPreference(true)
  const moving = (!reduced || eases) && !still
  const movingNow = useRef(moving)
  movingNow.current = moving
  // Standing, on the web it is as tall as its children, which an observer
  // follows frame by frame (`follow`). On the phones, asked to (`resizes`),
  // it stands at their height in pixels, so that a render that changes it is
  // drawn first at the old one, for it to ease from: Reanimated's height
  // holds through the render, and what it is given in the render's commit
  // comes only after.
  const autoAtRest = Platform.OS === 'web' || !resizes
  const steady = gentle && Platform.OS !== 'web'
  const room = autoAtRest ? 0 : ROOM
  // As short as it gets: its margins take its room off the page, above and
  // below, so at this height it adds nothing, and at none it would pull what
  // is below it up.
  const least = 2 * room
  // Out of the page: gone.
  const [out, setOut] = useState(false)
  // On again after it went: it is in the page again, in this render.
  if (shown && out) setOut(false)
  // Going with Reduce Motion on, or still, it is drawn once more on the web,
  // so that Reanimated's copy of it fades from where it stands (Reanimated
  // reads where a view is only as it is drawn); elsewhere it goes at once.
  // With `leavesAtOnce` it goes at once everywhere, drawn no more.
  const atOnce = leavesAtOnce || (!moving && Platform.OS !== 'web')
  const drawn = shown || (!out && !atOnce)
  // What it draws while it goes: its children as they last were on show.
  const kept = useRef(children)
  if (shown) kept.current = children
  const showing = useRef(shown)
  showing.current = shown
  const ended = useRef(onGone)
  ended.current = onGone
  // How it was at its last commit: none before its first.
  const last = useRef<{ drawn: boolean; shown: boolean } | null>(null)
  // Whether the view it draws now comes in, rather than standing there:
  // drawn again after it went, or first drawn to appear.
  const coming =
    drawn && last.current?.drawn !== true && (last.current != null || appear)
  const inner = useRef<React.ComponentRef<typeof View>>(null)
  const outOfReach = useLeavingCopy(!shown)
  // Its children's height as last laid out; none before they have been.
  const natural = useRef<number | undefined>(undefined)
  // The height it eases to.
  const target = useRef<number | undefined>(undefined)
  // Whether it waits for its children's layout to grow to.
  const growing = useRef(false)
  // On the web, going while it only fades: its place as it last stood on
  // show, and how far what holds it moved in the render that let it go (a
  // centered dialog, closing up around it), which it is drawn back by.
  const stood = useRef<{ place?: Place; top?: number }>(undefined)
  const [carried, setCarried] = useState(0)
  if (shown && carried !== 0) setCarried(0)
  // Whether it eases a change of its children's height made in a render,
  // rather than growing from nothing, or shrinking.
  const sizing = useRef(false)
  // On the phones, whether a box of a height in pixels (`resizes`) is known to
  // stand at its children's, no ease of its own under way.
  const standing = useRef(false)
  const height = useSharedValue(appear && moving ? least : AUTO)
  useImperativeHandle(
    toLose,
    () => () => {
      const at = height.value
      if (at === AUTO || !movingNow.current) return 0
      return at - (showing.current ? (natural.current ?? at) : least)
    },
    [height, least]
  )
  const opacity = useSharedValue(appear && moving ? 0 : 1)
  // On the phones its style stays on while it only fades, as tall as its
  // children: Reanimated keeps drawing what it last gave a view it no longer
  // styles. Its height and opacity are put back first, and a frame later the
  // style leaves the opacity to Reanimated's own fades (`FADE_IN`). On the
  // web the style is on only while moving, so it never only fades there.
  const fades = useSharedValue(Platform.OS !== 'web' && !moving)
  const fading = useRef(!moving)
  // Whether the first style it ever had here names an opacity.
  const [firstMoved] = useState(moving)
  // At a height in pixels it clips as `Expanding` does, never quite at none, so
  // that on the phones what grows from nothing has its own height from the
  // first, a text's too.
  const { overflow } = clippingOn(Platform.OS)
  const thinnest = leastHeightOn(Platform.OS)
  const animated = useAnimatedStyle(() =>
    fades.value
      ? { height: 'auto', overflow: 'visible' }
      : height.value === AUTO
        ? { opacity: opacity.value, height: 'auto', overflow: 'visible' }
        : {
            opacity: opacity.value,
            height: Math.max(height.value, thinnest),
            overflow
          }
  )
  const gone = useCallback(() => {
    setOut(true)
    ended.current?.()
  }, [])
  const carry = useCallback((by: number) => {
    setCarried(by)
  }, [])
  const tell = useContext(ContentEase)
  const held = waits && Platform.OS !== 'web'
  const start = useDrawnStart()
  // Whether a move of its own still waits to start.
  const waiting = useRef(false)
  // Starts a move of its own, in place of one that waits or runs.
  const move = useCallback(
    (begin: () => void) => {
      if (!held) {
        begin()
        return
      }
      waiting.current = true
      standStill(height, opacity)
      start.begin(START_FRAMES, () => {
        waiting.current = false
        begin()
      })
    },
    [held, height, opacity, start]
  )
  // Until when it follows a `Reveal` inside it, which the head was told of.
  const followsUntil = useRef(0)
  // What a `Reveal` inside it tells. Standing as tall as its children, it
  // changes by as much, in the same time. Easing itself, it eases on to each
  // height they take, and so ends later than they do. Going, it changes by
  // its own height alone, already told.
  const tellInside = useCallback(
    (change: number, ms: number) => {
      if (height.value === AUTO) {
        tell?.(change, ms)
        return
      }
      if (!showing.current) return
      followsUntil.current = Date.now() + ms + SIZE.duration
      tell?.(change, ms + SIZE.duration)
    },
    [height, tell]
  )
  // Eases to a height: from `from` as a change of its own starts, or else from
  // where it is, to one its children took. Coming, or back again, it fades in
  // with it (`shows`). `following` its children, perhaps on every frame, it
  // starts at once: from the first frame drawn, it would never get past its
  // start.
  // With `swaps`, when the old card will have faded, for it to shrink from.
  const fadedAt = useRef(0)
  const ease = useCallback(
    (to: number, from?: number, shows = false, following = false) => {
      target.current = to
      standing.current = false
      // A move that still waits goes to the last height asked for.
      if (from == null && waiting.current) return
      const begin = (): void => {
        const end = target.current ?? to
        const gently = steady && from != null
        // To a shorter card, only once the old one has faded.
        const wait =
          end < height.value ? Math.max(0, fadedAt.current - Date.now()) : 0
        if (from != null || Date.now() >= followsUntil.current)
          tell?.(
            end - (from ?? height.value),
            wait + (gently ? GENTLE.duration : SIZE.duration)
          )
        const done = (finished?: boolean): void => {
          'worklet'
          if (finished === true && autoAtRest) height.value = AUTO
        }
        const sized = gently
          ? steadyTiming(end, GENTLE, done)
          : following || wait > 0
            ? withTiming(end, SIZE, done)
            : fromFirstFrame(withTiming(end, SIZE, done))
        const easing = held ? paced(sized, ONE_FRAME) : sized
        height.value =
          wait > 0 ? withDelay(wait, easing, ReduceMotion.Never) : easing
        if (!shows) return
        if (held) opacity.value = paced(withTiming(1, SIZE), ONE_FRAME)
        else
          opacity.value = steady
            ? steadyTiming(1, SHOW)
            : fromFirstFrame(withTiming(1, SHOW))
      }
      if (from == null) begin()
      else move(begin)
    },
    [height, opacity, autoAtRest, held, move, steady, tell]
  )
  // A height its children take between renders (one growing inside it, say).
  // Standing as tall as they are (on the web), it follows them as it is.
  // Since it eased a render's change, it moves with them in the same frame,
  // easing only what was left of its own; otherwise it eases to their new
  // height. On the phones a box that stands at their height in pixels takes
  // the new one as it is: something in it is easing to it already, and an
  // ease begun again at each frame of that one would hardly move.
  const follow = useCallback(
    (next: number) => {
      const was = natural.current
      natural.current = next
      if (
        !showing.current ||
        !movingNow.current ||
        growing.current ||
        // One that never stands at auto goes by what it was last given: on
        // the phones a height just given may not read back yet.
        (autoAtRest ? height.value === AUTO : target.current == null)
      )
        return
      // Reading the height waits for the thread that draws, so once is enough.
      if (
        !autoAtRest &&
        (standing.current || height.value === target.current)
      ) {
        standing.current = true
        target.current = next
        height.value = next
        return
      }
      if (sizing.current && was != null) {
        if (Math.abs(next - was) < 0.5) return
        const at = height.value + next - was
        pin(inner.current, at)
        height.value = at
        ease(next, undefined, false, true)
        return
      }
      if (Math.abs((target.current ?? next) - next) >= 1)
        ease(next, undefined, false, true)
    },
    [ease, height, autoAtRest]
  )
  const grow = useCallback(
    (to: number) => {
      growing.current = false
      sizing.current = false
      natural.current = to
      ease(to, least, true)
    },
    [ease, least]
  )

  // With `swaps`, on the web, the box is held at the height it stands at
  // before anything in it is measured: laid out at its new card's own height
  // even for that reading, a page now shorter would lose its place at once.
  const heldBox = useRef<HTMLElement | null>(null)
  useInsertionEffect(() => {
    if (
      Platform.OS !== 'web' ||
      !swaps ||
      !shown ||
      !moving ||
      last.current?.shown !== true ||
      natural.current == null ||
      height.value !== AUTO
    )
      return
    const box = (inner.current as unknown as HTMLElement | null)?.parentElement
    if (box == null) return
    box.style.height = `${natural.current}px`
    heldBox.current = box
  })

  // Each render: whether it comes, goes or changes size.
  useLayoutEffect(() => {
    const was = last.current
    last.current = { drawn, shown }
    if (Platform.OS !== 'web' && fading.current !== !moving) {
      fading.current = !moving
      start.drop()
      waiting.current = false
      if (moving) fades.value = false
      else
        scheduleOnUI(() => {
          'worklet'
          height.value = AUTO
          opacity.value = 1
          requestAnimationFrame(() => {
            fades.value = true
          })
        })
    }
    if (!drawn) {
      // On the phones the render that brings it is drawn as these stand by
      // then: from nothing, rather than whole for a frame.
      if (moving && Platform.OS !== 'web') {
        start.drop()
        waiting.current = false
        height.value = least
        opacity.value = 0
      }
      // Gone at once, it has gone.
      if (was?.drawn === true && !out) gone()
      return
    }
    const now = heightNow(inner.current)
    // Measured: as tall as its children again, unless it eases from there.
    if (heldBox.current != null) heldBox.current.style.height = 'auto'
    heldBox.current = null
    if (shown && coming) {
      // With Reduce Motion on, or still, it fades in (`FADE_IN`).
      if (!moving) {
        hideUntilFade(inner.current)
        return
      }
      growing.current = true
      pin(inner.current, 0, 0)
      height.value = least
      opacity.value = 0
      if (now != null) grow(now)
      return
    }
    if (shown) {
      if (!moving) {
        if (now != null) natural.current = now
        // As tall as its children while it only fades, should it move again.
        if (target.current != null) {
          target.current = undefined
          height.value = AUTO
        }
        return
      }
      // Still waiting to grow: its height may have come with this render.
      if (growing.current) {
        if (now != null) grow(now)
        return
      }
      if (was?.shown === false) {
        // On again while it was going: back to its height.
        sizing.current = false
        const back = now ?? natural.current
        if (back == null) {
          height.value = AUTO
          opacity.value = fromFirstFrame(withTiming(1, SHOW))
        } else ease(back, height.value, true)
        return
      }
      if (now == null) return
      const before = natural.current
      natural.current = now
      if (height.value !== AUTO) {
        // Its children changed size while it eased, or, on the phones, while
        // it stood at their height: it eases to their new one.
        if (Math.abs((target.current ?? now) - now) >= 1) {
          if (!autoAtRest) sizing.current = true
          ease(now)
        }
        return
      }
      if (!autoAtRest) {
        // On the phones, it stands at their height from its first layout.
        target.current = now
        height.value = now
        return
      }
      // Its children changed size in this render: drawn at the height they
      // had, it eases to their new one, moving what is below it. On the
      // phones, as tall as they are, it has drawn their new one already.
      if (before == null || Math.abs(now - before) < 1) return
      if (Platform.OS !== 'web') return
      sizing.current = true
      pin(inner.current, before)
      height.value = before
      if (swaps && now < before) fadedAt.current = Date.now() + HIDE.duration
      ease(now, before)
      return
    }
    if (was?.shown !== true) {
      // Drawn back where it stood, it goes now.
      if (carried !== 0) gone()
      return
    }
    // With Reduce Motion on, or still, it goes now: this render drew it once
    // more where it stands, out of the page's flow, for its fade over the page
    // (`FADE_OUT`) to start there. Never laid out, it has no height to shrink
    // from.
    const full = now ?? natural.current
    if (!moving || full == null) {
      if (Platform.OS === 'web')
        endInside(
          (inner.current as unknown as HTMLElement | null)?.parentElement
        )
      const top = moving ? undefined : topNow(inner.current)
      const by =
        top == null || stood.current?.top == null ? 0 : stood.current.top - top
      if (Math.abs(by) < 1) gone()
      else carry(by)
      return
    }
    // Still easing, it goes from the height it is drawn at, not its whole one.
    const at = height.value
    const from = at === AUTO ? full : at
    growing.current = false
    sizing.current = false
    natural.current = full
    height.value = from
    // A coming that still waits gives way to it.
    start.drop()
    waiting.current = false
    if (from > least)
      tell?.(least - from, steady ? GENTLE.duration : SIZE.duration)
    const done = (finished?: boolean): void => {
      'worklet'
      if (finished === true) scheduleOnRN(gone)
    }
    const sized = steady
      ? steadyTiming(least, GENTLE, done)
      : fromFirstFrame(withTiming(least, SIZE, done))
    height.value = held ? paced(sized, ONE_FRAME) : sized
    // Gently, it fades for as long as it shrinks: gone sooner, it would leave
    // its place empty until what is below came up.
    if (held) opacity.value = paced(withTiming(0, SIZE), ONE_FRAME)
    else
      opacity.value = steady
        ? steadyTiming(0, GENTLE)
        : fromFirstFrame(withTiming(0, HIDE))
  })

  // Its children's height as they are laid out: on the web as each frame lays
  // them out (`watchHeight`), and elsewhere by the view's own layout. One that
  // only fades where it stands has no use for it.
  const hear = useCallback(
    (next: number) => {
      if (!growing.current) follow(next)
      else if (showing.current) grow(next)
    },
    [follow, grow]
  )
  const watches = Platform.OS === 'web' && typeof ResizeObserver !== 'undefined'
  useLayoutEffect(() => {
    const node = inner.current as unknown as HTMLElement | null
    if (still || !watches || node == null) return
    return watchHeight(node, next => {
      // Hidden with what holds it (a kept tab), it has no height to ease from
      // when it is on show again.
      if (next === 0 && node.offsetParent == null) natural.current = undefined
      else hear(next)
    })
  }, [drawn, hear, still, watches])
  const onLayout = (event: LayoutChangeEvent): void => {
    hear(event.nativeEvent.layout.height)
  }

  if (!drawn) return null
  // Going while it only fades: out of the page's flow where it stands, so what
  // was below takes its place in this render, through its own `layout`.
  if (shown || moving) stood.current = undefined
  else
    stood.current ??= {
      place: placeNow(inner.current),
      top: topNow(inner.current)
    }
  const leaving = stood.current?.place
  // On the web it is drawn once more as it goes, and only then has a fade:
  // Reanimated would play it for one that goes with what holds it, too, in a
  // copy over the page once that has shrunk away.
  // One that leaves at once has none anywhere: the fade would keep what it
  // drew on the screen after it was removed.
  const fadesOut = !moving && !leavesAtOnce && (Platform.OS !== 'web' || !shown)
  return (
    <Animated.View
      {...outOfReach}
      testID={testID}
      // Each way of moving alone: Reanimated's own fades would otherwise
      // fight the opacity it eases. A `layout` given while it moves only
      // slides it (it is given in the render that reorders, when its height
      // stands).
      entering={!moving && coming ? FADE_IN : undefined}
      exiting={fadesOut ? FADE_OUT : undefined}
      layout={layout}
      aria-hidden={!shown}
      style={[
        boxStyle,
        {
          marginTop: -gapBefore - room,
          marginBottom: -gapAfter - room,
          marginHorizontal: -room
        },
        room > 0 && through,
        !shown && { pointerEvents: 'none' },
        leaving?.style,
        leaving != null && carried !== 0 && { top: leaving.top + carried },
        leaving != null && under && { zIndex: -1 },
        (moving || Platform.OS !== 'web') && animated,
        // Reanimated draws a new view from the first style it ever had here:
        // for one that first came growing, unseen. Where it only fades, its
        // style names no opacity to take that one's place, and once its fade
        // was over the next commit would hide it. Only then: a debug build
        // warns of an opacity beside `FADE_OUT`.
        firstMoved && !moving && Platform.OS !== 'web' && wholly
      ]}
    >
      {leaving != null && (
        <Placed view={inner} place={leaving} carried={carried} />
      )}
      <View
        ref={inner}
        style={[
          {
            paddingTop: gapBefore + room,
            paddingBottom: gapAfter + room,
            paddingHorizontal: room
          },
          room > 0 && through,
          style
        ]}
        onLayout={still || watches ? undefined : onLayout}
      >
        <ContentEase.Provider value={tell == null ? undefined : tellInside}>
          {shown ? children : kept.current}
        </ContentEase.Provider>
      </View>
    </Animated.View>
  )
}

/**
 * How long what a change moves takes to stand where it will stay: the size's
 * own time, and the few frames in which it starts.
 */
const SETTLE_MS = SIZE.duration + 60

/** Takes no finger and no pointer; a keyboard still presses it. */
const NOT_YET: ViewStyle = { pointerEvents: 'none' }

/**
 * The style of rows that come, go or are pushed when `arrangement`, which
 * names what is on show, changes: until they stand where they will stay they
 * take no tap, which would press a row that has just come under the finger.
 * It is on in the render that changes them, and time alone takes it off, so
 * a motion cut short, or none (Reduce Motion), leaves nothing unpressable; a
 * change on the way starts the time again. What was first drawn stands.
 */
export function useSettling(arrangement: string): ViewStyle | undefined {
  const [last, setLast] = useState({ arrangement, settling: false })
  const changed = last.arrangement !== arrangement
  if (changed) setLast({ arrangement, settling: true })
  useEffect(() => {
    if (!last.settling) return
    const timer = setTimeout(() => {
      setLast(held => ({ ...held, settling: false }))
    }, SETTLE_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [last])
  return changed || last.settling ? NOT_YET : undefined
}

const SettlingStyle = createContext<ViewStyle | undefined>(undefined)

/**
 * `useSettling` for a screen of many rows: only the `SettlingView`s among its
 * children take no tap while `arrangement` settles, and the end of that time
 * draws those views again and nothing they hold.
 */
export function Settling({
  arrangement,
  children
}: {
  arrangement: string
  children: React.ReactNode
}): React.ReactElement {
  const style = useSettling(arrangement)
  return (
    <SettlingStyle.Provider value={style}>{children}</SettlingStyle.Provider>
  )
}

/** What takes no tap while the `Settling` around it settles. */
export function SettlingView({
  style,
  children
}: {
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  return <View style={[style, useContext(SettlingStyle)]}>{children}</View>
}

/** One of the items `useLeaving` draws. */
export interface LeavingEntry<T> {
  key: string
  item: T
  /** Still among the items given; off while it goes. */
  shown: boolean
  /** Given after the first items: it comes, rather than standing at once. */
  fresh: boolean
  /**
   * It joined a list already on show, near enough its top to be seen, and so
   * grows in on its own; the items a list comes with come as part of it. It
   * says the same for as long as the item stays.
   */
  joined: boolean
  /**
   * It left from too far down the list to be seen: it goes at once
   * (`Reveal`'s `leavesAtOnce`).
   */
  unseen: boolean
}

/**
 * The items to draw, each in a `Reveal`: those given, in their order, and
 * each one no longer given kept in its place, not shown, until its `Reveal`
 * has gone (`gone`). Items given `atOnce` stand there with none leaving: a
 * drop has already made room for them. The items are a list whose identity
 * changes only with what is in it. `most` is how many of them can be on screen
 * at once, for a list that can be longer: past it nothing is seen to join or
 * leave.
 */
export function useLeaving<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  atOnce = false,
  most = Infinity
): { entries: Array<LeavingEntry<T>>; gone: (key: string) => void } {
  const [given, setGiven] = useState(items)
  const [drawn, setDrawn] = useState<Array<LeavingEntry<T>>>(() =>
    items.map(item => ({
      key: keyOf(item),
      item,
      shown: true,
      fresh: false,
      joined: false,
      unseen: false
    }))
  )
  let entries = drawn
  if (items !== given) {
    entries = atOnce
      ? items.map(item => ({
          key: keyOf(item),
          item,
          shown: true,
          fresh: false,
          joined: false,
          unseen: false
        }))
      : merged(drawn, items, keyOf, most)
    setGiven(items)
    setDrawn(entries)
  }
  const gone = useCallback((key: string) => {
    setDrawn(list => list.filter(entry => entry.shown || entry.key !== key))
  }, [])
  return { entries, gone }
}

/** The items given, in order, with each drawn one no longer given left where it was, going. */
function merged<T>(
  drawn: Array<LeavingEntry<T>>,
  items: readonly T[],
  keyOf: (item: T) => string,
  most: number
): Array<LeavingEntry<T>> {
  const keys = new Set(items.map(keyOf))
  const before = new Map(drawn.map(entry => [entry.key, entry]))
  const listed = drawn.some(entry => entry.shown)
  const entry = (at: number): LeavingEntry<T> => {
    const item = items[at]
    const key = keyOf(item)
    const held = before.get(key)
    return {
      key,
      item,
      shown: true,
      fresh: held == null,
      joined: held?.joined ?? (listed && at < most),
      unseen: false
    }
  }
  const result: Array<LeavingEntry<T>> = []
  let next = 0
  // How many of those on show stand above the one looked at.
  let above = 0
  for (const old of drawn) {
    const at = above
    if (old.shown) above += 1
    if (!keys.has(old.key)) {
      result.push(
        old.shown ? { ...old, shown: false, unseen: at >= most } : old
      )
      continue
    }
    while (next < items.length) {
      const now = entry(next++)
      result.push(now)
      if (now.key === old.key) break
    }
  }
  for (; next < items.length; next++) result.push(entry(next))
  return result
}
