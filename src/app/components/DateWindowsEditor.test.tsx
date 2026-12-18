import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'

import { periodOn } from '../../common/fieldAvailability'
import type { WeekdayHours } from '../../common/weeklyHours'
import {
  MAX_WINDOW_PERIODS,
  weeklyWindow,
  type WindowPeriod
} from '../../common/windowPeriods'
import {
  mount,
  rowTextColor,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import {
  addDateWindow,
  datesRow,
  hasLabel,
  openDates,
  redate,
  tapLabel,
  tapText
} from '../../test/venueDom'
import {
  committedProps,
  dayHours,
  dayLocked,
  leaveWeek,
  toggleDay,
  typeTime,
  weekBusy,
  weekField,
  weekProps
} from '../../test/weekDom'
import { getTheme, ScopedThemeProvider } from '../theme/ThemeContext'
import { tsDark } from '../theme/tsDark'
import {
  DateWindowsEditor,
  type DateWindowsEditorProps
} from './DateWindowsEditor'
import { SettingStepperRow } from './settings/SettingStepperRow'

const hours: WeekdayHours[] = [{ weekday: 6, start: '08:00', end: '18:00' }]
const ALL_DAY: WeekdayHours[] = [0, 1, 2, 3, 4, 5, 6].map(weekday => ({
  weekday,
  start: '00:00',
  end: '24:00'
}))

const LEGACY = 'Windows from Existing hours'
const MARCH = 'Windows from Monday, March 1, 2027'
const APRIL = 'Windows from Thursday, April 1, 2027'
const MAY = 'Windows from Saturday, May 1, 2027'
const MAY_8 = 'Windows from Saturday, May 8, 2027'

/** Each list of windows the host was given, oldest first. */
let changes: WindowPeriod[][]
/** The host's own steps: new windows, a save going or answering, a render. */
let host: {
  set: (windows: WindowPeriod[]) => void
  saving: (saving: boolean) => void
  draw: () => void
}

/** A host that shows each change at once, as every screen does. */
function Host({
  value: initial,
  ...props
}: Omit<
  DateWindowsEditorProps<WindowPeriod>,
  'label' | 'onChange'
>): React.ReactElement {
  const [value, setValue] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [, setCount] = useState(0)
  host = {
    set: setValue,
    saving: setSaving,
    draw: () => {
      setCount(count => count + 1)
    }
  }
  return (
    <DateWindowsEditor
      label="Windows"
      today="2027-03-01"
      saving={saving}
      {...props}
      value={value}
      onChange={next => {
        changes.push(next)
        setValue(next)
      }}
    />
  )
}
async function open(
  value: WindowPeriod[],
  props: Partial<React.ComponentProps<typeof Host>> = {}
): Promise<void> {
  changes = []
  await mount(<Host {...props} value={value} />)
}
const saved = (): WindowPeriod[] => changes.at(-1)!
const ranges = (windows: WindowPeriod[]): Array<Array<string | undefined>> =>
  windows.map(window => [window.from, window.until])

/** Each card's header lines, in page order: its dates, then any note. */
function headerLines(): string[][] {
  return [
    ...document.querySelectorAll('[data-testid="relationship-action-row"]')
  ].map(row =>
    [...row.querySelectorAll('*')]
      .filter(
        node =>
          node.children.length === 0 &&
          node.textContent !== '' &&
          node.textContent !== 'Remove'
      )
      .map(node => node.textContent!)
  )
}
/** The cards' headers, in page order: each one's dates. */
const headers = (): string[] => headerLines().map(lines => lines[0])
/** The note under each header: where a window with no end stops. */
const notes = (): Array<string | undefined> =>
  headerLines().map(lines => lines[1])
/** The button labelled or reading exactly so. */
function button(label: string): HTMLElement {
  const found =
    document.querySelector<HTMLElement>(
      `[role="button"][aria-label="${label}"]`
    ) ??
    [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
      node => node.textContent === label
    )
  expect(found, label).not.equals(undefined)
  return found!
}
const locked = (label: string): boolean =>
  button(label).getAttribute('aria-disabled') === 'true'
const alertLine = (): HTMLElement | null =>
  document.querySelector('[role="alert"]')
const shownMonth = (): string =>
  document.querySelector('[aria-label="Next month"]')!.previousElementSibling!
    .textContent!
const rgb = (hex: string): string =>
  `rgb(${[1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)).join(', ')})`

/** Each window's card: the one component given its window and its steps. */
const cards = (window: string): Array<Record<string, unknown>> =>
  committedProps(
    window,
    (_, props) => 'window' in props && 'update' in props && 'remove' in props
  )

/** A practice window, which has a setting of its own. */
interface Practices extends WindowPeriod {
  until: string
  weekday: number
}
/** Defined once, as a screen's are. */
const practiceRows = (
  window: Practices,
  update: (patch: Partial<Practices>) => void
): React.ReactElement[] => [
  <SettingStepperRow
    key="weekday"
    label="Weekday practices"
    steps={[0, 1, 2, 3]}
    value={window.weekday}
    onChange={weekday => {
      update({ weekday })
    }}
  />,
  <SettingStepperRow
    key="hours"
    label="Days on"
    steps={[0, 1, 2]}
    value={window.hours.length}
    onChange={() => undefined}
  />
]
const practiceCard = (index: number): string => `practice-block-${index + 1}`

describe('the date windows editor', () => {
  afterEach(unmount)

  it('draws each window as a card: its dates with Remove, then Dates, the screen’s rows and its week', async () => {
    const value: Practices[] = [
      { from: '2027-03-01', until: '2027-04-30', hours, weekday: 1 },
      { from: '2027-05-01', until: '2027-06-30', hours: [], weekday: 2 }
    ]
    await mount(
      <DateWindowsEditor
        label="Windows"
        today="2027-03-01"
        value={value}
        rows={practiceRows}
        testID={practiceCard}
        onChange={() => undefined}
      />
    )
    expect(headers()).deep.equals(['Mar 1 – Apr 30', 'May 1 – Jun 30'])
    const card = document.querySelector<HTMLElement>(
      '[data-testid="practice-block-1"]'
    )!
    // A divider above each part but the first: header, Dates, two rows, week.
    const parts = [...card.children]
    expect(parts).length(9)
    const [header, , dates, , first, , second, , week] = parts
    expect(header.getAttribute('data-testid')).equals('relationship-action-row')
    expect(header.lastElementChild!.getAttribute('aria-label')).equals(
      `Remove ${MARCH}`
    )
    expect(dates.getAttribute('aria-label')).equals(
      `Dates of ${MARCH}: Mar 1, 2027 – Apr 30, 2027`
    )
    expect(first.textContent).includes('Weekday practices')
    expect(second.textContent).includes('Days on')
    expect(week.getAttribute('data-testid')).equals('week-schedule-blocks')
    for (const line of [1, 3, 5, 7])
      expect(getComputedStyle(parts[line]).height).equals('1px')
    expect(weekProps(MARCH).inCard).equals(true)
    expect(
      document
        .querySelector('[data-testid="practice-block-2"]')!
        .contains(datesRow(MAY))
    ).equals(true)
  })

  it('writes a year only where it is not today’s, and each kind of window its own way', async () => {
    await open([
      { from: '0001-01-01', until: '2026-12-31', hours },
      { from: '2027-03-01', until: '2027-06-30', hours },
      { from: '2027-12-20', until: '2028-01-10', hours },
      { from: '2028-03-01', hours }
    ])
    expect(headers()).deep.equals([
      'Until Dec 31, 2026',
      'Mar 1 – Jun 30',
      'Dec 20 – Jan 10, 2028',
      'From Mar 1, 2028'
    ])
    expect(datesRow(LEGACY).getAttribute('aria-label')).equals(
      `Dates of ${LEGACY}: Until Dec 31, 2026`
    )
    expect(
      datesRow('Windows from Wednesday, March 1, 2028').getAttribute(
        'aria-label'
      )
    ).equals('Dates of Windows from Wednesday, March 1, 2028: From Mar 1, 2028')
  })

  it('keeps a card readable on a dark theme, and its calendar in the screen’s own', async () => {
    changes = []
    await mount(
      <ScopedThemeProvider theme={tsDark}>
        <Host value={[{ from: '2027-03-01', until: '2027-06-30', hours }]} />
      </ScopedThemeProvider>
    )
    expect(rowTextColor('Mar 1 – Jun 30')).equals('rgb(31, 36, 24)')
    expect(rowTextColor('Remove')).equals('rgb(186, 26, 26)')
    await openDates(MARCH)
    // The dialog's surface is the screen's, dark, so its text is light.
    const month = document.querySelector(
      '[aria-label="Next month"]'
    )!.previousElementSibling!
    expect(getComputedStyle(month).color).equals(rgb(tsDark.primaryTextColor))
  })

  it('removes only the window its Remove is on', async () => {
    const [march, april, may] = [
      { from: '2027-03-01', until: '2027-03-31', hours },
      { from: '2027-04-01', until: '2027-04-30', hours: [] },
      { from: '2027-05-01', until: '2027-05-31', hours }
    ]
    await open([march, april, may])
    await tapLabel(`Remove ${APRIL}`)
    expect(changes).deep.equals([[march, may]])
    expect(headers()).deep.equals(['Mar 1 – Mar 31', 'May 1 – May 31'])
  })

  it('adds a window from its blue pill: every day on, all day, in date order', async () => {
    await open([{ from: '2027-05-01', until: '2027-06-30', hours }])
    const pill = button('Add date window')
    expect(getComputedStyle(pill).backgroundColor).equals(
      rgb(getTheme().scoreActionColor)
    )
    expect(getComputedStyle(pill.parentElement!).alignItems).equals('center')
    await tapText('Add date window')
    await tapText('Cancel')
    expect(changes).deep.equals([])
    await addDateWindow('2027-03-01', '2027-04-30')
    expect(changes).deep.equals([
      [
        { from: '2027-03-01', until: '2027-04-30', hours: ALL_DAY },
        { from: '2027-05-01', until: '2027-06-30', hours }
      ]
    ])
    expect(dayHours(MARCH, 'Sunday')).equals('12:00 AM to 12:00 AM')
  })

  it('adds the window its host makes of the dates', async () => {
    const made: Practices[][] = []
    await mount(
      <DateWindowsEditor<Practices>
        label="Windows"
        today="2027-03-01"
        value={[]}
        requireEnd
        make={({ from, until = from }) => ({
          from,
          until,
          hours,
          weekday: 1
        })}
        onChange={next => made.push(next)}
      />
    )
    await addDateWindow('2027-03-01', '2027-03-31')
    expect(made).deep.equals([
      [{ from: '2027-03-01', until: '2027-03-31', hours, weekday: 1 }]
    ])
  })

  it('refuses windows that overlap, saying why under the cards, and splits none', async () => {
    const march = { from: '2027-03-01', until: '2027-04-30', hours }
    const may = { from: '2027-05-01', until: '2027-06-30', hours }
    await open([march, may])
    const editor = button('Add date window').parentElement!.parentElement!
    expect(editor.children).length(3)
    await addDateWindow('2027-04-15', '2027-07-31')
    expect(changes).deep.equals([])
    expect(alertLine()!.textContent).equals(
      'Periods of game windows can’t overlap.'
    )
    expect(headers()).deep.equals(['Mar 1 – Apr 30', 'May 1 – Jun 30'])
    // Under the cards and above the pill, the parts one gap apart.
    expect([...editor.children].indexOf(alertLine()!)).equals(2)
    expect(getComputedStyle(editor).gap).equals('16px')
    // Re-dating onto another window is refused the same way.
    await redate(MARCH, '2027-03-01', '2027-05-01')
    expect(changes).deep.equals([])
    // The next change kept takes the message away.
    await redate(MARCH, '2027-03-01', '2027-04-15')
    expect(alertLine()).equals(null)
    expect(ranges(saved())).deep.equals([
      ['2027-03-01', '2027-04-15'],
      ['2027-05-01', '2027-06-30']
    ])
  })

  it('says why in its host’s own words', async () => {
    await open([{ from: '2027-03-01', until: '2027-04-30', hours }], {
      validate: windows => {
        if (windows.length > 1)
          throw new TypeError('Practice date windows can’t overlap')
      }
    })
    await addDateWindow('2027-04-15', '2027-07-31')
    expect(text()).includes('Practice date windows can’t overlap.')
    expect(changes).deep.equals([])
  })

  it('adds no window past the most there can be', async () => {
    const month = (index: number): WindowPeriod => ({
      from: `2027-03-${String(index + 1).padStart(2, '0')}`,
      until: `2027-03-${String(index + 1).padStart(2, '0')}`,
      hours: []
    })
    await open([month(0), month(1)], { max: 3 })
    expect(locked('Add date window')).equals(false)
    expect(text()).not.includes('At most')
    await act(async () => {
      host.set([month(0), month(1), month(2)])
    })
    expect(locked('Add date window')).equals(true)
    // The dimmed pill says why beside it.
    const why = [...document.querySelectorAll<HTMLElement>('*')].find(
      node =>
        node.children.length === 0 &&
        node.textContent === 'At most 3 date windows.'
    )!
    expect(why.parentElement).equals(
      button('Add date window').parentElement!.parentElement
    )
    expect(locked(`Remove ${MARCH}`)).equals(false)
    await unmount()
    // Twenty, where the host names none.
    await open(Array.from({ length: MAX_WINDOW_PERIODS }, (_, i) => month(i)))
    expect(locked('Add date window')).equals(true)
  })

  it('leaves a window open-ended from the calendar, where its windows may be', async () => {
    await open([])
    await tapText('Add date window')
    expect(locked('No end date')).equals(true)
    await tapLabel('2027-03-08')
    await tapText('No end date')
    expect(changes).deep.equals([[{ from: '2027-03-08', hours: ALL_DAY }]])
    expect(headers()).deep.equals(['From Mar 8'])
    // Given an end and then left without one, it has no end again.
    const monday = 'Windows from Monday, March 8, 2027'
    await redate(monday, '2027-03-08', '2027-04-30')
    expect(headers()).deep.equals(['Mar 8 – Apr 30'])
    await openDates(monday)
    await tapLabel('2027-03-08')
    await tapText('No end date')
    expect(saved()).deep.equals([{ from: '2027-03-08', hours: ALL_DAY }])
    expect(Object.keys(saved()[0])).not.includes('until')
  })

  it('says when there is no window, outside any card, in the host’s words or none', async () => {
    await open([], { empty: 'No time windows. No games can be scheduled.' })
    const line = [...document.querySelectorAll<HTMLElement>('*')].find(
      node =>
        node.children.length === 0 &&
        node.textContent === 'No time windows. No games can be scheduled.'
    )!
    const editor = button('Add date window').parentElement!.parentElement!
    expect(line.parentElement).equals(editor)
    expect(getComputedStyle(line).color).equals(
      rgb(getTheme().secondaryTextColor)
    )
    await addDateWindow('2027-03-01', '2027-03-31')
    expect(text()).not.includes('No time windows')
    await unmount()
    await open([])
    expect(
      button('Add date window').parentElement!.parentElement!.children
    ).length(1)
  })

  it('preserves legacy availability while adding a dated boundary and uses a supported picker year', async () => {
    await open(weeklyWindow(hours))
    expect(headers()).deep.equals(['Existing hours'])
    expect(text()).not.includes('0001')
    await openDates(LEGACY)
    expect(shownMonth()).equals('March 2027')
    expect(locked('Use this range')).equals(true)
    await tapText('Cancel')
    expect(notes()).deep.equals([undefined])
    await addDateWindow('2027-04-01', '2027-06-30')
    expect(saved()).deep.equals([
      ...weeklyWindow(hours),
      { from: '2027-04-01', until: '2027-06-30', hours: ALL_DAY }
    ])
    // With no end of its own, it runs until the new window begins, and its
    // card says so: after Jun 30 no window has hours.
    expect(periodOn(saved(), '2027-03-20')?.hours).deep.equals(hours)
    expect(periodOn(saved(), '2027-07-01')).equals(null)
    expect(notes()).deep.equals([
      'Ends Mar 31, when the next window starts',
      undefined
    ])
    await tapLabel(`Remove ${APRIL}`)
    expect(saved()).deep.equals(weeklyWindow(hours))
    expect(notes()).deep.equals([undefined])
  })

  it('defaults today to the viewer’s local date, not the UTC one', async () => {
    const zone = process.env.TZ
    process.env.TZ = 'America/Los_Angeles'
    // 9 PM on February 28 in Los Angeles is already March 1 in UTC.
    mock.timers.enable({
      apis: ['Date'],
      now: Date.parse('2027-03-01T05:00:00Z')
    })
    try {
      await mount(
        <DateWindowsEditor
          label="Windows"
          value={[]}
          onChange={() => undefined}
        />
      )
      await tapText('Add date window')
      expect(shownMonth()).equals('February 2027')
    } finally {
      mock.timers.reset()
      if (zone == null) delete process.env.TZ
      else process.env.TZ = zone
    }
  })

  it('gives every window an end date when the windows require one', async () => {
    // Given without ends, as windows copied from another division can be.
    await open(
      [
        ...weeklyWindow(hours),
        { from: '2027-05-01', hours },
        { from: '2028-03-01', hours }
      ],
      { requireEnd: true, endDate: '2028-06-30' }
    )
    expect(headers()).deep.equals([
      'Existing hours',
      'From May 1',
      'From Mar 1, 2028'
    ])
    expect(notes()).deep.equals([
      'Ends Apr 30, when the next window starts',
      'Ends Feb 29, 2028, when the next window starts',
      undefined
    ])
    // At the first edit each runs to the day before the next, and the last
    // to the division's own last day.
    await toggleDay(MAY, 'Saturday')
    await leaveWeek()
    await settle(1600)
    expect(ranges(saved())).deep.equals([
      ['0001-01-01', '2027-04-30'],
      ['2027-05-01', '2028-02-29'],
      ['2028-03-01', '2028-06-30']
    ])
    expect(headers()).deep.equals([
      'Until Apr 30',
      'May 1 – Feb 29, 2028',
      'Mar 1, 2028 – Jun 30, 2028'
    ])
    expect(notes()).deep.equals([undefined, undefined, undefined])
    expect(datesRow(LEGACY).getAttribute('aria-label')).equals(
      `Dates of ${LEGACY}: Until Apr 30, 2027`
    )
    // Neither calendar leaves a window without one.
    await openDates(MAY)
    expect(text()).not.includes('No end date')
    await tapText('Cancel')
    await tapText('Add date window')
    expect(text()).not.includes('No end date')
  })

  it('refuses a window on a start a window without an end has, and ends neither', async () => {
    await open([{ from: '2027-05-01', hours }], {
      requireEnd: true,
      endDate: '2027-06-30'
    })
    await addDateWindow('2027-05-01', '2027-05-31')
    expect(alertLine()!.textContent).equals(
      'Start each period of game windows on its own date.'
    )
    expect(changes).deep.equals([])
    expect(headers()).deep.equals(['From May 1'])
  })

  it('runs a window given without an end after the last day as long as the one before it', async () => {
    await open(
      [
        { from: '2027-03-01', until: '2027-06-30', hours },
        { from: '2027-08-01', hours: [] }
      ],
      { requireEnd: true, endDate: '2027-06-30' }
    )
    await toggleDay(MARCH, 'Saturday')
    await settle(1600)
    expect(ranges(saved())).deep.equals([
      ['2027-03-01', '2027-06-30'],
      ['2027-08-01', '2027-11-30']
    ])
    await unmount()
    // Alone, to the end of its year.
    await open([{ from: '2027-08-01', hours: [] }], { requireEnd: true })
    await toggleDay('Windows from Sunday, August 1, 2027', 'Saturday')
    await settle(1600)
    expect(ranges(saved())).deep.equals([['2027-08-01', '2027-12-31']])
  })

  it('starts a closed editor at today’s month and saves nothing until a range is used', async () => {
    await open([])
    await tapText('Add date window')
    expect(shownMonth()).equals('March 2027')
    await tapLabel('2027-03-10')
    expect(locked('Use this range')).equals(true)
    expect(changes).deep.equals([])
    await tapLabel('2027-03-20')
    expect(changes).deep.equals([])
    await tapText('Use this range')
    expect(ranges(saved())).deep.equals([['2027-03-10', '2027-03-20']])
  })

  it('locks only the date controls when disabled, and only the hours when read-only', async () => {
    await open(weeklyWindow(hours), { disabled: true })
    for (const label of [`Remove ${LEGACY}`, 'Add date window']) {
      expect(locked(label), label).equals(true)
      expect(Number(getComputedStyle(button(label)).opacity)).lessThan(1)
    }
    const row = datesRow(LEGACY)
    expect(row.getAttribute('aria-disabled')).equals('true')
    expect(row.textContent).equals('DatesExisting hours')
    await tapLabel(`Remove ${LEGACY}`)
    await openDates(LEGACY)
    await tapText('Add date window')
    expect(hasLabel('Next month')).equals(false)
    expect(changes).deep.equals([])
    // A save in flight locks the date controls; the week stays open.
    expect(weekProps(LEGACY).readOnly).equals(false)
    expect(dayLocked(LEGACY, 'Saturday')).equals(false)
    await typeTime(LEGACY, 'Saturday', 'ends', '4pm')
    await leaveWeek()
    expect(changes).deep.equals([
      weeklyWindow([{ weekday: 6, start: '08:00', end: '16:00' }])
    ])
    await unmount()
    await open(weeklyWindow(hours), { readOnly: true })
    expect(weekProps(LEGACY).readOnly).equals(true)
    expect(dayLocked(LEGACY, 'Saturday')).equals(true)
    expect(weekField(LEGACY, 'Saturday', 'starts').readOnly).equals(true)
    expect(locked(`Remove ${LEGACY}`)).equals(false)
    expect(locked('Add date window')).equals(false)
    expect(datesRow(LEGACY).textContent).includes('chevron_right')
  })

  it('passes each week its save in flight, the screen’s scroll and its step', async () => {
    const scrollToKeyboard = (): void => undefined
    const windows = [
      { from: '2027-03-01', hours },
      { from: '2027-05-01', hours: [] }
    ]
    await open(windows, { scrollToKeyboard })
    await act(async () => {
      host.saving(true)
    })
    for (const week of [MARCH, MAY]) {
      expect(weekProps(week).saving).equals(true)
      expect(weekBusy(week)).equals(true)
      expect(weekProps(week).scrollToKeyboard).equals(scrollToKeyboard)
    }
    // No open default: a day turned on is open all day.
    await toggleDay(MAY, 'Tuesday')
    expect(dayHours(MAY, 'Tuesday')).equals('12:00 AM to 12:00 AM')
    // A typed time rounds to 5 minutes, or to the host's own step.
    await typeTime(MARCH, 'Saturday', 'ends', '6:22 pm')
    await leaveWeek()
    expect(dayHours(MARCH, 'Saturday')).equals('8:00 AM to 6:20 PM')
    await unmount()
    expect(saved()).deep.equals([
      {
        from: '2027-03-01',
        hours: [{ weekday: 6, start: '08:00', end: '18:20' }]
      },
      {
        from: '2027-05-01',
        hours: [{ weekday: 2, start: '00:00', end: '24:00' }]
      }
    ])
    await open(windows, { minuteStep: 30 })
    await typeTime(MARCH, 'Saturday', 'ends', '6:20 pm')
    await leaveWeek()
    expect(dayHours(MARCH, 'Saturday')).equals('8:00 AM to 6:30 PM')
  })

  it('draws only the window an edit or an answer changed, and no card as a save goes and answers', async () => {
    const sent: Practices[][] = []
    let answer: () => void = () => undefined
    let draw: () => void = () => undefined
    // As a screen does: the change is shown at once, and the answer is the
    // server's parse, all new objects.
    function Screen(): React.ReactElement {
      const [value, setValue] = useState<Practices[]>([
        { from: '2027-03-01', until: '2027-04-30', hours, weekday: 1 },
        { from: '2027-05-01', until: '2027-06-30', hours, weekday: 1 }
      ])
      const [saving, setSaving] = useState(false)
      const [, setCount] = useState(0)
      draw = () => {
        setCount(count => count + 1)
      }
      answer = () => {
        setValue(structuredClone(sent.at(-1)!))
        setSaving(false)
      }
      return (
        <DateWindowsEditor
          label="Windows"
          today="2027-03-01"
          value={value}
          saving={saving}
          rows={practiceRows}
          testID={practiceCard}
          // New on every render, as a screen's closures are.
          make={range => ({ until: '', weekday: 1, hours, ...range })}
          validate={() => undefined}
          onChange={next => {
            sent.push(next)
            setValue(next)
            setSaving(true)
          }}
        />
      )
    }
    await mount(<Screen />)
    const drawn = cards(MARCH)
    const weeks = [weekProps(MARCH), weekProps(MAY)]
    expect(drawn).length(2)

    // A keystroke in the screen's own box: no card and no week.
    await act(async () => {
      draw()
    })
    expect(cards(MARCH)[0]).equals(drawn[0])
    expect(cards(MARCH)[1]).equals(drawn[1])
    expect(weekProps(MARCH)).equals(weeks[0])
    expect(weekProps(MAY)).equals(weeks[1])

    // March's stepper: its card alone, and the weeks only to read busy.
    await tapLabel('Increase Weekday practices')
    const edited = cards(MARCH)
    expect(sent.at(-1)!.map(window => window.weekday)).deep.equals([2, 1])
    expect(edited[0]).not.equals(drawn[0])
    expect(edited[1]).equals(drawn[1])
    expect([weekBusy(MARCH), weekBusy(MAY)]).deep.equals([true, true])
    expect(weekProps(MARCH).value).equals(weeks[0].value)
    expect(weekProps(MAY).value).equals(weeks[1].value)
    expect(weekProps(MAY).onChange).equals(weeks[1].onChange)

    // Its answer draws no card, and the weeks only as they stop reading busy.
    await act(async () => {
      answer()
    })
    const answered = cards(MARCH)
    expect(answered[0]).equals(edited[0])
    expect(answered[1]).equals(edited[1])
    expect([weekBusy(MARCH), weekBusy(MAY)]).deep.equals([false, false])
    expect(weekProps(MARCH).value).equals(weeks[0].value)
    expect(weekProps(MAY).value).equals(weeks[1].value)

    // May's hours draw May's card, whose own callbacks stay.
    await toggleDay(MAY, 'Tuesday')
    await settle(1600)
    const after = cards(MARCH)
    expect(after[0]).equals(answered[0])
    expect(after[1]).not.equals(answered[1])
    expect(after[1].update).equals(answered[1].update)
    expect(after[1].remove).equals(answered[1].remove)
    expect(weekProps(MARCH).value).equals(weeks[0].value)

    // An answer that changed March's setting alone, in all new objects, draws
    // March's card, which keeps the hours its week was drawn with.
    const [march, may] = sent.at(-1)!
    sent.push([{ ...march, weekday: 3 }, may])
    const mayWeek = weekProps(MAY)
    await act(async () => {
      answer()
    })
    const last = cards(MARCH)
    expect(last[0]).not.equals(after[0])
    expect(last[1]).equals(after[1])
    expect(weekProps(MARCH).value).equals(weeks[0].value)
    expect(weekProps(MAY).value).equals(mayWeek.value)

    // A window added after May's, and removed, draws neither card: both
    // have an end, so the window after them is not theirs to read.
    await addDateWindow('2027-07-01', '2027-07-31')
    const added = cards(MARCH)
    expect(added).length(3)
    expect(added[0]).equals(last[0])
    expect(added[1]).equals(last[1])
    await tapLabel('Remove Windows from Thursday, July 1, 2027')
    const removed = cards(MARCH)
    expect(removed).length(2)
    expect(removed[0]).equals(last[0])
    expect(removed[1]).equals(last[1])
  })

  it('draws only the week whose hours changed when the host’s own windows change', async () => {
    const may = { from: '2027-05-01', hours: [] }
    await open([{ from: '2027-03-01', hours }, may])
    const before = [weekProps(MARCH), weekProps(MAY)]
    await act(async () => {
      host.draw()
    })
    expect(weekProps(MARCH)).equals(before[0])
    expect(weekProps(MAY)).equals(before[1])
    // May's hours saved: only May's week draws, with the same callback.
    await act(async () => {
      host.set([
        { from: '2027-03-01', hours: structuredClone(hours) },
        { ...may, hours: [{ weekday: 2, start: '00:00', end: '24:00' }] }
      ])
    })
    expect(weekProps(MARCH)).equals(before[0])
    expect(weekProps(MAY)).not.equals(before[1])
    expect(weekProps(MAY).onChange).equals(before[1].onChange)
    expect(dayHours(MAY, 'Tuesday')).equals('12:00 AM to 12:00 AM')
  })

  it('keeps both weeks’ hours when two weeks save as the editor unmounts', async () => {
    const sent: WindowPeriod[][] = []
    // A host that draws again only after the commit, as every screen does.
    await mount(
      <DateWindowsEditor
        label="Windows"
        value={[
          { from: '2027-03-01', hours },
          { from: '2027-05-01', hours: [] }
        ]}
        today="2027-03-01"
        onChange={next => sent.push(next)}
      />
    )
    await toggleDay(MARCH, 'Monday')
    await toggleDay(MAY, 'Tuesday')
    await unmount()
    // The second week's change builds on the first's, in the same commit.
    expect(sent.at(-1)).deep.equals([
      {
        from: '2027-03-01',
        hours: [{ weekday: 1, start: '00:00', end: '24:00' }, ...hours]
      },
      {
        from: '2027-05-01',
        hours: [{ weekday: 2, start: '00:00', end: '24:00' }]
      }
    ])
  })

  it('lands a week’s hours on its window by start, in the windows as they are now', async () => {
    const march = { from: '2027-03-01', hours }
    const february = { from: '2027-02-01', hours: [] }
    await open([march, { from: '2027-05-01', hours: [] }])
    await toggleDay(MAY, 'Saturday')
    await typeTime(MAY, 'Saturday', 'starts', '9am')
    await typeTime(MAY, 'Saturday', 'ends', '5pm')
    // A window added before it while its week is being typed in moves it
    // down a place.
    await act(async () => {
      host.set([february, march, { from: '2027-05-01', hours: [] }])
    })
    await leaveWeek()
    const typed = [{ weekday: 6, start: '09:00', end: '17:00' }]
    expect(saved()).deep.equals([
      february,
      march,
      { from: '2027-05-01', hours: typed }
    ])
    // A window moved by its Dates row keeps its hours, and its week sets the
    // window at its new start.
    await redate(MAY, '2027-05-08', '2027-05-31')
    expect(ranges(saved())).deep.equals([
      ['2027-02-01', undefined],
      ['2027-03-01', undefined],
      ['2027-05-08', '2027-05-31']
    ])
    expect(dayHours(MAY_8, 'Saturday')).equals('9:00 AM to 5:00 PM')
    await toggleDay(MAY_8, 'Saturday')
    await settle(1600)
    expect(saved()[2]).deep.equals({
      from: '2027-05-08',
      until: '2027-05-31',
      hours: []
    })
    expect(saved()[1]).deep.equals(march)
    // Moved again, then refused a start another window has.
    await redate(MAY_8, '2027-05-15', '2027-05-31')
    await redate(
      'Windows from Saturday, May 15, 2027',
      '2027-03-01',
      '2027-03-05'
    )
    expect(text()).includes('Start each period of game windows on its own date')
    expect(saved().map(period => period.from)).deep.equals([
      '2027-02-01',
      '2027-03-01',
      '2027-05-15'
    ])
  })

  it('drops the hours of a window removed with its field still focused', async () => {
    const march = { from: '2027-03-01', hours }
    await open([march, { from: '2027-05-01', hours: [] }])
    await toggleDay(MAY, 'Monday')
    await typeTime(MAY, 'Monday', 'starts', '4pm')
    await tapLabel(`Remove ${MAY}`)
    await settle(0)
    expect(changes).deep.equals([[march]])
  })

  it('drops the hours of a window removed from a start another window moved away from', async () => {
    await open([{ from: '2027-05-01', hours }])
    // May 1's window moves to May 8, and a new window is added on May 1.
    await redate(MAY, '2027-05-08', '2027-05-31')
    await addDateWindow('2027-05-01', '2027-05-07')
    expect(saved().map(period => period.from)).deep.equals([
      '2027-05-01',
      '2027-05-08'
    ])
    // The new window's week is typed in, and the window removed with its
    // field still focused: its hours go with it, and May 8 keeps its own.
    await typeTime(MAY, 'Monday', 'starts', '4pm')
    await tapLabel(`Remove ${MAY}`)
    await settle(0)
    expect(saved()).deep.equals([
      { from: '2027-05-08', until: '2027-05-31', hours }
    ])
  })

  it('lands hours typed before a window’s re-date on the re-dated window', async () => {
    await open([{ from: '2027-05-01', hours: [] }])
    await toggleDay(MAY, 'Monday')
    await typeTime(MAY, 'Monday', 'starts', '4pm')
    // The tap on Dates leaves the typed field focused, as on a phone.
    await redate(MAY, '2027-05-08', '2027-05-31')
    const dated = { from: '2027-05-08', until: '2027-05-31' }
    expect(changes).deep.equals([
      [{ ...dated, hours: [] }],
      [{ ...dated, hours: [{ weekday: 1, start: '16:00', end: '24:00' }] }]
    ])
  })
})
