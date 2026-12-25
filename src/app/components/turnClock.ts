import { Platform } from 'react-native'
import { makeMutable, withTiming } from 'react-native-reanimated'
import { scheduleOnUI } from 'react-native-worklets'

/** The parts of a Reanimated animation that its clock runs through. */
interface Clocked {
  current?: unknown
  onStart: (self: Clocked, from: unknown, now: number, before: unknown) => void
  onFrame: (self: Clocked, now: number) => boolean
}

/** When the latest turn began, by the clock of the phone's frames. */
const began = makeMutable(-Infinity)

/** When a layout was last seen to have moved a view. */
const noticed = makeMutable(-Infinity)

/** How long a turn may have begun before a view's own part in it, in ms. */
const NEAR = 70

/** How long a view waits for the turn it is part of, in ms. */
const WAIT = 150

/** An animation's parts, however Reanimated hands it over. */
function partsOf(animation: unknown): Clocked {
  'worklet'
  return (typeof animation === 'function' ? animation() : animation) as Clocked
}

/**
 * On the phones, says that a turn begins: views change places, all of them
 * fading out first. Called in a layout effect of the render that moves them,
 * where the shared values that take part are set too, so that both begin
 * together. `seen` is for a move read off a layout, which can come late: it
 * is only for views no turn has told.
 */
export function beginTurn(seen = false): void {
  if (Platform.OS === 'web') return
  scheduleOnUI(() => {
    'worklet'
    // An animation is told its frame's time, which nothing else here is.
    const stamp = partsOf(withTiming(0))
    stamp.current = undefined
    stamp.onStart = (self, _from, now) => {
      self.current = now
    }
    stamp.onFrame = () => true
    ;(seen ? noticed : began).value = stamp as unknown as number
  })
}

/**
 * For the worklets of a view's `layout`, `entering` and `exiting`: an
 * animation that starts as its turn begins (`beginTurn`). Reanimated starts
 * those as it draws a render, while the render's layout effects, which start
 * all else, can still be running, for longer than a short fade: what began at
 * once would be back in its new place before the rest had gone.
 */
export function inTurn<T>(animation: T): T {
  'worklet'
  const clocked = partsOf(animation)
  const { onStart, onFrame } = clocked
  let set = 0
  /** When it started. */
  let from: number | undefined
  clocked.onStart = (self, value, now, before) => {
    set = now
    from = undefined
    onStart(self, value, now, before)
    // A sequence would be at its first target by now.
    self.current = value
  }
  clocked.onFrame = (self, now) => {
    const turn = began.value > set - NEAR ? began.value : undefined
    let at: number | undefined
    if (from == null) {
      // Where it stands, until it is told, or nothing tells it.
      if (turn != null) at = turn
      else if (noticed.value > set - NEAR) at = Math.max(set, noticed.value)
      else if (now - set >= WAIT) at = now
      else return false
    } else if (turn != null && from <= set && turn > from && now - from < NEAR)
      // What it started by was there before it, and so another render's: its
      // own, which can come after it, takes it along from where it now is.
      at = turn
    if (at != null) {
      from = at
      onStart(self, self.current, at, undefined)
    }
    return onFrame(self, now)
  }
  return clocked as T
}
