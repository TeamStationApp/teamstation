/**
 * Why a game with plays produced no seek points.
 *
 * An empty list with no explanation reads as a broken feature. A highlight is
 * placed by finding the moment the scorekeeper tapped in the recording, by
 * its wall anchors or its start (`bracketAnchors`), and some games were
 * scored from the video afterwards. Those taps are real; they say when
 * somebody sat down with the recording, not when the ball was hit.
 *
 * - `noPlayTimes`: no play has a time.
 * - `noVideoStart`: nothing places the recording on the clock: no anchors
 *   and no start.
 * - `scoredAfterRecording`: the plays are timed and the recording placed,
 *   and every play falls outside its pictures: before it, after it, or in
 *   one of its holes.
 */
export function whyEmpty(
  highlights: unknown[],
  events: Array<{ startTime: unknown }>,
  video: { placeable: boolean }
): string | null {
  if (highlights.length > 0) return null
  if (events.length === 0) return null

  const timed = events.filter(event => event.startTime != null)
  if (timed.length === 0) return 'noPlayTimes'
  if (!video.placeable) return 'noVideoStart'
  return 'scoredAfterRecording'
}
