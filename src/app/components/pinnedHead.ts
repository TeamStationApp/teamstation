import type React from 'react'
import type { LayoutChangeEvent, View } from 'react-native'
import type Animated from 'react-native-reanimated'
import type { SharedValue } from 'react-native-reanimated'

import type { EaseContent, ShowView, ShrankContent } from './contentEase'
import type { ScreenProps } from './Screen'

type ViewStyleProp = React.ComponentProps<typeof View>['style']
/** A band's style: animated on the phone, empty in the browser. */
type BandStyle = React.ComponentProps<typeof Animated.View>['style']

/**
 * Where a screen's head — a card, and the pills under it — is drawn while the
 * page scrolls, as two numbers.
 *
 * `y` is the scroll offset. `collapse` is how far the head has gone up under
 * the header: never more than `y`, and with no upper limit. A plain scroll
 * from the top keeps the two equal, and then the head is nothing more than a
 * card that scrolls away and pills that stick under the header.
 *
 * They part only when a tab is selected. The selected tab's content is then
 * scrolled to where it should start — a team's schedule, at its next game —
 * without moving the head: `y` jumps and `collapse` stays. From there,
 * scrolling up raises `collapse` exactly as far as the content moved, so the
 * card and pills go up with the rows until the pills pin; scrolling down
 * leaves the head where it is, and shows what is above, until the content is
 * back at its top. That is the whole of the behaviour, and it lives here once
 * so the browser and the phone cannot come to disagree about it.
 *
 * Every function is a worklet: the phone runs them on the animation thread,
 * where the scroll happens, and the browser simply calls them.
 */
export interface HeadState {
  y: number
  collapse: number
}

export const AT_REST: HeadState = { y: 0, collapse: 0 }

/**
 * How close to its end a page counts as at it: fractional offsets and
 * overscroll. One rule for the pinned head's reports and the tails that
 * follow them.
 */
export const AT_END = 2

/** The head after the page has scrolled to `y`. */
export function scrolled(state: HeadState, y: number): HeadState {
  'worklet'
  const up = Math.max(0, y - state.y)
  return { y, collapse: Math.min(state.collapse + up, Math.max(0, y)) }
}

/**
 * The head as it is to be drawn: where the page last scrolled to, or, while
 * Android's keyboard moves the page (up to its focused field, or down as its
 * room closes), where it goes next, which the page's own scroll reports a
 * frame late.
 */
export function leading(state: HeadState, lead: number | undefined): HeadState {
  'worklet'
  return lead == null ? state : scrolled(state, lead)
}

/**
 * Set beside a head's transform while it goes by a lead. It changes nothing
 * to see, but a transform alone goes to the phone by a shorter way than the
 * page's own place, which waits for a commit of React's in progress: with
 * this, the two always go together.
 */
export const IN_STEP = { position: 'relative' } as const

/** The views a transform keeps pinned under the header, while they live. */
const bands = new WeakSet<object>()

/**
 * The ref of a band pinned under the header, for a page that must know what
 * is in one (`inPinnedBand`): on the phone neither the band's layout nor its
 * measured place says where its transform draws it now.
 */
export function pinnedBandRef(node: object | null): void {
  if (node != null) bands.add(node)
}

/** Whether a view, given by its parent, is in a band pinned that way. */
export function inPinnedBand(parent: ParentNode | null): boolean {
  for (let node = parent; node != null; node = node.parentElement)
    if (bands.has(node)) return true
  return false
}

/** A head as the phone has it now (`HeadState`). */
export interface HeadNow {
  y: SharedValue<number>
  collapse: SharedValue<number>
}

/** The cards a head can hold in sight as the page scrolls, while they live. */
const cards = new WeakMap<object, HeadNow>()

/** Tells a page of a head's card, for what is in it (`headAround`). */
export function markCard(node: object, head: HeadNow): void {
  cards.set(node, head)
}

/** The head whose card a view is in, given by the view's parent. */
export function headAround(parent: ParentNode | null): HeadNow | undefined {
  for (let node = parent; node != null; node = node.parentElement) {
    const head = cards.get(node)
    if (head != null) return head
  }
  return undefined
}

/** What is read of a host node, on the phone as in the DOM. */
interface ParentNode {
  parentElement: ParentNode | null
}

/** How far the card is drawn below where the page would put it. */
export function cardOffset(state: HeadState): number {
  'worklet'
  return Math.max(0, state.y - state.collapse)
}

/**
 * How far the pills are drawn below where the page would put it. `pinAt` is
 * how far the page scrolls before the pills meet the header: past it, they
 * stay there.
 */
export function pillsOffset(state: HeadState, pinAt: number): number {
  'worklet'
  return Math.max(0, state.y - Math.min(state.collapse, pinAt))
}

/**
 * The head after a tab is selected: the tab's content is scrolled so that
 * `rowOffset` into it — the schedule's next game, or 0 for the top — starts
 * directly under the pills, wherever the pills are now. The card does not
 * move unless it was already under the header, and then it stays there.
 */
export function anchored(
  state: HeadState,
  rowOffset: number,
  pinAt: number
): HeadState {
  'worklet'
  const y = Math.max(0, rowOffset + Math.min(state.collapse, pinAt))
  return { y, collapse: Math.min(state.collapse, y) }
}

/**
 * The head after a tab is anchored on a row: as `anchored`, but never
 * scrolled past the page's natural end. The schedule opens at its next
 * event, and no further than its last event resting the page's own bottom
 * margin above the nav bar; empty room under it would make it look like the
 * only event, with nothing to scroll back to. `contentBottom` counts that
 * margin, measured from the top of the page.
 */
export function rowAnchored(
  state: HeadState,
  rowOffset: number,
  pinAt: number,
  contentBottom: number,
  viewportHeight: number
): HeadState {
  'worklet'
  const target = anchored(state, rowOffset, pinAt)
  const y = Math.max(0, Math.min(target.y, contentBottom - viewportHeight))
  return { y, collapse: Math.min(target.collapse, y) }
}

/**
 * The space a tab needs after its content so the page can scroll to
 * `target`: nothing when the content is long enough, otherwise exactly the
 * shortfall. `contentBottom` is where the content ends, measured from the
 * top of the page.
 *
 * The target asked for is the pinned one, `rowOffset + pinAt`: enough to
 * hold the anchor, and enough to drag up from it until the pills pin, however
 * short the tab — a finished division, an empty schedule.
 */
export function spacerFor(
  target: number,
  contentBottom: number,
  viewportHeight: number
): number {
  'worklet'
  return Math.max(0, target + viewportHeight - contentBottom)
}

/**
 * How far a pill band has carried the header's glass down over it.
 *
 * `reach` is how far below the header the band's top edge is drawn now: 0
 * once it is pinned. Over the last band-height of its travel the glass grows
 * down from the header's lower edge, `progress` going from 0 to 1, and meets
 * the band's lower edge as the band pins (over less, if the band starts
 * nearer than that); scrolling back shrinks it the same way. A band with
 * something pinned below its pills gives the pills' height: over the whole
 * band's, the pane would lie on the card above it long before it pins. It
 * follows the page exactly, so a slow scroll is a slow grow and a held one
 * holds it, as the card's name does going into the header.
 *
 * Further out than three travels the pane is never shown (`glassCarried`
 * takes the glass from two, and one more keeps a pane the JavaScript
 * thread has not yet heard is let go of over the header), so `reach` stops
 * there: the pane holds still, and the scroll down to it moves nothing that
 * would be laid out again. The numbers are written in each worklet rather
 * than taken from module constants, which a worklet captures as it is
 * made, wherever its declaration is hoisted to.
 */
export function glassGrowth(
  state: HeadState,
  pinAt: number,
  bandHeight: number
): { reach: number; progress: number } {
  'worklet'
  const far = Math.max(0, pinAt - Math.min(state.y, state.collapse))
  // A band that starts nearer the header than its own height grows over the
  // travel it has, so the glass is the header's alone at rest.
  const travel = Math.min(bandHeight, pinAt)
  const progress = travel <= 0 ? 0 : Math.min(1, Math.max(0, 1 - far / travel))
  return { reach: Math.min(far, 3 * Math.max(0, travel)), progress }
}

/**
 * Whether the band carries the header's glass: from a travel (two from the
 * pin) before its pane starts to grow, where the pane, the header's height, lies
 * exactly over the header and the two swap unseen. The phone hears it on the
 * JavaScript thread some frames after the scroll; starting this far out, the
 * swap has landed before the pane has grown at all, up to a band-height of
 * scroll in those frames.
 */
export function glassCarried(
  state: HeadState,
  pinAt: number,
  bandHeight: number
): boolean {
  'worklet'
  const far = Math.max(0, pinAt - Math.min(state.y, state.collapse))
  const travel = Math.min(bandHeight, pinAt)
  return travel > 0 && far < 2 * travel
}

/**
 * Where the band's own opaque page starts below its top while its pane
 * carries the glass: at the pane's lower edge, so the part of the band the
 * pane has not reached yet still hides what lies under it (rows a held band
 * is drawn over).
 */
export function glassFloor(
  growth: { reach: number; progress: number },
  bandHeight: number
): number {
  'worklet'
  return Math.min(
    bandHeight,
    Math.max(0, growth.progress * bandHeight - growth.reach)
  )
}

/** Whether the head is where a plain scroll from the top would put it. */
export function inStep(state: HeadState): boolean {
  'worklet'
  return state.collapse >= state.y
}

/**
 * What a screen tells `usePinnedHead`, shared by the browser and phone
 * implementations — a native twin cannot import its web sibling.
 */
export interface PinnedHeadOptions {
  headerHeight: number
  /** The content has loaded, so a pending anchor may run. */
  ready: boolean
  /** Which tab is showing: a new one is laid out before it is anchored. */
  tab: string
  /** The tab anchors on `nextRow` rather than at its top. */
  anchorOnRow: boolean
  /**
   * What the page always has below the room after the content — on the team
   * screen, the screen's own bottom margin. (The room takes back the column's
   * gap before it, so that gap is not counted.) The room is sized with this
   * counted, so the page stops exactly where the pills pin over the anchored
   * row rather than scrolling it away under them.
   */
  tail: number
  /** Called after every scroll, once the head has moved: the hand-off. */
  onScroll: () => void
  /** Another ref for the card band: the hand-off measures the same box. */
  cardRef?: React.Ref<React.ComponentRef<typeof View>>
  /**
   * Where the page is, for a screen that follows its end: `y` the offset and
   * `end` the page's end without any room kept after the content. The
   * browser calls it on every scroll; the phone only when the page goes from
   * at its end to moved up, or back, or reaches an end that moved.
   */
  onPosition?: (at: { y: number; end: number }) => void
  /**
   * The page follows its end: content that shrinks under it keeps no room
   * for where the page was, and the page goes to the new end instead.
   */
  followEnd?: boolean
  /**
   * Whether the page follows its end right now, read each time the head
   * needs to know. A scroll up stops the following before the screen draws
   * again: content still growing under the page (an at-bat's pitches
   * opening) must not take it back down. Read in place of `followEnd`.
   */
  followsEnd?: () => boolean
  /**
   * Whether the content has just lost all there was to read, asked as
   * `followsEnd` is. No room is then kept for where the page was, which would
   * leave the viewer on an empty page: it comes back with the content's end.
   */
  letsGo?: () => boolean
}

interface Part {
  ref?: React.Ref<React.ComponentRef<typeof View>>
  handleLayout?: (event: LayoutChangeEvent) => void
}

/** What `usePinnedHead` hands back: props for each part of the screen. */
export interface PinnedHead {
  /** For `Screen`. */
  screen: {
    onScroll: ScreenProps['onScroll']
    scrollRef?: ScreenProps['scrollRef']
    /** The phone's: the room the page keeps for Android's keyboard. */
    keyboardRoom?: ScreenProps['keyboardRoom']
    onLayout?: (event: LayoutChangeEvent) => void
  }
  /** The band holding the card, and the band holding the pills. */
  cardBand: Part & {
    style: BandStyle
    /**
     * Told as a box in the card starts to ease its height, which moves the
     * pills and all below them on every frame: the head then measures and
     * sizes the page once, at the end.
     */
    ease?: EaseContent
  }
  /**
   * `glassKey`: the band's key in `pinnedGlass`, where the head reports
   * whether its glass has started to grow (and its scene is the stack's
   * top, which the band tells it through `setTop`). `glassRef` and
   * `glassStyle` are for the pane of glass it grows
   * (`glassGrowth`): the browser writes to the node, the phone animates the
   * style.
   */
  pillBand: Part & {
    style: BandStyle
    glassKey: object
    glassRef?: React.Ref<React.ComponentRef<typeof View>>
    glassStyle?: BandStyle
    /** The band's page below the pane (`glassFloor`): a ref or a style. */
    floorRef?: React.Ref<React.ComponentRef<typeof View>>
    floorStyle?: BandStyle
    /**
     * Called by the band with whether its scene is the stack's top
     * (`useSceneTop`), as it mounts and whenever that changes.
     */
    setTop: (top: boolean) => void
    /**
     * For a band with something pinned below its pills (`PillBand`'s
     * `under`). The phone's: the height that is drawn at in each frame,
     * which its `Reveal` writes (`drawn`), to add to the pills' own for the
     * band's height on the thread that draws it. The browser reads the band
     * as it is laid out.
     */
    underDrawn?: SharedValue<number>
    /**
     * The pills' own layout, over whose height the glass grows however tall
     * the band is. Called with nothing as the band goes, or its page starts
     * to leave.
     */
    handlePillsLayout?: (event: LayoutChangeEvent | undefined) => void
    /** As the content's `ease`, for what opens and closes in the band. */
    ease?: EaseContent
  }
  /**
   * The selected tab's content, and on the schedule its next game and the
   * section holding it (the phone measures the row from its section).
   */
  content: Part & {
    /**
     * Told as a box in the content starts to ease its height, so the head
     * sizes the page for the change once, not on every frame of it. The
     * phone's; the browser reads layout it has just made and needs none.
     */
    ease?: EaseContent
    /**
     * Told as the content has got shorter at once, before it is measured.
     * The browser's; the phone is told ahead of the change, by `ease`.
     */
    shrank?: ShrankContent
    /** Scrolls a view of the content back to the content's start. */
    show?: ShowView
  }
  nextRow: Part
  rowSection: Part
  /**
   * How far the pills are drawn below where the page puts them, in each
   * frame: a view that stands directly under them stays there by moving as
   * far. The phone's; a browser's `position: sticky` needs none.
   */
  pillsShift?: SharedValue<number>
  /** The space after the content. */
  spacer: Part & { style: ViewStyleProp }
  /**
   * Call as a tab is selected, before it is shown. The head holds still, and
   * the new tab is anchored once it has been laid out.
   */
  select: (tab: string) => void
  /**
   * Scroll to the page's end, the room kept for where it was released first,
   * so the end is the content's own. Waits for a pending anchor.
   */
  scrollToEnd: (animated: boolean) => void
  /** Tell `onPosition` where the page is now, as a scroll there would. */
  tellPosition: () => void
}
