import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { ScheduleSettings } from '../../../../src/common/divisionScheduling'
import {
  openAllDay,
  wallInstant,
  weekdayOf
} from '../../../../src/common/fieldAvailability'
import { gameCalendarDay } from '../../../../src/common/gameTime'
import type { PracticeSettings } from '../../../../src/common/practiceSettings'
import type { SchedulePreview } from '../../../../src/common/schedulePreviews'
import type { VenueDetail, VenueSummary } from '../../../../src/common/venues'
import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { waitForCss } from '../../../core/webReads'
import {
  api,
  fieldsRowCss,
  labelCss,
  labelled,
  must,
  openedPreview,
  openPractices,
  openStageWeb,
  pageHolds,
  pageText,
  PHONE,
  stagePaths,
  type StageWeb,
  tapLabel,
  tapText
} from '../../../rigs/schedule/divisionStages'
import {
  chooseRange,
  DESKTOP,
  readerOf,
  scrollTo,
  tapUncovered
} from '../../../rigs/schedule/schedulerSteps'

/**
 * Tall enough for a window's card and the first blackout under it. A
 * screenshot is taken at the size the browser opened with, whatever `resize`
 * said since, so the browser opens at this one.
 */
const TALL = { width: 1280, height: 1200 }
const BLUE = 'rgb(29, 78, 216)'
const BLACK = 'rgb(0, 0, 0)'
const WEEKDAYS = [1, 2, 3, 4, 5].map(weekday => ({
  weekday,
  start: '17:00',
  end: '21:00'
}))
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6].map(weekday => ({
  weekday,
  start: '00:00',
  end: '24:00'
}))
/** What each screen's date windows section says when it has none. */
const OPEN_ALL_DAY = 'No date windows: open every day, all day.'
const NO_GAMES = 'No date windows. No games can be scheduled.'
const NO_PRACTICES = 'No date windows. No practices can be scheduled.'
const NO_TIME = 'No date windows. No games or practices can be scheduled.'
/** Event Info's warning of a game outside its field's hours. */
const NOT_OPEN = 'is not open for all of this game'

/** "2027-03-01" as "Monday, March 1, 2027". */
const longDay = (date: string): string =>
  new Intl.DateTimeFormat('en', {
    timeZone: 'UTC',
    dateStyle: 'full'
  }).format(new Date(`${date}T12:00:00Z`))

/**
 * A Dates row named `<title>: <range>` as the page lays it out now: whether its
 * title is whole, whether its range and chevron are inside the row, how many
 * lines each half of the range takes, and whether the range is broken between
 * its halves.
 */
async function rowGeometry(
  web: WebSession,
  label: string
): Promise<{
  titleWhole: boolean
  inside: boolean
  halfLines: number[]
  split: boolean
}> {
  const [title, range] = label.split(': ')
  return await web.web.evaluate(
    (css: string, titleText: string, rangeText: string) => {
      const named = document.querySelector<HTMLElement>(css)
      if (named == null) throw new Error(`no row ${css}`)
      const nodes = [...named.querySelectorAll<HTMLElement>('*')]
      const head = nodes.find(
        node => node.children.length === 0 && node.textContent === titleText
      )
      const value = [...nodes]
        .reverse()
        .find(node => node.textContent === rangeText)
      const chevron = nodes.find(node => node.textContent === 'chevron_right')
      // No optional chaining: the test build would call a helper the page lacks.
      const column = head == null ? null : head.parentElement
      const row = column == null ? null : column.parentElement
      if (head == null || value == null || chevron == null || row == null)
        throw new Error(`the row ${css} is missing a part`)
      const end =
        row.getBoundingClientRect().right -
        parseFloat(getComputedStyle(row).paddingRight)
      const styles = getComputedStyle(value)
      const set = parseFloat(styles.lineHeight)
      const line = Number.isNaN(set) ? parseFloat(styles.fontSize) * 1.2 : set
      const halves = [...value.children].map(half =>
        half.getBoundingClientRect()
      )
      const mark = chevron.getBoundingClientRect()
      return {
        titleWhole: head.scrollWidth <= head.clientWidth + 1,
        inside:
          mark.right <= end + 0.5 &&
          value.getBoundingClientRect().right <= mark.left + 0.5,
        halfLines: halves.map(half => Math.round(half.height / line)),
        split: halves.length === 2 && halves[1].top > halves[0].top + 1
      }
    },
    labelCss(label),
    title,
    range
  )
}

/** Whether a button with this text is on the page now, outside a hidden scene. */
async function offered(web: WebSession, text: string): Promise<boolean> {
  return await web.web.evaluate(
    (wanted: string) =>
      [...document.querySelectorAll('[role="button"]')].some(
        node =>
          String(node.textContent).trim() === wanted &&
          node.closest('[aria-hidden="true"]') === null
      ),
    text
  )
}

interface Part {
  name: string
  left: number
  right: number
  top: number
  color: string
  locked: boolean
}

/** Every button the page shows whose label or text is kept by `pattern`, top down. */
async function buttons(web: WebSession, pattern: string): Promise<Part[]> {
  return await web.web.evaluate((source: string) => {
    const wanted = new RegExp(source)
    return [...document.querySelectorAll('[role="button"]')]
      .filter(node => node.closest('[aria-hidden="true"]') === null)
      .map(node => {
        const box = node.getBoundingClientRect()
        return {
          // No `??`: sucrase's helper for it is not in the page.
          name: node.hasAttribute('aria-label')
            ? String(node.getAttribute('aria-label'))
            : String(node.textContent).trim(),
          left: box.left,
          right: box.right,
          top: box.top + window.scrollY,
          color: getComputedStyle(node).backgroundColor,
          locked: node.getAttribute('aria-disabled') === 'true'
        }
      })
      .filter(part => wanted.test(part.name))
      .sort((a, b) => a.top - b.top)
  }, pattern)
}

/**
 * What every screen's date sections share: each section's blue pill comes
 * before its black one, all are centred on one line at their own width, and
 * each card's Remove is at the same right edge, above its window's dates.
 */
async function sameSections(
  web: WebSession,
  expected: { pairs: number; removes: string[] }
): Promise<void> {
  const pills = await buttons(web, '^Add (date window|blackout dates)$')
  expect(
    pills.map(pill => [pill.name, pill.color]),
    'date windows, then blackout dates'
  ).deep.equals(
    Array.from({ length: expected.pairs }, () => [
      ['Add date window', BLUE],
      ['Add blackout dates', BLACK]
    ]).flat()
  )
  const centres = pills.map(pill => (pill.left + pill.right) / 2)
  const rows = await buttons(web, '^Dates of ')
  const removes = await buttons(web, '^Remove ')
  expect(
    removes.map(remove => remove.name),
    'one Remove to a card'
  ).deep.equals(expected.removes)
  const card = rows[0]
  for (const [index, pill] of pills.entries()) {
    expect(centres[index], `${pill.name} centred`).closeTo(
      (card.left + card.right) / 2,
      2
    )
    expect(pill.right - pill.left, `${pill.name} at its own width`).lessThan(
      (card.right - card.left) / 2
    )
  }
  for (const remove of removes)
    expect(remove.right, `${remove.name} at the right`).closeTo(
      removes[0].right,
      1
    )
  for (const row of rows) {
    const window = row.name.slice('Dates of '.length, row.name.indexOf(': '))
    const remove = removes.find(part => part.name === `Remove ${window}`)
    expect(remove?.top, `Remove above ${window}'s dates`).lessThan(row.top)
  }
}

/** The open calendar's weeks start on Monday; `prefix` is before a day's name. */
async function mondayFirst(web: WebSession, prefix: string): Promise<void> {
  // The calendar's dialog opens growing from a point, its columns as one.
  await web.m.waitForAnimationToEnd()
  const grid = await web.web.evaluate((before: string) => {
    const days = [...document.querySelectorAll('[aria-label]')]
      .map(node => ({
        label: String(node.getAttribute('aria-label')),
        left: node.getBoundingClientRect().left
      }))
      .filter(
        cell =>
          cell.label.startsWith(before) &&
          /^\d{4}-\d{2}-\d{2}$/.test(cell.label.slice(before.length))
      )
      .map(cell => ({ date: cell.label.slice(before.length), left: cell.left }))
    const letters = [...document.querySelectorAll('div')]
      .filter(
        node =>
          node.childElementCount === 0 &&
          /^(Mo|Tu|We|Th|Fr|Sa|Su)$/.test(String(node.textContent))
      )
      .map(node => ({
        text: String(node.textContent),
        left: node.getBoundingClientRect().left
      }))
      .sort((a, b) => a.left - b.left)
    return { days, letters: letters.map(letter => letter.text) }
  }, prefix)
  expect(grid.letters).deep.equals(['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'])
  expect(grid.days.length, 'a month of days').greaterThan(27)
  const columns = [
    ...new Set(grid.days.map(cell => Math.round(cell.left)))
  ].sort((a, b) => a - b)
  for (const { date, left } of grid.days) {
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay()
    expect(
      columns.indexOf(Math.round(left)),
      `${date} under its weekday`
    ).equals((weekday + 6) % 7)
  }
}

/** Frames `css` under the header, checks the state and takes `<name>-after.png`. */
async function shot(
  ctx: HarnessContext,
  web: WebSession,
  name: string,
  css: string,
  readBack: () => Promise<void>
): Promise<void> {
  await web.m.waitForAnimationToEnd()
  await scrollTo(web.m, { css }, 'start')
  await ctx.checkpoint(name, { readBack })
  await web.m.takeScreenshot(ctx.artifact(`${name}-after.png`))
}

async function addAndRemove(ctx: HarnessContext): Promise<void> {
  const stage = await openStageWeb(ctx, 'setup', { size: TALL })
  const { web, ids, visit } = stage
  const path = `/venues/${must(ids.venue, 'venue')}`
  const year = new Date().getFullYear() + 1
  const venue = async (): Promise<VenueDetail> =>
    await api<VenueDetail>(web, 'GET', path)
  await api(web, 'PUT', path, {
    defaultWindows: [],
    defaultBlackouts: [],
    defaultTimedBlackouts: []
  })
  await visit(stagePaths(ids).venue)
  await pageHolds(web, OPEN_ALL_DAY)
  await ctx.checkpoint('venue-dates-empty', {
    readBack: async () => {
      const pills = await buttons(web, '^Add (date window|blackout dates)$')
      expect(pills.map(pill => [pill.name, pill.color])).deep.equals([
        ['Add date window', BLUE],
        ['Add blackout dates', BLACK]
      ])
    }
  })

  await tapText(web, 'Add date window')
  await chooseRange(web.m, readerOf(web), `${year}-03-01`, `${year}-06-30`)
  const label = `Default hours from ${longDay(`${year}-03-01`)}`
  const dates = `Mar 1, ${year} – Jun 30, ${year}`
  await labelled(web, `Dates of ${label}: ${dates}`)
  await labelled(web, `${label}: Monday, 12:00 AM to 12:00 AM`)
  await tapText(web, 'Add blackout dates')
  await chooseRange(web.m, readerOf(web), `${year}-04-10`, `${year}-04-12`)
  await pageHolds(web, 'Apr 10 – Apr 12 · 3 days')
  await shot(ctx, web, 'venue-dates', labelCss(`Remove ${label}`), async () => {
    await eventually(async () => {
      const saved = await venue()
      expect(saved.defaultWindows).deep.equals([
        { from: `${year}-03-01`, until: `${year}-06-30`, hours: EVERY_DAY }
      ])
      expect(saved.defaultBlackouts).deep.equals([
        `${year}-04-10`,
        `${year}-04-11`,
        `${year}-04-12`
      ])
    })
    const removes = await buttons(web, '^Remove ')
    expect(removes).length(2)
    await sameSections(web, {
      pairs: 1,
      removes: [`Remove ${label}`, removes[1].name]
    })
  })

  await tapLabel(web, `Remove ${label}`)
  await labelled(web, `Remove ${label}`, false)
  await eventually(async () => {
    expect((await venue()).defaultWindows).deep.equals([])
  })
  await visit(stagePaths(ids).venue)
  await pageHolds(web, OPEN_ALL_DAY)
  await ctx.checkpoint('window-removed', {
    expect: [{ text: '.*Apr 10 – Apr 12 · 3 days.*' }],
    readBack: async () => {
      expect((await venue()).defaultBlackouts).length(3)
    }
  })
}

/** Windows and one blackout on every screen that has dates. */
async function datesEverywhere(stage: StageWeb): Promise<void> {
  const { web, ids } = stage
  const venue = `/venues/${must(ids.venue, 'venue')}`
  const field = must(ids.field, 'Field 1')
  const windows = [{ from: '2027-03-01', until: '2027-06-30', hours: WEEKDAYS }]
  const blackouts = ['2027-04-10', '2027-04-11', '2027-04-12']
  await api(web, 'PUT', venue, { defaultBlackouts: ['2027-05-31'] })
  await api(web, 'PUT', `${venue}/fields/${field}`, { windows, blackouts })
  await api(web, 'PUT', `/leagues/${ids.league}/fields/${field}/league-hours`, {
    windows,
    blackouts: ['2027-04-17'],
    timedBlackouts: []
  })
  const games = `/divisions/${ids.division}/schedule-settings`
  const { settings } = await api<{ settings: ScheduleSettings }>(
    web,
    'GET',
    games
  )
  await api(web, 'PUT', games, { ...settings, blackouts })
  // A second division with windows, so the first offers to copy them.
  const other = `/divisions/${ids.playoffs}/schedule-settings`
  const playoffs = await api<{ settings: ScheduleSettings }>(web, 'GET', other)
  await api(web, 'PUT', other, {
    ...playoffs.settings,
    windows: [{ from: '2027-03-01', until: '2027-05-31', hours: WEEKDAYS }]
  })
  const practices = `/divisions/${ids.division}/practice-settings`
  const saved = await api<PracticeSettings>(web, 'GET', practices)
  await api(web, 'PUT', practices, {
    ...saved,
    blackouts,
    timedBlackouts: [],
    blocks: [
      {
        from: '2027-03-01',
        until: '2027-04-30',
        hours: WEEKDAYS,
        weekdayPractices: 1,
        weekendPractices: 0
      }
    ]
  })
}

/**
 * Opens a league's own times for the field on screen, from the league's row
 * in its League time windows list, whose name starts with the league's.
 */
async function openLeagueTimes(web: WebSession, league: string): Promise<void> {
  const row = `[role="button"][aria-label^=${JSON.stringify(league + ', ')}]:not([aria-hidden="true"] *)`
  await waitForCss(web, row, { timeout: 15000 })
  await tapUncovered(web.m, row)
}

/** Opens a window's dates, reads whether it may be open-ended, and cancels. */
async function openEnded(web: WebSession, name: string): Promise<boolean> {
  const [row] = await buttons(web, `^Dates of ${name}`)
  await tapUncovered(web.m, labelCss(row.name))
  await pageHolds(web, 'Use this range')
  const open = await offered(web, 'No end date')
  await tapText(web, 'Cancel')
  return open
}

async function sameEverywhere(ctx: HarnessContext): Promise<void> {
  const stage = await openStageWeb(ctx, 'setup', { size: TALL })
  const { web, ids, visit } = stage
  await datesEverywhere(stage)
  const paths = stagePaths(ids)
  const march = longDay('2027-03-01')
  const april = `Remove blackout ${longDay('2027-04-10')}`
  /** The blackout's own Remove, whose name goes on to its last day. */
  const blackout = async (from: string): Promise<string> =>
    (await buttons(web, `^${from}`))[0]?.name ?? `no ${from}`

  await visit(paths.division(ids.division))
  await pageHolds(web, 'Copy from another division')
  await labelled(web, await blackout(april))
  const windows = await buttons(web, '^Remove Windows from ')
  expect(windows.length, 'the division’s windows').greaterThan(0)
  await shot(
    ctx,
    web,
    'division-dates',
    labelCss(windows[windows.length - 1].name),
    async () => {
      await sameSections(web, {
        pairs: 1,
        removes: [...windows.map(part => part.name), await blackout(april)]
      })
      const [add, copy, dark] = await buttons(
        web,
        '^(Add date window|Copy from another division|Add blackout dates)$'
      )
      expect([add.name, copy.name, dark.name]).deep.equals([
        'Add date window',
        'Copy from another division',
        'Add blackout dates'
      ])
      expect((copy.left + copy.right) / 2, 'copy centred').closeTo(
        (add.left + add.right) / 2,
        2
      )
    }
  )
  expect(
    await openEnded(web, 'Windows from '),
    'a division window ends'
  ).equals(false)

  await visit(paths.scheduler)
  await tapUncovered(web.m, fieldsRowCss(ids.league))
  await tapUncovered(web.m, labelCss(`Open ${stage.names.park}`))
  await tapLabel(web, 'Open Field 1')
  await labelled(web, `Remove Field hours from ${march}`)
  await shot(
    ctx,
    web,
    'field-dates',
    labelCss(`Remove Field hours from ${march}`),
    async () => {
      await sameSections(web, {
        pairs: 1,
        removes: [`Remove Field hours from ${march}`, await blackout(april)]
      })
      const text = await pageText(web)
      expect(text).includes('The venue is also closed on these days:')
      expect(text, 'the venue’s blackout, with no Remove').includes('May 31')
    }
  )
  expect(await openEnded(web, 'Field hours from '), 'a field window').equals(
    true
  )
  // The league's hours for the field are on its own screen, from its row.
  await openLeagueTimes(web, stage.names.league)
  await labelled(web, `Remove League hours from ${march}`)
  await shot(
    ctx,
    web,
    'league-dates',
    labelCss(`Remove League hours from ${march}`),
    async () => {
      await sameSections(web, {
        pairs: 1,
        removes: [
          `Remove League hours from ${march}`,
          `Remove blackout ${longDay('2027-04-17')}`
        ]
      })
    }
  )

  await visit(paths.division(ids.division))
  await openPractices(web)
  await labelled(web, `Remove Date window from ${march}`)
  await shot(
    ctx,
    web,
    'practice-dates',
    '[data-testid="practice-block-1"]',
    async () => {
      await sameSections(web, {
        pairs: 1,
        removes: [`Remove Date window from ${march}`, await blackout(april)]
      })
    }
  )
  expect(
    await openEnded(web, 'Date window from '),
    'a practice window ends'
  ).equals(false)

  // On the venue's hours, the field's own window controls lock. The park is
  // made with no date windows, which is open all day and shows no window, so
  // it is given its one undated window, every day off, as a venue saved with
  // no hours held one.
  await api(web, 'PUT', `/venues/${must(ids.venue, 'venue')}`, {
    defaultWindows: [{ from: '0001-01-01', hours: [] }]
  })
  await api(
    web,
    'PUT',
    `/venues/${must(ids.venue, 'venue')}/fields/${must(ids.field, 'Field 1')}`,
    { windows: null }
  )
  await visit(paths.field)
  await waitForCss(web, '[aria-label^="Remove Field hours"]', {
    timeout: 15000
  })
  await shot(
    ctx,
    web,
    'field-locked-dates',
    '[aria-label^="Remove Field hours"]',
    async () => {
      const parts = await buttons(
        web,
        '^(Remove Field hours|Dates of Field hours|Add date window$)'
      )
      expect(parts.length, 'the window’s three controls').least(3)
      expect(
        parts.filter(part => !part.locked).map(part => part.name)
      ).deep.equals([])
    }
  )
}

async function dateRows(ctx: HarnessContext): Promise<void> {
  const stage = await openStageWeb(ctx, 'setup', { size: DESKTOP })
  const { web, ids, visit } = stage
  const paths = stagePaths(ids)
  const field = must(ids.field, 'Field 1')
  const fieldDates = async (): Promise<Array<string | null | undefined>> => {
    const venue = await api<VenueDetail>(
      web,
      'GET',
      `/venues/${must(ids.venue, 'venue')}`
    )
    const saved = venue.fields.find(item => item.id === field)
    return [saved?.startsOn, saved?.endsOn]
  }

  // The field's active dates, as the world seeds Field 1.
  await visit(paths.field)
  const seeded = 'Dates: Oct 1, 2026 – Sep 30, 2027'
  await labelled(web, seeded)
  await shot(ctx, web, 'field-dates-row', labelCss(seeded), async () => {
    expect(await offered(web, 'Open all year')).equals(false)
  })
  await tapLabel(web, seeded)
  await ctx.checkpoint('range-calendar', {
    expect: [{ text: 'Clear dates' }],
    readBack: async () => {
      await mondayFirst(web, '')
    }
  })
  await web.m.takeScreenshot(ctx.artifact('range-calendar-after.png'))
  await chooseRange(web.m, readerOf(web), '2027-03-01', '2027-10-31')
  await labelled(web, 'Dates: Mar 1, 2027 – Oct 31, 2027')
  await eventually(async () => {
    expect(await fieldDates()).deep.equals(['2027-03-01', '2027-10-31'])
  })
  await tapLabel(web, 'Dates: Mar 1, 2027 – Oct 31, 2027')
  await tapText(web, 'Clear dates')
  await labelled(web, 'Dates: Open all year')
  await eventually(async () => {
    expect(await fieldDates()).deep.equals([null, null])
  })
  await tapLabel(web, 'Dates: Open all year')
  await pageHolds(web, 'Use this range')
  expect(await offered(web, 'Clear dates'), 'nothing to clear').equals(false)
  await tapText(web, 'Cancel')

  // The Clear sheet swaps itself for the calendar: one dialog at a time.
  await visit(paths.scheduler)
  await tapText(web, 'Clear games and practices…')
  await labelled(web, 'Clear date range')
  await ctx.checkpoint('clear-dates-row', {
    expect: [{ text: 'Review clearing' }]
  })
  await web.m.takeScreenshot(ctx.artifact('clear-dates-row-after.png'))
  await tapLabel(web, 'Clear date range')
  await pageHolds(web, 'Use this range')
  // The sheet fades out under the calendar, then is gone.
  await eventually(async () => {
    expect(await pageText(web)).not.includes('Review clearing')
  })
  await chooseRange(web.m, readerOf(web), '2027-04-01', '2027-04-30')
  await pageHolds(web, 'Review clearing')
  await pageHolds(web, 'Apr 1')

  // A new division's dates.
  // On the league's Divisions tab, in no season: one in a season takes that
  // season's dates.
  await visit(paths.league)
  await tapText(web, 'Divisions')
  await tapLabel(web, 'Create division')
  await tapLabel(web, 'No season')
  await web.m.tapOn({
    css: 'input[aria-label="Division name"]',
    timeout: 15000
  })
  await web.m.inputText({
    text: 'Demo Summer',
    css: 'input[aria-label="Division name"]'
  })
  await tapText(web, 'Continue')
  await labelled(web, 'Dates: Not set')
  await ctx.checkpoint('create-group-dates-row', {
    readBack: async () => {
      expect(await offered(web, 'Custom time frame')).equals(false)
    }
  })
  await web.m.takeScreenshot(ctx.artifact('create-group-dates-row-after.png'))
  await tapLabel(web, 'Dates: Not set')
  await pageHolds(web, 'Use this range')
  await mondayFirst(web, '')
  await tapText(web, 'Cancel')

  // A division's time frame, whose dates are exactly a division's.
  const settings = `/groups/division/${encodeURIComponent(ids.playoffs)}/settings`
  const divisionDates = async (): Promise<Array<string | null | undefined>> => {
    const { group } = await api<{
      group: { startsOn?: string | null; endsOn?: string | null }
    }>(web, 'GET', `/divisions/${ids.playoffs}`)
    return [group.startsOn, group.endsOn]
  }
  await visit(settings)
  await labelled(web, 'Time frame: Spring 2027')
  await ctx.checkpoint('time-frame-dates-row', {
    readBack: async () => {
      expect(await divisionDates()).deep.equals(['2027-03-01', '2027-05-31'])
    }
  })
  await web.m.takeScreenshot(ctx.artifact('time-frame-dates-row-after.png'))
  await tapLabel(web, 'Time frame: Spring 2027')
  await pageHolds(web, 'Use this range')
  await ctx.checkpoint('time-frame-picker', {
    readBack: async () => {
      for (const division of ['Winter', 'Spring', 'Summer', 'Fall'])
        await labelled(web, `${division} 2027`)
      // The season the dates are reads as the calendar's checked row, and
      // only it.
      const chosen = await web.web.evaluate(() =>
        [...document.querySelectorAll('[aria-modal="true"] [role="radio"]')]
          .filter(row => row.getAttribute('aria-checked') === 'true')
          .map(row => row.getAttribute('aria-label'))
      )
      expect(chosen).deep.equals(['Spring 2027'])
      await mondayFirst(web, '')
    }
  })
  await web.m.takeScreenshot(ctx.artifact('time-frame-picker-after.png'))
  await tapLabel(web, 'Year 2027')
  await ctx.checkpoint('time-frame-year', { expect: [{ text: 'Done' }] })
  await web.m.takeScreenshot(ctx.artifact('time-frame-year-after.png'))
  await tapText(web, 'Cancel')
  await tapLabel(web, 'Summer 2027')
  await tapText(web, 'Use this range')
  await labelled(web, 'Time frame: Summer 2027')
  await eventually(async () => {
    expect(await divisionDates()).deep.equals(['2027-06-01', '2027-08-31'])
  })
  await tapLabel(web, 'Time frame: Summer 2027')
  await chooseRange(web.m, readerOf(web), '2027-06-05', '2027-08-15')
  await labelled(web, 'Time frame: Jun 5, 2027 – Aug 15, 2027')
  await eventually(async () => {
    expect(await divisionDates()).deep.equals(['2027-06-05', '2027-08-15'])
  })
  // The address of the screen the row replaced.
  await visit(`${settings}/time-frame`)
  const custom = 'Time frame: Jun 5, 2027 – Aug 15, 2027'
  await labelled(web, custom)
  // At a phone's width the row keeps its title whole and its range and
  // chevron inside it; a range too long for one line breaks after its dash.
  // Sized here first: a browser that cannot be resized is a Mason gap, which
  // inside the checkpoint would read as a failed check.
  await web.resize({ width: 320, height: DESKTOP.height })
  await ctx.checkpoint('time-frame-phone-widths', {
    readBack: async () => {
      try {
        for (const width of [320, 360, 375, 402]) {
          await web.resize({ width, height: DESKTOP.height })
          await eventually(async () => {
            const row = await rowGeometry(web, custom)
            expect(row.titleWhole, `${width}: the title whole`).equals(true)
            expect(row.inside, `${width}: inside the row`).equals(true)
            expect(
              row.halfLines,
              `${width}: each date on one line`
            ).deep.equals([1, 1])
            if (width === 320)
              expect(row.split, '320: broken after the dash').equals(true)
          })
        }
      } finally {
        // Back to the size the stage opened with, which screenshots are taken at.
        await web.resize(DESKTOP)
      }
      await eventually(async () => {
        expect((await rowGeometry(web, custom)).split, 'one line').equals(false)
      })
    }
  })

  await visit(
    `/groups/team/${encodeURIComponent(ids.team('Owls'))}/create-game`
  )
  await web.m.tapOn({
    css: '[role="button"][aria-label^="Date: "]',
    timeout: 15000
  })
  await pageHolds(web, 'Use date')
  await ctx.checkpoint('event-calendar', {
    readBack: async () => {
      await mondayFirst(web, 'Choose ')
    }
  })
  await web.m.takeScreenshot(ctx.artifact('event-calendar-after.png'))
}

/** Keeps the screen as a checkpoint left it. */
async function keepScreen(
  ctx: HarnessContext,
  web: WebSession,
  file: string
): Promise<void> {
  await web.m.waitForAnimationToEnd()
  await web.m.takeScreenshot(ctx.artifact(`${file}.png`))
}

/** A second browser on a phone, signed in as `role`. */
async function second(
  ctx: HarnessContext,
  role: string
): Promise<{ web: WebSession }> {
  const web = await ctx.browser(PHONE)
  await web.m.openLink({ link: ctx.stack.origin + '/' })
  await ctx.signIn(role, web.m)
  return { web }
}

/** Waits until the screen on top holds `text`. */
async function topHolds(
  web: WebSession,
  text: string,
  timeout = 15000
): Promise<void> {
  await web.web.waitFor(
    (wanted: string) => {
      // No `??` or `?.` in here: this runs in the page, which has no helper
      // for them.
      let root: Element = document.body
      const scene = document.querySelector('[data-scene-role="top"]')
      if (scene !== null) root = scene
      return String((root as HTMLElement).innerText).includes(wanted)
    },
    { timeout },
    text
  )
}

/**
 * Brings the top screen's element whose own text is `text`, or a step header
 * `Step <n>: <text>`, to the top under the app's header, as the rig's
 * `scrollTo(…, 'start')` does, but only on the screen on top: a screen pushed
 * over another keeps the one beneath mounted, with texts of its own.
 */
async function toTop(web: WebSession, text: string): Promise<void> {
  const found = await web.web.evaluate((wanted: string) => {
    let root: Element = document.body
    const scene = document.querySelector('[data-scene-role="top"]')
    if (scene !== null) root = scene
    // The deepest element of any tag whose text is the wanted text: a title
    // may be a heading, and its text may sit in nested elements.
    const matches = [...root.querySelectorAll('*')].filter(item => {
      const own = String(item.textContent)
      return own === wanted || own.replace(/^Step \d+: /, '') === wanted
    })
    if (matches.length === 0) return false
    const node = matches[matches.length - 1]
    node.scrollIntoView({ block: 'start' })
    let scroller = node.parentElement
    while (scroller !== null && scroller.scrollHeight <= scroller.clientHeight)
      scroller = scroller.parentElement
    if (scroller !== null) scroller.scrollTop -= 72
    else window.scrollBy(0, -72)
    return true
  }, text)
  if (!found) throw new Error(`Nothing reads ${text} on the screen on top`)
  await web.m.waitForAnimationToEnd()
}

/**
 * Whether the top screen's line reading `line` is drawn as its line reading
 * `beneath` is, in font, size and colour: a date windows section's empty
 * line against the Blackout dates step's under it.
 */
async function drawnAlike(
  web: WebSession,
  line: string,
  beneath: string
): Promise<void> {
  const styles = await web.web.evaluate(
    (texts: string[]) => {
      let root: Element = document.body
      const scene = document.querySelector('[data-scene-role="top"]')
      if (scene !== null) root = scene
      return texts.map(text => {
        const nodes = [...root.querySelectorAll('*')].filter(
          node => node.childElementCount === 0 && node.textContent === text
        )
        if (nodes.length === 0) return null
        const style = getComputedStyle(nodes[nodes.length - 1])
        return [style.fontFamily, style.fontSize, style.color]
      })
    },
    [line, beneath]
  )
  expect(styles[0], line).not.equals(null)
  expect(styles[1], beneath).not.equals(null)
  expect(styles[0], `${line} drawn as ${beneath}`).deep.equals(styles[1])
}

interface OpenWorld {
  world: StageWeb
  venueId: string
  fieldId: string
  venueName: string
}

/**
 * The open-by-default world: a new venue made through the API from a
 * scripted place, claimed by the `setup` league and approved by a site
 * administrator, its one field (the `Main field` every venue is made with)
 * given the division's size and nothing else; the Regular division on that
 * field with no game windows. The `setup` stage's divisions have no practice
 * settings.
 */
async function openWorld(ctx: HarnessContext): Promise<OpenWorld> {
  const world = await openStageWeb(ctx, 'setup')
  const { web, ids, manifest } = world
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('this stack has no control routes')
  const venueName = `Willow Park ${manifest.nonce}`
  await control.call('PUT', 'places', {
    query: venueName,
    answer: {
      id: `e2e-willow-park-${manifest.nonce}`,
      displayName: { text: venueName },
      formattedAddress: '5 Demo Way, Demo City',
      location: { latitude: 34.005, longitude: 13.005 },
      primaryType: 'park'
    }
  })
  const found = await api<{ items: VenueSummary[] }>(
    web,
    'GET',
    `/venues?query=${encodeURIComponent(venueName)}`
  )
  const placeId = must(
    found.items.find(item => item.name === venueName)?.placeId,
    'the scripted place'
  )
  const venue = await api<VenueDetail>(web, 'POST', '/venues', {
    placeId,
    leagueId: ids.league
  })
  const venueId = must(venue.id ?? undefined, 'the new venue')
  const fieldId = must(venue.fields[0]?.id, 'its field')
  const site = await second(ctx, 'siteAdmin')
  await api(
    site.web,
    'POST',
    `/venues/${encodeURIComponent(venueId)}/claims/${encodeURIComponent(venue.claims[0].id)}/decisions`,
    { decision: 'approve' }
  )
  await api(
    web,
    'PUT',
    `/venues/${encodeURIComponent(venueId)}/fields/${encodeURIComponent(fieldId)}`,
    { sizes: ['50/70'] }
  )
  const settingsPath = `/divisions/${encodeURIComponent(ids.division)}/schedule-settings`
  const read = await api<{ settings: ScheduleSettings }>(
    web,
    'GET',
    settingsPath
  )
  await api(web, 'PUT', settingsPath, {
    ...read.settings,
    fieldIds: [fieldId],
    windows: []
  })
  return { world, venueId, fieldId, venueName }
}

/**
 * A venue and field nobody gave date windows or hours are open all
 * day, every day, and every date windows section says what its empty list
 * means; a division on that field builds games at hours its old empty
 * availability closed, and none is warned of being outside the field's
 * hours.
 */
async function openByDefault(ctx: HarnessContext): Promise<void> {
  const { world, venueId, fieldId, venueName } = await openWorld(ctx)
  const { web, ids, names, visit } = world
  const venuePath = `/venues/${encodeURIComponent(venueId)}`
  const venue = async (): Promise<VenueDetail> =>
    await api<VenueDetail>(web, 'GET', venuePath)
  const settingsPath = `/divisions/${encodeURIComponent(ids.division)}/schedule-settings`

  // The venue: no date windows, which is open every day, all day.
  await visit(venuePath)
  await topHolds(web, 'Date windows')
  await ctx.checkpoint('open-by-default-empty', {
    readBack: async () => {
      expect((await venue()).defaultWindows).deep.equals([])
      await topHolds(web, OPEN_ALL_DAY)
      await drawnAlike(web, OPEN_ALL_DAY, 'No blackout days.')
    }
  })
  await toTop(web, 'Date windows')
  await keepScreen(ctx, web, 'venue-dates-empty-after')

  // Its field, opened from the venue, on the venue's hours: the same.
  await visit(venuePath)
  await labelled(web, 'Open Main field')
  await tapLabel(web, 'Open Main field')
  await topHolds(web, 'Field sizes')
  await ctx.checkpoint('field-dates-empty', {
    readBack: async () => {
      const read = await venue()
      expect(read.defaultWindows).deep.equals([])
      expect(
        read.fields.find(field => field.id === fieldId)?.windows ?? null,
        'on the venue’s hours'
      ).equals(null)
      await topHolds(web, OPEN_ALL_DAY)
      await drawnAlike(web, OPEN_ALL_DAY, 'No blackout days for this field.')
    }
  })
  await toTop(web, 'Date windows')
  await keepScreen(ctx, web, 'field-dates-empty-after')

  // The division with no game windows schedules no games.
  await visit(stagePaths(ids).division(ids.division))
  await topHolds(web, NO_GAMES)
  await ctx.checkpoint('division-dates-empty', {
    readBack: async () => {
      const read = await api<{ settings: ScheduleSettings }>(
        web,
        'GET',
        settingsPath
      )
      expect(read.settings.windows).deep.equals([])
      await drawnAlike(
        web,
        NO_GAMES,
        'No blackout days. Games may be played any day of the division.'
      )
    }
  })
  await toTop(web, 'Date windows')
  await keepScreen(ctx, web, 'division-dates-empty-after')

  // Its practices, with no practice settings, schedule none.
  await visit(stagePaths(ids).division(ids.division))
  await pageHolds(web, 'Schedule practices')
  await openPractices(web)
  await topHolds(web, 'Preferred practice times')
  await ctx.checkpoint('practices-dates-empty', {
    readBack: async () => {
      const settings = await api<PracticeSettings>(
        web,
        'GET',
        `/divisions/${encodeURIComponent(ids.division)}/practice-settings`
      )
      expect(settings.blocks).deep.equals([])
      await topHolds(web, NO_PRACTICES)
      await drawnAlike(web, NO_PRACTICES, 'No blackout days.')
    }
  })
  await toTop(web, 'Date windows')
  await keepScreen(ctx, web, 'practices-dates-empty-after')

  // The league's own hours for the field, with no window, leave it no time.
  const hoursPath = `/leagues/${encodeURIComponent(ids.league)}/fields/${encodeURIComponent(fieldId)}/league-hours`
  await api(web, 'PUT', hoursPath, {
    windows: [],
    blackouts: [],
    timedBlackouts: []
  })
  await visit(stagePaths(ids).fieldManager)
  await pageHolds(web, 'Field Manager')
  await labelled(web, `Open ${venueName}`)
  await tapLabel(web, `Open ${venueName}`)
  await labelled(web, 'Open Main field')
  await tapLabel(web, 'Open Main field')
  await topHolds(web, 'League time windows')
  await ctx.checkpoint('league-hours-dates-empty', {
    readBack: async () => {
      const hours = await api<{ windows: unknown[] | null }>(
        web,
        'GET',
        hoursPath
      )
      expect(hours.windows).deep.equals([])
      // The field's own section still says it is open.
      await topHolds(web, OPEN_ALL_DAY)
      // The league's own screen, opened from the row its empty windows give
      // it, says it has no time.
      await openLeagueTimes(web, names.league)
      await topHolds(web, NO_TIME)
      await drawnAlike(web, NO_TIME, 'No blackout days for this league.')
    }
  })
  await toTop(web, 'Date windows')
  await keepScreen(ctx, web, 'league-hours-dates-empty-after')
  await api(web, 'PUT', hoursPath, {
    windows: null,
    blackouts: [],
    timedBlackouts: []
  })

  // Games on Sunday mornings alone, every Sunday of the division: hours the
  // field's old empty availability closed. Hour-long games with no buffer
  // and two a team keep the build small, three to a Sunday morning.
  const { timezone } = await venue()
  const zone = must(timezone ?? undefined, 'the venue’s zone')
  const { settings } = await api<{ settings: ScheduleSettings }>(
    web,
    'GET',
    settingsPath
  )
  const from = must(settings.startsOn ?? undefined, 'the division’s start')
  const until = must(settings.endsOn ?? undefined, 'the division’s end')
  await api(
    web,
    'PUT',
    `/leagues/${encodeURIComponent(ids.league)}/schedule-setup`,
    {
      divisionIds: [ids.division],
      fieldIds: [fieldId]
    }
  )
  await api(web, 'PUT', settingsPath, {
    ...settings,
    fieldIds: [fieldId],
    gameMinutes: 60,
    bufferMinutes: 0,
    regularGames: 2,
    exhibitionGames: 0,
    windows: [
      { from, until, hours: [{ weekday: 0, start: '06:00', end: '09:00' }] }
    ]
  })
  await visit(stagePaths(ids).scheduler)
  await tapText(web, 'Build schedule')
  await web.web.waitFor(
    () =>
      location.pathname.includes('/scheduler/previews/') ||
      document.body.innerText.includes('Work around them'),
    { timeout: 120000 }
  )
  if (
    await web.web.evaluate(
      () => !location.pathname.includes('/scheduler/previews/')
    )
  )
    await tapLabel(web, 'Work around them')
  const previewId = await openedPreview(web)
  const previewPath = `/schedule-previews/${encodeURIComponent(previewId)}`
  const built = await api<SchedulePreview>(web, 'GET', previewPath)
  const placed = built.options[0]?.games ?? []
  /** A game's day, weekday and wall times at the field. */
  const local = (startAt: string, endAt: string): string => {
    const time = (at: string): string =>
      new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hour: 'numeric',
        minute: '2-digit'
      }).format(new Date(at))
    const day = gameCalendarDay(startAt, zone)
    return `${day} ${longDay(day).split(',')[0]} ${time(startAt)} – ${time(endAt)}`
  }
  await ctx.checkpoint('open-by-default-built', {
    readBack: async () => {
      expect(placed.length, 'games placed').greaterThan(0)
      for (const game of placed) {
        const day = gameCalendarDay(game.startAt, zone)
        expect(game.fieldId, game.key).equals(fieldId)
        expect(weekdayOf(day), `${game.key} on a Sunday`).equals(0)
        expect(
          Date.parse(game.startAt),
          `${game.key} starts before 9:00 AM`
        ).lessThan(wallInstant(day, '09:00', zone))
      }
    }
  })
  await pageHolds(web, 'Publish this option')
  await tapText(web, 'Publish this option')
  // The notice says the publication went through; the preview says so too.
  await pageHolds(web, 'games scheduled', 60000)
  const publication = await api<SchedulePreview>(web, 'GET', previewPath)
  expect(publication.status, 'the preview’s status').equals('published')
  const gameIds = (publication.published ?? [])
    .map(game => game.gameId)
    .filter((id): id is string => id != null)
  const warnings = new Map<string, unknown[]>()
  for (const id of gameIds)
    warnings.set(
      id,
      (
        await api<{ fieldWarnings?: unknown[] }>(
          web,
          'GET',
          `/events/${encodeURIComponent(id)}/info`
        )
      ).fieldWarnings ?? []
    )
  // The first game's Info, as a person reads it.
  const first = must(gameIds[0], 'a published game')
  await visit(`/games/${encodeURIComponent(first)}?tab=info`)
  await pageHolds(web, venueName)
  await ctx.checkpoint('open-by-default-published', {
    readBack: async () => {
      expect(gameIds.length, 'games published').greaterThan(0)
      for (const [id, found] of warnings)
        expect(found, `${id}’s field warnings`).deep.equals([])
      expect(await pageText(web)).not.includes(NOT_OPEN)
    }
  })
  const field = (await venue()).fields.find(item => item.id === fieldId)
  writeFileSync(
    ctx.artifact('open-by-default.log'),
    [
      `$ GET /api/v1${venuePath}`,
      `${venueName}: date windows ${JSON.stringify((await venue()).defaultWindows)}; Main field windows ${JSON.stringify(field?.windows ?? null)} (the venue’s), read as ${JSON.stringify(openAllDay())}`,
      `$ GET /api/v1${settingsPath}`,
      `division windows: Sunday 6:00–9:00 AM, ${from} to ${until} (${zone})`,
      `$ GET /api/v1${previewPath}`,
      `${placed.length} games placed, ${gameIds.length} published:`,
      ...placed.map(
        game =>
          `${local(game.startAt, game.endAt)} on ${game.fieldId === fieldId ? 'Main field' : game.fieldId}`
      ),
      ...gameIds.flatMap(id => [
        `$ GET /api/v1/events/${id}/info`,
        `field warnings: ${JSON.stringify(warnings.get(id))}`
      ])
    ].join('\n') + '\n'
  )
}

export default defineHarness({
  id: 'schedule/auto-scheduler/date-windows',
  title:
    'Date windows, blackout dates and date ranges, the same on every screen',
  kind: 'e2e',
  covers: [
    'src/app/components/DateWindowsEditor.tsx',
    'src/app/components/BlackoutDatesEditor.tsx',
    'src/app/components/BluePillButton.tsx',
    'src/app/components/DateRangeRow.tsx',
    'src/app/components/DateRangePicker.tsx',
    'src/app/components/EventScheduleFields.tsx',
    'src/app/components/ListRow.tsx',
    'src/app/screens/CreateGroupScreen.tsx',
    'src/app/screens/FieldScreen.tsx',
    'src/app/screens/GroupSettingsScreen.tsx',
    'src/app/screens/LeagueFieldTimesScreen.tsx',
    'src/app/screens/LeagueTimeWindowsList.tsx',
    'src/app/screens/ScheduleClearSheet.tsx',
    'src/app/screens/ScheduleDivisionScreen.tsx',
    'src/app/screens/DivisionPracticesScreen.tsx',
    'src/app/screens/VenueScreen.tsx',
    'src/common/fieldAvailability.ts'
  ],
  stack: 'isolated',
  fixtures: ['auto-scheduler-division'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'add-and-remove': addAndRemove,
    'same-everywhere': sameEverywhere,
    'date-rows': dateRows,
    'open-by-default': openByDefault
  }
})
