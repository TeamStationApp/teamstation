import { expect } from 'chai'

import type { PracticeSettings } from '../../../../src/common/practiceSettings'
import type { ScheduleSettings } from '../../../../src/common/seasonScheduling'
import type { VenueDetail } from '../../../../src/common/venues'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  calendarTo,
  DESKTOP,
  setDay,
  tapTarget,
  tapUncovered,
  toPageEnd,
  weekKey
} from '../../../rigs/schedule/schedulerSteps'
import {
  api,
  labelCss,
  must,
  openStageWeb,
  pageHolds,
  stagePaths,
  tapLabel,
  tapText
} from '../../../rigs/schedule/seasonStages'

async function date(web: WebSession, day: string): Promise<void> {
  const first = await web.page.evaluate(() =>
    Array.from(document.querySelectorAll('[aria-label]'))
      .map(el => String(el.getAttribute('aria-label')))
      .find(s => /^\d{4}-\d{2}-\d{2}$/.test(s))
  )
  await calendarTo(web.m, web.page, day, first != null && day < first)
  await tapLabel(web, day)
}
async function range(
  web: WebSession,
  from: string,
  until: string
): Promise<void> {
  await date(web, from)
  await date(web, until)
  await tapText(web, 'Use this range')
}
const blockCss = (n: number): string => `[data-testid="practice-block-${n}"]`
async function setHours(
  web: WebSession,
  n: number,
  weekday: string,
  start: string,
  end: string
): Promise<void> {
  // Each window's week carries one label, so its day button names it.
  const button = `${blockCss(n)} [data-testid="week-day-${weekKey(weekday)}"]`
  await web.page.waitForSelector(button, { timeout: 15000 })
  const named = await web.page.evaluate(
    (css: string) =>
      String(document.querySelector(css)!.getAttribute('aria-label')),
    button
  )
  const list = named.slice(0, named.length - `: ${weekday}`.length)
  await setDay(web.m, web.page, list, weekday, start, end, blockCss(n))
}
async function getBlock(
  web: WebSession,
  n: number,
  control: string
): Promise<void> {
  await tapUncovered(web.m, blockCss(n) + ' ' + labelCss(control))
}
async function blocksAndBlackouts(ctx: HarnessContext): Promise<void> {
  const { web, ids, visit } = await openStageWeb(ctx, 'setup', {
    size: DESKTOP
  })
  await web.resize(DESKTOP)
  const paths = stagePaths(ids)
  const fieldId = must(ids.field, 'field')
  const venueId = must(ids.venue, 'venue')
  const venue = await api<VenueDetail>(
    web,
    'POST',
    '/venues/' + venueId + '/fields',
    { name: 'Practice area', sizes: [] }
  )
  const other = must(
    venue.fields.find(field => field.name === 'Practice area')?.id,
    'practice field'
  )
  const path = '/seasons/' + ids.season + '/practice-settings'
  const gamePath = '/seasons/' + ids.season + '/schedule-settings'
  const game = await api<{ settings: ScheduleSettings }>(web, 'GET', gamePath)
  await api(web, 'PUT', gamePath, {
    ...game.settings,
    timedBlackouts: [{ date: '2027-04-14', start: '16:00', end: '17:30' }]
  })
  await visit(paths.season(ids.season))
  await pageHolds(web, 'Practices')
  await pageHolds(web, 'Apr 14, 4:00 PM – 5:30 PM')
  await web.m.scrollUntilVisible({
    element: { text: 'Apr 14, 4:00 PM – 5:30 PM' },
    centerElement: true
  })
  await web.m.takeScreenshot(ctx.artifact('season-constraints-after.png'))
  await tapText(web, 'Practices')
  await tapLabel(web, 'Field 1')
  await tapLabel(web, 'Practice area')
  await web.resize({ width: 844, height: 390 })
  await tapLabel(web, 'Practice length')
  await tapText(web, '30 minutes')
  await tapLabel(web, 'Practice length')
  await tapText(web, '240 minutes')
  await tapLabel(web, 'Practice length')
  await tapText(web, 'Cancel')
  expect(
    (await api<PracticeSettings>(web, 'GET', path)).practiceMinutes
  ).equals(240)
  await web.resize(DESKTOP)
  await tapLabel(web, 'Practice length')
  await tapText(web, '120 minutes')
  await tapLabel(web, 'Practice length')
  await tapText(web, '90 minutes')
  await tapText(web, 'Add date window')
  await getBlock(web, 1, 'Date range')
  await range(web, '2027-02-02', '2027-03-06')
  await pageHolds(web, 'Feb 2, 2027 – Mar 6, 2027')
  for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'])
    await setHours(web, 1, day, '16:00', '19:00')
  await setHours(web, 1, 'Saturday', '08:00', '13:00')
  // Adjust the two steppers through their presented values.
  await setCount(web, 1, 'Weekday practices per week', 2)
  await setCount(web, 1, 'Weekend practices per week', 1)
  await tapText(web, 'Add date window')
  await getBlock(web, 2, 'Date range')
  await range(web, '2027-03-07', '2027-05-15')
  await pageHolds(web, 'Mar 7, 2027 – May 15, 2027')
  await setCount(web, 2, 'Weekday practices per week', 1)
  await setCount(web, 2, 'Weekend practices per week', 0)
  await tapTarget(web.m, {
    css: blockCss(2) + ' [role="button"]',
    text: 'Add blackout dates'
  })
  await range(web, '2027-03-30', '2027-04-03')
  await tapTarget(web.m, {
    css: blockCss(2) + ' [role="button"]',
    text: 'Add blackout dates'
  })
  await tapLabel(web, 'All day')
  await date(web, '2027-04-14')
  await tapLabel(web, '2027-04-14')
  await tapLabel(web, 'Blackout start time')
  await tapText(web, '4:00 PM')
  await tapLabel(web, 'Blackout end time')
  await tapText(web, '5:30 PM')
  await tapText(web, 'Use this range')
  await pageHolds(web, 'Apr 14, 4:00 PM – 5:30 PM')
  await getBlock(web, 2, 'Date range')
  await range(web, '2027-03-06', '2027-05-15')
  await pageHolds(web, 'Practice date windows can’t overlap')
  await web.page.reload({ waitUntil: 'domcontentloaded' })
  await pageHolds(web, 'Apr 14, 4:00 PM – 5:30 PM')
  await ctx.checkpoint('practice-blocks-survive-reload', {
    readBack: async () => {
      const saved = await api<PracticeSettings>(web, 'GET', path)
      expect(saved.fieldIds).to.have.members([fieldId, other])
      expect(saved.practiceMinutes).equals(90)
      expect(saved.sameSlot).equals(true)
      expect(saved.blocks).length(2)
      expect(saved.blocks[0]).deep.includes({
        from: '2027-02-02',
        until: '2027-03-06',
        weekdayPractices: 2,
        weekendPractices: 1
      })
      expect(saved.blocks[0].hours).deep.equals([
        ...Array.from({ length: 5 }, (_, i) => ({
          weekday: i + 1,
          start: '16:00',
          end: '19:00'
        })),
        { weekday: 6, start: '08:00', end: '13:00' }
      ])
      expect(saved.blocks[1]).deep.includes({
        from: '2027-03-07',
        until: '2027-05-15',
        weekdayPractices: 1,
        weekendPractices: 0,
        blackouts: [
          '2027-03-30',
          '2027-03-31',
          '2027-04-01',
          '2027-04-02',
          '2027-04-03'
        ],
        timedBlackouts: [{ date: '2027-04-14', start: '16:00', end: '17:30' }]
      })
    }
  })
  await web.m.takeScreenshot(ctx.artifact('season-practices.png'))
  // The page's foot at the desktop size: its last card and the space below.
  await toPageEnd(web)
  await ctx.checkpoint('practices-page-end', {
    expect: [{ text: 'Add date window', timeout: 20000 }]
  })
  await web.m.takeScreenshot(ctx.artifact('practices-page-end.png'))
}
async function setCount(
  web: WebSession,
  n: number,
  label: string,
  count: number
): Promise<void> {
  const current = await web.page.evaluate(
    ({ container, name }: { container: string; name: string }) => {
      const elements = document.querySelectorAll(container + ' [aria-label]')
      for (const element of Array.from(elements)) {
        const value = String(element.getAttribute('aria-label'))
        if (value.startsWith(name + ': '))
          return Number(value.slice(name.length + 2))
      }
      return -1
    },
    { container: blockCss(n), name: label }
  )
  expect(current).within(0, 7)
  for (let i = current; i !== count; i += i < count ? 1 : -1)
    await getBlock(web, n, (i < count ? 'Increase ' : 'Decrease ') + label)
}

export default defineHarness({
  id: 'schedule/practices/settings',
  title:
    'Practice date windows and blackouts persist and overlapping dates are refused',
  kind: 'e2e',
  covers: [
    'src/app/screens/SeasonPracticesScreen.tsx',
    'src/server/scheduler/practiceSettings.ts',
    'src/common/practiceSettings.ts'
  ],
  stack: 'isolated',
  fixtures: ['auto-scheduler-season'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  scenarios: { 'blocks-and-blackouts': blocksAndBlackouts }
})
