import { expect } from 'chai'

import type { ScheduleSettings } from '../../../../src/common/divisionScheduling'
import type { FieldSize } from '../../../../src/common/venues'
import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  api,
  labelCss,
  labelled,
  literal,
  must,
  openStageApp,
  openStageWeb,
  pageHolds,
  pageText,
  stagePaths,
  storedSettings,
  tapLabel,
  tapText
} from '../../../rigs/schedule/divisionStages'
import { revealCell } from '../../../rigs/schedule/gridOnPhone'
import {
  gone,
  readerOf,
  tapUncovered
} from '../../../rigs/schedule/schedulerSteps'

/**
 * A division's constraints live in one grid row and its own page (legacy
 * `src/app/deviceAutoScheduler{,IOS}.e2e.ts`). On the web every division is a
 * row of one table whose numeric columns save with Tab, whose size and
 * doubleheader pickers persist and whose weekly maxima refuse what is out of
 * range; the division's page disables a field of another size than the
 * division's and sets its fields, with none chosen stopping a run; its title
 * hands off to the header. On an iPad the weekly maximum takes a number from
 * the keyboard and the division's page moves a date window's start.
 */

/** Waits for a grid cell to be open with all of its number selected. */
async function numberSelected(web: WebSession, label: string): Promise<void> {
  await web.web.waitFor(
    (selector: string) => {
      const input = document.querySelector(selector)
      return (
        input instanceof HTMLInputElement &&
        document.activeElement === input &&
        input.value.length > 0 &&
        input.selectionStart === 0 &&
        input.selectionEnd === input.value.length
      )
    },
    { timeout: 15000 },
    `input[aria-label="Edit ${label}"]`
  )
}

/** The web half, from the `setup` stage (the legacy E7). */
async function webConstraints(ctx: HarnessContext): Promise<void> {
  const { web, ids, names, visit } = await openStageWeb(ctx, 'setup')
  const paths = stagePaths(ids)
  const fieldId = must(ids.field, 'Field 1')
  const regular = names.regular
  const fieldOne = `${names.park}/Field 1`
  const constraints = paths.division(ids.division)
  // Each screen the change touched opens on what it now shows.
  for (const [name, path, word] of [
    [
      'scheduler',
      paths.scheduler,
      'Step 7: Select division schedule constraints'
    ],
    // The division's own page: its windows, blackout days and fields;
    // its weekday limits are the grid's since a86703d7e.
    ['constraints', constraints, 'Times are local to each field.'],
    ['venue', paths.venue, 'Step 2: Date windows'],
    ['field', paths.field, 'Step 3: Date windows']
  ]) {
    await visit(path)
    await pageHolds(web, word)
    await ctx.checkpoint(`${name}-opens`, { readBack: async () => undefined })
    await web.m.takeScreenshot(ctx.artifact(`${name}-after.png`))
  }
  await visit(paths.scheduler)
  await pageHolds(web, 'Step 7: Select division schedule constraints')
  await ctx.checkpoint('one-table', {
    readBack: async () => {
      const body = String(
        await web.web.evaluate(() => document.body.textContent)
      ).toLowerCase()
      expect(body).not.includes('fields for this run')
      expect(body).not.includes('schedule settings')
      expect(
        await web.web.evaluate(
          () =>
            document.querySelectorAll('[data-testid="division-schedule-grid"]')
              .length
        )
      ).equals(1)
    }
  })
  // Off and on again: the division's checkbox, "Auto-schedule <division>" (a86703d7e).
  await tapUncovered(web.m, labelCss(`Auto-schedule ${names.playoffs}`))
  await tapUncovered(web.m, labelCss(`Auto-schedule ${names.playoffs}`))
  const rowLabels = [
    'Game length in minutes',
    'Time between games in minutes',
    'Games'
  ]
  await tapUncovered(web.m, labelCss(`${regular} Game length in minutes: 90`))
  for (const [index, value] of ['95', '15', '4'].entries()) {
    await numberSelected(web, `${regular} ${rowLabels[index]}`)
    await web.m.inputText({ text: value })
    await web.m.pressKey({ key: 'TAB' })
  }
  // Past # Games, Tab opens the weekly maximum: there is no exhibition
  // column. Escape leaves it as it was.
  await numberSelected(
    web,
    `${regular} Most games a team plays on weekdays in a week`
  )
  await web.m.pressKey({ key: 'ESCAPE' })
  await ctx.checkpoint('columns-saved-with-tab', {
    readBack: async () => {
      const saved = await storedSettings(ctx, ids.division)
      expect([
        saved?.gameMinutes,
        saved?.bufferMinutes,
        saved?.regularGames,
        saved?.maxGamesOnWeekdays
      ]).deep.equals([95, 15, 4, 200])
    }
  })
  await web.m.tapOn({ css: `[aria-label^="${regular} Size:"]`, timeout: 15000 })
  await tapText(web, '50/70')
  await web.m.tapOn({
    css: `[aria-label^="${regular} Doubleheaders:"]`,
    timeout: 15000
  })
  await tapText(web, 'Allowed')
  await labelled(web, `${regular} Doubleheaders: Allowed`)
  // The weekly maxima are the table's cells, beside the preferred days.
  const weekdays = `${regular} Most games a team plays on weekdays in a week`
  await web.m.tapOn({ css: labelCss(`${weekdays}: 200`), timeout: 15000 })
  await numberSelected(web, weekdays)
  await web.m.inputText({ text: '201' })
  await web.m.pressKey({ key: 'ENTER' })
  await pageHolds(web, 'Max weekday games: choose 0 to 200.')
  // Refused, it stays, selected, to be typed over.
  await numberSelected(web, weekdays)
  await web.m.inputText({ text: '2' })
  await web.m.pressKey({ key: 'ENTER' })
  await labelled(web, `${weekdays}: 2`)
  await visit(constraints)
  await pageHolds(web, 'Division Scheduling Constraints')
  await ctx.checkpoint('maxima-in-the-grid-only', {
    readBack: async () => {
      expect(await pageText(web)).not.includes('Max games on weekdays')
      expect(
        (await storedSettings(ctx, ids.division))?.maxGamesOnWeekdays
      ).equals(2)
    }
  })
  // The size is the grid's: here a field of another one can't be chosen.
  const settingsPath = `/divisions/${encodeURIComponent(ids.division)}/schedule-settings`
  const { settings } = await api<{ settings: ScheduleSettings }>(
    web,
    'GET',
    settingsPath
  )
  const sized = async (fieldSize: FieldSize): Promise<void> => {
    await api(web, 'PUT', settingsPath, {
      ...settings,
      fieldSize,
      fieldIds: []
    })
    await visit(constraints)
    await labelled(web, fieldOne)
  }
  await sized('60/90')
  await ctx.checkpoint('size-disables-field', {
    readBack: async () => {
      expect(
        await web.web.evaluate(
          (label: string) =>
            document
              .querySelector(`[aria-label="${label}"]`)!
              .getAttribute('aria-disabled'),
          fieldOne
        )
      ).equals('true')
    }
  })
  await sized('50/70')
  await tapLabel(web, fieldOne)
  await pageHolds(web, 'Fields saved.')
  // Each save's notice is the toast over the page, which fades: a notice
  // the next save repeats is waited out first, so the one read is its own.
  await gone(readerOf(web), 'Fields saved.')
  await tapLabel(web, fieldOne)
  await pageHolds(web, 'Fields saved.')
  await ctx.checkpoint('no-field-chosen', {
    readBack: async () => {
      expect((await storedSettings(ctx, ids.division))?.fieldIds).not.includes(
        fieldId
      )
    }
  })
  // An empty field selection stops a run.
  await visit(paths.scheduler)
  await pageHolds(web, 'no chosen field')
  await visit(constraints)
  await pageHolds(web, 'Step 3: Select fields to use')
  await tapLabel(web, fieldOne)
  await pageHolds(web, 'Fields saved.')
  await ctx.checkpoint('field-chosen-again', {
    readBack: async () => {
      expect((await storedSettings(ctx, ids.division))?.fieldIds).includes(
        fieldId
      )
    }
  })
  // Scrolled down, the page's title hands off to the header.
  await web.m.scrollUntilVisible({
    element: { css: labelCss('Add a field from the registry') },
    direction: 'DOWN',
    timeout: 20000
  })
  await web.web.waitFor(
    () =>
      [...document.querySelectorAll('div')].some(
        node =>
          node.textContent === 'Division Scheduling Constraints' &&
          node.children.length === 0 &&
          node.getBoundingClientRect().top >= 0 &&
          node.getBoundingClientRect().top < 100 &&
          Number(getComputedStyle(node.parentElement!).opacity) > 0.9
      ),
    { timeout: 15000 }
  )
  await web.m.takeScreenshot(ctx.artifact('constraints-header-after.png'))
  // The Auto-Scheduler wide, as a desk shows it.
  await web.resize({ width: 1200, height: 900 })
  await visit(paths.scheduler)
  await pageHolds(web, 'Step 7: Select division schedule constraints')
  await ctx.checkpoint('scheduler-wide', { readBack: async () => undefined })
  await web.m.takeScreenshot(ctx.artifact('scheduler-wide.png'))
}

/** The iPad half, from the `setup` stage. */
async function tabletConstraints(ctx: HarnessContext): Promise<void> {
  const { m, ids, names, visit } = await openStageApp(ctx, 'setup', 'tablet')
  const tap = async (text: string): Promise<void> => {
    await m.tapOn({ text: literal(text), timeout: 20000 })
    await m.waitForAnimationToEnd()
  }
  const weekdays = `${names.regular} Most games a team plays on weekdays in a week`
  const weekend = `${names.regular} Most games a team plays on the weekend in a week`
  await visit(stagePaths(ids).scheduler)
  // An iPad held upright shows the weekly maxima only once the grid is slid.
  await revealCell(m, `grid-cell-${ids.division}-maxGamesOnWeekend`)
  await m.assertVisible({ text: literal(`${weekdays}: 200`), timeout: 30000 })
  await tap(`${weekdays}: 200`)
  // The number is selected, so what is typed replaces it.
  await m.inputText({ text: '2' })
  await m.takeScreenshot(ctx.artifact('constraints-ios-keyboard.png'))
  await m.hideKeyboard()
  await tap(`${weekend}: 200`)
  await m.hideKeyboard()
  await ctx.checkpoint(
    'weekday-maximum-saved',
    { expect: [{ text: literal(`${weekdays}: 2`), timeout: 30000 }] },
    m
  )
  await visit(stagePaths(ids).division(ids.division))
  await m.assertVisible({
    text: 'Division Scheduling Constraints',
    timeout: 30000
  })
  await m.takeScreenshot(ctx.artifact('constraints-ios-after.png'))
  const settings = await storedSettings(ctx, ids.division)
  expect(settings?.maxGamesOnWeekdays).equals(2)
  // The division's second window is moved to start a day later.
  const dates = {
    text: literal('Dates of Windows from Tuesday, June 1, 2027: ') + '.*'
  }
  await m.scrollUntilVisible({
    element: dates,
    centerElement: true,
    timeout: 20000
  })
  await m.tapOn({ ...dates, timeout: 20000 })
  await m.waitForAnimationToEnd()
  await m.assertVisible({ text: 'Use this range', timeout: 30000 })
  await tap('2027-06-02')
  await tap('Next month')
  await tap('2027-07-31')
  await m.takeScreenshot(ctx.artifact('constraints-ios-date.png'))
  await tap('Use this range')
  await ctx.checkpoint(
    'dated-period-added',
    {
      expect: [
        {
          text: literal('Remove Windows from Wednesday, June 2, 2027'),
          timeout: 30000
        },
        { text: 'Division Scheduling Constraints' }
      ],
      readBack: async () => {
        // The screen shows the window from the tap, before its save
        // answers: read until it is stored.
        await eventually(async () => {
          const after = await storedSettings(ctx, ids.division)
          expect(after?.windows.length, 'stored windows').equals(
            settings!.windows.length
          )
          expect(after?.windows[1].from).equals('2027-06-02')
        })
      }
    },
    m
  )
  await m.takeScreenshot(ctx.artifact('constraints-ios-header.png'))
}

export default defineHarness({
  id: 'schedule/auto-scheduler/division-constraints',
  title:
    "A division's constraints save from one grid row and its own page: numbers with Tab, pickers, maxima in range, field size and fields; on an iPad by the keyboard",
  kind: 'e2e',
  covers: [
    'src/app/screens/DivisionScheduleGrid.tsx',
    'src/app/screens/ScheduleDivisionScreen.tsx',
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/app/components/DateWindowsEditor.tsx',
    'src/common/divisionScheduling.ts',
    'src/server/routes/schedulingSetup.ts'
  ],
  stack: 'isolated',
  fixtures: ['auto-scheduler-division'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } },
    'ios-app': {
      devices: [{ role: 'tablet', needs: ['ipad'], simulator: 'allowed' }]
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
    'grid-and-constraints': async ctx => {
      if (ctx.surface === 'web-chromium') await webConstraints(ctx)
      else if (ctx.surface === 'ios-app') await tabletConstraints(ctx)
      else
        throw new BlockedError(
          `runs on web-chromium or ios-app, not ${ctx.surface}`
        )
    }
  }
})
