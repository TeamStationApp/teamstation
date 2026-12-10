import { expect } from 'chai'
import { describe, it } from 'mocha'

import { addDays } from './calendarDates'
import {
  asPracticeSettings,
  checkPracticeHorizon,
  PRACTICE_MINUTES
} from './practiceSettings'

const block = {
  from: '2027-02-02',
  until: '2027-03-06',
  hours: [{ weekday: 6, start: '08:00', end: '13:00' }],
  weekdayPractices: 2,
  weekendPractices: 1,
  blackouts: ['2027-02-06'],
  timedBlackouts: [{ date: '2027-02-13', start: '09:00', end: '10:30' }]
}

describe('a season’s practice settings', () => {
  it('limits the total active days without counting gaps between blocks', () => {
    const first = { ...block, until: addDays(block.from, 729) }
    const last = { ...block, from: '2031-02-01', until: '2031-02-01' }
    expect(() => {
      checkPracticeHorizon([first, last])
    }).not.to.throw()
    expect(() => {
      checkPracticeHorizon([first, { ...last, until: '2031-02-02' }])
    }).to.throw('731 days')
  })

  it('defaults to 90 minutes, the same night, no selected fields and no blocks', () => {
    expect(asPracticeSettings({})).deep.equals({
      fieldIds: [],
      practiceMinutes: 90,
      sameSlot: true,
      blocks: []
    })
    expect(
      asPracticeSettings({
        fieldIds: ['outfield', 'diamond', 'outfield'],
        practiceMinutes: 240,
        sameSlot: false
      })
    ).deep.includes({
      fieldIds: ['outfield', 'diamond'],
      practiceMinutes: PRACTICE_MINUTES.max,
      sameSlot: false
    })
  })
  it('keeps independent preseason and postseason blocks in chronological order with inclusive end dates', () => {
    const early = { ...block, from: '2026-10-01', until: '2026-12-31' }
    const next = {
      ...block,
      from: '2027-03-07',
      until: '2027-05-15',
      weekdayPractices: 7,
      weekendPractices: 2
    }
    expect(
      asPracticeSettings({ blocks: [next, block, early] }).blocks
    ).deep.equals([early, block, next])
    const single = {
      from: '2027-03-07',
      until: '2027-03-07',
      hours: [],
      weekdayPractices: 0,
      weekendPractices: 0
    }
    expect(
      asPracticeSettings({ practiceMinutes: 30, blocks: [single] }).blocks[0]
    ).deep.equals({ ...single, blackouts: [], timedBlackouts: [] })
    for (const from of ['2027-02-02', '2027-02-24', '2027-03-06'])
      expect(() =>
        asPracticeSettings({ blocks: [block, { ...next, from }] })
      ).throws('Practice date windows can’t overlap')
  })
  it('requires grid-aligned times and lengths, bounded whole counts and valid calendar days', () => {
    for (const minutes of [0, 29, 45, 241, Infinity, '90', null])
      expect(() => asPracticeSettings({ practiceMinutes: minutes })).throws(
        'practice length'
      )
    for (const fields of [null, 'field', [null], [' ']])
      expect(() => asPracticeSettings({ fieldIds: fields })).throws(
        'practice fields'
      )
    expect(() => asPracticeSettings(null)).throws('practice settings')
    expect(() => asPracticeSettings({ sameSlot: 1 })).throws('same night')
    for (const blocks of [null, Array(21).fill(block)])
      expect(() => asPracticeSettings({ blocks })).throws(
        '20 practice date windows'
      )
    expect(() => asPracticeSettings({ blocks: [false] })).throws(
      'practice date window'
    )
    for (const badBlock of [
      { from: '2027-02-30' },
      { until: '2027-02-01' },
      { weekdayPractices: 8 },
      { weekdayPractices: -1 },
      { weekendPractices: 3 },
      { weekendPractices: 0.5 },
      { blackouts: ['yesterday'] },
      { hours: [{ weekday: 1, start: '16:05', end: '17:00' }] },
      { hours: [{ weekday: 1, start: '16:00', end: '17:15' }] },
      { timedBlackouts: [{ date: '2027-02-13', start: '09:15', end: '10:30' }] }
    ])
      expect(() =>
        asPracticeSettings({ blocks: [{ ...block, ...badBlock }] })
      ).throws(TypeError)
  })
})
