import { readFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  checkMotion,
  type CheckOptions,
  type MotionFlag,
  type MotionReport
} from '../../core/motion'
import type { HarnessContext } from '../../core/spec'
import type { PlaysApp } from './playsApp'

/** The app's page, and whether it asks for Reduce Motion. */
export interface Watched {
  app: PlaysApp
  reduced: boolean
  /** What this page changes at once by design, beside the check's own. */
  ignore?: RegExp[]
}

/**
 * Makes one change that every page hears of, and checks how each one draws
 * it: nothing that snaps, jumps, or comes or goes in one frame. `shown` is
 * when a page has taken the change in. Every page finishes before it fails.
 */
export async function checkChange(
  ctx: HarnessContext,
  label: string,
  pages: Watched[],
  change: () => Promise<unknown>,
  shown: (app: PlaysApp) => Promise<unknown>,
  options: Partial<CheckOptions> = {}
): Promise<MotionReport[]> {
  // The change is made once the sampler runs on every page.
  let waiting = pages.length
  let begin: () => void = () => undefined
  let stop: (error: unknown) => void = () => undefined
  const made = new Promise<void>((resolve, reject) => {
    begin = resolve
    stop = reject
  })
  made.catch(() => undefined)
  const checks = await Promise.allSettled(
    pages.map(async ({ app, reduced, ignore = [] }) => {
      try {
        const report = await checkMotion(
          app.web.page,
          reduced ? `${label} reduced` : label,
          async () => {
            waiting -= 1
            if (waiting === 0)
              change().then(() => {
                begin()
              }, stop)
            await made
            await shown(app)
          },
          {
            dir: ctx.artifact('motion'),
            reducedMotion: reduced,
            strict: true,
            ...options,
            ignore: [...(options.ignore ?? []), ...ignore]
          }
        )
        expect(report.changed, `${report.label}: something changed`).equals(
          true
        )
        return report
      } catch (error) {
        stop(error)
        throw error
      }
    })
  )
  return checks.map(check => {
    if (check.status === 'rejected') throw check.reason
    return check.value
  })
}

/** The pills of a game's strip, by their parts and by their words. */
const PILLS = /^(glass-tab.*|Recap|Videos|Plays|Box score|Info)$/
/** What a tab's label lies in, or on: its place in the strip, and the pill. */
const PLACE_OR_PILL = /^glass-tab-(place|pill)$/

/**
 * What of a report's flags is a snap as one section of a game gives way to
 * another, and its pill goes.
 *
 * - The next section is read as it comes, as on a tap of its pill, and draws
 *   what it read at once: that may appear whole, and the score over a video
 *   goes to its place in that frame. The recap's own may not.
 * - Videos is another layout with the card and the pills drawn in the same
 *   places: what leaves one and appears in the other in the same frame has
 *   not changed.
 * - A tab's label shows only as far as its closing place leaves room for it,
 *   and is in its colour on the pill only as far as the pill covers it. Both
 *   start out at their fastest and can be past the label in one frame, still
 *   easing. The label may go at once; its place and the pill may not.
 * - Drawing that much can hold a frame up for most of the time that a motion
 *   takes, whose own clock runs on: after a frame that late, what moved in it
 *   says nothing about how it eases. The pills' shortest fade is 75 ms (each
 *   way, with Reduce Motion), as is a section's there, and the pages' slide
 *   280 ms.
 */
export function snapsIn({
  flags,
  report,
  reducedMotion
}: Pick<MotionReport, 'flags' | 'report' | 'reducedMotion'>): MotionFlag[] {
  const { samples } = JSON.parse(readFileSync(report, 'utf8')) as {
    samples: { frames: Array<{ t: number }> }
  }
  const late = (frame: number, ms: number): boolean =>
    frame > 0 && samples.frames[frame].t - samples.frames[frame - 1].t >= ms
  const named = (flag: MotionFlag): string =>
    `${flag.frames.join()} ${flag.elements.join()}`
  const came = new Set(flags.filter(({ kind }) => kind === 'pop-in').map(named))
  const all = (flag: MotionFlag, names: RegExp): boolean =>
    flag.elements.every(name => names.test(name))
  // The frames in which a place or the pill itself went at once.
  const gone = new Set(
    flags
      .filter(flag => flag.kind === 'pop-out' && all(flag, PLACE_OR_PILL))
      .map(({ frames }) => frames.join())
  )
  return flags.filter(flag => {
    const [before, after] = flag.frames
    if (all(flag, /^(0-0|scoreboard-overlay|pill-band)$/)) return false
    if (all(flag, PILLS)) {
      if (late(before, 40) || late(after, 40)) return false
      return flag.kind !== 'pop-out' || gone.has(flag.frames.join())
    }
    if (flag.kind === 'snap') return !late(before, 140) && !late(after, 140)
    if (flag.kind === 'pop-in') return !all(flag, /^(?!recap)/)
    if (flag.kind !== 'pop-out') return true
    return !came.has(named(flag)) && !late(after, reducedMotion ? 75 : 140)
  })
}
