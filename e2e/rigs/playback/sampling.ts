import type { Surface } from '../../core/spec'

/**
 * How a phone run sees the screen: a screenshot per sample, the phone's own
 * recording for every step (`recording`), or its recording for the scrubs
 * alone and screenshots for the rest (`recordingScrubs`).
 */
export type PhoneSampling = 'screenshots' | 'recording' | 'recordingScrubs'

/**
 * How `phone-playback.e2e.ts` samples a step on `surface`. A scenario that
 * asks to be filmed on Android (`filmOnAndroid`) has its scrubs dated from
 * the phone's own recording there, and every other run keeps screenshots.
 *
 * Android's screenshots come about 1.7 s apart (EdgeApp/mason#71), too far
 * apart to date a grid scrub's start against the 4 s budget: when the landing
 * frame is not yet on screen at the shot about 2.7 s in, `counterStart`
 * (`motion.ts`) rejects the counter's jump to the next shot and dates the
 * start there, about 4.4 s in, so a start reported at 4.4 s lies anywhere
 * between 2.7 s and 4.4 s. A recording dates it to its own frame.
 *
 * Only the scrubs: a recording has no counter to read, so a step with no
 * landing to look for (an angle opened, the grid opened) is dated from the
 * first change on screen, a stale picture replaced or a loading cover lifted,
 * which can come long before the play. Those keep their screenshots, whose
 * counter dates the play itself.
 */
export function phoneSampling(
  surface: Surface,
  filmOnAndroid: boolean
): PhoneSampling {
  return filmOnAndroid && surface === 'android-app'
    ? 'recordingScrubs'
    : 'screenshots'
}

/** Whether a step is filmed under `sampling`: `scrub` when it lands somewhere. */
export function filmsStep(sampling: PhoneSampling, scrub: boolean): boolean {
  return sampling === 'recording' || (sampling === 'recordingScrubs' && scrub)
}

/**
 * How long a filmed scrub's screenshots run after its film, for the
 * counter: about three of Android's screenshots (EdgeApp/mason#71).
 */
export const COUNTED_AFTER_FILM_MS = 4000

/**
 * Whether a step's counter is read off screenshots taken right after its
 * film (`COUNTED_AFTER_FILM_MS`): a scrub filmed under `recordingScrubs`.
 *
 * The film dates the start, and has no counter read off it; these say
 * where the scrub landed and whether it plays on at real speed and forward.
 * Not under `recording`, which films every step so that no screenshot is
 * taken while the grid plays.
 */
export function countsAfterFilm(
  sampling: PhoneSampling,
  scrub: boolean
): boolean {
  return sampling === 'recordingScrubs' && scrub
}
