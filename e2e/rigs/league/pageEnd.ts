/**
 * The draft pool's swap of its two lists, as the app times it: `MOVE_MS`, its
 * `easeInOutCubic`, and the most a frame counts for, `FRAME_CAP_MS`, however
 * long the page took to draw it (`src/app/components/stateMotion.ts`).
 */
const SWAP_MS = 220
const FRAME_CAP_MS = 34
const swapped = (ms: number): number => {
  const t = Math.min(Math.max(ms / SWAP_MS, 0), 1)
  return t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2
}

/** The fewest frames an eased end is seen to move in. */
const FEWEST_STEPS = 3

/** A frame's time, in ms, and the page's offset as it was drawn, in px. */
export type PageFrame = [ms: number, offset: number]

/** The offsets of `frames` that differ from the one before. */
export const changedOffsets = (frames: PageFrame[]): number[] =>
  frames
    .map(([, y]) => y)
    .filter((y, at) => at === 0 || y !== frames[at - 1][1])

/**
 * The most a page may move in a frame `ms` after the one before, as the end of
 * a list that gets shorter takes it along for `taken` px. The end itself goes
 * `gone` px, and only reaches the page when `taken` of them are left, so most
 * of the ease, its fastest part often among it, is past by then. From there on
 * no frame counts for longer than the clock counts it for.
 */
export function mostTakenInAFrame(
  gone: number,
  taken: number,
  ms = FRAME_CAP_MS
): number {
  const counted = Math.min(ms, FRAME_CAP_MS)
  let from = 0
  while (gone * (1 - swapped(from + 1)) >= taken && from < SWAP_MS) from++
  let most = 0
  for (let at = from; at < SWAP_MS; at++)
    most = Math.max(most, swapped(at + counted) - swapped(at))
  return Math.min(gone * most, taken)
}

/**
 * What is wrong with how a page went along with its end, from its offset in
 * every frame and the farthest it could scroll before and after.
 */
export function pageEndFaults(
  frames: PageFrame[],
  endBefore: number,
  endAfter: number
): string[] {
  const offsets = changedOffsets(frames)
  const from = offsets[0]
  const last = offsets[offsets.length - 1]
  if (from <= endAfter + 1)
    return [`the page could stay at ${from}: its new end is at ${endAfter}`]
  const faults: string[] = []
  if (Math.abs(last - endAfter) > 1)
    faults.push(`the page ends at ${last}, not at its new end, ${endAfter}`)
  if (Math.min(...offsets) < endAfter - 1)
    faults.push(`the page goes past its new end, ${endAfter}`)
  if (offsets.some((y, at) => at > 0 && y > offsets[at - 1]))
    faults.push('the page goes back')
  if (offsets.length - 1 < FEWEST_STEPS)
    faults.push(`the page moves in ${offsets.length - 1} frames`)
  for (const [at, [ms, y]] of frames.entries()) {
    if (at === 0) continue
    const [before, was] = frames[at - 1]
    const gone = endBefore - endAfter
    // An offset is read in whole px.
    const most = mostTakenInAFrame(gone, from - endAfter, ms - before) + 1
    if (was - y > most)
      faults.push(
        `the page moves ${was - y} px in a frame of ${(ms - before).toFixed(1)} ms, where the ease moves it ${most.toFixed(1)} at most`
      )
  }
  return faults
}
