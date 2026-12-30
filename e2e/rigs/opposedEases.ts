import { type MotionFlag, type MotionSamples, seriesOf } from '../core/motion'

/** The furthest two opposed eases may put a bottom edge in one frame, in px. */
export const OPPOSED_MOST = 16

/**
 * The flags of `block`'s bottom edge that are two eases out of step: the
 * block's own height opens while what is above it closes, or the reverse. Its
 * bottom is the sum of the two, so a slow frame that plays more of one than of
 * the other moves it, though neither edge jumps by itself. Only a `snap` of
 * the bottom of that block alone is one, in one frame in which its top and its
 * height both moved, against each other, and by no more than `OPPOSED_MOST`
 * together.
 */
export function opposedEases(
  flags: MotionFlag[],
  samples: MotionSamples,
  block: string
): MotionFlag[] {
  const series = seriesOf(samples)
  const boxes = Object.entries(samples.tracks)
    .filter(([, { label }]) => label === block)
    .map(([id]) => series.get(id) ?? [])
  return flags.filter(flag => {
    const { kind, elements, edge, from, to, frames } = flag
    if (kind !== 'snap' || edge !== 'bottom') return false
    if (elements.length !== 1 || elements[0] !== block) return false
    if (from === undefined || to === undefined) return false
    if (frames.length !== 2 || frames[1] !== frames[0] + 1) return false
    return boxes.some(track => {
      const before = track[frames[0]]
      const after = track[frames[1]]
      if (before === undefined || after === undefined) return false
      const top = after[1] - before[1]
      const height = after[3] - before[3]
      return (
        // The very box the flag is of: its edges are given to a tenth.
        Math.abs(before[1] + before[3] - from) < 0.1 &&
        Math.abs(after[1] + after[3] - to) < 0.1 &&
        top * height < 0 &&
        Math.abs(top + height) <= OPPOSED_MOST
      )
    })
  })
}
