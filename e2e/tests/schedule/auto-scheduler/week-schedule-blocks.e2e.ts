import { readFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  dragStep,
  minutesOf
} from '../../../../src/app/components/weekScheduleGeometry'
import { clockLabel, compactClockLabel } from '../../../../src/common/clockText'
import type { ScheduleSettings } from '../../../../src/common/divisionScheduling'
import type { PracticePreview } from '../../../../src/common/practicePreviews'
import type { PracticeSettings } from '../../../../src/common/practiceSettings'
import type { VenueDetail, WeekdayHours } from '../../../../src/common/venues'
import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { readTextField } from '../../../core/typeInto'
import { typeKeys } from '../../../rigs/app/keyboardDock'
import { pressActionKey } from '../../../rigs/app/pageKeyboard'
import {
  filmed,
  motion,
  motionClean,
  type Session
} from '../../../rigs/motionSession'
import {
  api,
  centerOnPhone,
  labelCss,
  labelled,
  must,
  type Node,
  nodesOf,
  openPractices,
  openStageApp,
  openStageWeb,
  pageHolds,
  sqlRows,
  type StageIds,
  stagePaths,
  tapText
} from '../../../rigs/schedule/divisionStages'
import {
  type FieldBorder,
  fieldBorder
} from '../../../rigs/schedule/fieldBorder'
import { steer } from '../../../rigs/schedule/gridOnPhone'
import {
  buildPracticeRun,
  openPracticeWorld,
  selectDivisions
} from '../../../rigs/schedule/practiceRuns'
import {
  DESKTOP,
  disabled,
  FIELD_ONE_HOURS,
  leaveWeek,
  scrollTo,
  tapUncovered,
  typeTime,
  weekSaved
} from '../../../rigs/schedule/schedulerSteps'

/**
 * Every per-weekday editor is the week of schedule blocks: Monday to
 * Sunday, a day button over each column, its start and end fields, and a
 * block on a midnight-to-midnight track. Typed times autocorrect and save
 * once the focus leaves the week; a field on the venue's hours shows them
 * read-only; a day turned on is open all day. A touch drags a block only
 * after a 250 ms hold, so a flick still scrolls; a mouse drags at once; Tab
 * runs the day buttons and then each day's start and end. A practice
 * window's week takes 30-minute steps, and the practices built keep to it.
 * In the phone app a swipe scrolls, a held drag moves Monday's end, and a
 * finger that rests on a track below the block and then drags scrolls. A
 * field that goes to the venue's hours and back has dashed borders while it
 * is read-only and solid ones after, and takes typing again.
 */

const FIELD_WEEK = 'Field hours from Existing hours'
const VENUE_WEEK = 'Default hours from Existing hours'
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
const DAY_NAMES = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday'
]
const PHONE_TOUCH = { width: 402, height: 874 }
/** The hold that starts a touch drag. */
const HOLD_MS = 250
/** A week's root, its parts read by their test ids. */
const WEEK = '[data-testid="week-schedule-blocks"]'
/** Every weekday open all day: Field 1's own hours in this spec. */
const ALL_DAY: WeekdayHours[] = Array.from({ length: 7 }, (_, weekday) => ({
  weekday,
  start: '00:00',
  end: '24:00'
}))
/** A window with no dates, as the screens call `Existing hours`. */
const EXISTING = '0001-01-01'

interface Box {
  x: number
  y: number
  width: number
  height: number
}
interface Point {
  x: number
  y: number
}

/**
 * Field 1's own hours, every weekday all day; the venue's default hours,
 * Field 1's world hours; and the Regular division's one game window over its
 * own dates holding the same hours, Sunday off.
 */
async function seedWeeks(web: WebSession, ids: StageIds): Promise<void> {
  const venue = `/venues/${must(ids.venue, 'venue')}`
  await api(web, 'PUT', `${venue}/fields/${must(ids.field, 'Field 1')}`, {
    windows: [{ from: EXISTING, hours: ALL_DAY }]
  })
  await api(web, 'PUT', venue, {
    defaultWindows: [{ from: EXISTING, hours: FIELD_ONE_HOURS }]
  })
  const url = `/divisions/${ids.division}/schedule-settings`
  const { settings } = await api<{ settings: ScheduleSettings }>(
    web,
    'GET',
    url
  )
  await api(web, 'PUT', url, {
    ...settings,
    windows: [
      {
        from: settings.startsOn,
        until: settings.endsOn,
        hours: FIELD_ONE_HOURS
      }
    ]
  })
}

/** The box of the first element `css` finds outside a hidden scene. */
async function boxOf(web: WebSession, css: string): Promise<Box> {
  await web.page.waitForSelector(css, { timeout: 15000 })
  return await web.page.evaluate((selector: string) => {
    const node = [...document.querySelectorAll(selector)].find(
      item => item.closest('[aria-hidden="true"]') === null
    )
    if (node === undefined) throw new Error(`No ${selector}`)
    const r = node.getBoundingClientRect()
    return { x: r.x, y: r.y, width: r.width, height: r.height }
  }, css)
}

/** `css` inside `scope`, where a screen holds several weeks. */
function inside(scope: string, css: string): string {
  return scope === '' ? css : `${scope} ${css}`
}

/**
 * `css` outside a hidden scene: a screen opened by its link keeps the
 * screens above it in the stack mounted and hidden, the venue's week
 * under a field's among them.
 */
function shown(css: string): string {
  return `${css}:not([aria-hidden="true"] *)`
}

/** Waits until a day's start and end fields read `start` and `end`. */
async function fieldsRead(
  web: WebSession,
  day: string,
  start: string,
  end: string,
  scope = ''
): Promise<void> {
  await web.page.waitForFunction(
    (from: string, to: string, first: string, last: string) => {
      const read = (css: string): string | null => {
        const node = document.querySelector<HTMLInputElement>(css)
        return node === null ? null : node.value
      }
      return read(from) === first && read(to) === last
    },
    { timeout: 15000 },
    shown(inside(scope, `input[data-testid="week-start-${day}"]`)),
    shown(inside(scope, `input[data-testid="week-end-${day}"]`)),
    start,
    end
  )
}

/** The test id of the element with the focus, or ''. */
async function focusedId(web: WebSession): Promise<string> {
  return await web.page.evaluate(() => {
    const node = document.activeElement
    if (node === null) return ''
    const id = node.getAttribute('data-testid')
    if (id === null) return ''
    return id
  })
}

/** Presses `key` and waits until the focus is on `testId`. */
async function keyTo(
  web: WebSession,
  key: string,
  testId: string
): Promise<void> {
  await web.m.pressKey({ key })
  await web.page.waitForFunction(
    (wanted: string) =>
      document.activeElement !== null &&
      document.activeElement.getAttribute('data-testid') === wanted,
    { timeout: 15000 },
    testId
  )
}

/** Presses `key` until the focus is on `testId`, at most `most` times. */
async function keyUntil(
  web: WebSession,
  key: string,
  testId: string,
  most = 16
): Promise<void> {
  for (let presses = 0; presses < most; presses++) {
    if ((await focusedId(web)) === testId) return
    await web.m.pressKey({ key })
  }
  expect(await focusedId(web), `${key} to ${testId}`).equals(testId)
}

/** Whether a day's button reads on. */
async function dayOn(web: WebSession, day: string): Promise<boolean> {
  return await web.page.evaluate(
    (css: string) => {
      const node = document.querySelector(css)
      return node !== null && node.getAttribute('aria-checked') === 'true'
    },
    shown(`[data-testid="week-day-${day}"]`)
  )
}

/** Waits until a day's button reads on, or off. */
async function dayTurns(
  web: WebSession,
  day: string,
  on: boolean
): Promise<void> {
  await web.page.waitForSelector(
    shown(`[data-testid="week-day-${day}"][aria-checked="${String(on)}"]`),
    { timeout: 15000 }
  )
}

/** The opacity a day's block is drawn at, its ancestors' included. */
async function blockOpacity(web: WebSession, day: string): Promise<number> {
  return await web.page.evaluate(
    (css: string) => {
      let node: Element | null = document.querySelector(css)
      let opacity = 1
      while (node !== null) {
        opacity *= Number(getComputedStyle(node).opacity)
        node = node.parentElement
      }
      return opacity
    },
    shown(`[data-testid="week-block-${day}"]`)
  )
}

/**
 * How far the screen and the week's columns are scrolled: the nearest
 * scroller of the first week up and down, and of its columns sideways.
 */
async function scrolled(
  web: WebSession
): Promise<{ page: number; week: number }> {
  return await web.page.evaluate(
    ({ root, monday }: { root: string; monday: string }) => {
      const scroller = (from: Element | null, axis: 'x' | 'y'): Element => {
        let node = from
        while (node !== null && node !== document.body) {
          const style = getComputedStyle(node)
          const overflow = axis === 'x' ? style.overflowX : style.overflowY
          const room =
            axis === 'x'
              ? node.scrollWidth > node.clientWidth + 1
              : node.scrollHeight > node.clientHeight + 1
          if (room && (overflow === 'auto' || overflow === 'scroll'))
            return node
          node = node.parentElement
        }
        const page = document.scrollingElement
        if (page === null) return document.documentElement
        return page
      }
      const week = document.querySelector(root)
      return {
        page: scroller(week, 'y').scrollTop,
        week: scroller(document.querySelector(monday), 'x').scrollLeft
      }
    },
    { root: shown(WEEK), monday: shown('[data-testid="week-day-mon"]') }
  )
}

/**
 * The week's day buttons whose whole column is inside its sideways
 * scroller, in order, and where its axis sits.
 */
async function columnsInView(
  web: WebSession
): Promise<{ days: string[]; axis: number }> {
  return await web.page.evaluate(
    (css: { monday: string; days: string; axis: string }) => {
      const monday = document.querySelector(css.monday)
      let node = monday === null ? null : monday.parentElement
      while (node !== null && node.scrollWidth <= node.clientWidth + 1)
        node = node.parentElement
      let scroller: Element = document.documentElement
      if (node !== null) scroller = node
      const frame = scroller.getBoundingClientRect()
      const days = [...document.querySelectorAll(css.days)].filter(day => {
        const r = day.getBoundingClientRect()
        return r.left >= frame.left - 1 && r.right <= frame.right + 1
      })
      const axis = document.querySelector(css.axis)
      return {
        days: days.map(day =>
          String(day.getAttribute('data-testid')).slice('week-day-'.length)
        ),
        axis: axis === null ? -1 : axis.getBoundingClientRect().left
      }
    },
    {
      monday: shown('[data-testid="week-day-mon"]'),
      days: shown('[data-testid^="week-day-"]'),
      axis: shown('[data-testid="week-axis"]')
    }
  )
}

/** A day's track and the height of one of its hours. */
async function trackOf(
  web: WebSession,
  day: string,
  scope = ''
): Promise<{ box: Box; hour: number }> {
  const box = await boxOf(
    web,
    inside(scope, `[data-testid="week-track-${day}"]`)
  )
  return { box, hour: box.height / 24 }
}

/**
 * A press of a day's block on the web: its top or bottom edge 2 points
 * inside, or its middle at its centre.
 */
async function grip(
  web: WebSession,
  day: string,
  part: 'top' | 'bottom' | 'middle',
  scope = ''
): Promise<Point> {
  const box = await boxOf(
    web,
    inside(scope, `[data-testid="week-block-${day}"]`)
  )
  return {
    x: Math.round(box.x + box.width / 2),
    y: Math.round(
      part === 'top'
        ? box.y + 2
        : part === 'bottom'
          ? box.y + box.height - 2
          : box.y + box.height / 2
    )
  }
}

/** Waits `ms`: a press held down, part of the gesture, not a wait for the page. */
async function hold(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * A press through maestro-d's held pointer: down at `from`, an optional
 * drift and hold, then moved by `travel` in a few steps and lifted. A touch
 * press says so; a mouse press names no pointer type.
 */
async function drag(
  m: any,
  from: Point,
  travel: Point,
  options: { touch: boolean; holdMs?: number; drift?: Point }
): Promise<void> {
  const type = options.touch ? { pointerType: 'touch' } : {}
  const at = (x: number, y: number): Point & Record<string, unknown> => ({
    x: Math.round(x),
    y: Math.round(y),
    ...type
  })
  await m.pointerDown(at(from.x, from.y))
  try {
    const start = { ...from }
    if (options.drift != null) {
      start.x += options.drift.x
      start.y += options.drift.y
      await m.pointerMove(at(start.x, start.y))
    }
    if (options.holdMs != null) await hold(options.holdMs)
    const steps = 4
    for (let step = 1; step <= steps; step++)
      await m.pointerMove(
        at(
          start.x + ((from.x + travel.x - start.x) * step) / steps,
          start.y + ((from.y + travel.y - start.y) * step) / steps
        )
      )
  } finally {
    await (options.touch
      ? m.pointerUp({ pointerType: 'touch' })
      : m.pointerUp())
  }
}

/** A quick touch flick from `from` by `travel`, with no hold. */
async function flick(m: any, from: Point, travel: Point): Promise<void> {
  await drag(m, from, travel, { touch: true })
}

/** E1, from the `setup` stage at the desktop size. */
async function typeAndCorrect(ctx: HarnessContext): Promise<void> {
  if (ctx.surface !== 'web-chromium')
    throw new BlockedError(`runs on web-chromium, not ${ctx.surface}`)
  const { web, ids, visit } = await openStageWeb(ctx, 'setup', {
    size: DESKTOP
  })
  const paths = stagePaths(ids)
  const venuePath = `/venues/${must(ids.venue, 'venue')}`
  const fieldId = must(ids.field, 'Field 1')
  const fieldHours = async (): Promise<WeekdayHours[] | null> => {
    const venue = await api<VenueDetail>(web, 'GET', venuePath)
    const field = venue.fields.find(item => item.id === fieldId)
    return field?.windows == null ? null : field.windows[0].hours
  }
  await seedWeeks(web, ids)
  await visit(paths.field)
  await labelled(web, `${FIELD_WEEK}: Monday, 12:00 AM to 12:00 AM`)
  const frameField = async (): Promise<void> => {
    await scrollTo(web.m, { css: labelCss(`Remove ${FIELD_WEEK}`) }, 'start')
  }
  // The whole week under the header, from the day buttons to the end
  // fields: it is some 590 px tall, and the desktop 800.
  const frameWeek = async (): Promise<void> => {
    await scrollTo(web.m, { css: shown(WEEK) }, 'start')
  }
  await frameField()
  await ctx.checkpoint('field-hours-week', {
    readBack: async () => {
      for (const name of DAY_NAMES)
        await labelled(web, `${FIELD_WEEK}: ${name}, 12:00 AM to 12:00 AM`)
      const left = await Promise.all(
        DAYS.map(
          async day => (await boxOf(web, `[data-testid="week-day-${day}"]`)).x
        )
      )
      expect(left, 'Monday on the left, Sunday on the right').deep.equals(
        [...left].sort((a, b) => a - b)
      )
      for (const day of DAYS) {
        expect(await dayOn(web, day), `${day} on`).equals(true)
        await fieldsRead(web, day, '12:00 AM', '12:00 AM')
        const track = await trackOf(web, day)
        const block = await boxOf(web, `[data-testid="week-block-${day}"]`)
        expect(block.height, `${day}'s block fills its track`).closeTo(
          track.box.height,
          1.5
        )
      }
    }
  })
  await web.m.takeScreenshot(ctx.artifact('field-hours-after.png'))

  // Typed times autocorrect.
  await typeTime(web.m, web.page, `${FIELD_WEEK}: Monday starts`, '4')
  await typeTime(web.m, web.page, `${FIELD_WEEK}: Monday ends`, '1630', 'tab')
  await typeTime(web.m, web.page, `${FIELD_WEEK}: Tuesday ends`, '9pm')
  await typeTime(web.m, web.page, `${FIELD_WEEK}: Wednesday starts`, '4:30p')
  await leaveWeek(web.m)
  const typed = async (): Promise<void> => {
    await fieldsRead(web, 'mon', '4:00 AM', '4:30 PM')
    await fieldsRead(web, 'tue', '12:00 AM', '9:00 PM')
    await fieldsRead(web, 'wed', '4:30 PM', '12:00 AM')
    await labelled(web, `${FIELD_WEEK}: Monday, 4:00 AM to 4:30 PM`)
    await labelled(web, `${FIELD_WEEK}: Tuesday, 12:00 AM to 9:00 PM`)
    await labelled(web, `${FIELD_WEEK}: Wednesday, 4:30 PM to 12:00 AM`)
    // Each block's edge sits at its time on the axis.
    for (const [day, start, end] of [
      ['mon', 4, 16.5],
      ['tue', 0, 21],
      ['wed', 16.5, 24]
    ] as const) {
      const track = await trackOf(web, day)
      const block = await boxOf(web, `[data-testid="week-block-${day}"]`)
      expect(block.y - track.box.y, `${day}'s top`).closeTo(
        start * track.hour,
        1.5
      )
      expect(block.y + block.height - track.box.y, `${day}'s bottom`).closeTo(
        end * track.hour,
        1.5
      )
    }
  }
  await ctx.checkpoint('typed-times', { readBack: typed })
  await frameWeek()
  await web.m.takeScreenshot(ctx.artifact('typed-times.png'))
  await weekSaved(web.page)
  await visit(paths.field)
  await labelled(web, `${FIELD_WEEK}: Monday, 4:00 AM to 4:30 PM`)
  await ctx.checkpoint('typed-times-saved', {
    readBack: async () => {
      await typed()
      expect(await fieldHours()).to.deep.include.members([
        { weekday: 1, start: '04:00', end: '16:30' },
        { weekday: 2, start: '00:00', end: '21:00' },
        { weekday: 3, start: '16:30', end: '24:00' },
        { weekday: 4, start: '00:00', end: '24:00' }
      ])
    }
  })

  // What is not a time is refused, and Escape puts the last time back.
  await typeTime(web.m, web.page, `${FIELD_WEEK}: Thursday starts`, '25')
  await web.m.pressKey({ key: 'Tab' })
  await ctx.checkpoint('refused-time', {
    readBack: async () => {
      await web.page.waitForFunction(
        (css: string) => {
          const error = document.querySelector(css)
          return (
            error !== null &&
            String(error.textContent).includes('Type a time such as 4:30 PM')
          )
        },
        { timeout: 15000 },
        shown('[data-testid="week-error"]')
      )
      expect(await focusedId(web)).equals('week-start-thu')
      expect(await fieldHours()).to.deep.include({
        weekday: 4,
        start: '00:00',
        end: '24:00'
      })
    }
  })
  await web.m.pressKey({ key: 'Escape' })
  await fieldsRead(web, 'thu', '12:00 AM', '12:00 AM')

  // A field on the venue's hours shows them read-only.
  await tapText(web, 'Venue hours')
  await pageHolds(web, 'This field now uses the venue’s hours.')
  await weekSaved(web.page)
  await ctx.checkpoint('field-venue-hours', {
    readBack: async () => {
      for (const name of DAY_NAMES.slice(0, 5))
        await labelled(web, `${FIELD_WEEK}: ${name}, 5:00 PM to 9:00 PM`)
      await labelled(web, `${FIELD_WEEK}: Saturday, 8:00 AM to 6:00 PM`)
      expect(await dayOn(web, 'sun'), 'Sunday off').equals(false)
      expect(await blockOpacity(web, 'sun'), 'Sunday greyed').lessThan(1)
      const look = await web.page.evaluate(
        (css: string) =>
          [...document.querySelectorAll(css)]
            .filter(node =>
              /^week-(start|end|day)-/.test(
                String(node.getAttribute('data-testid'))
              )
            )
            .map(node => ({
              id: String(node.getAttribute('data-testid')),
              readOnly: (node as HTMLInputElement).readOnly,
              border: getComputedStyle(node).borderTopStyle,
              disabled: node.getAttribute('aria-disabled')
            })),
        shown('[data-testid^="week-"]')
      )
      // Seven day buttons and their start and end fields.
      expect(look.length, 'the week’s parts').equals(21)
      for (const part of look)
        if (part.id.startsWith('week-day-'))
          expect(part.disabled, `${part.id} not pressable`).equals('true')
        else {
          expect(part.readOnly, `${part.id} not editable`).equals(true)
          expect(part.border, `${part.id} dashed`).equals('dashed')
        }
      expect(await disabled(web.page, 'Add date window')).equals(true)
      expect(
        await web.page.evaluate(
          (css: string) => {
            const remove = document.querySelector(css)
            return remove === null ? null : remove.getAttribute('aria-disabled')
          },
          shown(labelCss(`Remove ${FIELD_WEEK}`))
        ),
        'Remove locked'
      ).equals('true')
      expect(await fieldHours()).equals(null)
    }
  })
  await frameField()
  await web.m.takeScreenshot(ctx.artifact('field-hours-read-only.png'))

  // A day turned on is open all day, on the venue and on the division.
  await visit(paths.venue)
  await labelled(web, `${VENUE_WEEK}: Monday, 5:00 PM to 9:00 PM`)
  await tapUncovered(web.m, '[data-testid="week-day-sun"]')
  await labelled(web, `${VENUE_WEEK}: Sunday, 12:00 AM to 12:00 AM`)
  await fieldsRead(web, 'sun', '12:00 AM', '12:00 AM')
  await weekSaved(web.page)
  await pageHolds(web, 'Hours saved.')
  await ctx.checkpoint('venue-day-on', {
    readBack: async () => {
      const venue = await api<VenueDetail>(web, 'GET', venuePath)
      expect(venue.defaultWindows?.[0].hours).to.deep.include({
        weekday: 0,
        start: '00:00',
        end: '24:00'
      })
    }
  })
  await frameWeek()
  await web.m.takeScreenshot(ctx.artifact('venue-hours-after.png'))
  await visit(paths.division(ids.division))
  await web.page.waitForSelector('[data-testid="week-day-sun"]', {
    timeout: 15000
  })
  await tapUncovered(web.m, '[data-testid="week-day-sun"]')
  await fieldsRead(web, 'sun', '12:00 AM', '12:00 AM')
  await weekSaved(web.page)
  await pageHolds(web, 'Time windows saved.')
  await ctx.checkpoint('division-day-on', {
    readBack: async () => {
      const { settings } = await api<{ settings: ScheduleSettings }>(
        web,
        'GET',
        `/divisions/${ids.division}/schedule-settings`
      )
      expect(settings.windows[0].hours).to.deep.include({
        weekday: 0,
        start: '00:00',
        end: '24:00'
      })
    }
  })
  await frameWeek()
  await web.m.takeScreenshot(ctx.artifact('division-windows-after.png'))
}

/** E2: touch in a phone-sized browser, then a mouse and keys in a second. */
async function dragAndTab(ctx: HarnessContext): Promise<void> {
  if (ctx.surface !== 'web-chromium')
    throw new BlockedError(`runs on web-chromium, not ${ctx.surface}`)
  const { web, ids, admin, visit } = await openStageWeb(ctx, 'setup', {
    size: PHONE_TOUCH,
    emulation: { touch: PHONE_TOUCH }
  })
  const paths = stagePaths(ids)
  await seedWeeks(web, ids)
  await visit(paths.field)
  await labelled(web, `${FIELD_WEEK}: Monday, 12:00 AM to 12:00 AM`)
  const showMonday = async (): Promise<void> => {
    await scrollTo(web.m, { css: '[data-testid="week-block-mon"]' })
  }
  await showMonday()
  // Four columns share the phone's width, with compact times.
  await ctx.checkpoint('phone-columns', {
    readBack: async () => {
      expect((await columnsInView(web)).days).deep.equals([
        'mon',
        'tue',
        'wed',
        'thu'
      ])
      await fieldsRead(web, 'mon', '12a', '12a')
    }
  })
  // A quick swipe over Monday's block moves no time.
  await flick(web.m, await grip(web, 'mon', 'middle'), { x: 0, y: -40 })
  await fieldsRead(web, 'mon', '12a', '12a')
  // A flick that starts on Monday's block scrolls the page, and so does
  // one above the day buttons; neither moves a time.
  await showMonday()
  let before = await scrolled(web)
  await flick(web.m, await grip(web, 'mon', 'middle'), { x: 0, y: -200 })
  await ctx.checkpoint('flick-on-block-scrolls', {
    readBack: async () => {
      expect((await scrolled(web)).page).greaterThan(before.page)
      await fieldsRead(web, 'mon', '12a', '12a')
    }
  })
  await showMonday()
  before = await scrolled(web)
  const button = await boxOf(web, '[data-testid="week-day-mon"]')
  const above = { x: button.x + button.width / 2, y: button.y - 8 }
  // Up to 200 points, ending inside the page's viewport.
  await flick(web.m, above, { x: 0, y: -Math.min(200, above.y - 8) })
  await ctx.checkpoint('flick-above-days-scrolls', {
    readBack: async () => {
      expect((await scrolled(web)).page).greaterThan(before.page)
      await fieldsRead(web, 'mon', '12a', '12a')
    }
  })
  // Held 250 ms, Monday's bottom edge drags from midnight to 5:00 PM.
  await showMonday()
  let track = await trackOf(web, 'mon')
  await drag(
    web.m,
    await grip(web, 'mon', 'bottom'),
    { x: 0, y: -7 * track.hour },
    { touch: true, holdMs: HOLD_MS }
  )
  await fieldsRead(web, 'mon', '12a', '5p')
  // The middle, held and dragged down an hour, keeps the block's length.
  await showMonday()
  track = await trackOf(web, 'mon')
  await drag(
    web.m,
    await grip(web, 'mon', 'middle'),
    { x: 0, y: track.hour },
    { touch: true, holdMs: HOLD_MS }
  )
  await fieldsRead(web, 'mon', '1a', '6p')
  // The top edge, from 1:00 AM to just past 9:10 AM, snaps to 9:15 AM.
  await showMonday()
  track = await trackOf(web, 'mon')
  await drag(
    web.m,
    await grip(web, 'mon', 'top'),
    { x: 0, y: (9 + 11 / 60 - 1) * track.hour },
    { touch: true, holdMs: HOLD_MS }
  )
  await fieldsRead(web, 'mon', '9:15a', '6p')
  // A finger that drifts 5 points during the hold still drags.
  await showMonday()
  track = await trackOf(web, 'mon')
  await drag(
    web.m,
    await grip(web, 'mon', 'bottom'),
    { x: 5, y: track.hour },
    { touch: true, holdMs: HOLD_MS, drift: { x: 5, y: 0 } }
  )
  await ctx.checkpoint('touch-drags', {
    readBack: async () => {
      await fieldsRead(web, 'mon', '9:15a', '7p')
    }
  })
  // A sideways scroll reaches Sunday, the axis staying put.
  const start = await columnsInView(web)
  for (let flicks = 0; flicks < 6; flicks++) {
    const { days } = await columnsInView(web)
    if (days.includes('sun')) break
    // From the middle of the last whole column in view, up to 160 points
    // left, ending inside the page.
    const from = await grip(web, days[days.length - 1], 'middle')
    await flick(web.m, from, { x: -Math.min(160, from.x - 8), y: 0 })
  }
  await ctx.checkpoint('phone-week', {
    readBack: async () => {
      const now = await columnsInView(web)
      expect(now.days).includes('sun')
      expect(now.axis).closeTo(start.axis, 1)
      expect((await scrolled(web)).week).greaterThan(0)
    }
  })
  await web.m.takeScreenshot(ctx.artifact('field-hours-phone.png'))
  await weekSaved(web.page)

  // A mouse and the keyboard, in a second browser with touch off.
  const second = await ctx.browser(DESKTOP)
  await second.m.openLink({ link: ctx.stack.origin })
  await ctx.signIn(admin, second.m)
  await second.m.openLink({ link: ctx.stack.origin + paths.field })
  await labelled(second, `${FIELD_WEEK}: Monday, 9:15 AM to 7:00 PM`)
  await scrollTo(second.m, { css: '[data-testid="week-block-tue"]' })
  const tuesday = await trackOf(second, 'tue')
  await drag(
    second.m,
    await grip(second, 'tue', 'bottom'),
    { x: 0, y: -7 * tuesday.hour },
    { touch: false }
  )
  await fieldsRead(second, 'tue', '12:00 AM', '5:00 PM')
  await weekSaved(second.page)
  await second.m.openLink({ link: ctx.stack.origin + paths.field })
  await ctx.checkpoint(
    'mouse-drag-saved',
    {
      readBack: async () => {
        await fieldsRead(second, 'mon', '9:15 AM', '7:00 PM')
        await fieldsRead(second, 'tue', '12:00 AM', '5:00 PM')
      }
    },
    second.m
  )
  // The day buttons first, then each day's start and end.
  await tapUncovered(second.m, 'input[data-testid="week-start-mon"]')
  await keyTo(second, 'Shift+Tab', 'week-day-sun')
  for (const day of ['sat', 'fri', 'thu', 'wed', 'tue', 'mon'])
    await keyTo(second, 'Shift+Tab', `week-day-${day}`)
  for (const day of ['tue', 'wed', 'thu', 'fri', 'sat', 'sun'])
    await keyTo(second, 'Tab', `week-day-${day}`)
  await keyTo(second, 'Tab', 'week-start-mon')
  await keyTo(second, 'Tab', 'week-end-mon')
  await keyTo(second, 'Tab', 'week-start-tue')
  await keyTo(second, 'Tab', 'week-end-tue')
  await ctx.checkpoint(
    'tab-order',
    {
      readBack: async () => {
        expect(await focusedId(second)).equals('week-end-tue')
      }
    },
    second.m
  )
  // Space on Tuesday's day button turns it off, scrolling nothing.
  await keyUntil(second, 'Shift+Tab', 'week-day-tue')
  // Where Tuesday's button sits on the screen: a Space the button left to
  // the browser would scroll the page and move the button up it.
  const still = (await boxOf(second, '[data-testid="week-day-tue"]')).y
  await second.m.pressKey({ key: 'Space' })
  await ctx.checkpoint(
    'space-turns-off',
    {
      readBack: async () => {
        await dayTurns(second, 'tue', false)
        expect((await boxOf(second, '[data-testid="week-day-tue"]')).y).closeTo(
          still,
          1
        )
        expect(await blockOpacity(second, 'tue')).lessThan(1)
      }
    },
    second.m
  )
  await keyUntil(second, 'Tab', 'week-end-mon')
  await keyTo(second, 'Tab', 'week-start-wed')
  // Enter turns it back on with its times.
  await keyUntil(second, 'Shift+Tab', 'week-day-tue')
  await second.m.pressKey({ key: 'Enter' })
  await ctx.checkpoint(
    'enter-turns-on',
    {
      readBack: async () => {
        expect(await dayOn(second, 'tue')).equals(true)
        await fieldsRead(second, 'tue', '12:00 AM', '5:00 PM')
      }
    },
    second.m
  )
  // Off again and saved, it shows all day greyed once the screen is left.
  await second.m.pressKey({ key: 'Space' })
  await dayTurns(second, 'tue', false)
  await weekSaved(second.page)
  await second.m.openLink({ link: ctx.stack.origin + paths.venue })
  await labelled(second, `${VENUE_WEEK}: Monday`)
  await second.m.openLink({ link: ctx.stack.origin + paths.field })
  await ctx.checkpoint(
    'day-off-after-return',
    {
      readBack: async () => {
        await labelled(second, `${FIELD_WEEK}: Tuesday, 12:00 AM to 12:00 AM`)
        expect(await dayOn(second, 'tue')).equals(false)
        await fieldsRead(second, 'tue', '12:00 AM', '12:00 AM')
        expect(await blockOpacity(second, 'tue')).lessThan(1)
      }
    },
    second.m
  )
}

/**
 * A day's pill, solid while the day is on and at half its strength while it
 * is off, fading between them with motion on and with Reduce Motion; the
 * week is left as it was.
 */
async function dayPills(
  ctx: HarnessContext,
  web: WebSession,
  settings: PracticeSettings
): Promise<void> {
  const pill = '[data-testid="practice-block-1"] [data-testid="week-pill-tue"]'
  const opacity = async (page: WebSession['page']): Promise<number> =>
    await page.evaluate(
      (css: string) =>
        Number(getComputedStyle(document.querySelector(css)!).opacity),
      pill
    )
  for (const reduced of [false, true]) {
    let other = web
    if (reduced) {
      // A world of its own, with the same week.
      const world = await openStageWeb(ctx, 'practice', {
        size: DESKTOP,
        emulation: { reducedMotion: true }
      })
      const division = world.ids.playoffs
      other = world.web
      await api(other, 'PUT', `/divisions/${division}/practice-settings`, {
        ...settings,
        fieldIds: []
      })
      await world.visit(`${stagePaths(world.ids).division(division)}/practices`)
    }
    const s: Session = { ctx, web: other, reduced, reports: [] }
    await other.page.waitForSelector(pill, { timeout: 15000 })
    await scrollTo(other.m, { css: pill })
    const changes = async (): Promise<void> => {
      expect(await opacity(other.page)).equals(0.5)
      for (const [to, drawn] of [
        ['on', 1],
        ['off', 0.5]
      ] as const) {
        await motion(s, `day pill ${to}`, async () => {
          await tapUncovered(
            other.m,
            pill.replace('week-pill-tue', 'week-day-tue')
          )
        })
        expect(await opacity(other.page)).equals(drawn)
      }
      await weekSaved(other.page)
    }
    if (!reduced) await filmed(s, 'day-pills.mp4', changes)
    await changes()
    motionClean(s)
  }
}

/** E3, from the `practice` stage. */
async function practiceHours(ctx: HarnessContext): Promise<void> {
  if (ctx.surface !== 'web-chromium')
    throw new BlockedError(`runs on web-chromium, not ${ctx.surface}`)
  const world = await openPracticeWorld(ctx)
  const { web, ids, manifest, visit, on } = world
  const division = ids.playoffs
  await selectDivisions(world, [division])
  const path = `/divisions/${division}/practice-settings`
  await api(web, 'PUT', path, {
    fieldIds: [manifest.ids.practiceNorth, manifest.ids.practiceSouth],
    blocks: [
      {
        from: on('2027-03-01'),
        until: on('2027-03-14'),
        hours: [{ weekday: 1, start: '00:00', end: '24:00' }],
        weekdayPractices: 1,
        weekendPractices: 0,
        practiceMinutes: 90,
        sameSlot: true
      }
    ],
    blackouts: [],
    timedBlackouts: []
  })
  await visit(stagePaths(ids).division(division))
  await openPractices(web)
  const block = '[data-testid="practice-block-1"]'
  const button = shown(`${block} [data-testid="week-day-mon"]`)
  await web.page.waitForSelector(button, { timeout: 15000 })
  const monday = await web.page.evaluate(
    (css: string) =>
      String(document.querySelector(css)!.getAttribute('aria-label')),
    button
  )
  await typeTime(web.m, web.page, `${monday} starts`, '4pm', 'tap', block)
  await typeTime(web.m, web.page, `${monday} ends`, '6:20 pm', 'tab', block)
  await leaveWeek(web.m)
  await fieldsRead(web, 'mon', '4:00 PM', '6:30 PM', block)
  // A mouse drags at once; dragged times snap to the half hour.
  await scrollTo(web.m, { css: `${block} [data-testid="week-block-mon"]` })
  const track = await trackOf(web, 'mon', block)
  await drag(
    web.m,
    await grip(web, 'mon', 'bottom', block),
    { x: 0, y: (70 / 60) * track.hour },
    { touch: false }
  )
  await fieldsRead(web, 'mon', '4:00 PM', '7:30 PM', block)
  await weekSaved(web.page)
  await ctx.checkpoint('practice-hours', {
    readBack: async () => {
      const saved = await api<PracticeSettings>(web, 'GET', path)
      expect(saved.blocks[0].hours).deep.equals([
        { weekday: 1, start: '16:00', end: '19:30' }
      ])
    }
  })
  await web.m.scrollUntilVisible({
    element: { css: `${block} ${WEEK}` },
    centerElement: true
  })
  await web.m.takeScreenshot(ctx.artifact('practice-hours-after.png'))
  await dayPills(ctx, web, await api<PracticeSettings>(web, 'GET', path))
  const preview: PracticePreview = await buildPracticeRun(world)
  await ctx.checkpoint('practices-within-hours', {
    readBack: async () => {
      const zone = preview.timezones[division]
      const weekday = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        weekday: 'short'
      })
      const time = new Intl.DateTimeFormat('en-GB', {
        timeZone: zone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
      })
      expect(preview.practices.length).greaterThan(0)
      for (const practice of preview.practices) {
        const start = new Date(practice.startAt)
        const end = new Date(practice.endAt)
        expect(weekday.format(start)).equals('Mon')
        expect(time.format(start) >= '16:00', time.format(start)).equals(true)
        expect(time.format(end) <= '19:30', time.format(end)).equals(true)
      }
    }
  })
}

/** A node of the phone's screen by its test id, with its bounds. */
async function nodeById(m: any, id: string): Promise<Node & { bounds: Box }> {
  const node = (await nodesOf(m)).find(
    item => item.id === id && item.bounds != null
  )
  if (node == null) throw new Error(`No ${id} on the screen`)
  return node as Node & { bounds: Box }
}

/** A point on the phone's screen as maestro-d's swipe takes it, in percent. */
function percent(point: Point, screen: Box): string {
  const x = Math.round((point.x / screen.width) * 100)
  const y = Math.round((point.y / screen.height) * 100)
  return `${x}%,${y}%`
}

/**
 * What Monday's end field shows on the phone: the raw tree's, by the field's
 * id, else by its label. The commands' own tree gives a field no text.
 */
async function mondayEndField(m: any): Promise<string | undefined> {
  return (
    (await readTextField(m, 'week-end-mon')) ??
    (await readTextField(m, `${FIELD_WEEK}: Monday ends`))
  )
}

/** Monday's end in Field 1's saved hours, `HH:MM`. */
async function savedMondayEnd(
  ctx: HarnessContext,
  ids: StageIds
): Promise<string> {
  const [row] = await sqlRows(
    ctx,
    'select windows from venue_fields where id = $1',
    [must(ids.field, 'Field 1')]
  )
  const [window] = row.windows as Array<{ hours: WeekdayHours[] }>
  return must(
    window.hours.find(({ weekday }) => weekday === 1)?.end,
    'saved hours on Monday'
  )
}

/** E22, in the phone app on the `setup` stage. */
async function phoneHoldAndScroll(ctx: HarnessContext): Promise<void> {
  const { m, ids, visit } = await openStageApp(ctx, 'setup')
  // E1's week on Field 1, written as the field save writes it: there is no
  // browser here to ask the API through.
  await sqlRows(
    ctx,
    'update venue_fields set windows = $1, hours = $2 where id = $3',
    [
      JSON.stringify([{ from: EXISTING, hours: ALL_DAY }]),
      JSON.stringify(ALL_DAY),
      must(ids.field, 'Field 1')
    ]
  )
  await visit(stagePaths(ids).field)
  await m.assertVisible({ text: 'Field 1', timeout: 20000 })
  await centerOnPhone(m, node => node.id === 'week-block-mon', 'Monday’s block')
  const screen = (await nodesOf(m))[0].bounds!
  // The phone's hierarchy names a text field by its label, not its text:
  // Monday's end is read from the block's label, `…: Monday, <start> to <end>`.
  const blockText = async (): Promise<string> =>
    String((await nodeById(m, 'week-block-mon')).text)
  const endText = async (): Promise<string | undefined> =>
    (await blockText()).split(' to ').pop()
  expect(await endText()).equals('12:00 AM')
  // A quick swipe over Monday's block scrolls the screen and moves no time.
  const before = (await nodeById(m, 'week-block-mon')).bounds
  const middle = {
    x: before.x + before.width / 2,
    y: before.y + before.height / 2
  }
  await m.swipe({
    start: percent(middle, screen),
    end: percent({ x: middle.x, y: middle.y - 150 }, screen),
    duration: 200
  })
  await m.waitForAnimationToEnd()
  await ctx.checkpoint(
    'swipe-scrolls',
    {
      readBack: async () => {
        const after = (await nodeById(m, 'week-block-mon')).bounds
        expect(after.y).lessThan(before.y - 20)
        expect(await endText()).equals('12:00 AM')
      }
    },
    m
  )
  // Held, Monday's bottom edge drags up seven hours of track: 5:00 PM.
  const block = (await nodeById(m, 'week-block-mon')).bounds
  const track = (await nodeById(m, 'week-track-mon')).bounds
  const from = { x: block.x + block.width / 2, y: block.y + block.height - 2 }
  await m.dragAndDrop({
    from: { point: `${Math.round(from.x)},${Math.round(from.y)}` },
    to: {
      point: `${Math.round(from.x)},${Math.round(from.y - (7 * track.height) / 24)}`
    },
    holdDuration: 300
  })
  await m.waitForAnimationToEnd()
  // What the person sees is what is kept: the block, the field and the saved
  // hours hold one time, wherever the drag landed.
  await ctx.checkpoint(
    'hold-drags-agree',
    {
      readBack: async () => {
        await eventually(async () => {
          const end = await savedMondayEnd(ctx, ids)
          expect(await endText(), 'the block, to the saved end').equals(
            clockLabel(end)
          )
          expect(await mondayEndField(m), 'the field, to the saved end').equals(
            compactClockLabel(end)
          )
          expect(minutesOf(end) % dragStep(5), `${end} is on a snap`).equals(0)
        })
      }
    },
    m
  )
  await ctx.checkpoint(
    'hold-drags-end',
    {
      readBack: async () => {
        expect(await endText()).equals('5:00 PM')
      }
    },
    m
  )
  // A finger that rests half a second on Monday's track below the block,
  // clear of its end's grab area, then drags up, scrolls the screen and
  // moves no time.
  await centerOnPhone(m, node => node.id === 'week-track-mon', 'Monday’s track')
  const resting = (await nodeById(m, 'week-track-mon')).bounds
  const ended = (await nodeById(m, 'week-block-mon')).bounds
  // Below the end's grab area, a finger's 12 points, with as much again to
  // spare, and above the tab bar.
  const below = Math.max(ended.y + ended.height + 24, screen.height * 0.15)
  const above = Math.min(resting.y + resting.height, screen.height * 0.8)
  if (above - below < 16)
    throw new Error('No empty part of Monday’s track on the screen')
  const rest = {
    x: Math.round(resting.x + resting.width / 2),
    y: Math.round((below + above) / 2)
  }
  await m.dragAndDrop({
    from: { point: `${rest.x},${rest.y}` },
    to: { point: `${rest.x},${rest.y - 150}` },
    holdDuration: 500
  })
  await m.waitForAnimationToEnd()
  await ctx.checkpoint(
    'rest-on-track-scrolls',
    {
      readBack: async () => {
        const after = (await nodeById(m, 'week-track-mon')).bounds
        expect(after.y).lessThan(resting.y - 20)
        expect(await blockText()).includes('Monday, 12:00 AM to 5:00 PM')
      }
    },
    m
  )
  // A sideways scroll of the week reaches Sunday, the axis staying put.
  const axis = (await nodeById(m, 'week-axis')).bounds.x
  for (let swipes = 0; swipes < 6; swipes++) {
    const sunday = (await nodesOf(m)).find(
      node => node.id === 'week-day-sun' && node.bounds != null
    )
    if (
      sunday?.bounds != null &&
      sunday.bounds.x + sunday.bounds.width <= screen.width
    )
      break
    // In the middle of the part of Tuesday's track the screen shows, clear
    // of the navigation bar over its top and the tab bar over its bottom.
    const tuesday = (await nodeById(m, 'week-track-tue')).bounds
    const top = Math.max(tuesday.y, screen.height * 0.15)
    const bottom = Math.min(tuesday.y + tuesday.height, screen.height * 0.8)
    const at = { x: tuesday.x + tuesday.width / 2, y: (top + bottom) / 2 }
    await m.swipe({
      start: percent(at, screen),
      end: percent({ x: Math.max(at.x - 160, 4), y: at.y }, screen),
      duration: 300
    })
    await m.waitForAnimationToEnd()
  }
  // The day buttons, Sunday's among them, and the start fields under them,
  // below the navigation bar.
  await centerOnPhone(
    m,
    node => node.id === 'week-day-sun',
    'Sunday’s day button'
  )
  await ctx.checkpoint(
    'phone-app-sunday',
    {
      readBack: async () => {
        const sunday = (await nodeById(m, 'week-day-sun')).bounds
        expect(sunday.x + sunday.width).at.most(screen.width)
        expect((await nodeById(m, 'week-axis')).bounds.x).closeTo(axis, 1)
      }
    },
    m
  )
  await m.takeScreenshot(ctx.artifact('week-phone-app.png'))
  // Back at Monday, its end field low on the screen, where the keyboard
  // comes up over it: opened, it rises above the keyboard.
  const axisBox = (await nodeById(m, 'week-axis')).bounds
  for (let swipes = 0; swipes < 6; swipes++) {
    const monday = (await nodeById(m, 'week-day-mon')).bounds
    if (monday.x >= axisBox.x + axisBox.width - 1) break
    const y = (await nodeById(m, 'week-day-sun')).bounds
    const at = { x: screen.width * 0.45, y: y.y + y.height / 2 }
    await m.swipe({
      start: percent(at, screen),
      end: percent({ x: at.x + 160, y: at.y }, screen),
      duration: 300
    })
    await m.waitForAnimationToEnd()
  }
  const LOW = 0.76
  await steer(
    m,
    'y',
    0.03,
    async () => {
      const y = (await nodeById(m, 'week-end-mon')).bounds.y / screen.height
      return Math.abs(y - LOW) < 0.05 ? 0 : y - LOW
    },
    6
  )
  const low = (await nodeById(m, 'week-end-mon')).bounds
  await m.tapOn({ id: 'week-end-mon', retryTapIfNoChange: false })
  await new Promise(resolve => setTimeout(resolve, 2500))
  await ctx.checkpoint(
    'time-field-above-keyboard',
    {
      readBack: async () => {
        const all = await nodesOf(m)
        const keyboard = all.find(node => node.type === 'Keyboard')?.bounds
        const field = all.find(node => node.id === 'week-end-mon')?.bounds
        expect(keyboard, 'the keyboard').not.equals(undefined)
        expect(field, 'Monday’s end field').not.equals(undefined)
        expect(
          low.y + low.height,
          'the field’s bottom, under where the keyboard comes up'
        ).greaterThan(keyboard!.y)
        expect(
          field!.y + field!.height,
          'the field’s bottom, above the keyboard’s top'
        ).at.most(keyboard!.y + 1)
      }
    },
    m
  )
  await m.takeScreenshot(ctx.artifact('week-phone-keyboard.png'))
}

/**
 * On a phone, Field 1's week turns read-only and back: its time fields'
 * borders, read from the screen, go dashed and then solid again.
 */
async function phoneLockAndUnlock(ctx: HarnessContext): Promise<void> {
  const { m, ids, visit } = await openStageApp(ctx, 'setup')
  // The field and its venue each keep one undated window with every day on,
  // so the week stays as the hours change hands and no day is dimmed.
  const windows = JSON.stringify([{ from: EXISTING, hours: ALL_DAY }])
  await sqlRows(
    ctx,
    'update venue_fields set windows = $1, hours = $2 where id = $3',
    [windows, JSON.stringify(ALL_DAY), must(ids.field, 'Field 1')]
  )
  await sqlRows(ctx, 'update venues set default_windows = $1 where id = $2', [
    windows,
    must(ids.venue, 'venue')
  ])
  await visit(stagePaths(ids).field)
  await m.assertVisible({ text: 'Field 1', timeout: 20000 })
  await centerOnPhone(m, node => node.id === 'week-start-mon', 'Monday’s start')

  const borders = async (name: string): Promise<FieldBorder[]> => {
    const file = ctx.artifact(`${name}.png`)
    await m.takeScreenshot(file)
    const picture = readFileSync(file)
    const screen = (await nodesOf(m))[0].bounds!
    const read: FieldBorder[] = []
    for (const id of ['week-start-mon', 'week-start-tue'])
      read.push(fieldBorder(picture, screen, (await nodeById(m, id)).bounds))
    return read
  }
  // The hours are saved before the week changes hands, so it is read until
  // both fields say so, or the time is up.
  const reads = async (name: string, wanted: FieldBorder): Promise<void> => {
    const until = Date.now() + 10000
    for (;;) {
      const read = await borders(name).then(String, String)
      if (read === `${wanted},${wanted}`) return
      if (Date.now() > until)
        throw new Error(`${name}: wanted ${wanted} borders, read ${read}`)
      await new Promise(resolve => setTimeout(resolve, 500))
    }
  }
  const checkBorders = async (
    name: string,
    wanted: FieldBorder
  ): Promise<void> => {
    await ctx.checkpoint(
      name,
      {
        readBack: async () => {
          await reads(name, wanted)
        }
      },
      m
    )
  }

  await checkBorders('own-solid', 'solid')
  await m.tapOn({ text: 'Venue hours' })
  await checkBorders('locked-dashed', 'dashed')
  await m.tapOn({ text: 'Its own hours' })
  await checkBorders('unlocked-solid', 'solid')

  // The focus selects the time, so what is typed takes its place.
  await m.tapOn({ id: 'week-start-mon', retryTapIfNoChange: false })
  await new Promise(resolve => setTimeout(resolve, 2500))
  await m.eraseText({ characters: 10 })
  await typeKeys(m, ctx.surface === 'ios-app', '9am')
  if (ctx.surface === 'android-app') await pressActionKey(m)
  else await m.pressKey({ key: 'Enter' })
  await m.waitForAnimationToEnd()
  await ctx.checkpoint(
    'types-after-unlock',
    {
      readBack: async () => {
        expect((await nodeById(m, 'week-block-mon')).text).includes(
          'Monday, 9:00 AM to '
        )
      }
    },
    m
  )
}

export default defineHarness({
  id: 'schedule/auto-scheduler/week-schedule-blocks',
  title:
    'Hours are set in a week of schedule blocks: typed times autocorrect, blocks drag by touch after a hold and by mouse at once, Tab runs the day buttons then the times, and a day turned on is open all day',
  kind: 'e2e',
  covers: [
    'src/app/components/WeekSchedule*.tsx',
    'src/app/components/WeekScheduleBlocks.tsx',
    'src/app/components/LockableInput.tsx',
    'src/app/components/WeekDayDim.tsx',
    'src/app/components/weekSchedule*.ts',
    'src/app/components/weekSchedule*.tsx',
    'src/app/hooks/useLatestSave.ts',
    'src/app/components/DateWindowsEditor.tsx',
    'src/common/clockText.ts',
    'src/app/screens/FieldScreen.tsx',
    'src/app/screens/VenueScreen.tsx',
    'src/app/screens/ScheduleDivisionScreen.tsx',
    'src/app/screens/DivisionPracticesScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['auto-scheduler-division'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } },
    'ios-app': {
      devices: [{ role: 'admin', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'admin', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  scenarioOn: {
    'type-and-correct': ['web-chromium'],
    'drag-and-tab': ['web-chromium'],
    'practice-hours': ['web-chromium'],
    'phone-hold-and-scroll': ['ios-app'],
    'phone-lock-and-unlock': ['ios-app', 'android-app']
  },
  scenarios: {
    'type-and-correct': typeAndCorrect,
    'drag-and-tab': dragAndTab,
    'practice-hours': practiceHours,
    'phone-hold-and-scroll': phoneHoldAndScroll,
    'phone-lock-and-unlock': phoneLockAndUnlock
  }
})
