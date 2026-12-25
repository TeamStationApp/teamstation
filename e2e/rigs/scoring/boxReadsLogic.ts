import type { BoxScore } from '../../../src/common/api'

/**
 * Judges a page's reads of a live game's box (`scoring/box-score/last-play`):
 * values in, values out. Every time is in seconds on one clock.
 */

/**
 * How long the page waits before a late read (`BOX_LATE_MS`, 6 s), less what
 * a clock may round away.
 */
export const LATE_S = 5.95

export interface SeenBoxRead {
  /** When it went out. */
  at: number
  /** What ended it, once it has ended: no box when it failed. */
  end?: { at: number; box?: BoxScore }
}

/** When a box was built, or NaN when it does not say. */
const builtAt = (box: BoxScore | undefined): number => {
  const stats = box?.stats
  if (stats == null || stats.status === 'none') return NaN
  return Date.parse(stats.builtAt ?? '')
}

/**
 * When the reads went out that the page had no reason for. A read has one
 * when a build was announced since the read before it, or when it is a late
 * read, at least `LATE_S` after the late one before it, and after:
 *
 * - a play, with no build announced between; or
 * - the end of the read before, when that was a build's own and failed, was
 *   pending, or was built no later than the box the page had as the build was
 *   announced. No build is announced between here either.
 */
export function unaskedReads(
  reads: readonly SeenBoxRead[],
  builds: readonly number[],
  plays: readonly number[]
): number[] {
  const toldBetween = (after: number, until: number): boolean =>
    builds.some(at => at > after && at <= until)
  /** Whether a build's own read ended without the build. */
  const lacksBuild = ({ at, end }: SeenBoxRead): boolean => {
    if (end == null) return false
    if (end.box == null || end.box.stats?.status === 'pending') return true
    const notice = Math.max(...builds.filter(told => told <= at))
    const had = reads
      .filter(read => read.end != null && read.end.at <= notice)
      .map(read => builtAt(read.end?.box))
    return had.some(before => builtAt(end.box) <= before)
  }
  const unasked: number[] = []
  /** The read before, when it was a build's own. */
  let own: SeenBoxRead | undefined
  let last = -Infinity
  let lastLate = -Infinity
  for (const read of reads) {
    const { at } = read
    const told = toldBetween(last, at)
    if (!told) {
      const late =
        at - lastLate >= LATE_S &&
        (plays.some(play => at - play >= LATE_S && !toldBetween(play, at)) ||
          (own?.end != null && at - own.end.at >= LATE_S && lacksBuild(own)))
      if (late) lastLate = at
      else unasked.push(at)
    }
    own = told ? read : undefined
    last = at
  }
  return unasked
}
