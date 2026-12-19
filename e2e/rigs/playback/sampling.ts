import type { Surface } from '../../core/spec'

/** How a phone run sees the screen: a screenshot per sample, or the phone's own recording. */
export type PhoneSampling = 'screenshots' | 'recording'

/**
 * How `phone-playback.e2e.ts` samples a step on `surface`. A scenario that
 * asks to be filmed on Android (`filmOnAndroid`) is dated from the phone's
 * own recording there, and every other run keeps screenshots.
 *
 * Android's screenshots come about 1.7 s apart (EdgeApp/mason#71), too far
 * apart to date a grid scrub's start against the 4 s budget: when the landing
 * frame is not yet on screen at the shot about 2.7 s in, `counterStart`
 * (`motion.ts`) rejects the counter's jump to the next shot and dates the
 * start there, about 4.4 s in, so a start reported at 4.4 s lies anywhere
 * between 2.7 s and 4.4 s. A recording dates it to its own frame.
 */
export function phoneSampling(
  surface: Surface,
  filmOnAndroid: boolean
): PhoneSampling {
  return filmOnAndroid && surface === 'android-app'
    ? 'recording'
    : 'screenshots'
}
