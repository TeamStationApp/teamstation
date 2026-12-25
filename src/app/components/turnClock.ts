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
 * together. `seen` is for one read off a layout that has already moved them,
 * which may be part of a turn that has begun.
 */
export function beginTurn(seen = false): void {
  if (Platform.OS === 'web') return
  scheduleOnUI(() => {
    'worklet'
    // An animation is told its frame's time, which nothing else here is.
    const stamp = partsOf(withTiming(0))
    stamp.current = undefined
    stamp.onStart = (self, from, now) => {
      self.current = seen && now - Number(from) < NEAR ? from : now
    }
    stamp.onFrame = () => true
    began.value = stamp as unknown as number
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
  let started = false
  clocked.onStart = (self, from, now, before) => {
    set = now
    started = false
    onStart(self, from, now, before)
    // A sequence would be at its first target by now.
    self.current = from
  }
  clocked.onFrame = (self, now) => {
    if (!started) {
      const at = began.value
      const told = at > set - NEAR
      // Where it stands, until it is told, or nothing tells it.
      if (!told && now - set < WAIT) return false
      started = true
      onStart(self, self.current, told ? at : now, undefined)
    }
    return onFrame(self, now)
  }
  return clocked as T
}
