import React, {
  createContext,
  useCallback,
  useContext,
<<<<<<< origin/develop
  useImperativeHandle,
=======
>>>>>>> paul/schedulingImprovements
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
  type AnimationObject,
  type BaseAnimationBuilder,
  defineAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import { ContentEase } from './contentEase'
<<<<<<< origin/develop
import { START_FRAMES, useDrawnStart } from './drawnStart'
import { clippingOn, leastHeightOn } from './Expanding'
import { useLeavingCopy } from './leavingCopy'
import { ONE_FRAME, paced, standStill } from './pacedMotion'
import { FADE_EASE, FADE_IN, FADE_OUT, SIZE_EASE } from './presenceMotion'
import { easeInOutCubic, steadyTiming } from './stateMotion'
=======
import { FADE_IN_MS } from './CrossFade'
import { useLeavingCopy } from './leavingCopy'
import {
  FADE_EASE,
  FADE_IN,
  FADE_OUT,
  SIZE_EASE,
  withFirstFrameTiming,
  withPacedTiming
} from './presenceMotion'
import { holdScrollThisRender, pulledBack } from './scrollAnchoring'
>>>>>>> paul/schedulingImprovements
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
<<<<<<< origin/develop
/**
 * `gentle`'s own: slow at both ends, and long enough that a phone which shows
 * none of the first frames, still drawing the block, has missed only its first
 * few points.
 */
const GENTLE = { duration: 320, easing: easeInOutCubic }
=======
// What a box on show that `resizes` or `swaps` grows in: as long as a new card
// in it fades in (`CrossFade`), so that it uncovers none of it already drawn at
// full strength.
const GROW = { ...SIZE, duration: FADE_IN_MS }
>>>>>>> paul/schedulingImprovements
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

// On the phones a tall card moves what is below it by most of the screen, and
// `EASE_OUT` is steepest at its start: its first frame would show most of the
// way. So there the height starts slowly, coming as well as going, for one
// that takes another's place to grow just as the other shrinks, and it fades
// evenly.
const PHONE_SIZE = {
  duration: 220,
  easing: Easing.inOut(Easing.sin),
  reduceMotion: ReduceMotion.Never
}
/** How long a page is held for one that goes: its ease, on a phone slow to draw. */
const PAGE_HELD_MS = PHONE_SIZE.duration + 180
const PHONE_FADE = {
  duration: 160,
  easing: Easing.linear,
  reduceMotion: ReduceMotion.Never
}

/**
 * The most of `withPace` one drawn frame may play, in ms: a frame's time at
 * 60 Hz.
 */
const PACE_MS = 17

interface PacedAnimation extends AnimationObject<number> {
  from: number
  last: number
  /** How much of its time it has played, in ms. */
  played: number
}

/**
 * `withTiming` for the phones, for a card that comes or goes. Drawing a tall
 * card, and closing the sheet it was made in, can hold the thread that draws
 * for up to 200 ms; an ease timed by the clock is over by then, and is seen as
 * a jump. This one plays no more than `PACE_MS` in each frame drawn, so it
 * takes longer instead.
 */
function withPace(
  to: number,
  config: { duration: number; easing: (part: number) => number },
  callback?: (finished?: boolean) => void
): number {
  const { duration, easing } = config
  const start = (): PacedAnimation => {
    'worklet'
    return {
      current: to,
      // The caller has read the viewer's setting already.
      reduceMotion: false,
      callback,
      from: 0,
      last: 0,
      played: 0,
      onStart: (animation: PacedAnimation, value: number, now: number) => {
        'worklet'
        animation.from = value
        animation.last = now
        animation.played = 0
        animation.current = value
      },
      onFrame: (animation: PacedAnimation, now: number) => {
        'worklet'
        const { from, last } = animation
        animation.played += Math.min(Math.max(0, now - last), PACE_MS)
        animation.last = now
        const done = animation.played >= duration
        animation.current = done
          ? to
          : from + (to - from) * easing(animation.played / duration)
        return done
      }
    }
  }
  // Given to a shared value as `withTiming`'s own animation is, typed as the
  // value it ends at.
  return defineAnimation(start(), start) as unknown as number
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
    seen: box.getBoundingClientRect().top,
    style: {
      position: 'absolute',
      top: box.offsetTop,
      left: box.offsetLeft,
      width: box.offsetWidth,
      marginTop: 0,
      marginBottom: 0,
      height: 0,
      overflow: 'hidden'
    }
  }
}

/**
 * On the web, has the `Reveal` around one take its height again. The browser
 * tells a box of a new size only in the next frame when something deeper in
 * the page took its own in this one, as a box does that moves with what is in
 * it. A render before then would find the box around it changed, and hold it
 * back to ease what is moving already: a row opening in both would be
 * uncovered late, and then all at once.
 */
const Around = createContext<(() => void) | undefined>(undefined)

/** Where a box stood as it left, and how it is drawn out of the flow. */
interface Place {
  /** In what it is in, and in the window. */
  top: number
  seen: number
  /** No height of its own, so it does not hold up the end of the page. */
  style: ViewStyle
}

/**
 * Puts the box around `view`, just taken out of the flow, where it stood in
 * the window. What holds it may move as it goes, and would carry it along: a
 * page scrolled to its end is scrolled back as it gets shorter, and a centered
 * dialog closes up around it. Drawn inside that box, so that it has its place
 * before Reanimated reads it, in the same commit, and first in it: a view in
 * the box that has a `layout` of its own (`Moved`) reads where it is as its
 * turn comes, and before the box was put back would find itself moved, and
 * play that move from where the box now stands.
 */
function Placed({
  view,
  place
}: {
  view: React.RefObject<React.ComponentRef<typeof View> | null>
  place: Place
}): null {
  useLayoutEffect(() => {
    const box = (view.current as unknown as HTMLElement).parentElement!
    // Reading it lays the page out at its new height, without this box.
    const moved = box.getBoundingClientRect().top - place.seen
    box.style.top = `${place.top - moved}px`
    box.style.height = 'auto'
    box.style.overflow = 'visible'
  }, [view, place])
  return null
}

/**
 * How a box cuts what is taller than it. In the browser a box that hides its
 * overflow is what a sticky view in it sticks to, so a week's pinned header
 * would leave the page's top for the box's: `clip` cuts and holds nothing.
 */
type Cut = 'hidden' | 'scroll'
const CLIP = 'clip' as Cut

/**
 * On the web, draws the box around a view at a height (and an opacity) in the
 * frame being laid out: what Reanimated is given now, it draws only in its
 * next frame.
 */
function pin(
  view: React.ComponentRef<typeof View> | null,
  height: number,
  cut: Cut,
  opacity?: number
): void {
  if (Platform.OS !== 'web') return
  const box = (view as unknown as HTMLElement | null)?.parentElement
  if (box == null) return
  box.style.height = `${height}px`
  box.style.overflow = cut
  if (opacity != null) box.style.opacity = String(opacity)
}

<<<<<<< origin/develop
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
 * How much taller a box that eases stands now than it will once it has:
 * negative while it grows, nothing at rest.
 */
export type ToLose = () => number

=======
/**
 * On the web, keeps the box around a view unseen until its fade in starts,
 * with the next frame, and no longer. Reanimated hides an entering view only
 * in its first render, so another before that frame would show it whole; and
 * it shows it again only once the page hears that the fade has started, which
 * on a page slow to draw is when most of the fade has played unseen.
 */
function hideUntilFade(view: React.ComponentRef<typeof View> | null): void {
  if (Platform.OS !== 'web') return
  const box = (view as unknown as HTMLElement | null)?.parentElement
  if (box == null) return
  box.style.opacity = '0'
  // Asked for after Reanimated's own, which has set the fade by then.
  requestAnimationFrame(() => {
    box.style.opacity = ''
    box.style.visibility = 'initial'
  })
}

>>>>>>> paul/schedulingImprovements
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
<<<<<<< origin/develop
   * the render is drawn at the old one: for children a render resizes, never
   * for one that holds `Reveal`s that grow, which it would follow a frame
   * late. A `style` with padding of its own takes the place of the room it
=======
   * the render is drawn at the old one: for children a render resizes. A
   * `Reveal` in it that eases its own height it follows a frame late. A
   * `style` with padding of its own takes the place of the room it
>>>>>>> paul/schedulingImprovements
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
   * shrinks, rather than jumping as the shorter one is laid out. What is
   * sticky in them stays where it sticks.
   */
  swaps?: boolean
  /**
   * Grows once a card below it that `swaps` would have faded, so that what is
   * under both moves one way, however much the card shrinks.
   */
  waits?: boolean
  /**
   * On the phones, tells the pinned head it stands under how much it takes
   * from the page as it goes (`ContentEase`), so that a page at its end has
   * room for it at once: pulled back as the page shortens, it would be put
   * back only later, in one step.
   */
  holdsPage?: boolean
  /**
   * One of many a heavy render moves at once, as a table's rows: on the web,
   * its ease waits for the page to draw it (`withPacedTiming`).
   */
  paced?: boolean
  /**
   * Off for one that goes only with what holds it, which fades out whole: a
   * fade of its own, with Reduce Motion on, would take it out of that.
   */
  fadesOut?: boolean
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
  waits = false,
  holdsPage = false,
  paced = false,
  fadesOut = true,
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
  // On the web. Its callbacks say 'worklet' themselves: the worklets plugin
  // prepares only those given to `withTiming` by name, and the phones run them
  // on the UI thread.
  const timing = paced ? withPacedTiming : withFirstFrameTiming
  const movingNow = useRef(moving)
  movingNow.current = moving
  // Standing, on the web it is as tall as its children, which an observer
  // follows frame by frame (`follow`). On the phones, asked to (`resizes`),
  // it stands at their height in pixels, so that a render that changes it is
  // drawn first at the old one, for it to ease from: Reanimated's height
  // holds through the render, and what it is given in the render's commit
  // comes only after.
  const autoAtRest = Platform.OS === 'web' || !resizes
<<<<<<< origin/develop
  const steady = gentle && Platform.OS !== 'web'
  const room = autoAtRest ? 0 : ROOM
  // As short as it gets: its margins take its room off the page, above and
  // below, so at this height it adds nothing, and at none it would pull what
  // is below it up.
  const least = 2 * room
  // Out of the page: gone.
  const [out, setOut] = useState(false)
=======
  const room = autoAtRest ? 0 : ROOM
  // Its height when it takes nothing of the page: its margins take back the
  // room around its children, so at no height at all what is under it would
  // stand that much too high.
  const nothing = 2 * room
  // Out of the page: gone, or never shown.
  const [out, setOut] = useState(!shown)
>>>>>>> paul/schedulingImprovements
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
  // Where it stood as it left, while it only fades.
  const left = useRef<Place | undefined>(undefined)
  // Its children's height as last laid out; none before they have been.
  const natural = useRef<number | undefined>(undefined)
  // The height it eases to.
  const target = useRef<number | undefined>(undefined)
  // Whether it waits for its children's layout to grow to.
  const growing = useRef(false)
  // Whether it eases a change of its children's height made in a render,
  // rather than growing from nothing, or shrinking.
  const sizing = useRef(false)
<<<<<<< origin/develop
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
=======
  // On the phones, whether a box of a height in pixels (`resizes`) is known to
  // stand at its children's, no ease of its own under way.
  const standing = useRef(false)
  // Whether, on the web, an observer keeps `natural` frame by frame.
  const observing = useRef(false)
  // A phone draws a view that comes at the height and opacity these hold as it
  // is drawn: what its first commit sets them to can be a frame late. So one
  // not in the page yet that will grow from nothing has them at nothing before
  // it comes. On the web `pin` sees to its first frame.
  const fromNothing = moving && (appear || (Platform.OS !== 'web' && !shown))
  const height = useSharedValue(fromNothing ? nothing : AUTO)
  const opacity = useSharedValue(fromNothing ? 0 : 1)
  // Whether they are known to be at nothing while it is out of the page.
  const empty = useRef(fromNothing)
>>>>>>> paul/schedulingImprovements
  // On the phones its style stays on while it only fades, as tall as its
  // children: Reanimated keeps drawing what it last gave a view it no longer
  // styles. Its height and opacity are put back first, and a frame later the
  // style leaves the opacity to Reanimated's own fades (`FADE_IN`). On the
  // web the style is on only while moving, so it never only fades there.
  const fades = useSharedValue(Platform.OS !== 'web' && !moving)
  const fading = useRef(!moving)
<<<<<<< origin/develop
  // Whether the first style it ever had here names an opacity.
  const [firstMoved] = useState(moving)
  // At a height in pixels it clips as `Expanding` does, never quite at none, so
  // that on the phones what grows from nothing has its own height from the
  // first, a text's too.
  const { overflow } = clippingOn(Platform.OS)
  const thinnest = leastHeightOn(Platform.OS)
=======
  // On the phones a box of a set height squeezes its children into it: a card
  // that grows would be as tall as it is itself so far, and never grow evenly,
  // and words that come to need another line (`resizes`) would be measured at
  // the lines they had, and stay cut. Only one that `scroll`s lets them be as
  // tall as they are; a plain view cuts them just as `hidden` does, and
  // scrolls nothing.
  const cut = Platform.OS !== 'web' ? 'scroll' : swaps ? CLIP : 'hidden'
>>>>>>> paul/schedulingImprovements
  const animated = useAnimatedStyle(() =>
    fades.value
      ? { height: 'auto', overflow: 'visible' }
      : height.value === AUTO
        ? { opacity: opacity.value, height: 'auto', overflow: 'visible' }
<<<<<<< origin/develop
        : {
            opacity: opacity.value,
            height: Math.max(height.value, thinnest),
            overflow
          }
=======
        : { opacity: opacity.value, height: height.value, overflow: cut }
>>>>>>> paul/schedulingImprovements
  )
  const gone = useCallback(() => {
    setOut(true)
    ended.current?.()
  }, [])
<<<<<<< origin/develop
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
  // with it (`shows`).
  // With `swaps`, when the old card will have faded, for it to shrink from.
  const fadedAt = useRef(0)
  const ease = useCallback(
    (to: number, from?: number, shows = false) => {
      target.current = to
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
          : withTiming(end, SIZE, done)
        const easing = held ? paced(sized, ONE_FRAME) : sized
        height.value =
          wait > 0 ? withDelay(wait, easing, ReduceMotion.Never) : easing
        if (!shows) return
        if (held) opacity.value = paced(withTiming(1, SIZE), ONE_FRAME)
        else
          opacity.value = steady ? steadyTiming(1, SHOW) : withTiming(1, SHOW)
      }
      if (from == null) begin()
      else move(begin)
    },
    [height, opacity, autoAtRest, held, move, steady, tell]
=======
  // With `swaps`, when the old card will have faded, for it to shrink from;
  // with `waits`, for it to grow from.
  const fadedAt = useRef(0)
  const ease = useCallback(
    (to: number, following = false) => {
      target.current = to
      standing.current = false
      const end = (done?: boolean): void => {
        'worklet'
        if (done === true && autoAtRest) height.value = AUTO
      }
      const timed = following && !paced ? withTiming : timing
      // One that comes fades in whole, as long as another goes: the two then
      // move what is under them one way.
      const grows = (resizes || swaps) && sizing.current && to > height.value
      const easing =
        Platform.OS === 'web' || sizing.current
          ? timed(to, grows ? GROW : SIZE, end)
          : withPace(to, PHONE_SIZE, end)
      const wait = fadedAt.current - Date.now()
      height.value =
        wait > 0 && (waits || to < height.value)
          ? withDelay(wait, easing, ReduceMotion.Never)
          : easing
    },
    [height, autoAtRest, paced, resizes, swaps, timing, waits]
>>>>>>> paul/schedulingImprovements
  )
  const around = useContext(Around)
  const contentEase = useContext(ContentEase)
  // Something in it has taken a new height: standing, it has taken it too.
  const retake = useCallback(() => {
    if (height.value !== AUTO) return
    natural.current = heightNow(inner.current) ?? natural.current
    around?.()
  }, [around, height])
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
<<<<<<< origin/develop
        // One that never stands at auto goes by what it was last given: on
        // the phones a height just given may not read back yet.
        (autoAtRest ? height.value === AUTO : target.current == null)
=======
        // On the phones, not laid out in pixels yet.
        (!autoAtRest && target.current == null)
>>>>>>> paul/schedulingImprovements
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
      if (height.value === AUTO) return
      if (sizing.current && was != null) {
        if (Math.abs(next - was) < 0.5) return
        const at = height.value + next - was
        pin(inner.current, at, cut)
        height.value = at
        if (Platform.OS === 'web') around?.()
        ease(next, true)
        return
      }
      if (Math.abs((target.current ?? next) - next) >= 1) ease(next, true)
    },
<<<<<<< origin/develop
    [ease, height, autoAtRest]
=======
    [around, ease, height, autoAtRest, cut]
>>>>>>> paul/schedulingImprovements
  )
  const grow = useCallback(
    (to: number) => {
      growing.current = false
      sizing.current = false
      natural.current = to
<<<<<<< origin/develop
      ease(to, least, true)
    },
    [ease, least]
=======
      if (waits) fadedAt.current = Date.now() + HIDE.duration
      ease(to)
      const show =
        Platform.OS === 'web' ? timing(1, SHOW) : withPace(1, PHONE_FADE)
      opacity.value = waits
        ? withDelay(HIDE.duration, show, ReduceMotion.Never)
        : show
    },
    [ease, opacity, timing, waits]
>>>>>>> paul/schedulingImprovements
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
    // A box whose height is set keeps the browser from scrolling for the next
    // layout, not for those after it: of a line above that comes, laid out
    // whole and then at the nothing it grows from, it would follow the second
    // alone, and take the page along by the line's height.
    holdScrollThisRender(box)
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
    if (drawn || !moving) empty.current = false
    if (!drawn) {
<<<<<<< origin/develop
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
=======
      if (Platform.OS !== 'web' && moving && !empty.current) {
        empty.current = true
        height.value = nothing
        opacity.value = 0
      }
      // Drawn first already gone (an item that left while its list was not
      // drawn), there is nothing to wait for; gone at once, it has gone.
      if (was == null) ended.current?.()
      else if (was.drawn && !out) gone()
>>>>>>> paul/schedulingImprovements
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
<<<<<<< origin/develop
      pin(inner.current, 0, 0)
      height.value = least
=======
      pin(inner.current, 0, cut, 0)
      height.value = nothing
>>>>>>> paul/schedulingImprovements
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
<<<<<<< origin/develop
        const back = now ?? natural.current
        if (back == null) {
          height.value = AUTO
          opacity.value = withTiming(1, SHOW)
        } else ease(back, height.value, true)
=======
        opacity.value =
          Platform.OS === 'web' ? timing(1, SHOW) : withPace(1, PHONE_FADE)
        ease(now ?? natural.current!)
>>>>>>> paul/schedulingImprovements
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
      // One that `swaps` was held as tall as before.
      const pulled =
        now < before && !swaps
          ? pulledBack(inner.current as unknown as HTMLElement, before - now)
          : undefined
      pin(inner.current, before, cut)
      pulled?.putBack()
      height.value = before
      if (swaps && now < before) fadedAt.current = Date.now() + HIDE.duration
      ease(now, before)
      return
    }
    if (was?.shown !== true) return
    // With Reduce Motion on, or still, it goes now: this render drew it once
    // more where it stands, out of the page's flow, for its fade over the page
    // (`FADE_OUT`) to start there. Never laid out, it has no height to shrink
    // from.
<<<<<<< origin/develop
    const full = now ?? natural.current
    if (!moving || full == null) {
=======
    const tall = moving ? (now ?? natural.current) : undefined
    if (tall == null) {
>>>>>>> paul/schedulingImprovements
      gone()
      return
    }
    // Still easing, it goes from the height it is drawn at, not its whole one.
    const at = height.value
    const from = at === AUTO ? full : at
    growing.current = false
    sizing.current = false
<<<<<<< origin/develop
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
      : withTiming(least, SIZE, done)
    height.value = held ? paced(sized, ONE_FRAME) : sized
    // Gently, it fades for as long as it shrinks: gone sooner, it would leave
    // its place empty until what is below came up.
    if (held) opacity.value = paced(withTiming(0, SIZE), ONE_FRAME)
    else opacity.value = steady ? steadyTiming(0, GENTLE) : withTiming(0, HIDE)
=======
    natural.current = tall
    // From the height it has reached, should it be growing or easing still.
    if (height.value === AUTO) height.value = tall
    const web = Platform.OS === 'web'
    const end = (done?: boolean): void => {
      'worklet'
      if (done === true) scheduleOnRN(gone)
    }
    if (!web && holdsPage) contentEase?.(nothing - tall, PAGE_HELD_MS)
    height.value = web
      ? timing(0, SIZE, end)
      : withPace(nothing, PHONE_SIZE, end)
    opacity.value = web ? timing(0, HIDE) : withPace(0, PHONE_FADE)
>>>>>>> paul/schedulingImprovements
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
<<<<<<< origin/develop
  const leaving = !shown && !moving ? placeNow(inner.current) : undefined
  // On the web it is drawn once more as it goes, and only then has a fade:
  // Reanimated would play it for one that goes with what holds it, too, in a
  // copy over the page once that has shrunk away.
  // One that leaves at once has none anywhere: the fade would keep what it
  // drew on the screen after it was removed.
  const fadesOut = !moving && !leavesAtOnce && (Platform.OS !== 'web' || !shown)
=======
  if (shown || moving) left.current = undefined
  else left.current ??= placeNow(inner.current)
  const leaving = left.current
>>>>>>> paul/schedulingImprovements
  return (
    <Animated.View
      {...outOfReach}
      testID={testID}
      // Each way of moving alone: Reanimated's own fades would otherwise
      // fight the opacity it eases. A `layout` given while it moves only
      // slides it (it is given in the render that reorders, when its height
      // stands).
      entering={!moving && coming ? FADE_IN : undefined}
<<<<<<< origin/develop
      exiting={fadesOut ? FADE_OUT : undefined}
=======
      // On the web it fades out only as it goes itself: taken away with what
      // holds it, such as a sheet that has closed, it would fade once more
      // over the page.
      exiting={
        moving || !fadesOut || (shown && Platform.OS === 'web')
          ? undefined
          : FADE_OUT
      }
>>>>>>> paul/schedulingImprovements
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
<<<<<<< origin/develop
        leaving,
        leaving != null && under && { zIndex: -1 },
        (moving || Platform.OS !== 'web') && animated,
        // Reanimated draws a new view from the first style it ever had here:
        // for one that first came growing, unseen. Where it only fades, its
        // style names no opacity to take that one's place, and once its fade
        // was over the next commit would hide it. Only then: a debug build
        // warns of an opacity beside `FADE_OUT`.
        firstMoved && !moving && Platform.OS !== 'web' && wholly
=======
        leaving?.style,
        (moving || Platform.OS !== 'web') && animated
>>>>>>> paul/schedulingImprovements
      ]}
    >
      {leaving != null && <Placed view={inner} place={leaving} />}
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
<<<<<<< origin/develop
        <ContentEase.Provider value={tell == null ? undefined : tellInside}>
          {shown ? children : kept.current}
        </ContentEase.Provider>
=======
        <Around.Provider value={retake}>
          {shown ? children : kept.current}
        </Around.Provider>
>>>>>>> paul/schedulingImprovements
      </View>
    </Animated.View>
  )
}

/** One of the items `useLeaving` draws. */
export interface LeavingEntry<T> {
  key: string
  item: T
  /** Still among the items given; off while it goes. */
  shown: boolean
  /** Given after the first items: it comes, rather than standing at once. */
  fresh: boolean
}

/**
 * The items to draw, each in a `Reveal`: those given, in their order, and
 * each one no longer given kept in its place, not shown, until its `Reveal`
 * has gone (`gone`). Items given `atOnce` stand there with none leaving: a
 * drop has already made room for them. The items are a list whose identity
 * changes only with what is in it.
 */
export function useLeaving<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  atOnce = false
): { entries: Array<LeavingEntry<T>>; gone: (key: string) => void } {
  const [given, setGiven] = useState(items)
  const [drawn, setDrawn] = useState<Array<LeavingEntry<T>>>(() =>
    items.map(item => ({ key: keyOf(item), item, shown: true, fresh: false }))
  )
  let entries = drawn
  if (items !== given) {
    entries = atOnce
      ? items.map(item => ({
          key: keyOf(item),
          item,
          shown: true,
          fresh: false
        }))
      : merged(drawn, items, keyOf)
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
  keyOf: (item: T) => string
): Array<LeavingEntry<T>> {
  const keys = new Set(items.map(keyOf))
  const before = new Map(drawn.map(entry => [entry.key, entry]))
  const entry = (item: T): LeavingEntry<T> => {
    const key = keyOf(item)
    return { key, item, shown: true, fresh: before.get(key) == null }
  }
  const result: Array<LeavingEntry<T>> = []
  let next = 0
  for (const old of drawn) {
    if (!keys.has(old.key)) {
      result.push({ ...old, shown: false })
      continue
    }
    while (next < items.length) {
      const item = items[next++]
      result.push(entry(item))
      if (keyOf(item) === old.key) break
    }
  }
  for (; next < items.length; next++) result.push(entry(items[next]))
  return result
}
