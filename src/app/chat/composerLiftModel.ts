import type React from 'react'
import type { LayoutChangeEvent, View } from 'react-native'
import type { SharedValue } from 'react-native-reanimated'

import type { ChatViewportState } from './ChatViewport'
import type { ComposerRide } from './composerRide.native'

/**
 * How near the end of the history a reader still counts as at its end, and
 * so follows the newest message.
 */
export const FOLLOW_THRESHOLD = 48

/** How long after the screen sent a reader to the end its scroll may land. */
export const SENT_MS = 100

/**
 * A finger on the list that has sent no scroll event for this long is held
 * still, or the phone took the drag away without saying so.
 */
export const STILL_MS = 100

export interface ComposerLiftOptions {
  viewport: Pick<
    ChatViewportState,
    | 'attachmentPanelHeight'
    | 'composerBottom'
    | 'contentBottom'
    | 'dockedOverlap'
    | 'floatingKeyboardHeight'
    | 'restBottom'
    | 'returningToKeyboard'
    | 'rideOffset'
    | 'softwareKeyboardOpen'
  >
  /** The band as it was last laid out, and the drawer's share of it. */
  size: { height: number; drawer: number }
  /** The composer draws its attachment drawer in this commit. */
  drawn: boolean
  /** The conversation owns the keyboard (shown, no overlay scene). */
  active: boolean
}

export type BandView = React.ComponentRef<typeof View>

/** Where a `LiftedView` stands off its place, on every frame. */
export interface LiftMotion {
  /** Points down. */
  y?: SharedValue<number>
  opacity?: SharedValue<number>
  /** Tells of each motion that is over, once its last place is drawn. */
  landed?: (listener: () => void) => () => void
  /** Places the view natively, where the app has the module. */
  ride?: ComposerRide
}

export interface ComposerLift {
  /** The composer band's `bottom`. */
  bandBottom: number
  /** The `bottom` of what stands above the composer. */
  controlsBottom: number
  /** The end clearance the history's reader has, drawer or keyboard included. */
  contentBottom: number
  drawerHeight: number
  /** A drawer already closed is still drawn, on its way out. */
  drawerLeaving: boolean
  /** Raises the band and what stands above it. */
  raised: LiftMotion | undefined
  /** The drawer's own travel inside the band. */
  panel: LiftMotion | undefined
  /** The history's cross-fade under Reduce Motion, and its rows' own ease. */
  fade: LiftMotion | undefined
  onBandLayout: (event: LayoutChangeEvent, drawer: number) => void
  /** The field is about to ask for the keyboard while the drawer is drawn. */
  expectKeyboard: () => void
  /** The band's own view, which an iPhone measures in the commit that grows it. */
  bandRef?: React.RefObject<BandView | null>
  /**
   * Runs `ask`, which has the keyboard come, once the history has the room the
   * composer grew by.
   */
  beforeKeyboard: (ask: () => void) => void
  /** Shared values the phone's history list reads (`ChatHistoryKeyboardOptions`). */
  history: unknown
}

const nothing = (): void => {}

/** The web: the composer stands where the viewport puts it. */
export function plainLift(options: ComposerLiftOptions): ComposerLift {
  const { viewport } = options
  return {
    bandBottom: viewport.composerBottom,
    controlsBottom: viewport.contentBottom,
    contentBottom: viewport.contentBottom,
    drawerHeight: viewport.attachmentPanelHeight,
    drawerLeaving: false,
    raised: undefined,
    panel: undefined,
    fade: undefined,
    onBandLayout: nothing,
    expectKeyboard: nothing,
    beforeKeyboard: ask => {
      ask()
    },
    history: undefined
  }
}

/** Where React's own numbers put the field, `half` a gap below its foot. */
export function settledLift(input: {
  rest: number
  composerBottom: number
  half: number
  /** The drawer's share of the band. */
  drawer: number
  drawn: boolean
}): number {
  'worklet'
  const place = input.composerBottom - input.half
  return input.drawn ? place + input.drawer : Math.max(input.rest, place)
}

/**
 * The `bottom` of the band and of what stands above it, before any lift. The
 * drawer hangs below the field, so its height never moves the field.
 */
export function restPlaces(input: {
  controls: number
  drawer: number
  gap: number
}): { band: number; controls: number } {
  'worklet'
  const half = input.gap / 2
  return {
    band: half - input.drawer,
    controls: input.controls + input.gap + half
  }
}

/** How far the band is raised. `edge` is the keyboard's, from the frame's foot. */
export function liftOf(input: {
  following: boolean
  settled: number
  rest: number
  ride: number
  floor: number | null
  edge: number
}): number {
  'worklet'
  if (!input.following) return input.settled
  return input.floor == null
    ? input.rest + input.ride
    : Math.max(input.floor, input.edge)
}

/** How far above the frame's foot the history ends. */
export function endOf(controls: number, gap: number, lift: number): number {
  'worklet'
  return controls + gap + gap / 2 + lift
}

/**
 * Where a released floor eases down to, or undefined when the keyboard
 * already holds the field there and the floor can go at once.
 */
export function releaseOf(floor: number, keyboard: number): number | undefined {
  'worklet'
  return floor <= keyboard + 0.5 ? undefined : keyboard
}

/** The offset that leaves a reader `distance` from the end of the history. */
export function scrollOf(input: {
  content: number
  viewport: number
  end: number
  distance: number
}): number {
  'worklet'
  return Math.max(
    0,
    input.content - input.viewport + input.end - input.distance
  )
}

/** The list as the phone last told of it. */
interface ListPlace {
  content: number
  viewport: number
  offset: number
}

/** keyboard-controller's own test of a reader it keeps at the end. */
export function atEndOf(list: ListPlace): boolean {
  'worklet'
  return (
    list.content > 0 &&
    list.viewport > 0 &&
    list.offset + list.viewport >= list.content - 20
  )
}

/**
 * How far the list scrolls for each point the lift goes from one place to
 * another: all of it for a reader at the end, nothing for anyone else, and in
 * between where a short history runs out of room.
 */
export function shareOf(
  list: ListPlace & { base: number },
  from: number,
  to: number
): number {
  'worklet'
  if (!atEndOf(list)) return 0
  const last = Math.max(0, list.content - list.viewport + list.base + to)
  const target = Math.min(Math.max(0, list.offset + to - from), last)
  // A keyboard may have the list further up than this already.
  return Math.max(0, (target - list.offset) / (to - from))
}

/** The keyboard frame that matches what React knows of the keyboard. */
export function seedOf(input: {
  open: boolean
  drawn: boolean
  composerBottom: number
  half: number
  /** The part of the keyboard below the conversation's frame. */
  under: number
}): { height: number; progress: number } {
  'worklet'
  return input.open && !input.drawn
    ? { height: input.composerBottom - input.half + input.under, progress: 1 }
    : { height: 0, progress: 0 }
}

/** The keyboard's frames and React disagree on whether it raises the field. */
export function strayed(ride: number, raised: number): boolean {
  'worklet'
  return Math.min(ride, raised) === 0 && Math.max(ride, raised) > 8
}

/**
 * A keyboard this tall is the one known to float. Only its height is told
 * where the field moves, rounded to a 32-bit float on the way.
 */
export function floatsAt(
  floating: number | undefined,
  height: number
): boolean {
  'worklet'
  return floating != null && Math.abs(height - floating) < 0.5
}
