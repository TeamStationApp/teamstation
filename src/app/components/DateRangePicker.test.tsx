import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { formatDateRange } from '../../common/seasonTimeFrames'
import { copyOf, faintestDuring, seenDuring } from '../../test/fadingCopy'
import { propsAbove, propsOf } from '../../test/fiberProps'
import {
  find,
  layOutAll,
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { onSteadyClock } from '../../test/steadyClock'
import {
  DateRangePicker,
  type DateRangePickerProps,
  timeFrameYears
} from './DateRangePicker'
import { InPlaceFade } from './InPlaceFade'
import { Reveal, type RevealProps } from './Reveal'
import { Wheel } from './Wheel'

type Range = Parameters<DateRangePickerProps['onChoose']>[0]

let chosen: Range[]
let cancelled: number

async function open(props: Partial<DateRangePickerProps> = {}): Promise<void> {
  chosen = []
  cancelled = 0
  await mount(
    <DateRangePicker
      now={new Date(2026, 9, 27)}
      onChoose={range => {
        chosen.push(range)
      }}
      onCancel={() => {
        cancelled++
      }}
      {...props}
    />
  )
}

const seasons = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[role="radio"]')
]
const seasonNames = (): Array<string | null> =>
  seasons().map(node => node.getAttribute('aria-label'))
const selected = (): Array<string | null> =>
  seasons()
    .filter(node => node.getAttribute('aria-checked') === 'true')
    .map(node => node.getAttribute('aria-label'))
async function pressSeason(label: string): Promise<void> {
  const row = seasons().find(node => node.getAttribute('aria-label') === label)
  expect(row, label).not.equals(undefined)
  await act(async () => {
    row!.click()
  })
}
async function turnTo(year: number): Promise<void> {
  await act(async () => {
    document
      .querySelector<HTMLElement>(`[data-testid="time-frame-year-${year}"]`)!
      .click()
  })
  await settle(10)
}
/** The labels of the buttons, in the order they are drawn. */
const order = (...labels: string[]): number[] =>
  labels.map(label => {
    const node = find(label)
    expect(node, label).not.equals(undefined)
    return [...document.querySelectorAll('*')].indexOf(node!)
  })
const disabled = (label: string): boolean =>
  find(label)!.getAttribute('aria-disabled') === 'true'

describe('the date range calendar', function () {
  afterEach(unmount)

  it('lays a month out from Monday', async function () {
    // November 2026 starts on a Sunday, the last column.
    await open({ now: new Date(2026, 10, 1) })
    const cellsAround = (day: string): Element[] =>
      [...find(day)!.parentElement!.parentElement!.children].flatMap(week => [
        ...week.children
      ])
    const cells = cellsAround('2026-11-01')
    // A row to a week, each as wide as the letters above it.
    expect(cells.length % 7).equals(0)
    expect(cells.length).equals(7 * 7)
    expect(cells.slice(0, 7).map(cell => cell.textContent)).deep.equals([
      'Mo',
      'Tu',
      'We',
      'Th',
      'Fr',
      'Sa',
      'Su'
    ])
    expect(cells.indexOf(find('2026-11-01')!) - 7).equals(6)
    expect(cells.indexOf(find('2026-11-02')!) - 7).equals(7)
    // June 2026 starts on a Monday, the first.
    await unmount()
    await open({ now: new Date(2026, 5, 15) })
    const june = cellsAround('2026-06-01')
    expect(june.indexOf(find('2026-06-01')!) - 7).equals(0)
  })

  it('draws its other choices between Use this range and Cancel, each given the first day', async function () {
    const given: Array<string | undefined> = []
    await open({
      other: [
        {
          label: 'No end date',
          needsStart: true,
          onPress: start => {
            given.push(start)
          }
        },
        {
          label: 'Clear dates',
          onPress: start => {
            given.push(start)
          }
        }
      ]
    })
    const places = order(
      'Use this range',
      'No end date',
      'Clear dates',
      'Cancel'
    )
    expect(places).deep.equals([...places].sort((a, b) => a - b))
    // One that needs a first day waits for it; the other does not.
    expect(disabled('No end date')).equals(true)
    await press('No end date')
    expect(given).deep.equals([])
    await press('Clear dates')
    expect(given).deep.equals([undefined])
    await press('2026-10-05')
    expect(disabled('No end date')).equals(false)
    await press('No end date')
    await press('Clear dates')
    expect(given).deep.equals([undefined, '2026-10-05', '2026-10-05'])
    expect(chosen).deep.equals([])
    await press('Cancel')
    expect(cancelled).equals(1)
  })

  it('offers no year and no seasons unless asked', async function () {
    await open()
    expect(seasons()).deep.equals([])
    expect(find('Year 2026')).equals(undefined)
  })
})

describe('the four seasons above the calendar', function () {
  afterEach(unmount)

  it('opens on the clock’s year with no season chosen, above the title', async function () {
    await open({ seasons: true })
    // The year, a pill, then the four as rows of one group.
    expect(find('Year 2026')!.getAttribute('role')).equals('button')
    expect(
      document.querySelector('[role="radiogroup"]')!.getAttribute('aria-label')
    ).equals('Season')
    expect(seasonNames()).deep.equals([
      'Winter 2026',
      'Spring 2026',
      'Summer 2026',
      'Fall 2026'
    ])
    const read = text()
    expect(read.indexOf('2026')).lessThan(read.indexOf('Winter'))
    expect(read.indexOf('Fall')).lessThan(read.indexOf('Choose the first day'))
    expect(selected()).deep.equals([])
    expect(disabled('Use this range')).equals(true)
  })

  it('fills the range in from a season, and gives it only once used', async function () {
    await open({
      seasons: true,
      initial: { startsOn: '2025-03-01', endsOn: '2025-05-31' }
    })
    // It opens on the year of the range it was given.
    expect(selected()).deep.equals(['Spring 2025'])
    await pressSeason('Summer 2025')
    expect(selected()).deep.equals(['Summer 2025'])
    expect(text()).includes(formatDateRange('2025-06-01', '2025-08-31'))
    // The calendar shows the season's first month.
    expect(find('2025-06-01')!.getAttribute('aria-label')).equals('2025-06-01')
    expect(chosen).deep.equals([])
    await press('Use this range')
    expect(chosen).deep.equals([
      { startsOn: '2025-06-01', endsOn: '2025-08-31' }
    ])
  })

  it('reads two taps that make a season of the year shown as that season', async function () {
    await open({
      seasons: true,
      initial: { startsOn: '2026-03-02', endsOn: '2026-05-30' }
    })
    expect(selected()).deep.equals([])
    await press('2026-03-01')
    expect(selected()).deep.equals([])
    await press('Next month')
    await press('Next month')
    await press('2026-05-31')
    expect(selected()).deep.equals(['Spring 2026'])
    // Any other range leaves all four unchosen.
    await press('2026-05-05')
    await press('2026-05-20')
    expect(selected()).deep.equals([])
    await press('Use this range')
    expect(chosen).deep.equals([
      { startsOn: '2026-05-05', endsOn: '2026-05-20' }
    ])
  })

  it('moves a chosen season to the year picked on the wheel', async function () {
    await open({
      seasons: true,
      initial: { startsOn: '2025-03-01', endsOn: '2025-05-31' }
    })
    await press('Year 2025')
    // The year step takes the calendar's place, under one heading.
    const heading = document.querySelector('[role="heading"]')!
    expect(heading.textContent).equals('Year')
    expect(text().split('Year').length - 1).equals(1)
    expect(find('Use this range')).equals(undefined)
    expect(seasons()).deep.equals([])
    await turnTo(2027)
    await press('Done')
    expect(find('Year 2027')).not.equals(undefined)
    expect(selected()).deep.equals(['Spring 2027'])
    expect(find('2027-03-01')).not.equals(undefined)
    await press('Use this range')
    expect(chosen).deep.equals([
      { startsOn: '2027-03-01', endsOn: '2027-05-31' }
    ])
  })

  it('keeps a custom range through the year step, and changes nothing on its Cancel', async function () {
    const custom = { startsOn: '2026-03-05', endsOn: '2026-03-20' }
    await open({ seasons: true, initial: custom })
    await press('Year 2026')
    await turnTo(2027)
    await press('Done')
    expect(find('Year 2027')).not.equals(undefined)
    expect(selected()).deep.equals([])
    expect(text()).includes(formatDateRange(custom.startsOn, custom.endsOn))

    await press('Year 2027')
    await turnTo(2028)
    await press('Cancel')
    // The step's Cancel, not the dialog's.
    expect(cancelled).equals(0)
    expect(find('Year 2027')).not.equals(undefined)
    await press('Use this range')
    expect(chosen).deep.equals([custom])
  })

  it('keeps a first day tapped before the year step', async function () {
    await open({ seasons: true })
    await press('2026-10-05')
    await press('Year 2026')
    await press('Done')
    expect(text()).includes('Choose the last day')
    await press('2026-10-09')
    await press('Use this range')
    expect(chosen).deep.equals([
      { startsOn: '2026-10-05', endsOn: '2026-10-09' }
    ])
  })

  it('offers fifty years either side of the years in play, inside 1900 to 9999', function () {
    expect(timeFrameYears(2025, 2026)[0]).equals(1975)
    expect(timeFrameYears(2025, 2026).at(-1)).equals(2076)
    expect(timeFrameYears(1910, 2026)[0]).equals(1900)
    expect(timeFrameYears(9990, 2026).at(-1)).equals(9999)
  })

  it('takes a day at once by the switch, laid out for it only when its host says', async function () {
    await open({ singleDay: true, singleDayLayout: false })
    expect(text()).includes('Choose the first day')
    expect(text()).includes('Both the first and last day are included.')
    await press('2026-10-12')
    expect(text()).includes('Choose the last day')
    await press('Use this range')
    expect(chosen).deep.equals([
      { startsOn: '2026-10-12', endsOn: '2026-10-12' }
    ])
    await unmount()
    // Left out, the layout goes by the switch.
    await open({ singleDay: true })
    expect(text()).includes('Choose the day')
    expect(text()).not.includes('Both the first and last day are included.')
  })
})

describe('the date range calendar, animated', function () {
  onSteadyClock()
  let putBack: (() => void) | undefined
  afterEach(async () => {
    await unmount()
    putBack?.()
    putBack = undefined
  })
  const move = async (
    props: Partial<DateRangePickerProps> = {}
  ): Promise<void> => {
    putBack = preferMotion(false)
    await open({ seasons: true, animated: true, ...props })
  }
  const fill = (day: string): HTMLElement =>
    document.querySelector<HTMLElement>(`[data-testid="day-fill-${day}"]`)!
  /** What fills a day, on the days it has one. */
  const dayFill = (day: string): Element | null =>
    document.querySelector(`[data-testid="day-fill-${day}"] [dir="auto"]`)
  const fills = (): number =>
    document.querySelectorAll('[data-testid^="day-fill-"]').length
  /** What the cross-fade nearest above `at` names what it draws. */
  const fadeId = (at: Element): string =>
    propsAbove<React.ComponentProps<typeof InPlaceFade>>(at, InPlaceFade)[0].id
  /** What names a day's fill, on the days it has one. */
  const shape = (day: string): string | null => {
    const at = dayFill(day)
    return at == null ? null : fadeId(at)
  }
  const leaf = (words: string): HTMLElement =>
    [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
      node => node.textContent === words
    )!
  const month = (): RevealProps =>
    propsOf<RevealProps>(Reveal).find(
      props => props.testID === 'calendar-month'
    )!

  it('stands as first drawn, with a chosen range filled', async function () {
    await move({ initial: { startsOn: '2026-10-05', endsOn: '2026-10-07' } })
    expect(
      ['05', '06', '07', '08'].map(day => shape(`2026-10-${day}`))
    ).deep.equals(['start', 'middle', 'end', null])
    const filled = fill('2026-10-05').querySelector('[dir="auto"]')!
    expect(copyOf(filled).opacity).equals(1)
    expect(fill('2026-10-05').getAttribute('aria-hidden')).equals('true')
    // The other days of the month mount nothing to fade.
    expect(fills()).equals(3)
  })

  it('mounts a day’s fill once it is chosen, and fades it out as it no longer is', async function () {
    await move()
    expect(fills()).equals(0)
    await press('2026-10-05')
    await press('2026-10-06')
    expect(fills()).equals(2)
    await settle(300)
    // A third tap starts another range.
    await press('2026-10-09')
    const left = fill('2026-10-05').querySelector('[dir="auto"]')!
    expect(copyOf(left).leaving).equals(true)
    await settle(300)
    expect([shape('2026-10-05'), shape('2026-10-06')]).deep.equals([null, null])
    expect(shape('2026-10-09')).equals('alone')
    // Chosen again, it fades in again.
    await press('2026-10-09')
    const faintest = await faintestDuring(
      async () => {
        await press('2026-10-05')
      },
      () => dayFill('2026-10-05')
    )
    expect(shape('2026-10-05')).equals('alone')
    expect(faintest).lessThan(1)
  })

  it('fades a new title, month and grid in as a season is chosen', async function () {
    await move()
    const title = formatDateRange('2026-09-01', '2026-11-30')
    const faded = [title, 'September 2026']
    const seen = await seenDuring(
      async () => {
        await pressSeason('Fall 2026')
      },
      () =>
        faded.map(
          words => leaf(words) != null && copyOf(leaf(words)).opacity < 1
        )
    )
    faded.forEach((words, at) => {
      expect(fadeId(leaf(words))).equals(words)
      expect(
        seen.some(now => now[at]),
        words
      ).equals(true)
    })
    // Its days came with the month, which fades as one.
    const filled = fill('2026-09-01').querySelector('[dir="auto"]')!
    expect(copyOf(filled).opacity).equals(1)
    // Once it has, the old ones have gone.
    await settle(300)
    expect(copyOf(leaf(title)).opacity).equals(1)
    expect(leaf('Choose the first day')).equals(undefined)
    expect(find('2026-10-01')).equals(undefined)
  })

  it('fills a tapped day from one shape to the next, its button and focus kept', async function () {
    await move()
    const day = find('2026-10-05')!
    day.focus()
    const faintest = await faintestDuring(
      async () => {
        await press('2026-10-05')
      },
      () => dayFill('2026-10-05')
    )
    expect(shape('2026-10-05')).equals('alone')
    expect(faintest).lessThan(1)
    await press('2026-10-08')
    expect(['05', '06', '08'].map(at => shape(`2026-10-${at}`))).deep.equals([
      'start',
      'middle',
      'end'
    ])
    expect(find('2026-10-05')).equals(day)
    expect(document.activeElement).equals(day)
  })

  it('eases to a month of more weeks, and back', async function () {
    await move({ now: new Date(2029, 10, 15) })
    expect(month().resizes).equals(true)
    // The grid's rows, but for the letters above the weeks.
    const weeks = (): number => {
      const first = document.querySelector('[aria-label$="-01"]')!
      return first.parentElement!.parentElement!.children.length - 1
    }
    // November 2029 has five weeks and December six.
    expect(weeks()).equals(5)
    await press('Next month')
    expect(weeks()).equals(6)
    await press('Previous month')
    expect(weeks()).equals(5)
  })

  it('gives the calendar’s place to the year wheel, and back', async function () {
    await move()
    const steps = (): Array<boolean | undefined> =>
      propsAbove<RevealProps>(leaf('Year'), Reveal).map(props => props.shown)
    await layOutAll()
    await press('Year 2026')
    // The calendar is still drawn as it goes, answering nothing.
    expect(steps()).deep.equals([true])
    const going = propsAbove<RevealProps>(find('Use this range')!, Reveal)
    expect(going[0].shown).equals(false)
    await settle(20)
    await turnTo(2028)
    // Grown in first: one no frame has drawn yet would go at once.
    await layOutAll()
    await settle(400)
    await press('Done')
    expect(steps()).deep.equals([false])
    expect(find('Year 2028')).not.equals(undefined)
    expect(propsAbove<RevealProps>(find('Year 2028')!, Reveal)[0].shown).equals(
      true
    )
  })

  it('stays on the calendar when the wheel says late where it came to rest', async function () {
    await move()
    for (const leave of ['Done', 'Cancel']) {
      await layOutAll()
      await press('Year 2026')
      const { onChange } = propsOf<{ onChange: (year: number) => void }>(
        Wheel
      )[0]
      // Once the calendar, which has a Cancel of its own, has gone.
      await settle(400)
      await layOutAll()
      await press(leave)
      await act(async () => {
        onChange(2028)
      })
      await settle(400)
      expect(find('Year 2026'), leave).not.equals(undefined)
      expect(propsOf(Wheel), leave).deep.equals([])
    }
  })

  it('gives every month the room of the widest word, its own name adding none', async function () {
    await move()
    const room = (): HTMLElement =>
      document.querySelector<HTMLElement>('[data-testid="month-room"]')!
    const words = room().textContent!.split('\n')
    for (let at = 0; at < 12; at++)
      for (const word of new Date(2000, at, 1)
        .toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
        .split(/\s+/))
        expect(words).includes(word)
    expect(room().getAttribute('aria-hidden')).equals('true')
    // Its own name is drawn over two empty lines, out of the flow.
    const own = leaf('October 2026').parentElement!
    expect(getComputedStyle(own).position).equals('absolute')
    expect(own.previousElementSibling!.textContent!.split('\n')).length(2)
    await press('Next month')
    expect(room().textContent!.split('\n')).deep.equals(words)
  })

  it('opens the year step on a wheel of its own, though the last is still leaving', async function () {
    await move()
    await layOutAll()
    await press('Year 2026')
    const wheel = (): Element =>
      document.querySelector('[data-testid="time-frame-year"]')!
    const first = wheel()
    // Once the calendar, which has a Cancel of its own, has gone.
    await settle(400)
    await layOutAll()
    await settle(300)
    await press('Cancel')
    expect(wheel()).equals(first)
    await press('Year 2026')
    expect(wheel()).not.equals(first)
  })

  describe('with Reduce Motion on', function () {
    const still = async (
      props: Partial<DateRangePickerProps> = {}
    ): Promise<void> => {
      putBack = preferMotion(true)
      await open({ seasons: true, animated: true, ...props })
    }

    it('takes a month of another height only once it has faded out, each press kept', async function () {
      await still({ now: new Date(2029, 10, 15) })
      const next = (): void => {
        find('Next month')!.click()
      }
      await act(async () => {
        next()
      })
      expect(leaf('November 2029'), 'still fading').not.equals(undefined)
      await act(async () => {
        next()
      })
      await settle(400)
      expect(leaf('January 2030')).not.equals(undefined)
      // January and February 2030 have five weeks each: at once.
      await act(async () => {
        next()
      })
      expect(leaf('February 2030')).not.equals(undefined)
    })

    it('chooses a season at once, whatever its month', async function () {
      await still({ now: new Date(2029, 10, 15) })
      await pressSeason('Winter 2029')
      await press('Use this range')
      expect(chosen.at(-1)).deep.equals({
        startsOn: '2029-12-01',
        endsOn: '2030-02-28'
      })
    })

    it('gives the calendar’s place to the year wheel unseen, and back', async function () {
      await still()
      await act(async () => {
        find('Year 2026')!.click()
      })
      expect(find('Use this range')).not.equals(undefined)
      await settle(400)
      expect(find('Use this range')).equals(undefined)
      await turnTo(2028)
      await press('Done')
      await settle(400)
      expect(find('Year 2028')).not.equals(undefined)
      expect(find('Use this range')).not.equals(undefined)
    })
  })
})
