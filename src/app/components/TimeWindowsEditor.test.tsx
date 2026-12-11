import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'

import { periodOn } from '../../common/fieldAvailability'
import { weeklyWindow, type WindowPeriod } from '../../common/windowPeriods'
import { mount, text, unmount } from '../../test/gameFormDom'
import {
  chooseCalendarDate,
  hasLabel,
  tapLabel,
  tapText
} from '../../test/venueDom'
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
    const day = 'Time Windows from Existing hours: Saturday, 8:00 AM – 6:00 PM'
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
    // A save in flight locks the date controls; the hours stay open.
    expect(locked(day)).equals(false)
    await tapLabel(day)
    await tapText('Closed')
    await tapText('Done')
    expect(changes).deep.equals([[{ from: '0001-01-01', hours: [] }]])
    await unmount()
    await mount(
      <TimeWindowsEditor
        value={weeklyWindow(hours)}
        readOnly
        today="2027-03-01"
        onChange={next => changes.push(next)}
      />
    )
    expect(locked(day)).equals(true)
    expect(locked('Remove Time Windows from Existing hours')).equals(false)
    expect(
      hasLabel('Change the start of Time Windows from Existing hours')
    ).equals(true)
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
    await tapLabel('Time Windows from Saturday, May 1, 2027: Saturday, Closed')
    await tapText('Open')
    // A window added before it while its day is open moves it down a place.
    await act(async () => {
      insert()
    })
    await tapText('Done')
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
    await tapLabel(
      'Time Windows from Saturday, May 8, 2027: Saturday, 9:00 AM – 5:00 PM'
    )
    await tapText('Closed')
    await tapText('Done')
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
})
