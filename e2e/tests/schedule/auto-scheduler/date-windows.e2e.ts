import { expect } from 'chai'

import type { PracticeSettings } from '../../../../src/common/practiceSettings'
import type { ScheduleSettings } from '../../../../src/common/seasonScheduling'
import type { VenueDetail } from '../../../../src/common/venues'
import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  chooseRange,
  DESKTOP,
  scrollTo,
  tapUncovered
} from '../../../rigs/schedule/schedulerSteps'
import {
  api,
  labelCss,
  labelled,
  must,
  openPractices,
  openStageWeb,
  pageHolds,
  pageText,
  stagePaths,
  type StageWeb,
  tapLabel,
  tapText
} from '../../../rigs/schedule/seasonStages'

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
  return await web.page.evaluate(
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
  return await web.page.evaluate(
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
  return await web.page.evaluate((source: string) => {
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
  const grid = await web.page.evaluate((before: string) => {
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
  await pageHolds(web, 'No time windows. No games can be scheduled.')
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
  await chooseRange(web.m, web.page, `${year}-03-01`, `${year}-06-30`)
  const label = `Default hours from ${longDay(`${year}-03-01`)}`
  const dates = `Mar 1, ${year} – Jun 30, ${year}`
  await labelled(web, `Dates of ${label}: ${dates}`)
  await labelled(web, `${label}: Monday, 12:00 AM to 12:00 AM`)
  await tapText(web, 'Add blackout dates')
  await chooseRange(web.m, web.page, `${year}-04-10`, `${year}-04-12`)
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
  await pageHolds(web, 'No time windows. No games can be scheduled.')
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
  const games = `/seasons/${ids.season}/schedule-settings`
  const { settings } = await api<{ settings: ScheduleSettings }>(
    web,
    'GET',
    games
  )
  await api(web, 'PUT', games, { ...settings, blackouts })
  // A second season with windows, so the first offers to copy them.
  const other = `/seasons/${ids.playoffs}/schedule-settings`
  const playoffs = await api<{ settings: ScheduleSettings }>(web, 'GET', other)
  await api(web, 'PUT', other, {
    ...playoffs.settings,
    windows: [{ from: '2027-03-01', until: '2027-05-31', hours: WEEKDAYS }]
  })
  const practices = `/seasons/${ids.season}/practice-settings`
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

  await visit(paths.season(ids.season))
  await pageHolds(web, 'Copy from another season')
  await labelled(web, await blackout(april))
  const windows = await buttons(web, '^Remove Windows from ')
  expect(windows.length, 'the season’s windows').greaterThan(0)
  await shot(
    ctx,
    web,
    'season-dates',
    labelCss(windows[windows.length - 1].name),
    async () => {
      await sameSections(web, {
        pairs: 1,
        removes: [...windows.map(part => part.name), await blackout(april)]
      })
      const [add, copy, dark] = await buttons(
        web,
        '^(Add date window|Copy from another season|Add blackout dates)$'
      )
      expect([add.name, copy.name, dark.name]).deep.equals([
        'Add date window',
        'Copy from another season',
        'Add blackout dates'
      ])
      expect((copy.left + copy.right) / 2, 'copy centred').closeTo(
        (add.left + add.right) / 2,
        2
      )
    }
  )
  expect(await openEnded(web, 'Windows from '), 'a season window ends').equals(
    false
  )

  await visit(paths.scheduler)
  await web.m.tapOn({ text: 'Field Manager', timeout: 15000 })
  await tapUncovered(web.m, labelCss(`Open ${stage.names.park}`))
  await tapLabel(web, 'Open Field 1')
  await labelled(web, `Remove Field hours from ${march}`)
  await labelled(web, `Remove League hours from ${march}`)
  await labelled(web, `Remove blackout ${longDay('2027-04-17')}`)
  const fieldCards = async (): Promise<void> => {
    await sameSections(web, {
      pairs: 2,
      removes: [
        `Remove Field hours from ${march}`,
        await blackout(april),
        `Remove League hours from ${march}`,
        `Remove blackout ${longDay('2027-04-17')}`
      ]
    })
    const text = await pageText(web)
    expect(text).includes('The venue is also closed on these days:')
    expect(text, 'the venue’s blackout, with no Remove').includes('May 31')
  }
  await shot(
    ctx,
    web,
    'field-dates',
    labelCss(`Remove Field hours from ${march}`),
    fieldCards
  )
  expect(await openEnded(web, 'Field hours from '), 'a field window').equals(
    true
  )
  await shot(
    ctx,
    web,
    'league-dates',
    labelCss(`Remove League hours from ${march}`),
    fieldCards
  )

  await visit(paths.season(ids.season))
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

  // On the venue's hours, the field's own window controls lock.
  await api(
    web,
    'PUT',
    `/venues/${must(ids.venue, 'venue')}/fields/${must(ids.field, 'Field 1')}`,
    { windows: null }
  )
  await visit(paths.field)
  await web.page.waitForSelector('[aria-label^="Remove Field hours"]', {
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
  await chooseRange(web.m, web.page, '2027-03-01', '2027-10-31')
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
  expect(await pageText(web)).not.includes('Review clearing')
  await chooseRange(web.m, web.page, '2027-04-01', '2027-04-30')
  await pageHolds(web, 'Review clearing')
  await pageHolds(web, 'Apr 1')

  // A new season's dates.
  await visit(paths.league)
  await tapText(web, 'Create season')
  await web.m.tapOn({ css: 'input[aria-label="Season name"]', timeout: 15000 })
  await web.m.inputText({
    text: 'Demo Summer',
    css: 'input[aria-label="Season name"]'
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

  // A season's time frame, whose dates are exactly a season's.
  const settings = `/groups/season/${encodeURIComponent(ids.playoffs)}/settings`
  const seasonDates = async (): Promise<Array<string | null | undefined>> => {
    const { group } = await api<{
      group: { startsOn?: string | null; endsOn?: string | null }
    }>(web, 'GET', `/seasons/${ids.playoffs}`)
    return [group.startsOn, group.endsOn]
  }
  await visit(settings)
  await labelled(web, 'Time frame: Spring 2027')
  await ctx.checkpoint('time-frame-dates-row', {
    readBack: async () => {
      expect(await seasonDates()).deep.equals(['2027-03-01', '2027-05-31'])
    }
  })
  await web.m.takeScreenshot(ctx.artifact('time-frame-dates-row-after.png'))
  await tapLabel(web, 'Time frame: Spring 2027')
  await pageHolds(web, 'Use this range')
  await ctx.checkpoint('time-frame-picker', {
    readBack: async () => {
      for (const season of ['Winter', 'Spring', 'Summer', 'Fall'])
        await labelled(web, `${season} 2027`)
      // The season the dates are reads as the calendar's chosen tab, and
      // only it; the page behind the dialog has tabs of its own.
      const chosen = await web.page.evaluate(() =>
        [...document.querySelectorAll('[aria-modal="true"] [role="tab"]')]
          .filter(tab => tab.getAttribute('aria-selected') === 'true')
          .map(tab => tab.getAttribute('aria-label'))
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
    expect(await seasonDates()).deep.equals(['2027-06-01', '2027-08-31'])
  })
  await tapLabel(web, 'Time frame: Summer 2027')
  await chooseRange(web.m, web.page, '2027-06-05', '2027-08-15')
  await labelled(web, 'Time frame: Jun 5, 2027 – Aug 15, 2027')
  await eventually(async () => {
    expect(await seasonDates()).deep.equals(['2027-06-05', '2027-08-15'])
  })
  // The address of the screen the row replaced.
  await visit(`${settings}/time-frame`)
  const custom = 'Time frame: Jun 5, 2027 – Aug 15, 2027'
  await labelled(web, custom)
  // At a phone's width the row keeps its title whole and its range and
  // chevron inside it; a range too long for one line breaks after its dash.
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
    'src/app/screens/ScheduleClearSheet.tsx',
    'src/app/screens/ScheduleSeasonScreen.tsx',
    'src/app/screens/SeasonPracticesScreen.tsx',
    'src/app/screens/VenueScreen.tsx'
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
  scenarios: {
    'add-and-remove': addAndRemove,
    'same-everywhere': sameEverywhere,
    'date-rows': dateRows
  }
})
