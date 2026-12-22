import { Platform } from 'react-native'

/** The parts of a Reanimated animation that its clock runs through. */
interface Clocked {
  current?: unknown
  onStart: (self: Clocked, from: unknown, now: number, before: unknown) => void
  onFrame: (self: Clocked, now: number) => boolean
}

/**
 * An animation whose clock starts with the first frame drawn after it is set.
 *
 * In a browser Reanimated starts it as it is set, in the commit that made the
 * change. A commit that takes a slow machine longer than a short fade would
 * use all of it up before anything is drawn, and the change would snap. The
 * phones run it on a thread that a commit does not hold up, so there it is
 * left as it is.
 */
export function fromFirstFrame<T>(animation: T): T {
  if (Platform.OS !== 'web') return animation
  const make = (): Clocked => {
    const clocked = (
      typeof animation === 'function' ? animation() : animation
    ) as Clocked
    const { onStart, onFrame } = clocked
    let setAt: number | undefined
    clocked.onStart = (self, from, now, before) => {
      setAt = now
      onStart(self, from, now, before)
    }
    clocked.onFrame = (self, now) => {
      // The first call is made as it is set, not by a frame.
      if (setAt != null && now > setAt) {
        setAt = undefined
        onStart(self, self.current, now, undefined)
      }
      return onFrame(self, now)
    }
    return clocked
  }
  return make as T
}
