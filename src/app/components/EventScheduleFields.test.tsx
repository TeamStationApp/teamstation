import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'
import { LayoutAnimationConfig } from 'react-native-reanimated'

import {
  type EventScheduleDraft,
  eventScheduleValue,
  newEventSchedule
} from '../../common/eventSchedule'
import { propsAround } from '../../test/drawnProps'
import {
  chooseSchedule,
  pressSchedule,
  typeSchedule
} from '../../test/eventScheduleDom'
import * as dom from '../../test/gameFormDom'
import {
  byId,
  cameIn,
  endModalMotion,
  fadesOut,
  modalMotion,
  modalUp,
  onPlatform,
  shrinksAway
} from '../../test/motionDom'
import { ThemeProvider } from '../theme/ThemeContext'
import {
  EventScheduleFields,
  offsetFromWallClock,
  zoneDetail
} from './EventScheduleFields'

let root: Root | undefined
let draft: EventScheduleDraft
function Harness(): React.ReactElement {
  const [value, setValue] = useState(() =>
    newEventSchedule('2027-04-10T23:30:00Z', null, 'UTC', 'US/Pacific')
  )
  draft = value
  return <EventScheduleFields value={value} onChange={setValue} />
}
async function render(): Promise<void> {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <Harness />
      </ThemeProvider>
    )
  })
}

describe('shared calendar, five-minute wheels and timezone autocomplete', () => {
  for (const picker of ['time', 'endTime'] as const)
    it(`reconfirms an off-grid second-fold ${picker} at the nearest five minutes`, async () => {
      function OffGridHarness(): React.ReactElement {
        const [value, setValue] = useState(() =>
          newEventSchedule(
            picker === 'time' ? '2027-11-07T09:32:00Z' : '2027-11-07T08:45:00Z',
            picker === 'time' ? '2027-11-07T12:32:00Z' : '2027-11-07T09:32:00Z',
            'America/Los_Angeles'
          )
        )
        draft = value
        return <EventScheduleFields value={value} onChange={setValue} />
      }
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <OffGridHarness />
          </ThemeProvider>
        )
      })
      await pressSchedule(`[data-testid="event-schedule-${picker}"]`)
      await pressSchedule('Use time')
      const saved = eventScheduleValue(draft)
      expect(picker === 'time' ? saved.startAt : saved.endAt).equals(
        '2027-11-07T09:30:00.000Z'
      )
    })
  for (const picker of ['time', 'endTime'] as const)
    it(`advances the calendar date when reconfirming a near-midnight ${picker}`, async () => {
      function MidnightHarness(): React.ReactElement {
        const [value, setValue] = useState(() =>
          newEventSchedule(
            picker === 'time' ? '2027-04-10T23:58:00Z' : '2027-04-10T20:00:00Z',
            picker === 'time' ? null : '2027-04-10T23:58:00Z',
            'UTC'
          )
        )
        draft = value
        return <EventScheduleFields value={value} onChange={setValue} />
      }
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <MidnightHarness />
          </ThemeProvider>
        )
      })
      await pressSchedule(`[data-testid="event-schedule-${picker}"]`)
      expect(document.body.textContent).includes('Next day')
      await pressSchedule('Use time')
      const saved = eventScheduleValue(draft)
      expect(picker === 'time' ? saved.startAt : saved.endAt).equals(
        '2027-04-11T00:00:00.000Z'
      )
    })
  it('preserves the loaded day and offset when a repeated end clock precedes its start', async () => {
    function SavedFoldHarness(): React.ReactElement {
      const [value, setValue] = useState(() =>
        newEventSchedule(
          '2027-11-07T08:45:00Z',
          '2027-11-07T09:30:00Z',
          'America/Los_Angeles'
        )
      )
      draft = value
      return <EventScheduleFields value={value} onChange={setValue} />
    }
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <SavedFoldHarness />
        </ThemeProvider>
      )
    })
    await pressSchedule('[data-testid="event-schedule-endTime"]')
    await pressSchedule('Use time')
    expect(eventScheduleValue(draft).endAt).equals('2027-11-07T09:30:00.000Z')
  })
  it('reconfirms an inferred repeated-hour end without changing its offset', async () => {
    function FoldHarness(): React.ReactElement {
      const [value, setValue] = useState(() =>
        newEventSchedule('2027-11-07T06:30:00Z', null, 'America/Los_Angeles')
      )
      draft = value
      return <EventScheduleFields value={value} onChange={setValue} />
    }
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <FoldHarness />
        </ThemeProvider>
      )
    })
    await pressSchedule('Set end time')
    await pressSchedule('[data-testid="event-schedule-endTime"]')
    await pressSchedule('Use time')
    expect(eventScheduleValue(draft).endAt).equals('2027-11-07T09:30:00.000Z')
  })
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
  })
  it('selects distant leap dates and a five-minute time with an automatically advanced end', async () => {
    await render()
    await chooseSchedule('Date', '2032-02-29')
    await chooseSchedule('Start time', '23:45')
    await pressSchedule('Set end time')
    expect(draft).includes({
      date: '2032-02-29',
      time: '23:45',
      endDate: '2032-03-01',
      endTime: '02:45'
    })
    expect(eventScheduleValue(draft).endAt).equals('2032-03-01T02:45:00.000Z')
    await pressSchedule('Set end date')
    await chooseSchedule('End date', '2032-03-02')
    await chooseSchedule('End time', '01:05')
    expect(eventScheduleValue(draft).endAt).equals('2032-03-02T01:05:00.000Z')
    await pressSchedule('Remove end date')
    expect(draft.endDate).equals('2032-03-01')
    await pressSchedule('Remove end time')
    expect(eventScheduleValue(draft).endAt).equals(null)
  })
  it('cancels calendar/time choices and prevents invalid years without losing the draft', async () => {
    await render()
    await pressSchedule('[data-testid="event-schedule-date"]')
    await pressSchedule('Next month')
    await pressSchedule('Previous month')
    await typeSchedule('Year', 'bad')
    expect(document.body.textContent).includes('Enter a year')
    await pressSchedule('Cancel date picker')
    await pressSchedule('[data-testid="event-schedule-time"]')
    await pressSchedule('Hour 01')
    await pressSchedule('Minute 05')
    await pressSchedule('Period AM')
    await pressSchedule('Cancel time picker')
    expect(draft).includes({ date: '2027-04-10', time: '23:30' })
  })
  it('searches timezones and commits only a complete selection', async () => {
    await render()
    await pressSchedule('[data-testid="event-schedule-timezone"]')
    await typeSchedule('Find time zone', 'not a zone')
    expect(document.body.textContent).includes(
      'No matching cities or time zones'
    )
    expect(draft.timezone).equals('UTC')
    await pressSchedule('Cancel time zone picker')
    await chooseSchedule('Time zone', 'America/Los_Angeles')
    expect(draft.timezone).equals('America/Los_Angeles')
    await chooseSchedule('Time zone', 'US/Pacific')
    expect(draft.timezone).equals('US/Pacific')
  })
  it('lists time zones as rows with their offset, marks the chosen one and cancels in red text', async () => {
    await render()
    await pressSchedule('[data-testid="event-schedule-timezone"]')
    await typeSchedule('Find time zone', 'Los Angeles')
    const row = document.querySelector<HTMLElement>(
      '[aria-label="Use time zone America/Los_Angeles"]'
    )!
    expect(row.textContent).match(/America\/Los Angeles.*GMT-[78] · .* now/)
    // A row, never a pill: no button shell, and the chosen zone is marked.
    expect(getComputedStyle(row).borderRadius).not.equals('24px')
    await typeSchedule('Find time zone', 'UTC')
    const chosen = document.querySelector<HTMLElement>(
      '[aria-label="Use time zone UTC"]'
    )!
    expect(chosen.getAttribute('aria-selected')).equals('true')
    const cancel = document.querySelector<HTMLElement>(
      '[aria-label="Cancel time zone picker"]'
    )!
    expect(cancel.textContent).equals('Cancel')
    const label = [...cancel.querySelectorAll('div')].find(
      node => node.textContent === 'Cancel'
    )!
    expect(getComputedStyle(label).color).equals('rgb(186, 26, 26)')
    await pressSchedule('Cancel time zone picker')
    expect(draft.timezone).equals('UTC')
    expect(zoneDetail('Not/AZone')).equals('')
    // Where the engine cannot name an offset, the wall clock gives it.
    const wall = (zone: string): Intl.DateTimeFormat =>
      new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      })
    const summer = new Date('2027-07-01T12:00:00Z')
    expect(offsetFromWallClock(wall('America/Los_Angeles'), summer)).equals(
      'GMT-7'
    )
    expect(offsetFromWallClock(wall('Asia/Kolkata'), summer)).equals('GMT+5:30')
    expect(offsetFromWallClock(wall('UTC'), summer)).equals('GMT')
    expect(zoneDetail('Asia/Kolkata', summer)).equals('GMT+5:30 · 5:30 PM now')
    expect(zoneDetail('UTC', new Date('2027-04-10T23:30:00Z'))).equals(
      'GMT+0 · 11:30 PM now'
    )
  })
  it('lays a month out from Monday', async () => {
    await render()
    await pressSchedule('[data-testid="event-schedule-date"]')
    const cells = (first: string): Element[] => [
      ...document.querySelector(`[aria-label="Choose ${first}"]`)!
        .parentElement!.children
    ]
    const column = (first: string): number =>
      cells(first).findIndex(
        cell => cell.getAttribute('aria-label') === `Choose ${first}`
      ) - 7
    // April 2027 starts on a Thursday.
    expect(
      cells('2027-04-01')
        .slice(0, 7)
        .map(cell => cell.textContent)
    ).deep.equals(['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'])
    expect(column('2027-04-01')).equals(3)
    // August 2027 starts on a Sunday, after six blanks.
    for (let month = 4; month < 8; month++) await pressSchedule('Next month')
    expect(column('2027-08-01')).equals(6)
    await pressSchedule('Cancel date picker')
  })
  it('chooses a month from a grid of plain cells', async () => {
    await render()
    await pressSchedule('[data-testid="event-schedule-date"]')
    await pressSchedule('[aria-label^="Choose month:"]')
    const april = document.querySelector<HTMLElement>('[aria-label="April"]')!
    expect(april.getAttribute('aria-selected')).equals('true')
    expect(april.textContent).equals('Apr')
    await pressSchedule('June')
    expect(
      document.querySelector('[aria-label="Choose month: June"]')?.textContent
    ).equals('June')
    await pressSchedule('Cancel date picker')
  })
  it('snaps a scrolled minute wheel to five-minute values', async () => {
    await render()
    await pressSchedule('[data-testid="event-schedule-time"]')
    expect(
      document.querySelector<HTMLElement>(
        '[data-testid="event-time-hour-wheel"]'
      )?.scrollTop
    ).equals(440)
    const wheel = document.querySelector<HTMLElement>(
      '[data-testid="event-time-minute-wheel"]'
    )!
    await act(async () => {
      wheel.scrollTop = 88
      wheel.dispatchEvent(new window.Event('scroll', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 250))
    })
    await pressSchedule('Use time')
    expect(draft.time).equals('23:10')
  })
  it('positions a delayed content layout at the saved time once and preserves subsequent scrolling', async () => {
    const platform = Platform as { OS: string }
    const previous = platform.OS
    platform.OS = 'android'
    try {
      await render()
      await pressSchedule('[data-testid="event-schedule-time"]')
      const wheel = document.querySelector<HTMLElement>(
        '[data-testid="event-time-minute-wheel"]'
      )!
      const content = wheel.firstElementChild as HTMLElement & {
        __reactLayoutHandler: (event: {
          nativeEvent: { layout: { width: number; height: number } }
        }) => void
      }
      const layout = (): void => {
        content.__reactLayoutHandler({
          nativeEvent: { layout: { width: 100, height: 616 } }
        })
      }
      await act(async () => {
        wheel.scrollTop = 0
        layout()
      })
      expect(wheel.scrollTop).equals(264)
      await act(async () => {
        wheel.scrollTop = 88
        layout()
      })
      expect(wheel.scrollTop).equals(88)
    } finally {
      platform.OS = previous
    }
  })
})

describe('the Safari time wheel', () => {
  const IPHONE =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 26_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Mobile/15E148 Safari/604.1'
  const IPAD_DESKTOP =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Safari/605.1.15'
  /** Browses as `userAgent` on a touch screen until the returned undo runs. */
  const browseAs = (userAgent: string): (() => void) => {
    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      get: () => userAgent
    })
    Object.defineProperty(window.navigator, 'maxTouchPoints', {
      configurable: true,
      get: () => 5
    })
    return () => {
      delete (window.navigator as unknown as Record<string, unknown>).userAgent
      delete (window.navigator as unknown as Record<string, unknown>)
        .maxTouchPoints
    }
  }
  const timeInput = (): HTMLInputElement =>
    document.querySelector<HTMLInputElement>('input[aria-label="Time"]')!
  /** What Safari's wheel does to the field: sets it and says so. */
  const turn = async (value: string, type = 'input'): Promise<void> => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      )!.set!.call(timeInput(), value)
      timeInput().dispatchEvent(new window.Event(type, { bubbles: true }))
    })
  }
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
  })

  for (const [name, agent] of [
    ['an iPhone', IPHONE],
    ['an iPad asking for the desktop site', IPAD_DESKTOP]
  ] as const)
    it(`is one time field on ${name}, saved rounded down to five minutes`, async () => {
      const undo = browseAs(agent)
      try {
        await render()
        await pressSchedule('[data-testid="event-schedule-time"]')
        expect(timeInput().type).equals('time')
        expect(timeInput().value).equals('23:30')
        expect(
          document.querySelector('[data-testid="event-time-hour-wheel"]')
        ).equals(null)
        await turn('19:33')
        // The open wheel is left where Safari put it.
        expect(timeInput().value).equals('19:33')
        expect(document.body.textContent).includes('7:30 PM')
        await act(async () => {
          timeInput().dispatchEvent(
            new window.FocusEvent('focusout', { bubbles: true })
          )
        })
        expect(timeInput().value).equals('19:30')
        await pressSchedule('Use time')
        expect(draft.time).equals('19:30')
      } finally {
        undo()
      }
    })

  it('keeps the time through Safari’s Reset and the morning hours', async () => {
    const undo = browseAs(IPHONE)
    try {
      await render()
      await pressSchedule('[data-testid="event-schedule-time"]')
      await turn('', 'change')
      expect(document.body.textContent).includes('11:30 PM')
      await turn('00:02', 'change')
      expect(document.body.textContent).includes('12:00 AM')
      await turn('07:35')
      expect(document.body.textContent).includes('7:35 AM')
      await pressSchedule('Use time')
      expect(draft.time).equals('07:35')
    } finally {
      undo()
    }
  })

  it('keeps the three wheels in a desktop browser', async () => {
    await render()
    await pressSchedule('[data-testid="event-schedule-time"]')
    expect(document.querySelector('input[type="time"]')).equals(null)
    expect(
      document.querySelector('[data-testid="event-time-hour-wheel"]')
    ).not.equals(null)
    await pressSchedule('Cancel time picker')
  })
})

describe('the schedule fields as they change', () => {
  let still: (() => void) | undefined
  let web: (() => void) | undefined
  afterEach(async () => {
    await dom.unmount()
    still?.()
    web?.()
    still = undefined
    web = undefined
  })
  const leaf = (within: Element, words: string): Element =>
    [...within.querySelectorAll('[dir]')].find(
      node => node.textContent === words
    )!
  const tap = async (label: string): Promise<void> => {
    await pressSchedule(label)
  }

  it('fades nothing when it is first drawn', async () => {
    await dom.mount(<Harness />)
    const texts = [...document.querySelectorAll<HTMLElement>('[dir]')]
    expect(texts.length).greaterThan(0)
    for (const node of texts) expect(node.style.animationName).equals('')
  })

  it('grows and shrinks the end rows, the hint and the error, and swaps the toggles', async () => {
    still = dom.preferMotion(false)
    await dom.mount(<Harness />)
    await fadesOut(
      [...document.querySelectorAll('[role="button"]')].find(
        node => node.textContent === 'Set end time'
      )!.parentElement,
      async () => {
        await shrinksAway('event-schedule-hint', async () => {
          await tap('Set end time')
        })
      }
    )
    expect(cameIn(dom.find('Remove end time')!.parentElement)).equals(true)
    await shrinksAway('event-schedule-end-time-row', async () => {
      await tap('Remove end time')
    })
    await tap('Set end date')
    await dom.settle(300)
    await dom.fill('End date', '2027-04-01')
    expect(byId('event-schedule-error')).not.equals(null)
    await dom.settle(300)
    await shrinksAway('event-schedule-error', async () => {
      await dom.fill('End date', '2027-04-12')
    })
    await shrinksAway('event-schedule-end-date-row', async () => {
      await tap('Remove end date')
    })
  })

  it('fades a chosen time in, and draws the dialog until it has gone', async () => {
    await dom.mount(<Harness />)
    const row = byId('event-schedule-time')!
    const said = [...row.querySelectorAll('[dir]')].find(node =>
      / [AP]M$/.test(node.textContent ?? '')
    )!
    await fadesOut(said, async () => {
      await dom.fill('Start time', '07:05')
    })
    expect(byId('event-schedule-time')).equals(row)
    expect(cameIn(leaf(row, '7:05 AM'))).equals(true)
    // The dialog leaves with nothing in it to tap, and then is gone.
    await dom.settle(300)
    expect(dom.find('Use time')).equals(undefined)
    expect(draft.time).equals('07:05')
  })

  it('lets the zone picker go at once on Android, whose dialog plays its own way out', async () => {
    await dom.mount(<Harness />)
    web = onPlatform('android')
    await tap('[data-testid="event-schedule-timezone"]')
    expect(byId('timezone-picker')).not.equals(null)
    await tap('Cancel time zone picker')
    expect(byId('timezone-picker')).equals(null)
  })

  it('draws the zone picker until it has gone, its choice made once', async () => {
    still = dom.preferMotion(false)
    await dom.mount(<Harness />)
    await tap('[data-testid="event-schedule-timezone"]')
    expect(modalMotion(byId('timezone-picker'))).equals('slide')
    await typeSchedule('Find time zone', 'Tokyo')
    await tap('Use time zone Asia/Tokyo')
    expect(draft.timezone).equals('Asia/Tokyo')
    expect(modalUp(byId('timezone-picker'))).equals(false)
    await typeSchedule('Find time zone', 'Paris')
    await tap('Use time zone Europe/Paris')
    expect(draft.timezone).equals('Asia/Tokyo')
    await endModalMotion()
    expect(byId('timezone-picker')).equals(null)
    await dom.unmount()
    still()

    still = dom.preferMotion(true)
    await dom.mount(<Harness />)
    await tap('[data-testid="event-schedule-timezone"]')
    expect(modalMotion(byId('timezone-picker'))).equals('fade')
  })

  it('fades the highlight from the old day to the new', async () => {
    await dom.mount(<Harness />)
    await tap('[data-testid="event-schedule-date"]')
    const day = (date: string): HTMLElement => dom.find(`Choose ${date}`)!
    const held = draft.date
    // Its own number, and the highlight with that number in white over it.
    const [number, mark] = day(held).children
    expect(number.textContent).equals(String(Number(held.slice(8))))
    expect(mark.textContent).equals(number.textContent)
    expect(cameIn(mark)).equals(false)
    expect(day('2027-04-20').children).length(1)
    await fadesOut(mark, async () => {
      await tap('Choose 2027-04-20')
    })
    expect([...day(held).children]).deep.equals([number])
    expect(day('2027-04-20').children).length(2)
    expect(cameIn(day('2027-04-20').children[1])).equals(true)
    // Back again: the highlight fades in on a day that has had one.
    await tap(`Choose ${held}`)
    expect(cameIn(day(held).children[1])).equals(true)
  })

  it('draws only the day chosen and the one it leaves for a tap', async () => {
    await dom.mount(<Harness />)
    await tap('[data-testid="event-schedule-date"]')
    const props = (date: string): unknown =>
      propsAround(dom.find(`Choose ${date}`)!, 'accessibilityLabel')
    const other = props('2027-04-21')
    const chosen = props('2027-04-20')
    await tap('Choose 2027-04-20')
    expect(props('2027-04-21')).equals(other)
    expect(props('2027-04-20')).not.equals(chosen)
  })

  it("plays no day's own fade as the dialog leaves, and only then", async () => {
    const grid = LayoutAnimationConfig.prototype
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Put back below.
    const skip = grid.setShouldAnimateExiting
    let skipped = 0
    grid.setShouldAnimateExiting = function () {
      const view = this._childInstance as unknown as HTMLElement | null
      if (
        this.props.skipExiting === true &&
        view?.querySelector('[aria-label="Choose 2027-04-20"]') != null
      ) {
        skipped++
        // Else a phone draws no view of the grid to tell it to.
        expect(propsAround(view, 'collapsable')).include({ collapsable: false })
      }
      skip.call(this)
    }
    try {
      await dom.mount(<Harness />)
      await tap('[data-testid="event-schedule-date"]')
      await tap('Choose 2027-04-20')
      expect(skipped, 'a day chosen').equals(0)
      await tap('Use date')
      await dom.settle(300)
      expect(skipped, 'the dialog gone').equals(1)
    } finally {
      grid.setShouldAnimateExiting = skip
    }
  })
})
