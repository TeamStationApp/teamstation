import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'

import { periodOn } from '../../common/fieldAvailability'
import { weeklyWindow, type WindowPeriod } from '../../common/windowPeriods'
import { mount, settle, text, unmount } from '../../test/gameFormDom'
import {
  chooseCalendarDate,
  hasLabel,
  tapLabel,
  tapText
} from '../../test/venueDom'
import {
  dayHours,
  dayLocked,
  leaveWeek,
  toggleDay,
  typeTime,
  weekField,
  weekProps
} from '../../test/weekDom'
import { TimeWindowsEditor } from './TimeWindowsEditor'

const hours = [{ weekday: 6, start: '08:00', end: '18:00' }]

/** Whether the control labelled or reading exactly so is drawn locked. */
function locked(label: string): boolean {
  const node =
    document.querySelector(`[aria-label="${label}"]`) ??
    [...document.querySelectorAll('[role="button"]')].find(
      button => button.textContent === label
    )
  expect(node, label).not.equals(undefined)
  return node!.getAttribute('aria-disabled') === 'true'
}
describe('dated time window editing', () => {
  afterEach(unmount)
  it('preserves legacy availability while adding a dated boundary and uses a supported picker year', async () => {
    let saved = weeklyWindow(hours)
    function Editor(): React.ReactElement {
      const [value, setValue] = useState(saved)
      return (
        <TimeWindowsEditor
          value={value}
          today="2027-03-01"
          onChange={next => {
            saved = next
            setValue(next)
          }}
        />
      )
    }
    await mount(<Editor />)
    expect(text()).includes('Existing hours')
    expect(text()).not.includes('0001')
    await tapLabel('Change the start of Time Windows from Existing hours')
    expect(hasLabel('Choose 2027-03-01')).equals(true)
    await tapText('Cancel')
    await tapText('Add another time window')
    expect(hasLabel('Choose 2027-03-01')).equals(true)
    await chooseCalendarDate('2027-04-01')
    expect(saved.map(period => period.from)).deep.equals([
      '0001-01-01',
      '2027-04-01'
    ])
    expect(periodOn(saved, '2027-03-20')?.hours).deep.equals(hours)
    await tapLabel('Remove Time Windows from Thursday, April 1, 2027')
    expect(saved).deep.equals(weeklyWindow(hours))
  })
  it('defaults today to the viewer’s local date, not the UTC one', async () => {
    const zone = process.env.TZ
    process.env.TZ = 'America/Los_Angeles'
    // 9 PM on March 1 in Los Angeles is already March 2 in UTC.
    mock.timers.enable({
      apis: ['Date'],
      now: Date.parse('2027-03-02T05:00:00Z')
    })
    try {
      const changes: WindowPeriod[][] = []
      await mount(
        <TimeWindowsEditor value={[]} onChange={next => changes.push(next)} />
      )
      await tapText('Add another time window')
      expect(changes).deep.equals([[{ from: '2027-03-01', hours: [] }]])
    } finally {
      mock.timers.reset()
      if (zone == null) delete process.env.TZ
      else process.env.TZ = zone
    }
  })
  it('gives every window an end date when the windows require one', async () => {
    let saved: WindowPeriod[] = []
    function Editor(): React.ReactElement {
      const [value, setValue] = useState<WindowPeriod[]>([])
      return (
        <TimeWindowsEditor
          value={value}
          today="2027-03-01"
          endDate="2027-06-30"
          requireEnd
          onChange={next => {
            saved = next
            setValue(next)
          }}
        />
      )
    }
    await mount(<Editor />)
    await tapText('Add another time window')
    expect(saved).deep.equals([
      { from: '2027-03-01', until: '2027-06-30', hours: [] }
    ])
    await tapText('Add another time window')
    await chooseCalendarDate('2027-05-01')
    expect(saved.map(period => [period.from, period.until])).deep.equals([
      ['2027-03-01', '2027-04-30'],
      ['2027-05-01', '2027-06-30']
    ])
    await tapLabel('Change the end of Time Windows from Saturday, May 1, 2027')
    expect(text()).not.includes('No end date')
  })
  it('runs a window added after the last one as long as the one before it', async () => {
    let saved: WindowPeriod[] = []
    function Editor(): React.ReactElement {
      const [value, setValue] = useState<WindowPeriod[]>([
        { from: '2027-03-01', until: '2027-06-30', hours }
      ])
      return (
        <TimeWindowsEditor
          value={value}
          today="2027-03-01"
          endDate="2027-06-30"
          requireEnd
          onChange={next => {
            saved = next
            setValue(next)
          }}
        />
      )
    }
    await mount(<Editor />)
    await tapText('Add another time window')
    await chooseCalendarDate('2027-08-01')
    expect(saved.map(period => [period.from, period.until])).deep.equals([
      ['2027-03-01', '2027-06-30'],
      ['2027-08-01', '2027-11-30']
    ])
  })
  it('starts a closed editor at today and prevents changes to inherited windows', async () => {
    const changes: WindowPeriod[][] = []
    await mount(
      <TimeWindowsEditor
        value={[]}
        today="2027-03-01"
        onChange={next => changes.push(next)}
      />
    )
    await tapText('Add another time window')
    expect(changes).deep.equals([[{ from: '2027-03-01', hours: [] }]])
    await unmount()
    await mount(
      <TimeWindowsEditor
        value={weeklyWindow(hours)}
        disabled
        today="2027-03-01"
        onChange={next => changes.push(next)}
      />
    )
    expect(
      hasLabel('Change the start of Time Windows from Existing hours')
    ).equals(false)
    await tapLabel('Remove Time Windows from Existing hours')
    expect(changes).length(1)
  })
  it('locks only the date controls when disabled, and only the hours when read-only', async () => {
    const changes: WindowPeriod[][] = []
    const week = 'Time Windows from Existing hours'
    await mount(
      <TimeWindowsEditor
        value={weeklyWindow(hours)}
        disabled
        today="2027-03-01"
        onChange={next => changes.push(next)}
      />
    )
    expect(locked('Remove Time Windows from Existing hours')).equals(true)
    expect(locked('Add another time window')).equals(true)
    // The Starts and Ends rows have no open action and no chevron.
    expect(
      hasLabel('Change the start of Time Windows from Existing hours')
    ).equals(false)
    expect(
      hasLabel('Change the end of Time Windows from Existing hours')
    ).equals(false)
    expect(
      [
        ...document.querySelectorAll('[data-testid="relationship-action-row"]')
      ].map(row => row.textContent)
    ).deep.equals(['StartsExisting hours', 'EndsNo end date'])
    // A save in flight locks the date controls; the week stays open.
    expect(weekProps(week).readOnly).equals(false)
    expect(dayLocked(week, 'Saturday')).equals(false)
    await typeTime(week, 'Saturday', 'ends', '4pm')
    await leaveWeek()
    expect(changes).deep.equals([
      [
        {
          from: '0001-01-01',
          hours: [{ weekday: 6, start: '08:00', end: '16:00' }]
        }
      ]
    ])
    await unmount()
    await mount(
      <TimeWindowsEditor
        value={weeklyWindow(hours)}
        readOnly
        today="2027-03-01"
        onChange={next => changes.push(next)}
      />
    )
    expect(weekProps(week).readOnly).equals(true)
    expect(dayLocked(week, 'Saturday')).equals(true)
    expect(weekField(week, 'Saturday', 'starts').readOnly).equals(true)
    expect(locked('Remove Time Windows from Existing hours')).equals(false)
    expect(
      hasLabel('Change the start of Time Windows from Existing hours')
    ).equals(true)
  })
  it('passes each week its save in flight and the screen’s scroll, and turns a day on all day', async () => {
    const changes: WindowPeriod[][] = []
    const scrolled: number[] = []
    const scrollToKeyboard = (_input: unknown, gap: number): void => {
      scrolled.push(gap)
    }
    const windows = [
      { from: '2027-03-01', hours },
      { from: '2027-05-01', hours: [] }
    ]
    await mount(
      <TimeWindowsEditor
        value={windows}
        saving
        scrollToKeyboard={scrollToKeyboard}
        today="2027-03-01"
        onChange={next => changes.push(next)}
      />
    )
    for (const week of [
      'Time Windows from Monday, March 1, 2027',
      'Time Windows from Saturday, May 1, 2027'
    ]) {
      expect(weekProps(week).saving).equals(true)
      expect(weekProps(week).scrollToKeyboard).equals(scrollToKeyboard)
    }
    // No open default: a day turned on is open all day.
    const week = 'Time Windows from Saturday, May 1, 2027'
    await toggleDay(week, 'Tuesday')
    expect(dayHours(week, 'Tuesday')).equals('12:00 AM to 12:00 AM')
    await unmount()
    expect(changes).deep.equals([
      [
        windows[0],
        {
          from: '2027-05-01',
          hours: [{ weekday: 2, start: '00:00', end: '24:00' }]
        }
      ]
    ])
  })
  it('draws only the week whose hours changed when the host draws again', async () => {
    let draw: () => void = () => undefined
    let setWindows: (windows: WindowPeriod[]) => void = () => undefined
    function Host(): React.ReactElement {
      const [, setCount] = useState(0)
      const [value, setValue] = useState<WindowPeriod[]>([
        { from: '2027-03-01', hours },
        { from: '2027-05-01', hours: [] }
      ])
      draw = () => {
        setCount(count => count + 1)
      }
      setWindows = setValue
      return (
        <TimeWindowsEditor
          value={value}
          today="2027-03-01"
          onChange={next => {
            setValue(next)
          }}
        />
      )
    }
    await mount(<Host />)
    const march = 'Time Windows from Monday, March 1, 2027'
    const may = 'Time Windows from Saturday, May 1, 2027'
    const before = [weekProps(march), weekProps(may)]
    // A keystroke in the host's own box: no week draws.
    await act(async () => {
      draw()
    })
    expect(weekProps(march)).equals(before[0])
    expect(weekProps(may)).equals(before[1])
    // May's hours saved: only May's week draws, with the same callback.
    await act(async () => {
      setWindows([
        { from: '2027-03-01', hours },
        {
          from: '2027-05-01',
          hours: [{ weekday: 2, start: '00:00', end: '24:00' }]
        }
      ])
    })
    expect(weekProps(march)).equals(before[0])
    expect(weekProps(may)).not.equals(before[1])
    expect(weekProps(may).onChange).equals(before[1].onChange)
    expect(dayHours(may, 'Tuesday')).equals('12:00 AM to 12:00 AM')
  })

  it('keeps both weeks’ hours when two weeks save as the editor unmounts', async () => {
    const changes: WindowPeriod[][] = []
    const windows = [
      { from: '2027-03-01', hours },
      { from: '2027-05-01', hours: [] }
    ]
    // A host that draws again only after the commit, as every screen does.
    await mount(
      <TimeWindowsEditor
        value={windows}
        today="2027-03-01"
        onChange={next => changes.push(next)}
      />
    )
    await toggleDay('Time Windows from Monday, March 1, 2027', 'Monday')
    await toggleDay('Time Windows from Saturday, May 1, 2027', 'Tuesday')
    await unmount()
    // The second week's change builds on the first's, in the same commit.
    expect(changes.at(-1)).deep.equals([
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
    let saved: WindowPeriod[] = [
      { from: '2027-03-01', hours },
      { from: '2027-05-01', hours: [] }
    ]
    let insert: () => void = () => undefined
    function Editor(): React.ReactElement {
      const [value, setValue] = useState(saved)
      insert = () => {
        setValue([{ from: '2027-02-01', hours: [] }, ...value])
      }
      return (
        <TimeWindowsEditor
          value={value}
          today="2027-03-01"
          onChange={next => {
            saved = next
            setValue(next)
          }}
        />
      )
    }
    await mount(<Editor />)
    const may1 = 'Time Windows from Saturday, May 1, 2027'
    await toggleDay(may1, 'Saturday')
    await typeTime(may1, 'Saturday', 'starts', '9am')
    await typeTime(may1, 'Saturday', 'ends', '5pm')
    // A window added before it while its week is being typed in moves it
    // down a place.
    await act(async () => {
      insert()
    })
    await leaveWeek()
    expect(saved).deep.equals([
      { from: '2027-02-01', hours: [] },
      { from: '2027-03-01', hours },
      {
        from: '2027-05-01',
        hours: [{ weekday: 6, start: '09:00', end: '17:00' }]
      }
    ])
    // A window moved by its Starts row keeps its hours, and its week sets
    // the window at its new start.
    await tapLabel(
      'Change the start of Time Windows from Saturday, May 1, 2027'
    )
    await chooseCalendarDate('2027-05-08')
    expect(saved.map(period => period.from)).deep.equals([
      '2027-02-01',
      '2027-03-01',
      '2027-05-08'
    ])
    const may8 = 'Time Windows from Saturday, May 8, 2027'
    expect(dayHours(may8, 'Saturday')).equals('9:00 AM to 5:00 PM')
    await toggleDay(may8, 'Saturday')
    await settle(1600)
    expect(saved[2]).deep.equals({ from: '2027-05-08', hours: [] })
    expect(saved[1]).deep.equals({ from: '2027-03-01', hours })
    // Moved again, then refused a start another window has.
    await tapLabel(
      'Change the start of Time Windows from Saturday, May 8, 2027'
    )
    await chooseCalendarDate('2027-05-15')
    await tapLabel(
      'Change the start of Time Windows from Saturday, May 15, 2027'
    )
    await chooseCalendarDate('2027-03-01')
    expect(text()).includes('Start each period of game windows on its own date')
    expect(saved.map(period => period.from)).deep.equals([
      '2027-02-01',
      '2027-03-01',
      '2027-05-15'
    ])
  })
  it('drops the hours of a window removed from a start another window moved away from', async () => {
    let saved: WindowPeriod[] = [{ from: '2027-05-01', hours }]
    function Editor(): React.ReactElement {
      const [value, setValue] = useState(saved)
      return (
        <TimeWindowsEditor
          value={value}
          today="2027-03-01"
          onChange={next => {
            saved = next
            setValue(next)
          }}
        />
      )
    }
    await mount(<Editor />)
    // May 1's window moves to May 8, and a new window is added on May 1.
    await tapLabel(
      'Change the start of Time Windows from Saturday, May 1, 2027'
    )
    await chooseCalendarDate('2027-05-08')
    await tapText('Add another time window')
    await chooseCalendarDate('2027-05-01')
    expect(saved.map(period => period.from)).deep.equals([
      '2027-05-01',
      '2027-05-08'
    ])
    // The new window's week is typed in, and the window removed with its
    // field still focused: its hours go with it, and May 8 keeps its own.
    const may1 = 'Time Windows from Saturday, May 1, 2027'
    await toggleDay(may1, 'Monday')
    await typeTime(may1, 'Monday', 'starts', '4pm')
    await tapLabel('Remove Time Windows from Saturday, May 1, 2027')
    await settle(0)
    expect(saved).deep.equals([{ from: '2027-05-08', hours }])
  })
  it('lands hours typed before a window’s re-date on the re-dated window', async () => {
    const changes: WindowPeriod[][] = []
    function Editor(): React.ReactElement {
      const [value, setValue] = useState<WindowPeriod[]>([
        { from: '2027-05-01', hours: [] }
      ])
      return (
        <TimeWindowsEditor
          value={value}
          today="2027-03-01"
          onChange={next => {
            changes.push(next)
            setValue(next)
          }}
        />
      )
    }
    await mount(<Editor />)
    const week = 'Time Windows from Saturday, May 1, 2027'
    await toggleDay(week, 'Monday')
    await typeTime(week, 'Monday', 'starts', '4pm')
    // The tap on Starts leaves the typed field focused, as on a phone.
    await tapLabel(
      'Change the start of Time Windows from Saturday, May 1, 2027'
    )
    await chooseCalendarDate('2027-05-08')
    expect(changes).deep.equals([
      [{ from: '2027-05-08', hours: [] }],
      [
        {
          from: '2027-05-08',
          hours: [{ weekday: 1, start: '16:00', end: '24:00' }]
        }
      ]
    ])
  })
})
