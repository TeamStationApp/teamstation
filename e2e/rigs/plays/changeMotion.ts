import { readFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  checkMotion,
  type CheckOptions,
  type MotionFlag,
  type MotionReport
} from '../../core/motion'
import type { HarnessContext } from '../../core/spec'
import { motionPage } from '../app/motionPage'
import type { PlaysApp } from './playsApp'

/** The app's page. */
export interface Watched {
  app: PlaysApp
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
    pages.map(async ({ app, ignore = [] }) => {
      try {
        const report = await checkMotion(
          motionPage(app.m),
          label,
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

/** Whether every part a flag names is one of these. */
const all = (flag: MotionFlag, names: RegExp): boolean =>
  flag.elements.every(name => names.test(name))

/** A flag's frame and what it names, to find its other half by. */
const named = (flag: MotionFlag): string =>
  `${flag.frames.join()} ${flag.elements.join()}`

/**
 * The flags without the pills that left one layout and came in the other in
 * the same frame, taken one for one: one more that left, or came, is kept.
 */
function unpaired(flags: MotionFlag[]): MotionFlag[] {
  const pills = flags.filter(flag => all(flag, PILLS))
  const count = (kind: MotionFlag['kind'], name: string): number =>
    pills.filter(flag => flag.kind === kind && named(flag) === name).length
  const passed = new Map<string, number>()
  return flags.filter(flag => {
    if (!pills.includes(flag) || !/^pop-(in|out)$/.test(flag.kind)) return true
    const name = named(flag)
    const key = `${flag.kind} ${name}`
    const seen = passed.get(key) ?? 0
    passed.set(key, seen + 1)
    return seen >= Math.min(count('pop-in', name), count('pop-out', name))
  })
}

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
 *   easing. The label may go at once, and be back in its colour off the pill
 *   in the frame the other leaves; its place and the pill may not.
 * - Drawing that much can hold a frame up for most of the time that a motion
 *   takes, whose own clock runs on: after a frame that late, what moved in it
 *   says nothing about how it eases. The pages' slide is 280 ms.
 */
export function snapsIn({
  flags,
  report
}: Pick<MotionReport, 'flags' | 'report'>): MotionFlag[] {
  const { samples } = JSON.parse(readFileSync(report, 'utf8')) as {
    samples: { frames: Array<{ t: number }> }
  }
  const late = (frame: number, ms: number): boolean =>
    frame > 0 && samples.frames[frame].t - samples.frames[frame - 1].t >= ms
  const came = new Set(flags.filter(({ kind }) => kind === 'pop-in').map(named))
  const rest = unpaired(flags)
  // The frames in which a place or the pill itself went at once.
  const gone = new Set(
    rest
      .filter(flag => flag.kind === 'pop-out' && all(flag, PLACE_OR_PILL))
      .map(({ frames }) => frames.join())
  )
  // The frames in which the pill left a label it had covered.
  const uncovered = new Set(
    rest
      .filter(
        flag => flag.kind === 'pop-out' && all(flag, /^glass-tab-face-active$/)
      )
      .map(({ frames }) => frames.join())
  )
  return rest.filter(flag => {
    const [before, after] = flag.frames
    if (all(flag, /^(0-0|scoreboard-overlay|pill-band)$/)) return false
    if (all(flag, PILLS)) {
      if (late(before, 40) || late(after, 40)) return false
      if (flag.kind === 'pop-in' && all(flag, /^glass-tab-face-idle$/))
        return !uncovered.has(flag.frames.join())
      return flag.kind !== 'pop-out' || gone.has(flag.frames.join())
    }
    if (flag.kind === 'snap') return !late(before, 140) && !late(after, 140)
    if (flag.kind === 'pop-in') return !all(flag, /^(?!recap)/)
    if (flag.kind !== 'pop-out') return true
    return !came.has(named(flag)) && !late(after, 140)
  })
}
