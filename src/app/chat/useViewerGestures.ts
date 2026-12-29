import {
  useCompetingGestures,
  usePanGesture,
  usePinchGesture,
  useSimultaneousGestures,
  useTapGesture
} from 'react-native-gesture-handler'
import {
  cancelAnimation,
  type SharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { eased } from './chatMotion'
import {
  closes,
  heldWithin,
  type Place,
  TAP_ZOOM,
  zoomedAbout,
  zoomOf
} from './viewerGestureModel'

/** How long what is let go takes back to its place. */
const BACK_MS = 200
/** Each half of a change that Reduce Motion fades. */
const HALF_MS = 75
/** How long a flung photo is on its way, in seconds of its speed. */
const FLING_S = 0.12

/** Where the photo on show is, and what the fingers have made of it. */
export interface PhotoGrip {
  /** Its size over the fitted one, and its centre from where that rests. */
  zoom: SharedValue<number>
  panX: SharedValue<number>
  panY: SharedValue<number>
  /** What it is on its way to: a phone reads its own ease part way. */
  aim: SharedValue<number>
  /** How far a finger has swiped it. */
  dragX: SharedValue<number>
  dragY: SharedValue<number>
  /** Of what is on the page, for a change that is faded. */
  seen: SharedValue<number>
  /** Whether a finger may turn the page. */
  paging: SharedValue<boolean>
  /** Where a gesture began. */
  start: SharedValue<{
    zoom: number
    centre: Place
    focal: Place
    pinching: boolean
  }>
}

/** Where the page on show rests, and the window around it. */
export interface PhotoRest {
  x: SharedValue<number>
  y: SharedValue<number>
  width: SharedValue<number>
  height: SharedValue<number>
}

export interface GripContext {
  grip: PhotoGrip
  rest: PhotoRest
  window: { width: number; height: number }
  reduced: boolean
}

const centreOf = ({ grip, rest }: GripContext): Place => {
  'worklet'
  return {
    x: rest.x.value + grip.panX.value,
    y: rest.y.value + grip.panY.value
  }
}

const place = ({ grip, rest }: GripContext, at: Place): void => {
  'worklet'
  grip.panX.value = at.x - rest.x.value
  grip.panY.value = at.y - rest.y.value
}

/** Where a photo of this zoom may be, nearest to `at`. */
export function allowed(on: GripContext, zoom: number, at: Place): Place {
  'worklet'
  const { rest, window } = on
  return zoom <= 1
    ? { x: rest.x.value, y: rest.y.value }
    : {
        x: heldWithin(
          at.x,
          rest.x.value,
          rest.width.value * zoom,
          window.width
        ),
        y: heldWithin(
          at.y,
          rest.y.value,
          rest.height.value * zoom,
          window.height
        )
      }
}

/** Eases, or with Reduce Motion fades, to a zoom and the place nearest `at`. */
export function goTo(on: GripContext, zoom: number, at: Place): void {
  'worklet'
  const { grip, rest, reduced } = on
  const to = allowed(on, zoom, at)
  const [x, y] = [to.x - rest.x.value, to.y - rest.y.value]
  grip.aim.value = zoom
  // The page turns again once nothing of it is enlarged.
  if (zoom !== 1) grip.paging.value = false
  if (reduced && grip.zoom.value !== zoom) {
    grip.seen.value = withTiming(0, eased(HALF_MS), done => {
      if (done !== true) return
      grip.zoom.value = zoom
      grip.panX.value = x
      grip.panY.value = y
      if (zoom === 1) grip.paging.value = true
      grip.seen.value = withTiming(1, eased(HALF_MS))
    })
    return
  }
  const timing = eased(BACK_MS)
  grip.panX.value = withTiming(x, timing)
  grip.panY.value = withTiming(y, timing)
  grip.zoom.value = withTiming(zoom, timing, done => {
    if (done === true && zoom === 1) grip.paging.value = true
  })
}

const halt = (grip: PhotoGrip): void => {
  'worklet'
  cancelAnimation(grip.zoom)
  cancelAnimation(grip.panX)
  cancelAnimation(grip.panY)
}

/** A second finger has landed: from here on no page turns. */
export function fingersLand(on: GripContext, fingers: number): boolean {
  'worklet'
  if (fingers < 2) return false
  on.grip.paging.value = false
  return true
}

export function pinchBegins(on: GripContext, focal: Place): void {
  'worklet'
  const { grip } = on
  halt(grip)
  grip.start.value = {
    zoom: grip.zoom.value,
    centre: centreOf(on),
    focal,
    pinching: true
  }
}

export function pinchMoves(on: GripContext, scale: number, focal: Place): void {
  'worklet'
  const { grip } = on
  const { zoom: before, centre, focal: from, pinching } = grip.start.value
  if (!pinching) return
  const zoom = zoomOf(before, scale)
  const about = zoomedAbout(centre, from, before, zoom)
  grip.zoom.value = zoom
  place(on, { x: about.x + focal.x - from.x, y: about.y + focal.y - from.y })
}

/** Answers the zoom it comes to rest at. */
export function pinchEnds(on: GripContext): number {
  'worklet'
  const { grip } = on
  const { pinching } = grip.start.value
  if (!pinching) {
    // Two fingers that never moved apart.
    if (grip.aim.value === 1) grip.paging.value = true
    return grip.aim.value
  }
  grip.start.value = { ...grip.start.value, pinching: false }
  const zoom = Math.max(1, grip.zoom.value)
  // Let go within its limits, it stands still.
  const at = centreOf(on)
  const to = allowed(on, zoom, at)
  if (zoom > 1 && to.x === at.x && to.y === at.y) {
    grip.aim.value = zoom
    return zoom
  }
  const { reduced } = on
  goTo(reduced ? { ...on, reduced: false } : on, zoom, at)
  return zoom
}

export function tapsTwice(on: GripContext, at: Place): number {
  'worklet'
  const { grip } = on
  halt(grip)
  const before = grip.zoom.value
  const zoom = grip.aim.value > 1 ? 1 : TAP_ZOOM
  goTo(on, zoom, zoomedAbout(centreOf(on), at, before, zoom))
  return zoom
}

export function moveBegins(on: GripContext): void {
  'worklet'
  const { grip } = on
  if (grip.start.value.pinching) return
  halt(grip)
  grip.start.value = {
    ...grip.start.value,
    zoom: grip.zoom.value,
    centre: centreOf(on)
  }
}

/** Past an edge the photo follows the finger a third of the way. */
const follows = (at: number, limit: number): number => {
  'worklet'
  return limit + (at - limit) / 3
}

export function moves(on: GripContext, by: Place): void {
  'worklet'
  const { grip } = on
  const { centre, pinching } = grip.start.value
  if (pinching) return
  const at = { x: centre.x + by.x, y: centre.y + by.y }
  const to = allowed(on, grip.zoom.value, at)
  place(on, { x: follows(at.x, to.x), y: follows(at.y, to.y) })
}

export function moveEnds(on: GripContext, speed: Place): void {
  'worklet'
  const { grip } = on
  if (grip.start.value.pinching || grip.aim.value <= 1) return
  const at = centreOf(on)
  goTo({ ...on, reduced: false }, grip.zoom.value, {
    x: at.x + speed.x * FLING_S,
    y: at.y + speed.y * FLING_S
  })
}

export function swipes(on: GripContext, by: Place): void {
  'worklet'
  on.grip.dragX.value = by.x
  on.grip.dragY.value = Math.max(0, by.y)
}

/** Whether a swipe let go here closes; one that does not goes back. */
export function swipeEnds(
  on: GripContext,
  down: number,
  speed: number,
  canceled: boolean,
  /** Nothing may fade: a player is on the page, which Android cannot fade. */
  solid: boolean
): boolean {
  'worklet'
  const { grip, reduced } = on
  if (!canceled && closes(down, speed)) return true
  if (!reduced) {
    grip.dragX.value = withTiming(0, eased(BACK_MS))
    grip.dragY.value = withTiming(0, eased(BACK_MS))
    return false
  }
  if (solid) {
    grip.dragX.value = 0
    grip.dragY.value = 0
    return false
  }
  grip.seen.value = withTiming(0, eased(HALF_MS), done => {
    if (done !== true) return
    grip.dragX.value = 0
    grip.dragY.value = 0
    grip.seen.value = withTiming(1, eased(HALF_MS))
  })
  return false
}

/** How far a finger goes before the page takes it for a swipe down. */
const SWIPE_FROM = 12
/** Android's own touch slop: past it, sideways, the finger is the list's. */
const ASIDE = 8
const FAR = 100000

/**
 * The gestures of the page on show: a swipe down that closes, and on a photo
 * a pinch, two taps, and one finger that moves it once it is enlarged. What a
 * finger does is drawn where it is followed; the page renders only once a
 * gesture has ended (`onZoom`).
 */
export function useViewerGestures(options: {
  on: GripContext
  /** It takes gestures now. */
  enabled: boolean
  photo: boolean
  /** It is enlarged, as last rendered. */
  zoomed: boolean
  solid: boolean
  onZoom: (zoom: number) => void
  onClose: () => void
  /** The list left between two pages goes back to its own. */
  settle: () => void
}): ReturnType<typeof useSimultaneousGestures> {
  const { on, enabled, photo, zoomed, solid, onZoom, onClose, settle } = options
  // Each callback written out: the worklets Babel plugin refuses a spread in a
  // gesture hook's options.
  const pinch = usePinchGesture({
    enabled: enabled && photo,
    onTouchesDown: event => {
      if (fingersLand(on, event.numberOfTouches)) settle()
    },
    onActivate: event => {
      pinchBegins(on, { x: event.focalX, y: event.focalY })
    },
    onUpdate: event => {
      pinchMoves(on, event.scale, { x: event.focalX, y: event.focalY })
    },
    onFinalize: () => {
      scheduleOnRN(onZoom, pinchEnds(on))
    }
  })
  const move = usePanGesture({
    enabled: enabled && photo && zoomed,
    maxPointers: 1,
    minDistance: 2,
    onActivate: () => {
      moveBegins(on)
    },
    onUpdate: event => {
      moves(on, { x: event.translationX, y: event.translationY })
    },
    onDeactivate: event => {
      moveEnds(on, { x: event.velocityX, y: event.velocityY })
    }
  })
  const swipe = usePanGesture({
    enabled: enabled && !zoomed,
    maxPointers: 1,
    activeOffsetY: SWIPE_FROM,
    failOffsetY: [-SWIPE_FROM, FAR],
    failOffsetX: [-ASIDE, ASIDE],
    onActivate: () => {
      settle()
    },
    onUpdate: event => {
      swipes(on, {
        x: event.translationX,
        y: event.translationY - SWIPE_FROM
      })
    },
    onDeactivate: event => {
      if (
        swipeEnds(
          on,
          event.translationY,
          event.velocityY,
          event.canceled,
          solid
        )
      )
        scheduleOnRN(onClose)
    }
  })
  const taps = useTapGesture({
    enabled: enabled && photo,
    numberOfTaps: 2,
    maxDistance: 24,
    maxDuration: 260,
    maxDelay: 280,
    onActivate: event => {
      scheduleOnRN(onZoom, tapsTwice(on, { x: event.x, y: event.y }))
    }
  })
  const one = useCompetingGestures(move, swipe)
  return useSimultaneousGestures(pinch, one, taps)
}
