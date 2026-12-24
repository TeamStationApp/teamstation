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
 *
 * All that one commit sets starts in the same frame, so a row that comes takes
 * just the room of the one that goes. The browser can stamp that frame with a
 * time in the middle of the commit, before some of them were set.
 */
export function fromFirstFrame<T>(animation: T): T {
  if (Platform.OS !== 'web') return animation
  const make = (): Clocked => {
    const clocked = (
      typeof animation === 'function' ? animation() : animation
    ) as Clocked
    const { onStart, onFrame } = clocked
    // Reanimated's first call is made as it is set, the next by a frame.
    let calls = 0
    clocked.onStart = (self, from, now, before) => {
      calls = 0
      onStart(self, from, now, before)
    }
    clocked.onFrame = (self, now) => {
      calls++
      if (calls === 2) onStart(self, self.current, now, undefined)
      return onFrame(self, now)
    }
    return clocked
  }
  return make as T
}
