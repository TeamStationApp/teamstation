import { expect } from 'chai'
import { describe, it } from 'mocha'

import { addDays } from './calendarDates'
import {
  asPracticeSettings,
  asSubmittedPracticeSettings,
  asTeamPreferences,
  checkPracticeHorizon,
  divisionWidePractice,
  filledPracticeSettings,
  hasPracticeDates,
  MAX_SHARE_TEAMS,
  PRACTICE_MINUTES,
  WINDOW_PRACTICE
} from './practiceSettings'

/** A window as an older app sends it: with no practice values of its own. */
const bare = {
  from: '2027-02-02',
  until: '2027-03-06',
  hours: [{ weekday: 6, start: '08:00', end: '13:00' }],
  weekdayPractices: 2,
  weekendPractices: 1
}
const block = { ...bare, practiceMinutes: 90, sameSlot: true, shareTeams: 0 }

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

  it('defaults to no selected fields, no windows and no preferred times, and a window to 90 minutes, the same day and no shared slots', () => {
    expect(asPracticeSettings({})).deep.equals({
      fieldIds: [],
      blocks: [],
      blackouts: [],
      timedBlackouts: [],
      teamPreferences: {}
    })
    expect(asPracticeSettings({ blocks: [bare] }).blocks).deep.equals([block])
    const longest = {
      ...block,
      practiceMinutes: PRACTICE_MINUTES.max,
      sameSlot: false,
      shareTeams: MAX_SHARE_TEAMS
    }
    const settings = asPracticeSettings({
      fieldIds: ['outfield', 'diamond', 'outfield'],
      blocks: [longest]
    })
    expect(settings.fieldIds).deep.equals(['outfield', 'diamond'])
    expect(settings.blocks).deep.equals([longest])
  })
  it('takes an older app’s division-wide values beside its windows, which have none, and answers each window with them', () => {
    const older = {
      fieldIds: ['diamond'],
      practiceMinutes: 120,
      sameSlot: false,
      shareTeams: 2,
      blocks: [bare]
    }
    const sent = asSubmittedPracticeSettings(older)
    expect(sent).deep.equals({ ...older, blackouts: [], timedBlackouts: [] })
    expect(filledPracticeSettings(sent)).deep.equals(asPracticeSettings(older))
    expect(asPracticeSettings(older).blocks).deep.equals([
      { ...bare, practiceMinutes: 120, sameSlot: false, shareTeams: 2 }
    ])
    // Answered to one, they are the first window's, or a window's defaults.
    expect(divisionWidePractice(asPracticeSettings(older))).deep.equals({
      practiceMinutes: 120,
      sameSlot: false,
      shareTeams: 2
    })
    expect(divisionWidePractice({ blocks: [] })).deep.equals(WINDOW_PRACTICE)
    // A window's own value stands over the division's.
    expect(
      asPracticeSettings({ ...older, blocks: [block] }).blocks
    ).deep.equals([block])
  })
  it('keeps one preferred time a weekday for a team, on 30-minute steps, up to the end of the day', () => {
    const tuesday = { weekday: 2, on: true, start: '16:30', end: '19:00' }
    const sunday = { weekday: 0, on: false, start: '00:00', end: '24:00' }
    expect(
      asPracticeSettings({
        teamPreferences: {
          hawks: [{ ...tuesday, note: 'dropped' }, sunday],
          owls: []
        }
      }).teamPreferences
    ).deep.equals({ hawks: [sunday, tuesday], owls: [] })
    for (const [changes, message] of [
      [{ weekday: 7 }, 'day of the week'],
      [{ weekday: 1.5 }, 'day of the week'],
      [{ weekday: '2' }, 'day of the week'],
      [{ on: 1 }, 'is on'],
      [{ start: '16:15' }, '30-minute steps'],
      [{ start: '24:00' }, '30-minute steps'],
      [{ end: '25:00' }, '30-minute steps'],
      [{ end: 1140 }, '30-minute steps'],
      [{ end: '16:30' }, 'after it starts'],
      [{ end: '09:00' }, 'after it starts']
    ] as const)
      expect(() =>
        asTeamPreferences({ hawks: [{ ...tuesday, ...changes }] })
      ).throws(TypeError, message)
    expect(() =>
      asTeamPreferences({ hawks: [tuesday, { ...tuesday, on: false }] })
    ).throws(TypeError, 'one preferred time a day')
    for (const bad of [null, [], { hawks: tuesday }, { hawks: [null] }])
      expect(() => asTeamPreferences(bad)).throws(TypeError)
  })
  it('checks the field priorities sent, and leaves out ones not sent, so a save keeps those stored', () => {
    const fieldRanks = { north: 4.9, south: 1 }
    expect(asPracticeSettings({ fieldRanks }).fieldRanks).deep.equals(
      fieldRanks
    )
    for (const bad of [null, { north: 100 }, { north: 2.55 }, { '': 5 }])
      expect(() => asPracticeSettings({ fieldRanks: bad })).throws(TypeError)
    const sent = asSubmittedPracticeSettings({})
    expect(sent).not.have.property('fieldRanks')
    expect(asPracticeSettings({})).not.have.property('fieldRanks')
    const stored = asPracticeSettings({ fieldRanks })
    expect(filledPracticeSettings(sent, stored).fieldRanks).deep.equals(
      fieldRanks
    )
    // None is a choice of its own.
    expect(
      filledPracticeSettings(
        asSubmittedPracticeSettings({ fieldRanks: {} }),
        stored
      ).fieldRanks
    ).deep.equals({})
  })
  it('shares a slot with from 0 to 4 other teams, in whole teams', () => {
    for (const shareTeams of [0, 1, 4])
      expect(
        asPracticeSettings({ blocks: [{ ...block, shareTeams }] }).blocks[0]
          .shareTeams
      ).equals(shareTeams)
    for (const shareTeams of [-1, 5, 1.5, '1', null, true])
      for (const settings of [
        { shareTeams },
        { blocks: [{ ...block, shareTeams }] }
      ])
        expect(() => asPracticeSettings(settings)).throws(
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
      weekendPractices: 0,
      practiceMinutes: 30,
      sameSlot: true,
      shareTeams: 0
    }
    expect(asPracticeSettings({ blocks: [single] }).blocks[0]).deep.equals(
      single
    )
    for (const from of ['2027-02-02', '2027-02-24', '2027-03-06'])
      expect(() =>
        asPracticeSettings({ blocks: [block, { ...next, from }] })
      ).throws('Practice date windows can’t overlap')
  })
  it('requires grid-aligned times and lengths, bounded whole counts and valid calendar days', () => {
    for (const minutes of [0, 29, 45, 241, Infinity, '90', null])
      for (const settings of [
        { practiceMinutes: minutes },
        { blocks: [{ ...block, practiceMinutes: minutes }] }
      ])
        expect(() => asPracticeSettings(settings)).throws('practice length')
    for (const fields of [null, 'field', [null], [' ']])
      expect(() => asPracticeSettings({ fieldIds: fields })).throws(
        'practice fields'
      )
    expect(() => asPracticeSettings(null)).throws('practice settings')
    for (const settings of [
      { sameSlot: 1 },
      { blocks: [{ ...block, sameSlot: 1 }] }
    ])
      expect(() => asPracticeSettings(settings)).throws(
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

describe('whether a division has practices to schedule', () => {
  const on = {
    from: '2027-03-01',
    until: '2027-03-14',
    hours: [{ weekday: 2, start: '16:00', end: '19:00' }],
    weekdayPractices: 1,
    weekendPractices: 0
  }
  const weekend = [{ weekday: 6, start: '09:00', end: '12:00' }]
  const has = (
    block: object,
    fieldIds = ['north'],
    today = '2027-02-01'
  ): boolean =>
    hasPracticeDates(asPracticeSettings({ fieldIds, blocks: [block] }), today)
  it('takes a practice field, and a window with hours on days it wants practices on', () => {
    expect(has(on)).equals(true)
    expect(
      has({ ...on, hours: weekend, weekdayPractices: 0, weekendPractices: 1 })
    ).equals(true)
    expect(has(on, [])).equals(false)
    expect(has({ ...on, hours: [] })).equals(false)
    expect(has({ ...on, weekdayPractices: 0 })).equals(false)
    // Hours on the weekend alone give a weekday practice no time.
    expect(has({ ...on, hours: weekend })).equals(false)
    expect(
      hasPracticeDates(
        asPracticeSettings({ fieldIds: ['north'] }),
        '2027-02-01'
      )
    ).equals(false)
  })

  it('passes over a window that has ended, up to its last day, and takes one without an end', () => {
    expect(has(on, undefined, '2027-03-14')).equals(true)
    expect(has(on, undefined, '2027-03-15')).equals(false)
    const { until: _until, ...open } = on
    expect(
      hasPracticeDates({ fieldIds: ['north'], blocks: [open] }, '2027-03-15')
    ).equals(true)
    const next = { ...on, from: '2027-04-01', until: '2027-04-14' }
    expect(
      hasPracticeDates(
        { fieldIds: ['north'], blocks: [on, next] },
        '2027-03-15'
      )
    ).equals(true)
  })
})
