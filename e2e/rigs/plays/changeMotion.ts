import { expect } from 'chai'

import {
  checkMotion,
  type CheckOptions,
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
