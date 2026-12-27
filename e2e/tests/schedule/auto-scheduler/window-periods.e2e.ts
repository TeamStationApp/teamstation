import { expect } from 'chai'

import { eventLocalFields } from '../../../../src/common/eventTime'
import type { SchedulePreview } from '../../../../src/common/schedulePreviews'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  api,
  centerOnPhone,
  DIVISION_TIMEZONE,
  labelled,
  literal,
  nodesOf,
  openedPreview,
  openStageApp,
  openStageWeb,
  pageHolds,
  pageText,
  stagePaths,
  storedSettings,
  tapLabel,
  tapText
} from '../../../rigs/schedule/divisionStages'
import {
  chooseRange,
  datesRow,
  gone,
  readerOf,
  tapUncovered
} from '../../../rigs/schedule/schedulerSteps'

/**
 * A division's game windows come in periods (legacy F3 and I4,
 * `src/app/autoSchedulerFixes{,IOS}.e2e.ts`). On the web a period ends on a
 * chosen date, the Auto-Scheduler warns of the days after it that no period
 * covers, a build places no game on them, and another division copies the
 * periods, asking before a second copy replaces them. On the iPhone the
 * question comes up in the sheet the source was picked in, iOS presenting
 * one modal at a time.
 */

const NO_WINDOWS = 'No date windows. No games can be scheduled.'
const REPLACE = 'Replace this division’s game windows?'

/** The playoffs' stored periods, as their settings answer them. */
async function playoffsWindows(
  web: Parameters<typeof api>[0],
  playoffs: string
): Promise<Array<{ from: string; until?: string }>> {
  return (
    await api<{
      settings: { windows: Array<{ from: string; until?: string }> }
    }>(
      web,
      'GET',
      `/divisions/${encodeURIComponent(playoffs)}/schedule-settings`
    )
  ).settings.windows.map(({ from, until }) => ({ from, until }))
}

/** F3 on the web, from the `setup` stage. */
async function webPeriods(ctx: HarnessContext): Promise<void> {
  const { web, ids, names, visit } = await openStageWeb(ctx, 'setup')
  const paths = stagePaths(ids)
  // The Regular division's first period, from Mar 1, ends on May 20. A
  // division's periods each end on a date (a86703d7e): Mar 1 runs to the day
  // before Jun 1, and Jun 1 to the division's last day.
  await visit(paths.division(ids.division))
  await pageHolds(web, 'Mar 1 – May 31')
  await pageHolds(web, 'Jun 1 – Jul 31')
  await tapUncovered(web.m, datesRow('Windows from Monday, March 1, 2027'))
  await chooseRange(web.m, readerOf(web), '2027-03-01', '2027-05-20')
  await pageHolds(web, 'Time windows saved.')
  await visit(paths.division(ids.division))
  await pageHolds(web, 'Mar 1 – May 20')
  await pageHolds(web, 'Jun 1 – Jul 31')
  await ctx.checkpoint('period-ends-may-20', {
    readBack: async () => {
      expect(await pageText(web)).not.includes('Mar 1 – May 31')
      // Each period is a card of its heading, its Dates row and its week, so
      // the section is tall: with its title just under the header, the first
      // period's heading sits below the header and clear of the floating
      // nav bar, framed with its dates and the top of its week; the second
      // period's heading, a card further down, is read by its text above.
      const frame = await web.web.evaluate(() => {
        const box = (text: string): DOMRect =>
          [...document.querySelectorAll('div, span')]
            .find(
              node => node.childElementCount === 0 && node.textContent === text
            )!
            .getBoundingClientRect()
        const nav = document.querySelector('[role="tablist"]:not([aria-label])')
        const title = box('Step 1: Date windows').top
        return {
          // Where the heading is once the title sits 22 px down.
          first: box('Mar 1 – May 20').top + 22 - title,
          nav: nav === null ? innerHeight : nav.getBoundingClientRect().top
        }
      })
      expect(frame.first).greaterThan(56)
      expect(frame.first).lessThan(frame.nav)
    }
  })
  await web.m.takeScreenshot(ctx.artifact('window-periods-after.png'))
  // The Auto-Scheduler warns of the days no period covers.
  await visit(paths.scheduler)
  const gap = `${names.regular} has no game windows May 21 – May 31.`
  await pageHolds(web, gap)
  await ctx.checkpoint('gap-warning', {
    readBack: async () => {
      const warning = await web.web.evaluate((text: string) => {
        const list = document.querySelector('[data-testid="early-warnings"]')
        return list !== null && String(list.textContent).includes(text)
      }, gap)
      expect(warning).equals(true)
    }
  })
  await web.m.takeScreenshot(ctx.artifact('window-gap-warning.png'))
  // A build places no game on those days.
  await tapText(web, 'Build schedule')
  await pageHolds(web, 'These divisions already have 2 upcoming games')
  await tapLabel(web, 'Work around them')
  const previewId = await openedPreview(web)
  await pageHolds(web, 'Publish this option')
  await ctx.checkpoint('no-game-in-gap', {
    expect: [{ text: 'Publish this option' }],
    readBack: async () => {
      const preview = await api<SchedulePreview>(
        web,
        'GET',
        `/schedule-previews/${encodeURIComponent(previewId)}`
      )
      const days = preview.options[0].games.map(
        game => eventLocalFields(game.startAt, DIVISION_TIMEZONE).date
      )
      expect(days.length).greaterThan(0)
      expect(
        days.filter(day => day >= '2027-05-21' && day <= '2027-05-31')
      ).deep.equals([])
    }
  })
  // The playoffs, with no windows, copy the Regular division's: the divisions
  // start together, and the June period starts after the playoffs end.
  await visit(paths.division(ids.playoffs))
  await pageHolds(web, NO_WINDOWS)
  await tapText(web, 'Copy from another division')
  await pageHolds(web, 'Copy game windows from')
  await labelled(web, names.regular)
  await pageHolds(web, '2027 · 2 periods')
  await web.m.takeScreenshot(ctx.artifact('copy-windows-after.png'))
  await tapLabel(web, names.regular)
  await pageHolds(web, `Game windows copied from ${names.regular}.`)
  await pageHolds(web, 'Mar 1 – May 20')
  const copied = [{ from: '2027-03-01', until: '2027-05-20' }]
  await ctx.checkpoint('windows-copied', {
    readBack: async () => {
      expect(await playoffsWindows(web, ids.playoffs)).deep.equals(copied)
    }
  })
  // A second copy asks before it replaces them. The first copy's notice
  // fades from the toast over the page first, so the one read after the
  // second copy is the second's.
  await gone(readerOf(web), `Game windows copied from ${names.regular}.`)
  await tapText(web, 'Copy from another division')
  await tapLabel(web, names.regular)
  await pageHolds(web, REPLACE)
  await tapLabel(web, 'Replace game windows')
  await web.web.waitFor(
    (question: string) => !String(document.body.textContent).includes(question),
    { timeout: 15000 },
    REPLACE
  )
  await pageHolds(web, `Game windows copied from ${names.regular}.`)
  await ctx.checkpoint('windows-replaced', {
    readBack: async () => {
      expect(await playoffsWindows(web, ids.playoffs)).deep.equals(copied)
    }
  })
}

/** I4 on the iPhone, from the `setup` stage. */
async function phoneCopy(ctx: HarnessContext): Promise<void> {
  const { m, ids, names, visit } = await openStageApp(ctx, 'setup')
  const stored = async (): Promise<Array<{ from: string; until?: string }>> =>
    (await storedSettings(ctx, ids.playoffs))?.windows ?? []
  const copiedText = literal(`Game windows copied from ${names.regular}.`)
  expect(await stored()).deep.equals([])
  await visit(stagePaths(ids).division(ids.playoffs))
  await m.assertVisible({ text: literal(NO_WINDOWS), timeout: 20000 })
  const copy = async (): Promise<void> => {
    // Once the playoffs have a period, its week fills the middle of the
    // screen, and a swipe from there holds instead of scrolling.
    await centerOnPhone(
      m,
      node => node.text === 'Copy from another division',
      'Copy from another division'
    )
    await m.tapOn({ text: 'Copy from another division', timeout: 15000 })
    await m.waitForAnimationToEnd()
    await m.assertVisible({ text: 'Copy game windows from', timeout: 20000 })
    await m.tapOn({ text: literal(names.regular), timeout: 15000 })
  }
  await copy()
  // The notice shows in the toast over the screen while it lasts: it is
  // read as it comes, before the screen settles and the checkpoint reads.
  await m.assertVisible({ text: copiedText, timeout: 20000 })
  await m.waitForAnimationToEnd()
  // The divisions start together, and the Regular division's June period starts
  // after the playoffs end, so only its first, open-ended period comes
  // across; the save cuts it at the playoffs' last day.
  const copied = [{ from: '2027-03-01', until: '2027-05-31' }]
  await ctx.checkpoint(
    'windows-copied',
    {
      readBack: async () => {
        expect(await stored()).deep.equals(copied)
      }
    },
    m
  )
  await m.takeScreenshot(ctx.artifact('copy-windows-first-ios.png'))
  // Again, over the period the playoffs now have, once the first notice has
  // faded, so the one read after the second copy is its own.
  await m.assertNotVisible({ text: copiedText, timeout: 15000 })
  await copy()
  await m.waitForAnimationToEnd()
  await ctx.checkpoint(
    'replace-asked-in-sheet',
    {
      expect: [
        { text: literal(REPLACE), timeout: 20000 },
        { text: 'Replace game windows' },
        { text: 'Copy game windows from', absent: true }
      ]
    },
    m
  )
  await m.takeScreenshot(ctx.artifact('copy-windows-replace-ios.png'))
  await m.tapOn({ text: 'Replace game windows', timeout: 15000 })
  await m.assertVisible({ text: copiedText, timeout: 20000 })
  await m.waitForAnimationToEnd()
  const until = Date.now() + 15000
  while ((await nodesOf(m)).some(node => node.text === REPLACE)) {
    if (Date.now() > until) throw new Error('The question stayed up')
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  await ctx.checkpoint(
    'windows-replaced',
    {
      readBack: async () => {
        expect(await stored()).deep.equals(copied)
      }
    },
    m
  )
  await m.takeScreenshot(ctx.artifact('copy-windows-replaced-ios.png'))
}

export default defineHarness({
  id: 'schedule/auto-scheduler/window-periods',
  title:
    "A division's game-window periods end on a chosen date, leave no game in the gap, and copy to another division, which asks before replacing its own",
  kind: 'e2e',
  covers: [
    'src/app/components/DateWindowsEditor.tsx',
    'src/app/screens/ScheduleDivisionScreen.tsx',
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/common/windowPeriods.ts',
    'src/server/routes/schedulingSetup.ts'
  ],
  stack: 'isolated',
  fixtures: ['auto-scheduler-division'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } },
    'ios-app': {
      devices: [{ role: 'admin', needs: ['ios-phone'], simulator: 'allowed' }]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'end-and-copy': async ctx => {
      if (ctx.surface === 'web-chromium') await webPeriods(ctx)
      else if (ctx.surface === 'ios-app') await phoneCopy(ctx)
      else
        throw new BlockedError(
          `runs on web-chromium or ios-app, not ${ctx.surface}`
        )
    }
  }
})
