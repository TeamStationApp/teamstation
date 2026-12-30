import { expect } from 'chai'

import { MOTION_FRAMES_GAP, pageFor } from '../../core/masonGap'
import { checkMotion, type MotionReport } from '../../core/motion'
import type { HarnessContext, WebSession } from '../../core/spec'

/**
 * How a scenario makes its state changes: `off` performs each and lets the
 * page come to rest; `normal` performs it inside `checkMotion`.
 */
export type Motion = 'off' | 'normal'

export interface StateChanges {
  /** Makes one state change; `label` names its report and strip. */
  change: (
    label: string,
    act: () => Promise<unknown>,
    ignore?: Array<string | RegExp>
  ) => Promise<void>
  /** No check flagged anything, and each saw its change. */
  clean: () => void
}

/**
 * The state changes of one browser. With a motion mode they need the
 * puppeteer page, so a mesh browser's row is Blocked here, naming the gap,
 * before any step is taken.
 */
export function stateChanges(
  ctx: HarnessContext,
  web: WebSession,
  motion: Motion
): StateChanges {
  if (motion === 'off')
    return {
      change: async (_label, act) => {
        await act()
        await web.m.waitForAnimationToEnd()
      },
      clean: () => {}
    }
  const page = pageFor(web, MOTION_FRAMES_GAP)
  const reports: MotionReport[] = []
  return {
    change: async (label, act, ignore = []) => {
      reports.push(
        await checkMotion(page, label, act, {
          dir: ctx.artifact('motion'),
          stripAlways: true,
          ignore
        })
      )
    },
    clean: () => {
      expect(
        reports
          .filter(report => report.flags.length > 0)
          .map(
            report =>
              `${report.label}: ${report.flags.map(flag => flag.detail).join('; ')}`
          ),
        'motion flags'
      ).deep.equals([])
      expect(
        reports.filter(report => !report.changed).map(report => report.label),
        'motion checks that saw no change'
      ).deep.equals([])
    }
  }
}
