import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { type LayoutChangeEvent, Platform, type View } from 'react-native'
import { useGenericKeyboardHandler } from 'react-native-keyboard-controller'
import Animated, {
  ReduceMotion,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import { ONE_FRAME, paced } from '../components/pacedMotion'
import { EASE_OUT } from '../components/presenceMotion'
import { useMotionPreference } from '../components/useMotionPreference'
// A phone-only module, so it takes the phone's dock by name.
import { dockShift } from '../screens/SearchDock.native'
import { useTheme } from '../theme/ThemeContext'
import {
  atEndOf,
  type BandView,
  type ComposerLift,
  type ComposerLiftOptions,
  endOf,
  floatsAt,
  type LiftMotion,
  liftOf,
  releaseOf,
  restPlaces,
  seedOf,
  settledLift,
  strayed
} from './composerLiftModel'
import {
  type ComposerRide,
  NO_TAG,
  tagOf,
  useComposerRide
} from './composerRide.native'
import {
  type DrawerEnd,
  type DrawerLift,
  useDrawerEnd
} from './drawerEnd.native'

const OPEN_MS = 200
const CLOSE_MS = 150
/** Each half of the cross-fade that replaces an ease under Reduce Motion. */
const FADE_MS = 80
/** A frame this recent means the keyboard is still reporting. */
const FRESH_MS = 100
/** How long after a change React's keyboard state is compared with the frames. */
const CHECK_MS = 600
/** How long a closed drawer waits for a keyboard that sends no frame. */
const HOLD_MS = 500

/** How long the keyboard waits for a list that does not say it has scrolled. */
const ROOM_MS = 200

/** How long the history's end takes to a step of the band, and the most one is. */
const STEP_MS = 180
const STEP_MOST = 160

const android = Platform.OS === 'android'

/** Android's list follows the lift's end, with a drawer as with a keyboard. */
const useDrawer: (lift: DrawerLift) => DrawerEnd | undefined = android
  ? () => undefined
  : useDrawerEnd

/** What React says, as one value: its parts reach the screen in one frame. */
interface Places {
  active: boolean
  drawn: boolean
  /** Counts the drawer's openings, so a late "gone" cannot end a newer one. */
  opening: number
  reduced: boolean
  /** The lift at rest, above the tab bar or the safe area. */
  rest: number
  /** The drawer's slide with its top at the frame's foot, out of view. */
  away: number
  /** The part of the keyboard below the conversation's frame. */
  under: number
  settled: number
  seedHeight: number
  seedProgress: number
  /** The height of a keyboard known to float, which raises nothing. */
  floating: number | undefined
}

/**
 * What holds the field while there is a drawer: `held` on show, `waiting`
 * closed for a keyboard that is coming, `leaving` on its way out.
 */
type Phase = 'none' | 'held' | 'waiting' | 'leaving'

interface Goal {
  floor: number
  slide: number
}

interface LiftValues {
  places: SharedValue<Places>
  height: SharedValue<number>
  progress: SharedValue<number>
  /** When the last keyboard frame came, and whether more are due. */
  lastFrame: SharedValue<number>
  moving: SharedValue<boolean>
  /** The height the keyboard is going to. */
  target: SharedValue<number>
  /** The lift follows the keyboard's frames, not React's numbers. */
  following: SharedValue<boolean>
  /** The lift the drawer holds the field at. */
  floor: SharedValue<number | null>
  slide: SharedValue<number>
  phase: SharedValue<Phase>
  waitingSince: SharedValue<number>
  /** Where a running ease of the floor and the drawer ends. */
  goal: SharedValue<Goal | null>
  /** A missed keyboard frame is being made up. */
  mending: SharedValue<boolean>
  fade: SharedValue<number>
  fadingOut: SharedValue<boolean>
  /** Counts what may open under a reader: a drawer or a keyboard. */
  opened: SharedValue<number>
}

interface KeyboardFrame {
  height: number
  progress: number
}

function rideOf(places: Places, height: number, progress: number): number {
  'worklet'
  return 0 - dockShift(-height, progress, places.rest + places.under)
}

function placeOf(places: Places, height: number, progress: number): number {
  'worklet'
  return places.rest + rideOf(places, height, progress)
}

function liftAt(
  places: Places,
  height: number,
  progress: number,
  floor: number | null,
  following: boolean
): number {
  'worklet'
  return liftOf({
    following,
    settled: places.settled,
    rest: places.rest,
    ride: rideOf(places, height, progress),
    floor,
    edge: height - places.under
  })
}

const timing = (
  duration: number
): {
  duration: number
  easing: typeof EASE_OUT
  reduceMotion: ReduceMotion
} => {
  'worklet'
  // `useMotionPreference` already chose between an ease and a cross-fade.
  return { duration, easing: EASE_OUT, reduceMotion: ReduceMotion.Never }
}

/** What the history's list reads of the lift. */
export interface HistoryLift {
  /** How far above the frame's foot the history ends, this frame. */
  end: SharedValue<number>
  /** The end is moving, or held for a keyboard that is coming. */
  running: SharedValue<boolean>
  /** The furthest up the running motion takes the end. */
  peak: SharedValue<number>
  /** Counts what may open under a reader: a drawer or a keyboard. */
  opened: SharedValue<number>
  /** iPhone only, where the list follows nothing else of the lift. */
  drawer?: DrawerEnd
  /** Places the list natively, where the app has the module. */
  ride: ComposerRide | undefined
  /** The end is taking a new place that no row is to follow. */
  quietly: SharedValue<boolean>
  /** See `ChatHistoryKeyboard`. */
  holdRoom: () => void
  giveUpRoom: () => void
}

/** The lift's own logic, all of it on the UI thread. */
function liftWorklets(
  values: LiftValues,
  gone: (opening: number) => void,
  armHold: (ms: number) => void,
  armCheck: () => void
): {
  commit: (next: Places, coming: boolean) => void
  check: () => void
  holdOver: () => void
  start: (event: KeyboardFrame) => void
  frame: (event: KeyboardFrame) => void
  drag: (event: KeyboardFrame) => void
  end: (event: KeyboardFrame) => void
} {
  const {
    places,
    height,
    progress,
    lastFrame,
    moving,
    target,
    following,
    floor,
    slide,
    phase,
    waitingSince,
    goal,
    mending,
    fade,
    fadingOut,
    opened
  } = values

  /**
   * Away from the conversation the lift takes React's numbers, once at rest.
   * An iPhone goes on telling of its keyboard there, so it never does.
   */
  const letGo = (): void => {
    'worklet'
    if (
      android &&
      !places.value.active &&
      floor.value == null &&
      height.value === 0 &&
      !moving.value
    )
      following.value = false
  }

  /**
   * Where the next drawer mounts. A keyboard that has the field up covers the
   * drawer's place, and an iPhone's drawer mounts there. Sent there only once
   * mounted, it could move in the event that starts the keyboard down, where
   * UIKit animates what moves, and come in from below behind it.
   */
  const park = (): void => {
    'worklet'
    if (floor.value != null) return
    const now = places.value
    const covered =
      !android && target.value > 0 && rideOf(now, target.value, 1) > 0.5
    slide.value = covered ? 0 : now.away
  }

  const drop = (): void => {
    'worklet'
    floor.value = null
    goal.value = null
    phase.value = 'none'
    park()
    letGo()
    scheduleOnRN(gone, places.value.opening)
  }

  const arrive = (): void => {
    'worklet'
    const reached = goal.value
    if (reached == null) return
    goal.value = null
    floor.value = reached.floor
    slide.value = reached.slide
    // The two readings of a keyboard agree only at its ends.
    if (phase.value === 'leaving' && !moving.value) drop()
  }

  const mended = (): void => {
    'worklet'
    if (!mending.value) return
    mending.value = false
    height.value = places.value.seedHeight
    progress.value = places.value.seedProgress
    target.value = places.value.seedHeight
    park()
    if (android && !places.value.active) following.value = false
  }

  /** Reduce Motion: what an ease would move changes while nothing shows. */
  const crossFade = (): void => {
    'worklet'
    if (fadingOut.value) return
    fadingOut.value = true
    fade.value = withTiming(0, timing(FADE_MS), finished => {
      'worklet'
      if (finished !== true) return
      fadingOut.value = false
      arrive()
      mended()
      fade.value = withTiming(1, timing(FADE_MS))
    })
  }

  const easeTo = (next: Goal, duration: number): void => {
    'worklet'
    const running = goal.value
    if (running?.floor === next.floor && running.slide === next.slide) return
    goal.value = next
    if (places.value.reduced) {
      crossFade()
      return
    }
    // The drawer's own mount can hold up the first frame, and most of an ease
    // this short with it.
    slide.value = paced(withTiming(next.slide, timing(duration)), ONE_FRAME)
    floor.value = paced(
      withTiming(next.floor, timing(duration), finished => {
        'worklet'
        if (finished === true) arrive()
      }),
      ONE_FRAME
    )
  }

  const release = (): void => {
    'worklet'
    const held = floor.value
    if (held == null) return
    phase.value = 'leaving'
    const now = places.value
    const keyboard = moving.value
      ? placeOf(now, target.value, target.value > 0 ? 1 : 0)
      : placeOf(now, height.value, progress.value)
    const to = releaseOf(held, keyboard)
    if (to != null) {
      // The drawer stays put under a keyboard, else it leaves with the field.
      const covered = to > now.rest + 0.5
      easeTo({ floor: to, slide: covered ? 0 : now.away }, CLOSE_MS)
    } else if (moving.value) {
      goal.value = null
      floor.value = held
    } else drop()
  }

  const open = (): void => {
    'worklet'
    const now = places.value
    const from = liftAt(
      now,
      height.value,
      progress.value,
      floor.value,
      following.value
    )
    const place = now.settled
    phase.value = 'held'
    opened.value += 1
    goal.value = null
    if (Math.abs(from - place) <= 0.5) {
      floor.value = place
      slide.value = 0
      return
    }
    floor.value = from
    easeTo({ floor: place, slide: 0 }, OPEN_MS)
  }

  /** Goes where React says the keyboard has the field. */
  const mend = (): void => {
    'worklet'
    const now = places.value
    mending.value = true
    if (now.reduced) {
      crossFade()
      return
    }
    const done = (finished?: boolean): void => {
      'worklet'
      if (finished === true) mended()
    }
    // A timing to the value already there ends in this call, before the other
    // has begun: only one that has a way to go tells when both are over.
    const turns = progress.value !== now.seedProgress
    height.value = withTiming(
      now.seedHeight,
      timing(CLOSE_MS),
      turns ? undefined : done
    )
    progress.value = withTiming(
      now.seedProgress,
      timing(CLOSE_MS),
      turns ? done : undefined
    )
  }

  const commit = (next: Places, coming: boolean): void => {
    'worklet'
    const before = places.value
    places.value = next
    // Its first showing raised the field before React could say it floats.
    if (
      following.value &&
      floor.value == null &&
      floatsAt(next.floating, height.value) &&
      !floatsAt(before.floating, height.value)
    )
      mend()
    // Or a docked one as tall was taken for it, and the field still waits.
    if (
      following.value &&
      floor.value == null &&
      height.value === 0 &&
      next.seedHeight > 0 &&
      floatsAt(before.floating, next.seedHeight) &&
      !floatsAt(next.floating, next.seedHeight)
    )
      mend()
    // An iPad's keyboard starts before it is known how much of it lies below
    // the window: the field is on its way to where the last one had it, and
    // goes on from there.
    if (
      !android &&
      following.value &&
      floor.value == null &&
      height.value > 0 &&
      before.seedHeight === 0 &&
      next.seedHeight > 0 &&
      Math.abs(next.under - before.under) > 0.5
    ) {
      height.value += next.under - before.under
      mend()
    }
    if (next.active && !before.active) {
      following.value = true
      if (Date.now() - lastFrame.value > FRESH_MS) {
        mending.value = false
        moving.value = false
        height.value = next.seedHeight
        progress.value = next.seedProgress
        target.value = next.seedHeight
      }
    }
    if (next.drawn) {
      if (!before.drawn) open()
      else if (next.settled !== before.settled) {
        if (goal.value != null)
          easeTo({ floor: next.settled, slide: 0 }, OPEN_MS)
        else floor.value = next.settled
      }
    } else if (before.drawn) {
      // The commit may come before the keyboard's own start event.
      if (coming && (moving.value || height.value === 0)) {
        phase.value = 'waiting'
        waitingSince.value = Date.now()
        scheduleOnRN(armHold, HOLD_MS)
      } else release()
    } else if (phase.value === 'leaving' && goal.value != null) release()
    else park()
    letGo()
  }

  const holdOver = (): void => {
    'worklet'
    if (phase.value !== 'waiting') return
    const quiet = Date.now() - Math.max(lastFrame.value, waitingSince.value)
    if (quiet < HOLD_MS) {
      scheduleOnRN(armHold, HOLD_MS - quiet)
      return
    }
    moving.value = false
    release()
  }

  /** A keyboard that moved while the controller was attaching sent no frames. */
  const check = (): void => {
    'worklet'
    if (Date.now() - lastFrame.value < FRESH_MS) {
      scheduleOnRN(armCheck)
      return
    }
    moving.value = false
    if (phase.value === 'leaving') release()
    if (floor.value != null || !following.value) return
    const now = places.value
    const ride = rideOf(now, height.value, progress.value)
    if (!strayed(ride, now.settled - now.rest)) {
      if (android && !now.active) following.value = false
      return
    }
    mend()
  }

  const take = (event: KeyboardFrame): void => {
    'worklet'
    // A keyboard that floats covers no foot: the field stays at rest.
    const floats = floatsAt(places.value.floating, event.height)
    height.value = floats ? 0 : event.height
    progress.value = floats ? 0 : event.progress
  }

  const move = (event: KeyboardFrame): void => {
    'worklet'
    lastFrame.value = Date.now()
    mending.value = false
    take(event)
  }

  /** A finger takes the keyboard down, or drags one that floats. */
  const drag = (event: KeyboardFrame): void => {
    'worklet'
    if (android || target.value > 0) move(event)
  }

  /**
   * Both report the height the keyboard is going to, not where it is. An
   * iPhone does it inside UIKit's own keyboard animation, which then carries
   * whatever is placed in this call, on the keyboard's duration and curve: the
   * end is taken at once, and the frames that follow, guesses at where the
   * keyboard has got to, are left out.
   */
  const start = (event: KeyboardFrame): void => {
    'worklet'
    const to = floatsAt(places.value.floating, event.height) ? 0 : event.height
    lastFrame.value = Date.now()
    moving.value = true
    if (to > 0 && target.value === 0) opened.value += 1
    target.value = to
    if (android) return
    move(event)
    park()
  }

  /** An iPhone keyboard's frame says only that it is still on its way. */
  const frame = (event: KeyboardFrame): void => {
    'worklet'
    if (android) move(event)
    else lastFrame.value = Date.now()
  }

  const end = (event: KeyboardFrame): void => {
    'worklet'
    if (android || !mending.value) {
      move(event)
      target.value = height.value
    }
    moving.value = false
    // The end of a keyboard going away is not the one the field waits for.
    if (
      phase.value === 'leaving' ||
      (phase.value === 'waiting' && event.height > 0)
    )
      release()
    park()
    if (places.value.settled === places.value.rest) letGo()
  }

  return { commit, check, holdOver, start, frame, drag, end }
}

interface Standing {
  /** Nothing moves it: no keyboard, finger, ease or fade. */
  still: boolean
  lift: number
  slide: number
}

/**
 * Tells React each time the composer comes to rest in the place `read` gives,
 * a frame after the last one of the motion. See `LandingView`.
 */
function useLandings(
  read: () => Standing
): (listener: () => void) => () => void {
  const [{ tell, listen }] = useState(() => {
    const listeners = new Set<() => void>()
    return {
      tell: () => {
        for (const listener of listeners) listener()
      },
      listen: (listener: () => void) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      }
    }
  })
  const turn = useSharedValue(0)
  useAnimatedReaction(read, (now: Standing, before: Standing | null) => {
    if (
      before == null ||
      (now.still === before.still &&
        now.lift === before.lift &&
        now.slide === before.slide)
    )
      return
    const mine = turn.value + 1
    turn.value = mine
    if (!now.still) return
    requestAnimationFrame(() => {
      'worklet'
      if (turn.value === mine) scheduleOnRN(tell)
    })
  })
  return listen
}

/**
 * iPhone: the composer's height, and the keyboard asked for as it changes.
 *
 * As a keyboard starts, keyboard-controller works out where the history goes
 * from the last offset it heard. The history scrolls by as much as the composer
 * grew, and one still on its way there would end that much short, its newest
 * message behind a reply or edit bar. So the keyboard is asked for once that
 * scroll was heard.
 */
function useRoom(
  values: Pick<LiftValues, 'places' | 'target' | 'floor'>,
  controls: SharedValue<number>,
  /** The height `controls` is at, or easing to. */
  bandTo: SharedValue<number>,
  gap: number,
  list: DrawerEnd | undefined
): {
  resize: (next: number, eases: boolean) => void
  beforeKeyboard: (next: number, ask: () => void) => void
} {
  const { places, target, floor } = values
  const offset = list?.offset
  const content = list?.content
  const viewport = list?.viewport
  /** Where the history goes for the composer's last growth, until it is there. */
  const due = useSharedValue<number | null>(null)
  /** The number of the ask that waits for it. */
  const asked = useSharedValue(0)
  const since = useSharedValue(0)
  const looks = useSharedValue(0)
  const pending = useRef<{ id: number; ask?: () => void }>({ id: 0 })
  const [ui] = useState(() => {
    const roomy = (id: number): void => {
      const { ask } = pending.current
      // A later ask waits for room of its own.
      if (id !== pending.current.id) return
      pending.current = { id }
      ask?.()
    }
    const done = (): void => {
      'worklet'
      due.value = null
      if (asked.value === 0) return
      const id = asked.value
      asked.value = 0
      scheduleOnRN(roomy, id)
    }
    /**
     * With a keyboard or a drawer there, nothing is worked out anew. It is for
     * a keyboard that comes back while it still goes.
     */
    const settled = (): boolean => {
      'worklet'
      return floor.value != null || target.value > 0
    }
    const resize = (next: number, eases: boolean, ask: number): void => {
      'worklet'
      // A height measured on screen differs from the laid out one in its last
      // bits, and each new number is one more inset for the list.
      const grown =
        Math.abs(next - bandTo.value) < 0.01 ? 0 : next - bandTo.value
      // What an ease on its way has still to take the history.
      const ahead = bandTo.value - controls.value
      if (grown !== 0) {
        bandTo.value = next
        // Over a drawer the list takes whole steps: it counts one of less than
        // a point as made, so an ease would leave it short.
        controls.value =
          eases && floor.value == null
            ? withTiming(next, timing(STEP_MS))
            : next
      }
      if (ask > 0) asked.value = ask
      if (offset == null || content == null || viewport == null || settled()) {
        done()
        return
      }
      const from = due.value ?? offset.value + ahead
      const last =
        content.value -
        viewport.value +
        endOf(bandTo.value, gap, places.value.rest)
      const to = Math.max(0, Math.min(from + grown, last))
      if (
        !atEndOf({
          content: content.value,
          viewport: viewport.value,
          offset: from
        }) ||
        Math.abs(to - offset.value) < 1
      ) {
        done()
        return
      }
      if (to !== due.value) since.value = Date.now()
      due.value = to
    }
    const look = (): void => {
      'worklet'
      if (due.value == null || offset == null) return
      looks.value += 1
      if (
        settled() ||
        Math.abs(offset.value - due.value) <= 1 ||
        Date.now() - since.value >= ROOM_MS
      )
        done()
    }
    return {
      look,
      resize: (next: number, eases: boolean) => {
        scheduleOnUI(resize, next, eases, 0)
      },
      beforeKeyboard: (next: number, ask: () => void) => {
        const id = pending.current.id + 1
        pending.current = { id, ask }
        scheduleOnUI(resize, next, false, id)
      }
    }
  })
  const { look } = ui
  useAnimatedReaction(
    () => ({ due: due.value, looks: looks.value }),
    now => {
      if (now.due != null) requestAnimationFrame(look)
    }
  )
  return ui
}

/**
 * The composer rests in one place, and one transform raises it with the
 * keyboard, or to the attachment drawer's place. What stands above the
 * composer takes the same transform, so nothing steps when React hears of the
 * keyboard.
 *
 * On Android the transform follows the keyboard's own frames, and the
 * history's end takes the same number. On iPhone it is set once to the
 * keyboard's end as it starts, and carried there by UIKit with the keyboard
 * itself (`start`). The history stays with keyboard-controller's own list,
 * which sets its inset and offset in the same call. The drawer eases as on
 * Android, and the rows with it (`useDrawerEnd`).
 */
export function useComposerLift(options: ComposerLiftOptions): ComposerLift {
  const { viewport, size, drawn, active } = options
  const theme = useTheme()
  const reduced = useMotionPreference(true)
  const gap = theme.rem(1)
  const half = gap / 2
  const panelGap = theme.rem(theme.spaceXsRem)

  // A drawer that should go stays drawn until the UI thread has put it away.
  const [shown, setShown] = useState(false)
  if (drawn && !shown) setShown(true)
  const drawerLeaving = shown && !drawn
  const measuredHeight = Math.max(
    0,
    Math.min(
      viewport.attachmentPanelHeight,
      (viewport.dockedOverlap ?? Infinity) - panelGap
    )
  )
  const { composerBottom, softwareKeyboardOpen, returningToKeyboard } = viewport
  // An iPhone tells React of a returning keyboard as it starts, still below
  // the drawer, and the viewport then leaves the drawer no height: it keeps
  // its own, and the field its place, until the keyboard has covered it.
  const returned = !android && returningToKeyboard && softwareKeyboardOpen
  const lastDrawer = useRef(measuredHeight)
  if (drawn && !returned) lastDrawer.current = measuredHeight
  const drawerHeight =
    drawerLeaving || (drawn && returned) ? lastDrawer.current : measuredHeight
  const drawer = drawn || drawerLeaving ? drawerHeight + panelGap : 0

  const rest = viewport.restBottom - half
  const under = viewport.rideOffset - rest
  const place = settledLift({ rest, composerBottom, half, drawer, drawn })
  const drawerPlace = useRef<number>(undefined)
  if (!drawn) drawerPlace.current = undefined
  else if (!returned) drawerPlace.current = place
  const settled = drawerPlace.current ?? place
  const { height: seedHeight, progress: seedProgress } = seedOf({
    open: softwareKeyboardOpen,
    drawn,
    composerBottom,
    half,
    under
  })
  const floating = viewport.floatingKeyboardHeight

  const values: LiftValues = {
    places: useSharedValue<Places>({
      active,
      drawn: false,
      opening: 0,
      reduced,
      rest,
      away: rest + half,
      under,
      settled,
      seedHeight,
      seedProgress,
      floating
    }),
    height: useSharedValue(seedHeight),
    progress: useSharedValue(seedProgress),
    lastFrame: useSharedValue(0),
    moving: useSharedValue(false),
    target: useSharedValue(seedHeight),
    following: useSharedValue(active || !android),
    floor: useSharedValue<number | null>(null),
    slide: useSharedValue(rest + half),
    phase: useSharedValue<Phase>('none'),
    waitingSince: useSharedValue(0),
    goal: useSharedValue<Goal | null>(null),
    mending: useSharedValue(false),
    fade: useSharedValue(1),
    fadingOut: useSharedValue(false),
    opened: useSharedValue(0)
  }
  const controls = useSharedValue(size.height - size.drawer)
  const bandTo = useSharedValue(size.height - size.drawer)
  const quietly = useSharedValue(false)

  const opening = useRef(0)
  const holdTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const checkTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [ui] = useState(() => {
    const armCheck = (): void => {
      clearTimeout(checkTimer.current)
      checkTimer.current = setTimeout(() => {
        scheduleOnUI(worklets.check)
      }, CHECK_MS)
    }
    const armHold = (ms: number): void => {
      clearTimeout(holdTimer.current)
      holdTimer.current = setTimeout(() => {
        scheduleOnUI(worklets.holdOver)
      }, ms)
    }
    const gone = (which: number): void => {
      if (which !== opening.current) return
      setShown(false)
      // The keyboard may have gone behind the drawer without its frames.
      armCheck()
    }
    const worklets = liftWorklets(values, gone, armHold, armCheck)
    return { ...worklets, armCheck }
  })

  const drawnNow = useRef(false)
  const keyboardAsked = useRef(false)
  const wasReturning = useRef(false)
  const expectKeyboard = useCallback(() => {
    if (drawnNow.current) keyboardAsked.current = true
  }, [])
  // Before the composer's own effect puts the keyboard away.
  useLayoutEffect(() => {
    if (drawn && !drawnNow.current) {
      opening.current += 1
      keyboardAsked.current = false
    }
    // The drawer was picked again before the keyboard could take its place.
    if (drawn && wasReturning.current && !returningToKeyboard)
      keyboardAsked.current = false
    // A return that is over with no keyboard has already timed out.
    const coming =
      softwareKeyboardOpen || (keyboardAsked.current && !wasReturning.current)
    if (!drawn) keyboardAsked.current = false
    drawnNow.current = drawn
    wasReturning.current = returningToKeyboard
    scheduleOnUI(
      ui.commit,
      {
        active,
        drawn,
        opening: opening.current,
        reduced,
        rest,
        away: rest + half,
        under,
        settled,
        seedHeight,
        seedProgress,
        floating
      },
      coming
    )
  }, [
    ui,
    active,
    drawn,
    reduced,
    rest,
    half,
    under,
    settled,
    seedHeight,
    seedProgress,
    floating,
    softwareKeyboardOpen,
    returningToKeyboard
  ])
  useEffect(() => {
    ui.armCheck()
  }, [ui, active, softwareKeyboardOpen])
  useEffect(
    () => () => {
      clearTimeout(holdTimer.current)
      clearTimeout(checkTimer.current)
    },
    []
  )

  const { start, frame, drag, end: ended } = ui
  useGenericKeyboardHandler(
    {
      onStart: event => {
        'worklet'
        start(event)
      },
      onMove: event => {
        'worklet'
        frame(event)
      },
      onInteractive: event => {
        'worklet'
        drag(event)
      },
      onEnd: event => {
        'worklet'
        ended(event)
      }
    },
    [ui]
  )

  // Read by name, so each one's change draws a frame.
  const {
    places,
    height,
    progress,
    moving,
    target,
    following,
    floor,
    slide,
    phase,
    goal,
    mending,
    fade,
    opened
  } = values
  const lift = useDerivedValue(() =>
    liftAt(
      places.value,
      height.value,
      progress.value,
      floor.value,
      following.value
    )
  )
  const end = useDerivedValue(() => endOf(controls.value, gap, lift.value))
  const running = useDerivedValue(
    () =>
      (following.value && moving.value) ||
      goal.value != null ||
      mending.value ||
      phase.value === 'waiting' ||
      controls.value !== bandTo.value
  )
  // The furthest up the motion now running takes the history's end.
  const peak = useDerivedValue(() => {
    const now = places.value
    let top = lift.value
    if (following.value && moving.value)
      top = Math.max(top, placeOf(now, target.value, target.value > 0 ? 1 : 0))
    if (goal.value != null) top = Math.max(top, goal.value.floor)
    if (mending.value) top = Math.max(top, now.settled)
    return endOf(Math.max(controls.value, bandTo.value), gap, top)
  })
  // With no lift in it, so that an ease leaves it the same number.
  const base = useDerivedValue(() => endOf(controls.value, gap, 0))
  const drawerEnd = useDrawer({ base, floor, goal, lift, moving, places })
  const rows = drawerEnd?.rows
  const ride = useComposerRide(() => {
    'worklet'
    return places.value.active || running.value
  })
  const lastBand = useRef<number>(undefined)
  // The room of a sent draft, as tall as the band was.
  const roomHeld = useRef<number>(undefined)
  const reducedNow = useRef(reduced)
  reducedNow.current = reduced
  const [history] = useState((): HistoryLift => ({
    end,
    running,
    peak,
    opened,
    drawer: drawerEnd,
    ride,
    quietly,
    holdRoom: () => {
      if (!reducedNow.current && !drawnNow.current)
        roomHeld.current ??= lastBand.current
    },
    giveUpRoom: () => {
      const to = lastBand.current
      if (roomHeld.current == null || to == null) return
      roomHeld.current = undefined
      scheduleOnUI(() => {
        'worklet'
        // The list has to have heard of it before the room changes, and the
        // room to be native before it ends: two frames for each.
        quietly.value = true
        requestAnimationFrame(() => {
          'worklet'
          requestAnimationFrame(() => {
            'worklet'
            bandTo.value = to
            controls.value = to
            requestAnimationFrame(() => {
              'worklet'
              requestAnimationFrame(() => {
                'worklet'
                quietly.value = false
              })
            })
          })
        })
      })
    }
  }))

  const landed = useLandings(() => {
    'worklet'
    const still =
      !running.value &&
      fade.value === 1 &&
      (rows == null || Math.abs(rows.value) < 0.5) &&
      Math.abs(height.value - target.value) < 0.5
    return { still, lift: lift.value, slide: slide.value }
  })

  const y = useDerivedValue(() => -lift.value)
  const [motions] = useState(() => ({
    raised: { y, opacity: fade, landed, ride },
    panel: { y: slide, ride },
    fade: { opacity: fade, y: rows, ride }
  }))
  const { resize, beforeKeyboard: askWithRoom } = useRoom(
    values,
    controls,
    bandTo,
    gap,
    drawerEnd
  )
  // Each step of the band's height comes through React, and the first of them
  // late, with the render that made it: the history's end goes to each on the
  // UI thread.
  const onBandLayout = useCallback(
    (event: LayoutChangeEvent, share: number) => {
      const next = event.nativeEvent.layout.height - share
      const from = lastBand.current
      lastBand.current = next
      if (roomHeld.current != null && next <= roomHeld.current) return
      roomHeld.current = undefined
      const eases =
        !reduced && from != null && Math.abs(next - from) <= STEP_MOST
      if (!android) resize(next, eases)
      else if (next !== from) {
        bandTo.value = next
        controls.value = eases ? withTiming(next, timing(STEP_MS)) : next
      }
    },
    [bandTo, controls, reduced, resize]
  )
  const bandRef = useRef<BandView>(null)
  const shareNow = useRef(drawer)
  shareNow.current = drawer
  const beforeKeyboard = useCallback(
    (ask: () => void) => {
      // Its layout event comes only after this commit's effects.
      const band = android ? null : bandRef.current
      if (band == null) ask()
      else
        askWithRoom(band.getBoundingClientRect().height - shareNow.current, ask)
    },
    [askWithRoom]
  )
  const bottoms = restPlaces({
    controls: size.height - size.drawer,
    drawer,
    gap
  })
  return {
    bandBottom: bottoms.band,
    controlsBottom: bottoms.controls,
    // Final from the commit that opens or closes the drawer, before the band
    // is laid out again.
    contentBottom:
      viewport.contentBottom -
      size.drawer +
      // A keyboard that covers less than the clearance (one that floats, a
      // key bar) leaves the composer at rest.
      (drawn
        ? settled + half - composerBottom
        : Math.max(0, viewport.restBottom - composerBottom)),
    drawerHeight,
    drawerLeaving,
    ...motions,
    onBandLayout,
    expectKeyboard,
    bandRef,
    beforeKeyboard,
    history
  }
}

type LiftedViewProps = React.ComponentProps<typeof View> & {
  lift?: LiftMotion
}

/**
 * A view that stands where its lift says, on every frame: placed natively as
 * it moves, and by its style, which tells React where it stands when a touch
 * is measured and is all there is without the native module.
 */
function RaisedView(props: LiftedViewProps): React.ReactElement {
  const { lift, ref, style, ...rest } = props
  const y = lift?.y
  const opacity = lift?.opacity
  const move = lift?.ride?.move
  const tag = useSharedValue(NO_TAG)
  const setRef = useCallback(
    (node: React.ComponentRef<typeof View> | null) => {
      tag.value = tagOf(node)
      if (typeof ref === 'function') ref(node)
      else if (ref != null) ref.current = node
    },
    [ref, tag]
  )
  const place = useAnimatedStyle(() => ({
    opacity: opacity == null ? 1 : opacity.value,
    transform: [{ translateY: y == null ? 0 : y.value }]
  }))
  useAnimatedReaction(
    () => ({
      y: y == null ? 0 : y.value,
      opacity: opacity == null ? 1 : opacity.value
    }),
    (now, before) => {
      if (before != null) move?.(tag.value, now.y, now.opacity)
    }
  )
  return <Animated.View {...rest} ref={setRef} style={[style, place]} />
}

/**
 * Shows the last stamp of a motion by its style alone, two frames or
 * more after the places told with it. Once it does, everything Reanimated commits, the
 * history's inset too, is on screen, and the native side lets go. The margin
 * moves nothing: with a transform alone Reanimated would write the stamp
 * straight to the view, ahead of its commit.
 */
function RideMark(props: { ride: ComposerRide }): React.ReactElement {
  const { mark, stamp } = props.ride
  const setRef = useCallback(
    // Kept as the view goes, for the release that follows.
    (node: React.ComponentRef<typeof View> | null) => {
      if (node != null) mark.value = tagOf(node)
    },
    [mark]
  )
  const shown = useAnimatedStyle(() => ({
    marginTop: 0,
    transform: [{ translateY: stamp.value }]
  }))
  return (
    <Animated.View
      ref={setRef}
      pointerEvents="none"
      style={[{ position: 'absolute', width: 0, height: 0 }, shown]}
    />
  )
}

/**
 * And React commits once the motion is over. Reanimated writes a lone transform
 * straight to its view, and React's tree has it only from React's next commit.
 * Until then a press is measured at the old place, and a commit that began in
 * the middle of the motion and mounts after it leaves the view there. The
 * motion itself changes nothing React draws, so a new id makes the commit.
 */
function LandingView(props: LiftedViewProps): React.ReactElement {
  const listen = props.lift?.landed
  const [landings, setLandings] = useState(0)
  useEffect(
    () =>
      listen?.(() => {
        setLandings(count => count + 1)
      }),
    [listen]
  )
  const id = listen == null ? undefined : `lifted-${landings}`
  return <RaisedView {...props} nativeID={id} />
}

/** A view the lift raises: the composer band, its drawer, what stands above. */
export const LiftedView = LandingView as React.ComponentType<LiftedViewProps>

/** The history: its cross-fade, and on iPhone its ease with the drawer. */
export function FadedHistory(props: {
  fade: LiftMotion | undefined
  children: React.ReactElement
}): React.ReactElement {
  const ride = props.fade?.ride
  return (
    <LiftedView lift={props.fade} style={{ flex: 1, minHeight: 0 }}>
      {props.children}
      {ride == null ? null : <RideMark ride={ride} />}
    </LiftedView>
  )
}
