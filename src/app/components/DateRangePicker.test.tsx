import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import { formatDateRange } from '../../common/seasonTimeFrames'
import {
  find,
  mount,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { isLeaving, motionSettled } from '../../test/motionTesting'
import {
  DateRangePicker,
  type DateRangePickerProps,
  timeFrameYears
} from './DateRangePicker'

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

const tabs = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[role="tab"]')
]
const tabNames = (): Array<string | null> =>
  tabs().map(node => node.getAttribute('aria-label'))
const selected = (): Array<string | null> =>
  tabs()
    .filter(node => node.getAttribute('aria-selected') === 'true')
    .map(node => node.getAttribute('aria-label'))
async function pressTab(label: string): Promise<void> {
  const tab = tabs().find(node => node.getAttribute('aria-label') === label)
  expect(tab, label).not.equals(undefined)
  await act(async () => {
    tab!.click()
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
    const grid = find('2026-11-01')!.parentElement!
    const cells = [...grid.children]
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
    const june = [...find('2026-06-01')!.parentElement!.children]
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
    expect(tabs()).deep.equals([])
    expect(find('Year 2026')).equals(undefined)
  })
})

describe('the four seasons above the calendar', function () {
  afterEach(unmount)

  it('opens on the clock’s year with no season chosen, above the title', async function () {
    await open({ seasons: true })
    // The year, then Winter and Spring, then Summer and Fall.
    expect(tabNames()).deep.equals([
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
    await pressTab('Summer 2025')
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
    expect(tabs()).deep.equals([])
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

/** What the picker draws of one day. */
const day = (date: string): HTMLElement => find(date)!
const fill = (node: Element): string =>
  /rgba?\((\d+), (\d+), (\d+)(?:, 0(?:\.0+)?)\)|transparent|^$/.test(
    getComputedStyle(node).backgroundColor
  )
    ? 'none'
    : getComputedStyle(node).backgroundColor

describe('the date range calendar’s motion', function () {
  afterEach(unmount)

  it('draws every change at once without `eased`', async function () {
    await open({ seasons: true })
    await press('Next month')
    expect(text()).includes('November 2026').and.not.includes('October 2026')
    await press('2026-11-10')
    expect(text()).not.includes('Choose the first day')
    expect(fill(day('2026-11-10'))).equals('rgb(23, 105, 210)')
    await press('Year 2026')
    expect(text()).not.includes('November')
    await press('Done')
    expect(find('2026-11-10')).not.equals(undefined)
    expect(document.querySelectorAll('[aria-hidden="true"]')).length(0)
  })

  it('cross-fades the month and its days, and keeps Previous and Next', async function () {
    await open({ eased: true })
    const [previous, next] = [find('Previous month'), find('Next month')]
    await press('Next month')
    expect(text()).includes('October 2026').and.includes('November 2026')
    expect(isLeaving(day('2026-10-15'))).equals(true)
    expect(isLeaving(day('2026-11-15'))).equals(false)
    await motionSettled()
    expect(text()).not.includes('October 2026')
    expect(find('2026-10-15')).equals(undefined)
    expect(find('Previous month')).equals(previous)
    expect(find('Next month')).equals(next)
  })

  it('says a day is chosen at the press, and settles in the look it has without `eased`', async function () {
    const looks = async (eased: boolean): Promise<string[]> => {
      await open({ eased })
      const first = day('2026-10-05')
      await press('2026-10-05')
      expect(day('2026-10-05').getAttribute('aria-selected')).equals(
        first.getAttribute('aria-selected')
      )
      expect(text()).includes('Choose the last day')
      await press('2026-10-07')
      await motionSettled()
      expect(day('2026-10-05')).equals(first)
      const seen = ['05', '06', '07', '08'].map(date => {
        const node = day(`2026-10-${date}`)
        const style = getComputedStyle(node)
        return [
          fill(node),
          getComputedStyle(node.firstElementChild!).color,
          parseFloat(`0${style.borderTopLeftRadius}`) > 0,
          parseFloat(`0${style.borderTopRightRadius}`) > 0
        ].join(' ')
      })
      await unmount()
      return seen
    }
    const plain = await looks(false)
    expect(new Set(plain).size).equals(4)
    expect(await looks(true)).deep.equals(plain)
  })

  it('cross-fades its title from one text to the next', async function () {
    await open({ eased: true })
    await press('2026-10-05')
    expect(text())
      .includes('Choose the first day')
      .and.includes('Choose the last day')
    await motionSettled()
    expect(text()).not.includes('Choose the first day')
    await press('2026-10-07')
    await motionSettled()
    expect(text()).includes(formatDateRange('2026-10-05', '2026-10-07'))
    expect(text()).not.includes('Choose the last day')
  })

  it('keeps each season one mounted tab with one label', async function () {
    await open({ seasons: true, eased: true })
    const spring = tabs()[1]
    await pressTab('Spring 2026')
    expect(selected()).deep.equals(['Spring 2026'])
    expect(tabNames()).deep.equals([
      'Winter 2026',
      'Spring 2026',
      'Summer 2026',
      'Fall 2026'
    ])
    await motionSettled()
    expect(tabs()[1]).equals(spring)
    // The chosen look lies over the plain one, unheard.
    const [plain, over] = [...spring.children] as HTMLElement[]
    expect(over.getAttribute('aria-hidden')).equals('true')
    expect(getComputedStyle(over).opacity).equals('1')
    expect(getComputedStyle(plain).opacity).equals('0')
    expect(parseFloat(getComputedStyle(spring).minHeight)).at.least(48)
    await pressTab('Fall 2026')
    await motionSettled()
    expect(getComputedStyle(over).opacity).equals('0')
    expect(getComputedStyle(plain).opacity).equals('1')
  })

  it('cross-fades the calendar and the year step, keeping what was chosen', async function () {
    await open({ seasons: true, eased: true })
    await pressTab('Fall 2026')
    await press('Year 2026')
    expect(isLeaving(find('Use this range'))).equals(true)
    await motionSettled()
    expect(find('Use this range')).equals(undefined)
    await turnTo(2028)
    await press('Done')
    await motionSettled()
    expect(find('Done')).equals(undefined)
    expect(selected()).deep.equals(['Fall 2028'])
    await press('Use this range')
    expect(chosen).length(1)
    expect(chosen[0].startsOn.slice(0, 4)).equals('2028')
  })
})
