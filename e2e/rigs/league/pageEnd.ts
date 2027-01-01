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

/**
 * The most a page may move in one frame as the end of a list that gets
 * shorter takes it along for `taken` px. The end itself goes `gone` px, and
 * only reaches the page when `taken` of them are left, so most of the ease, its
 * fastest part often among it, is past by then. From there on no frame is
 * longer than the clock counts it for. With the whole way in one frame, `taken`
 * is more than this unless it is so short that no ease would show.
 */
export function mostTakenInAFrame(gone: number, taken: number): number {
  let from = 0
  while (gone * (1 - swapped(from + 1)) >= taken && from < SWAP_MS) from++
  let most = 0
  for (let ms = from; ms < SWAP_MS; ms++)
    most = Math.max(most, swapped(ms + FRAME_CAP_MS) - swapped(ms))
  return Math.min(gone * most, taken)
}

/**
 * What is wrong with how a page went along with its end, from its offset in
 * each frame that changed it and the farthest it could scroll before and after.
 */
export function pageEndFaults(
  offsets: number[],
  endBefore: number,
  endAfter: number
): string[] {
  const from = offsets[0]
  const last = offsets[offsets.length - 1]
  if (from <= endAfter + 1)
    return [`the page could stay at ${from}: its new end is at ${endAfter}`]
  const faults: string[] = []
  if (Math.abs(last - endAfter) > 1)
    faults.push(`the page ends at ${last}, not at its new end, ${endAfter}`)
  if (Math.min(...offsets) < endAfter - 1)
    faults.push(`the page goes past its new end, ${endAfter}`)
  const steps = offsets.slice(1).map((y, at) => offsets[at] - y)
  if (steps.some(step => step < 0)) faults.push('the page goes back')
  if (steps.length < FEWEST_STEPS)
    faults.push(`the page moves in ${steps.length} frames`)
  // An offset is read in whole px.
  const most = mostTakenInAFrame(endBefore - endAfter, from - endAfter) + 1
  const fastest = Math.max(...steps, 0)
  if (fastest > most)
    faults.push(
      `the page moves ${fastest} px in a frame, where the ease moves it ${most.toFixed(1)} at most`
    )
  return faults
}
