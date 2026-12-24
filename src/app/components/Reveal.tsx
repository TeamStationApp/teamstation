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
  type ViewProps,
  type ViewStyle
} from 'react-native'
import Animated, {
  type BaseAnimationBuilder,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import { ContentEase, type EaseContent } from './contentEase'
import { START_FRAMES, useDrawnStart } from './drawnStart'
import { clippingOn, leastHeightOn } from './Expanding'
import { FADE_IN_MS, standsAtOnce } from './InPlaceFade'
import { useLeavingCopy } from './leavingCopy'
import {
  FIRST_STEPS,
  ONE_FRAME,
  paced as byFrames,
  standStill
} from './pacedMotion'
import {
  afterDrawn,
  EASE_OUT,
  FADE_EASE,
  FADE_IN,
  FADE_OUT,
  settleFades,
  SHOW_MOTION,
  SIZE_MOTION,
  withFirstFrameTiming,
  withPacedTiming
} from './presenceMotion'
import { holdScrollThisRender, pulledBack } from './scrollAnchoring'
import { easeInOutCubic, steadyTiming } from './stateMotion'
import { useMotionPreference } from './useMotionPreference'
import { withLeaving } from './withLeaving'

/**
 * Whether what changes in this render is out of sight, so every `Reveal` under
 * it takes its new place, height or absence at once, playing nothing.
 */
export const RevealAtRest = createContext(false)

/** The same for a motion made without a `Reveal`. */
export function useRevealAtRest(): boolean {
  return useContext(RevealAtRest)
}

/**
 * Whether what is drawn under it has yet to change (`still`), so that every
 * view that eases is a plain one there, laid out the same: a phone draws a
 * row's dozen of those slowly while a list is flung. It is `woken` for its
 * first change, drawn as it stands by the views that then ease it.
 */
export type RowLife = 'still' | 'woken' | undefined
export const RevealLife = createContext<RowLife>(undefined)

export function useStill(): boolean {
  return useContext(RevealLife) === 'still'
}

/** The height of a view that stands at its children's own. */
export const AUTO = -1

/** What a `Reveal` is on its way to when that is no height: out, or nothing. */
const LEAVES = -2
const NOWHERE = -3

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

/**
 * What a box on show that `swaps` grows in, and on the web one that `resizes`
 * too: as long as a new card in it fades in (`InPlaceFade`), so that it
 * uncovers none of it already drawn at full strength.
 */
const GROW = { ...SIZE_MOTION, duration: FADE_IN_MS }
/**
 * `gentle`'s own: slow at both ends, and long enough that a phone which shows
 * none of the first frames, still drawing the block, has missed only its first
 * few points.
 */
const GENTLE = { duration: 320, easing: easeInOutCubic }
/** The least a page is held for one that goes; it is held until its ease ends. */
const PAGE_HELD_MS = SIZE_MOTION.duration + 180
// As long as it takes to open, and slower to start: what sits at its foot is
// still faint as the box uncovers it, never drawn whole in one frame.
// The motion picks itself from the viewer's setting (`useMotionPreference`),
// so Reanimated's own reading of it must not skip the motion as well.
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

/** `brisk`'s own, the times and the curve of what a chat moves beside it. */
const BRISK_SIZE = { ...SIZE_MOTION, easing: EASE_OUT }
/**
 * The same, sent further on its way: an ease begun anew stands still for its
 * first frame, while what moves beside it goes on, so it begins a frame in.
 */
const FURTHER = {
  ...BRISK_SIZE,
  easing: (progress: number): number => {
    'worklet'
    return EASE_OUT(progress + 1 / 13)
  }
}
const BRISK_SHOW = { ...BRISK_SIZE, duration: 160 }
const BRISK_HIDE = { ...BRISK_SIZE, duration: 120 }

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
  // To the fraction of a pixel, which `offsetWidth` rounds: words as wide as
  // their box would wrap in a narrower one.
  const width = Number.parseFloat(getComputedStyle(box).width)
  return {
    top: box.offsetTop,
    scrolled: scrolledBy(box),
    style: {
      position: 'absolute',
      top: box.offsetTop,
      left: box.offsetLeft,
      width: Number.isNaN(width)
        ? Math.max(box.offsetWidth, box.getBoundingClientRect().width)
        : width,
      marginTop: 0,
      marginBottom: 0,
      height: 0,
      overflow: 'hidden'
    }
  }
}

/** The longest a fade in is waited for to start. */
const UNSTARTED_MS = 400

/** Only the browser knows it, so React Native's types do not. */
const UNSTARTED: ViewStyle & { visibility: string } = { visibility: 'hidden' }

/** Where on the screen a box was painted, before the render that takes it. */
interface Painted {
  box: HTMLElement
  top: number
  left: number
}

/** On the web, where the box around a view stands on the screen now. */
function paintedNow(
  view: React.ComponentRef<typeof View> | null
): Painted | undefined {
  const box = (view as unknown as HTMLElement | null)?.parentElement
  if (box == null) return undefined
  const { top, left } = box.getBoundingClientRect()
  return { box, top, left }
}

/**
 * Puts Reanimated's stand-in for a box that has just gone back where the box
 * was painted: in a column or card that is centred, what holds them both has
 * moved since, and would carry it along as it fades.
 */
function standWhere({ box, top, left }: Painted): void {
  const { dummyClone: copy } = box as { dummyClone?: HTMLElement }
  const parent = copy?.offsetParent
  if (copy == null || parent == null) return
  const at = parent.getBoundingClientRect()
  // Both worked out before either is written: a read after a write would have
  // the browser lay the page out again.
  const down = top - at.top - parent.clientTop + parent.scrollTop
  const along = left - at.left - parent.clientLeft + parent.scrollLeft
  copy.style.top = `${down}px`
  copy.style.left = `${along}px`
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
  place
}: {
  view: React.RefObject<React.ComponentRef<typeof View> | null>
  place: Place
}): null {
  useLayoutEffect(() => {
    const box = (view.current as unknown as HTMLElement).parentElement!
    // Reading it lays the page out at its new height, without this box.
    const top = place.top + scrolledBy(box) - place.scrolled
    box.style.top = `${top}px`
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

/** On the web, takes back what drew the box around a view (`pin`). */
function release(view: React.ComponentRef<typeof View> | null): void {
  if (Platform.OS !== 'web') return
  const box = (view as unknown as HTMLElement | null)?.parentElement
  if (box == null) return
  box.style.height = ''
  box.style.overflow = ''
  box.style.opacity = ''
}

/**
 * On the web, has each fade in part way in a view on its way out stay as faint
 * as it is, once `settleFades` has ended it. `brighten` takes that back.
 */
function dim(view: React.ComponentRef<typeof View> | null): void {
  if (Platform.OS !== 'web') return
  const node = view as unknown as HTMLElement | null
  for (const held of node?.querySelectorAll<HTMLElement>('[style]') ?? []) {
    if (held.style.animationName === '') continue
    const seen = getComputedStyle(held).opacity
    if (Number(seen) >= 1) continue
    held.dataset.faint = ''
    held.style.opacity = seen
  }
}

/** On the web, takes back what `dim` left faint: it stays after all. */
function brighten(view: React.ComponentRef<typeof View> | null): void {
  if (Platform.OS !== 'web') return
  const node = view as unknown as HTMLElement | null
  for (const held of node?.querySelectorAll<HTMLElement>('[data-faint]') ??
    []) {
    delete held.dataset.faint
    held.style.opacity = ''
  }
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
 * Reanimated starts its fade in, and no longer. A render before then (its
 * parent's, as what it replaces goes) would otherwise show it whole for a
 * moment; and Reanimated shows it again only once the page hears that the fade
 * has started, which on a page slow to draw is when most of it has played
 * unseen.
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
   * There is glass in it, such as a tab strip's pill: on iOS it comes at full
   * strength (`standsAtOnce`), still growing from nothing unless it is
   * `still`. It fades out as any other.
   */
  glass?: boolean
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
   * (`useReorderedRows`), which slides it while it moves. A `brisk` one takes
   * it only while it fades.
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
   * For a chat's history and composer, where the scroll offset, the bubbles
   * and the band move by timings of their own beside it (`chatMotion.ts`): it
   * keeps their curve and their clock, so that they go as one. On Android it
   * begins once the render that asks for it is drawn (`afterDrawn`).
   */
  brisk?: boolean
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
  waitsForSwap?: boolean
  /**
   * On the phones, has the pinned head it stands under (`ContentEase`) hold a
   * page at its end until it has all gone, however long a phone slow to draw
   * takes: pulled back as the page shortens, it would be put back only later,
   * in steps.
   */
  holdsPage?: boolean
  /**
   * One of many a heavy render moves at once, as a table's rows: on the web,
   * its ease waits for the page to draw it (`withPacedTiming`), and on the
   * phones it comes and goes paced by the frames drawn, starting at once.
   */
  paced?: boolean
  /**
   * Off for one that goes only with what holds it, which fades out whole: a
   * fade of its own, with Reduce Motion on, would take it out of that.
   */
  fadesOut?: boolean
  /**
   * Given, the height it draws in each frame is in this value: 0 while it is
   * gone, and `AUTO` where only the layout knows it. For what has to end
   * where it does on the UI thread, in the same frame (the pill band's glass).
   * It then stands at its children's height in pixels, with no room left
   * around them. Give it one that starts at 0.
   */
  drawn?: SharedValue<number>
  /** Once it has gone, after `shown` turned off. */
  onGone?: () => void
  /** Once a `brisk` one has grown to its whole height, not only faded in. */
  onShown?: () => void
  /** Given a function that answers how much of its height it has still to lose. */
  toLose?: React.Ref<ToLose>
  /** The children's own look: padding and gaps. */
  style?: StyleProp<ViewStyle>
  /**
   * Its own place among its siblings, for a box that shares a row with
   * others: how it grows, and how narrow it may be.
   */
  boxStyle?: StyleProp<ViewStyle>
  /**
   * On while a press between its children goes to what it lies over. Not a
   * style: an animated view copies its own, and a browser drops a copied
   * `box-none`.
   */
  letsThrough?: boolean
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
 * it first comes. Under a `RevealLife` that is `still` it is a plain view, and
 * under `RevealAtRest` it plays nothing.
 */
export function Reveal(props: RevealProps): React.ReactElement | null {
  const { shown = true, appear = false, onGone } = props
  const plain = useStill()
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
  if (plain) return <PlainReveal {...props} />
  return <MovingReveal {...props} appear={appear || !stood} />
}

/** A `Reveal` in what has yet to change. */
function PlainReveal({
  shown = true,
  gapBefore = 0,
  gapAfter = 0,
  style,
  boxStyle,
  testID,
  children
}: Pick<
  RevealProps,
  | 'shown'
  | 'gapBefore'
  | 'gapAfter'
  | 'style'
  | 'boxStyle'
  | 'testID'
  | 'children'
>): React.ReactElement | null {
  if (!shown) return null
  // Nothing of its own to lay out or be found by: no view at all.
  if (
    gapBefore === 0 &&
    gapAfter === 0 &&
    style == null &&
    boxStyle == null &&
    testID == null
  )
    return <>{children}</>
  return (
    <View
      testID={testID}
      style={[boxStyle, { marginTop: -gapBefore, marginBottom: -gapAfter }]}
    >
      <View style={[{ paddingTop: gapBefore, paddingBottom: gapAfter }, style]}>
        {children}
      </View>
    </View>
  )
}

/** A `Reveal` from when it is first shown. */
function MovingReveal({
  shown = true,
  appear = false,
  still = false,
  glass = false,
  eases = false,
  resizes = false,
  gentle = false,
  waits = false,
  brisk = false,
  leavesAtOnce = false,
  swaps = false,
  waitsForSwap = false,
  holdsPage = false,
  paced = false,
  fadesOut = true,
  gapBefore = 0,
  gapAfter = 0,
  layout,
  under = false,
  drawn: told,
  onGone,
  onShown,
  toLose,
  style,
  boxStyle,
  letsThrough = false,
  testID,
  children
}: RevealProps): React.ReactElement | null {
  const reduced = useMotionPreference(true)
  const rest = useRevealAtRest()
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
  const autoAtRest = Platform.OS === 'web' || (!resizes && told == null)
  const steady = gentle && Platform.OS !== 'web'
  const room = autoAtRest || told != null ? 0 : ROOM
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
  const drawn = shown || (!out && !atOnce && !rest)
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
  const comes =
    drawn && last.current?.drawn !== true && (last.current != null || appear)
  const coming = comes && !rest
  // On the web Reanimated hides a view that fades in only in its first draw:
  // drawn again before the fade starts, it would show whole for a frame. It
  // stays hidden here till then; the frame that starts the fade shows it
  // (`hideUntilFade`).
  const hiddenUntil = useRef(0)
  if (Platform.OS === 'web' && !moving && coming)
    hiddenUntil.current = performance.now() + UNSTARTED_MS
  const unstarted = shown && !moving && performance.now() < hiddenUntil.current
  const inner = useRef<React.ComponentRef<typeof View>>(null)
  const outOfReach = useLeavingCopy(!shown)
  // Its children's height as last laid out; none before they have been.
  const natural = useRef<number | undefined>(undefined)
  // The height it eases to.
  const target = useRef<number | undefined>(undefined)
  // Whether it waits for its children's layout to grow to.
  const growing = useRef(false)
  // On the web, going while it only fades: its place as it last stood on show.
  const stood = useRef<Place>(undefined)
  // Whether it eases a change of its children's height made in a render,
  // rather than growing from nothing, or shrinking.
  const sizing = useRef(false)
  // On the phones, whether a box of a height in pixels (`resizes`) is known to
  // stand at its children's, no ease of its own under way.
  const standing = useRef(false)
  const own = useSharedValue(appear && moving && !rest ? least : AUTO)
  const height = told ?? own
  useImperativeHandle(
    toLose,
    () => () => {
      const at = height.value
      if (at === AUTO || !movingNow.current) return 0
      return at - (showing.current ? (natural.current ?? at) : least)
    },
    [height, least]
  )
  // How it is drawn as it comes, before any fade in.
  const whole = standsAtOnce(glass)
  const faint = whole ? 1 : 0
  const opacity = useSharedValue(appear && moving && !rest ? faint : 1)
  // On the phones its style stays on while it only fades, as tall as its
  // children: Reanimated keeps drawing what it last gave a view it no longer
  // styles. Its height and opacity are put back first, and a frame later the
  // style leaves the opacity to Reanimated's own fade (`FADE_OUT`). On the
  // web the style is on only while moving, so it never only fades there.
  const fades = useSharedValue(Platform.OS !== 'web' && !moving)
  const fading = useRef(!moving)
  // Whether the first style it ever had here names an opacity.
  const [firstMoved] = useState(moving)
  // At a height in pixels it clips as `Expanding` does, never quite at none, so
  // that on the phones what grows from nothing has its own height from the
  // first, a text's too. With `swaps`, on the web, it holds nothing sticky.
  const { overflow } = clippingOn(Platform.OS)
  const cut = Platform.OS === 'web' && swaps ? CLIP : overflow
  const thinnest = leastHeightOn(Platform.OS)
  const animated = useAnimatedStyle(() =>
    fades.value
      ? { height: 'auto', overflow: 'visible' }
      : height.value === AUTO
        ? { opacity: opacity.value, height: 'auto', overflow: 'visible' }
        : {
            opacity: opacity.value,
            height: Math.max(height.value, thinnest),
            overflow: cut
          }
  )
  const gone = useCallback(() => {
    setOut(true)
    ended.current?.()
  }, [])
  // Taken off the page as it stands (its place has changed): it draws nothing.
  useLayoutEffect(
    () => () => {
      if (told != null) told.value = 0
    },
    [told]
  )
  const tell = useContext(ContentEase)
  // Lets go of the page it holds as it goes (`holdsPage`).
  const letGo = useRef<(() => void) | undefined>(undefined)
  // Removed on its way, no end of its ease says so.
  useEffect(() => () => letGo.current?.(), [])
  const held = waits && Platform.OS !== 'web'
  // On the phones, plays no more than a frame's time in each frame drawn, for
  // one that comes in a render which holds up the thread that draws it.
  const framed = (waits || paced) && Platform.OS !== 'web'
  const pace = useCallback(
    (given: number): number =>
      framed
        ? // One that `waits` starts once its render has been drawn.
          byFrames(given, ONE_FRAME, waits ? undefined : FIRST_STEPS)
        : given,
    [framed, waits]
  )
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
  const tellInside = useCallback<EaseContent>(
    (change, ms, holds) => {
      if (height.value === AUTO) return tell?.(change, ms, holds)
      if (!showing.current) return undefined
      followsUntil.current = Date.now() + ms + SIZE_MOTION.duration
      return tell?.(change, ms + SIZE_MOTION.duration, holds)
    },
    [height, tell]
  )
  const grown = useRef(onShown)
  grown.current = onShown
  const tellShown = useCallback(() => {
    if (showing.current) grown.current?.()
  }, [])
  // The height a `brisk` one was last sent to, where its motions run.
  const aim = useSharedValue(NOWHERE)
  // A `brisk` one's ease. Made in the render that draws it (`drawing`), it
  // begins with what goes in that render, so that neither stands whole beside
  // the other.
  const easeBriskly = useCallback(
    (to: number, shows: boolean, further: boolean, drawing: boolean) => {
      aim.value = to
      const size = (): void => {
        'worklet'
        height.value = withTiming(to, further ? FURTHER : BRISK_SIZE, done => {
          if (done === true && autoAtRest) height.value = AUTO
          if (done === true && shows) scheduleOnRN(tellShown)
        })
      }
      const show = (): void => {
        'worklet'
        opacity.value = withTiming(1, BRISK_SHOW)
      }
      if (!drawing) {
        size()
        if (shows) show()
        return
      }
      afterDrawn(() => {
        'worklet'
        return aim.value === to
      }, size)
      // Whatever height it is sent to by then, for that may be corrected before
      // this render is drawn: only going, or standing at rest, overtakes it.
      if (shows)
        afterDrawn(() => {
          'worklet'
          return aim.value >= 0
        }, show)
    },
    [height, opacity, aim, autoAtRest, tellShown]
  )
  // Eases to a height: from `from` as a change of its own starts, or else from
  // where it is, to one its children took. Coming, or back again, it fades in
  // with it (`shows`). `following` its children, perhaps on every frame, it
  // starts at once: from the first frame drawn, it would never get past its
  // start.
  // With `swaps`, when the old card will have faded, for it to shrink from;
  // with `waitsForSwap`, for it to grow from.
  const fadedAt = useRef(0)
  const ease = useCallback(
    (
      to: number,
      from?: number,
      shows = false,
      following = false,
      drawing = false
    ) => {
      target.current = to
      standing.current = false
      if (brisk) {
        if (from != null || Date.now() >= followsUntil.current)
          tell?.(to - (from ?? height.value), SIZE_MOTION.duration)
        easeBriskly(
          to,
          shows,
          // One that eased a render's change has just been moved along.
          following && !sizing.current && Platform.OS === 'web',
          drawing
        )
        return
      }
      // A move that still waits goes to the last height asked for.
      if (from == null && waiting.current) return
      const begin = (): void => {
        const end = target.current ?? to
        const gently = steady && from != null
        // To a shorter card, only once the old one has faded.
        const wait =
          waitsForSwap || end < height.value
            ? Math.max(0, fadedAt.current - Date.now())
            : 0
        // One that comes fades in whole, as long as another goes: the two then
        // move what is under them one way.
        const grows =
          !held &&
          (swaps || (Platform.OS === 'web' && resizes)) &&
          sizing.current &&
          end > height.value
        const size = grows ? GROW : SIZE_MOTION
        if (from != null || Date.now() >= followsUntil.current)
          tell?.(
            end - (from ?? height.value),
            wait + (gently ? GENTLE : size).duration
          )
        const done = (finished?: boolean): void => {
          'worklet'
          if (finished === true && autoAtRest) height.value = AUTO
        }
        const timed = (following || wait > 0) && !paced ? withTiming : timing
        const sized = gently
          ? steadyTiming(end, GENTLE, done)
          : timed(end, size, done)
        const easing = pace(sized)
        height.value =
          wait > 0 ? withDelay(wait, easing, ReduceMotion.Never) : easing
        if (!shows) return
        const show = pace(
          held
            ? withTiming(1, SIZE_MOTION)
            : steady
              ? steadyTiming(1, SHOW)
              : timing(1, SHOW)
        )
        opacity.value =
          waitsForSwap && wait > 0
            ? withDelay(wait, show, ReduceMotion.Never)
            : show
      }
      if (from == null) begin()
      else move(begin)
    },
    [
      height,
      opacity,
      autoAtRest,
      brisk,
      easeBriskly,
      held,
      move,
      pace,
      paced,
      resizes,
      steady,
      swaps,
      tell,
      timing,
      waitsForSwap
    ]
  )
  const around = useContext(Around)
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
  // ease begun again at each frame of that one would hardly move. A `brisk`
  // one eases to it all the same: a bubble's words can take a new height in
  // one step, as its lane comes to its lasting width.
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
        !brisk &&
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
        pin(inner.current, at, cut)
        height.value = at
        if (Platform.OS === 'web') around?.()
        ease(next, undefined, false, true)
        return
      }
      if (Math.abs((target.current ?? next) - next) >= 1)
        ease(next, undefined, false, true)
    },
    [around, ease, height, autoAtRest, brisk, cut]
  )
  const grow = useCallback(
    (to: number, drawing = false) => {
      growing.current = false
      sizing.current = false
      natural.current = to
      if (waitsForSwap) fadedAt.current = Date.now() + HIDE.duration
      ease(to, least, true, false, drawing)
    },
    [ease, least, waitsForSwap]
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

  // Where it was painted, once it goes by a fade.
  const went = useRef<Painted | undefined>(undefined)
  // Whether its host is still to hear that it has gone.
  const owed = useRef(false)
  const leave = useCallback(() => {
    owed.current = true
    setOut(true)
  }, [])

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
    // Standing there as it is first drawn, it is as tall as its layout.
    const stands = told != null && was == null && shown && !coming
    if (stands) height.value = AUTO
    if (!drawn) {
      // On the phones the render that brings it is drawn as these stand by
      // then: from nothing, rather than whole for a frame.
      if (moving && Platform.OS !== 'web') {
        start.drop()
        waiting.current = false
        height.value = least
        opacity.value = faint
      }
      if (told != null) told.value = 0
      if (went.current != null) standWhere(went.current)
      went.current = undefined
      // Told only now: a host that takes it away as it hears would leave
      // nothing to put in place.
      if (owed.current) {
        owed.current = false
        ended.current?.()
        return
      }
      // Gone at once, it has gone.
      if (was?.drawn === true && !out) gone()
      return
    }
    owed.current = false
    if (brisk && shown && was?.shown === false) brighten(inner.current)
    const now = heightNow(inner.current)
    // Measured: as tall as its children again, unless it eases from there.
    if (heldBox.current != null) heldBox.current.style.height = 'auto'
    heldBox.current = null
    if (shown && rest && moving) {
      // Out of sight: whatever it was on its way to, it is there.
      const same =
        !comes &&
        !growing.current &&
        was?.shown === true &&
        now === natural.current &&
        (Platform.OS !== 'web' || height.value === AUTO)
      if (same) return
      start.drop()
      waiting.current = false
      growing.current = false
      sizing.current = false
      aim.value = NOWHERE
      if (now != null) natural.current = now
      opacity.value = 1
      if (autoAtRest) {
        target.current = undefined
        height.value = AUTO
        release(inner.current)
      } else if (now != null) {
        target.current = now
        height.value = now
      }
      return
    }
    if (shown && coming) {
      // With Reduce Motion on, or still, it fades in (`FADE_IN`, `Inside`).
      if (!moving) {
        if (told != null) height.value = AUTO
        hideUntilFade(inner.current)
        return
      }
      growing.current = true
      pin(inner.current, 0, cut, 0)
      height.value = least
      opacity.value = faint
      if (now != null) grow(now, true)
      return
    }
    if (shown) {
      if (!moving) {
        if (now != null) natural.current = now
        // As tall as its children while it only fades, should it move again.
        // The web drops its style in this render, which leaves the box as it
        // was last drawn, perhaps part way.
        if (target.current != null) {
          target.current = undefined
          aim.value = NOWHERE
          height.value = AUTO
          release(inner.current)
        }
        return
      }
      // Still waiting to grow: its height may have come with this render.
      if (growing.current) {
        if (now != null) grow(now, true)
        return
      }
      if (was?.shown === false) {
        // On again while it was going: back to its height.
        sizing.current = false
        const back = now ?? natural.current
        if (back == null) {
          height.value = AUTO
          opacity.value = timing(1, SHOW)
        } else ease(back, height.value, true)
        return
      }
      if (now == null) return
      const before = natural.current
      natural.current = now
      // On the phones what the shared value was just given is not read back
      // yet: there the height it was sent to says that it stands or eases.
      if (
        !stands &&
        (autoAtRest ? height.value !== AUTO : target.current != null)
      ) {
        // Its children changed size while it eased, or, on the phones, while
        // it stood at their height: it eases to their new one.
        if (Math.abs((target.current ?? now) - now) >= 1) {
          if (!autoAtRest) sizing.current = true
          ease(now, undefined, false, false, true)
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
    const full = now ?? natural.current
    if (!moving || full == null) {
      if (brisk) dim(inner.current)
      settleFades(
        (inner.current as unknown as HTMLElement | null)?.parentElement
      )
      leave()
      return
    }
    // Still easing, it goes from the height it is drawn at, not its whole one.
    // (A phone does not read back at once whether it is: a `brisk` one, which
    // is often sent on in the frame it was given a height, asks only the web.)
    const at = brisk && Platform.OS !== 'web' ? AUTO : height.value
    const from = at === AUTO ? full : at
    growing.current = false
    sizing.current = false
    natural.current = full
    height.value = from
    // A coming that still waits gives way to it.
    start.drop()
    waiting.current = false
    const holds = holdsPage && Platform.OS !== 'web'
    const letPageGo =
      from > least
        ? tell?.(
            least - from,
            holds
              ? PAGE_HELD_MS
              : steady
                ? GENTLE.duration
                : SIZE_MOTION.duration,
            holds
          )
        : undefined
    letGo.current = letPageGo
    const done = (finished?: boolean): void => {
      'worklet'
      if (finished === true) scheduleOnRN(gone)
      // On again before it had gone, too.
      if (letPageGo != null) scheduleOnRN(letPageGo)
    }
    if (brisk) {
      aim.value = LEAVES
      afterDrawn(
        () => {
          'worklet'
          return aim.value === LEAVES
        },
        () => {
          'worklet'
          height.value = withTiming(least, BRISK_SIZE, done)
          opacity.value = withTiming(0, BRISK_HIDE)
        }
      )
      return
    }
    const sized = steady
      ? steadyTiming(least, GENTLE, done)
      : timing(least, SIZE_MOTION, done)
    height.value = pace(sized)
    // Gently, it fades for as long as it shrinks: gone sooner, it would leave
    // its place empty until what is below came up.
    opacity.value = pace(
      held
        ? withTiming(0, SIZE_MOTION)
        : steady
          ? steadyTiming(0, GENTLE)
          : timing(0, HIDE)
    )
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
  else stood.current ??= placeNow(inner.current)
  const leaving = stood.current
  if (leaving != null) went.current ??= paintedNow(inner.current)
  // On the web it is drawn once more as it goes, and only then has a fade:
  // Reanimated would play it for one that goes with what holds it, too, in a
  // copy over the page once that has shrunk away.
  // One that leaves at once has none anywhere: the fade would keep what it
  // drew on the screen after it was removed.
  // Nor has one out of sight.
  const exits =
    !moving &&
    fadesOut &&
    !leavesAtOnce &&
    !rest &&
    (Platform.OS !== 'web' || !shown)
  const fadesIn = !moving && coming && !whole
  return (
    <Animated.View
      {...outOfReach}
      testID={testID}
      pointerEvents={letsThrough && shown ? 'box-none' : undefined}
      // Each way of moving alone: Reanimated's own fades would otherwise
      // fight the opacity it eases. A `layout` given while it moves only
      // slides it (it is given in the render that reorders, when its height
      // stands).
      entering={Platform.OS === 'web' && fadesIn ? FADE_IN : undefined}
      exiting={exits ? FADE_OUT : undefined}
      layout={brisk && moving ? undefined : layout}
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
        leaving != null && under && { zIndex: -1 },
        unstarted && UNSTARTED,
        (moving || Platform.OS !== 'web') && animated,
        // Reanimated draws a new view from the first style it ever had here:
        // for one that first came growing, unseen. Where it only fades, its
        // style names no opacity to take that one's place, and once its fade
        // was over the next commit would hide it. Only then: a debug build
        // warns of an opacity beside `FADE_OUT`.
        firstMoved && !moving && Platform.OS !== 'web' && wholly
      ]}
    >
      {leaving != null && <Placed view={inner} place={leaving} />}
      <Inside
        view={inner}
        fadesIn={Platform.OS !== 'web' && fadesIn}
        style={[
          {
            paddingTop: gapBefore + room,
            paddingBottom: gapAfter + room
          },
          // Not given where there is none (on the web): written on the view
          // itself, it would win over the padding `style` gives.
          room > 0 && { paddingHorizontal: room },
          (room > 0 || letsThrough) && through,
          style
        ]}
        onLayout={still || watches ? undefined : onLayout}
      >
        <ContentEase.Provider value={tell == null ? undefined : tellInside}>
          <Around.Provider value={retake}>
            {shown ? children : kept.current}
          </Around.Provider>
        </ContentEase.Provider>
      </Inside>
    </Animated.View>
  )
}

type InsideProps = ViewProps & {
  view: React.RefObject<React.ComponentRef<typeof View> | null>
}

/**
 * The children's own view. On the phones it fades them in itself: a view
 * Reanimated's `entering` fades is there whole for the frame before that
 * starts, on an iPhone too. `fadesIn` counts only as it is first drawn: a view
 * that did not fade in then never does, and is a plain one.
 */
function Inside({
  view,
  fadesIn,
  ...rest
}: InsideProps & { fadesIn: boolean }): React.ReactElement {
  const [fades] = useState(fadesIn)
  return fades ? (
    <FadingInside view={view} {...rest} />
  ) : (
    <View ref={view} {...rest} />
  )
}

/** Apart, so the plain view of most `Reveal`s makes no animated style. */
function FadingInside({
  view,
  style,
  ...rest
}: InsideProps): React.ReactElement {
  const opacity = useSharedValue(0)
  useLayoutEffect(() => {
    opacity.value = withTiming(1, SHOW_MOTION)
  }, [opacity])
  const faded = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return <Animated.View ref={view} style={[style, faded]} {...rest} />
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
 * changes only with what is in it. Items of `before`, first drawn elsewhere,
 * go too.
 */
export function useLeaving<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  atOnce = false,
  before: readonly T[] = items
): { entries: Array<LeavingEntry<T>>; gone: (key: string) => void } {
  const [given, setGiven] = useState(items)
  const [drawn, setDrawn] = useState<Array<LeavingEntry<T>>>(() => {
    const standing = before.map(item => ({
      key: keyOf(item),
      item,
      shown: true,
      fresh: false
    }))
    return before === items ? standing : merged(standing, items, keyOf)
  })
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
  const before = new Set(drawn.map(entry => entry.key))
  const given = items.map(item => {
    const key = keyOf(item)
    return { key, item, shown: true, fresh: !before.has(key) }
  })
  const keys = new Set(given.map(entry => entry.key))
  return withLeaving(drawn, given, entry => entry.key).map(entry =>
    keys.has(entry.key) ? entry : { ...entry, shown: false }
  )
}
