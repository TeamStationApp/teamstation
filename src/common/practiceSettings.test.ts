import { expect } from 'chai'
import { describe, it } from 'mocha'

import { addDays } from './calendarDates'
import {
  asPracticeSettings,
  checkPracticeHorizon,
  MAX_SHARE_TEAMS,
  PRACTICE_MINUTES
} from './practiceSettings'

const block = {
  from: '2027-02-02',
  until: '2027-03-06',
  hours: [{ weekday: 6, start: '08:00', end: '13:00' }],
  weekdayPractices: 2,
  weekendPractices: 1
}

describe('a division’s practice settings', () => {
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

  it('defaults to 90 minutes, the same day, no shared slots, no selected fields and no blocks', () => {
    expect(asPracticeSettings({})).deep.equals({
      fieldIds: [],
      practiceMinutes: 90,
      sameSlot: true,
      shareTeams: 0,
      blocks: [],
      blackouts: [],
      timedBlackouts: []
    })
    expect(
      asPracticeSettings({
        fieldIds: ['outfield', 'diamond', 'outfield'],
        practiceMinutes: 240,
        sameSlot: false,
        shareTeams: 4
      })
    ).deep.includes({
      fieldIds: ['outfield', 'diamond'],
      practiceMinutes: PRACTICE_MINUTES.max,
      sameSlot: false,
      shareTeams: MAX_SHARE_TEAMS
    })
  })
  it('shares a slot with from 0 to 4 other teams, in whole teams', () => {
    for (const shareTeams of [0, 1, 4])
      expect(asPracticeSettings({ shareTeams }).shareTeams).equals(shareTeams)
    for (const shareTeams of [-1, 5, 1.5, '1', null, true])
      expect(() => asPracticeSettings({ shareTeams })).throws(
        TypeError,
        'Choose from 0 to 4 other teams to share a practice'
      )
  })
  it('keeps independent predivision and postdivision blocks in chronological order with inclusive end dates', () => {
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
    ).deep.equals(single)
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
    expect(() => asPracticeSettings({ sameSlot: 1 })).throws(
      'Choose whether to prefer the same day each week'
    )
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
      { hours: [{ weekday: 1, start: '16:05', end: '17:00' }] },
      { hours: [{ weekday: 1, start: '16:00', end: '17:15' }] }
    ])
      expect(() =>
        asPracticeSettings({ blocks: [{ ...block, ...badBlock }] })
      ).throws(TypeError)
  })
  it('cleans and limits the division’s blackouts, each list empty when its key is missing', () => {
    const span = { date: '2027-02-13', start: '09:00', end: '10:30' }
    const later = { ...span, start: '17:00', end: '24:00' }
    expect(
      asPracticeSettings({
        blackouts: ['2027-03-10', '2027-02-06', '2027-03-10'],
        timedBlackouts: [later, { ...span, note: 'dropped' }, span]
      })
    ).deep.includes({
      blackouts: ['2027-02-06', '2027-03-10'],
      timedBlackouts: [span, later]
    })
    expect(asPracticeSettings({ blackouts: ['2027-02-06'] })).deep.includes({
      blackouts: ['2027-02-06'],
      timedBlackouts: []
    })
    expect(asPracticeSettings({ timedBlackouts: [span] })).deep.includes({
      blackouts: [],
      timedBlackouts: [span]
    })
    const year = Array.from({ length: 367 }, (_, i) => addDays('2027-01-01', i))
    const spans = year.map(date => ({ ...span, date }))
    const full = asPracticeSettings({
      blackouts: year.slice(1),
      timedBlackouts: spans.slice(1)
    })
    expect(full.blackouts).length(366)
    expect(full.timedBlackouts).length(366)
    for (const bad of [
      { blackouts: year },
      { blackouts: ['yesterday'] },
      { blackouts: null },
      { timedBlackouts: spans },
      { timedBlackouts: [{ ...span, start: '09:15' }] },
      { timedBlackouts: null }
    ])
      expect(() => asPracticeSettings(bad)).throws(TypeError)
  })
  it('does not read a blackout list given on a date window', () => {
    const settings = asPracticeSettings({
      blocks: [
        {
          ...block,
          blackouts: ['2027-02-06'],
          timedBlackouts: [{ date: '2027-02-13', start: '09:00', end: '10:30' }]
        }
      ]
    })
    expect(settings.blocks).deep.equals([block])
    expect(settings).deep.includes({ blackouts: [], timedBlackouts: [] })
  })
})
