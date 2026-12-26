import { expect } from 'chai'
import { it } from 'mocha'

import { buildContext } from '../../common/autoScheduler/context'
import { TeamAvailability } from '../../common/autoScheduler/feasibility'
import {
  division as makeDivision,
  field,
  input
} from '../../common/autoScheduler/fixtures.test'
import { blackoutBookings } from './blackoutBookings'
import { ruleContext } from './placementChecks'
import { ruleProblem } from './rules'
import { deviceInput, type Snapshot } from './snapshot'

it('sends field and participant holds for in-range spans and rechecks a division closure', () => {
  const date = '2027-03-06'
  const when = { date, start: '09:00', end: '11:00' }
  const diamond = field()
  diamond.availability.timedBlackouts = [
    when,
    { ...when, end: '12:00' },
    { ...when, date: '2027-03-14', start: '02:00', end: '03:00' },
    { ...when, date: '2027-09-01' }
  ]
  const division = makeDivision({ timedBlackouts: [when] })
  const bookings = blackoutBookings([diamond], [division], date, '2027-03-31')
  expect(bookings).length(2)
  expect(bookings[0]).deep.equals({
    key: `blackout:${diamond.id}:${date}:09:00`,
    fieldId: diamond.id,
    teamIds: [],
    size: null,
    start: Date.parse('2027-03-06T15:00Z'),
    end: Date.parse('2027-03-06T18:00Z')
  })
  expect(bookings[1]).includes({ fieldId: null, holdsManager: false })
  expect(bookings[1].teamIds).deep.equals([
    ...division.participants,
    ...division.exhibitionTeams
  ])
  const engine = {
    ...input(),
    fields: [diamond],
    divisions: [division],
    bookings
  }
  const sent = deviceInput(engine)
  expect(JSON.stringify(sent)).not.includes('timedBlackouts')
  expect(sent.bookings[1].holdsManager).equals(false)
  expect(engine.fields[0].availability.timedBlackouts).to.have.length(4)
  const snap: Snapshot = {
    engine,
    existing: 'workAround',
    teamIds: null,
    replaceGameIds: [],
    knownGameIds: [],
    reschedules: [],
    divisions: [],
    fields: [],
    teams: []
  }
  diamond.availability.timedBlackouts = []
  const checked = {
    key: 'game',
    fieldId: diamond.id,
    size: division.settings.fieldSize,
    teamIds: division.participants.slice(0, 2),
    divisionId: division.id,
    start: bookings[1].start,
    end: bookings[1].end
  }
  expect(ruleProblem(checked, ruleContext(snap, []))).equals(
    'A team already plays at this time.'
  )
})

it('checks the division’s wall-clock closure only in the field’s time zone', () => {
  const date = '2027-03-06'
  const fields = [field({ id: 'east' }), field({ id: 'west' })]
  fields[0].availability.timezone = 'America/New_York'
  fields[1].availability.timezone = 'America/Los_Angeles'
  const division = makeDivision({
    fieldIds: fields.map(f => f.id),
    timedBlackouts: [{ date, start: '09:00', end: '10:00' }],
    startsOn: date,
    endsOn: date
  })
  const bookings = blackoutBookings(fields, [division])
  const engine = { ...input(), divisions: [division], fields, bookings }
  const snap: Snapshot = {
    engine,
    existing: 'workAround',
    teamIds: null,
    replaceGameIds: [],
    knownGameIds: [],
    reschedules: [],
    divisions: [],
    fields: [],
    teams: []
  }
  const run = buildContext(deviceInput(engine))
  const divisionRun = run.divisions[0]
  for (const [fieldId, time, closed] of [
    ['east', '14:00', true],
    ['east', '17:00', false],
    ['west', '17:00', true]
  ] as const) {
    const start = Date.parse(date + 'T' + time + 'Z')
    const slot = divisionRun.slots.findIndex(
      s => s.fieldId === fieldId && s.start === start
    )
    expect(slot).greaterThan(-1)
    expect(divisionRun.teamFree.get(division.participants[0])![slot]).equals(
      closed ? TeamAvailability.Busy : TeamAvailability.Free
    )
    expect(
      ruleProblem(
        {
          key: 'proposed',
          fieldId,
          size: division.settings.fieldSize,
          teamIds: division.participants.slice(0, 2),
          divisionId: division.id,
          start,
          end: start + division.settings.gameMinutes * 60_000
        },
        ruleContext(snap, [])
      )
    ).equals(closed ? 'A team already plays at this time.' : null)
  }
})

it('emits separate engine bookings for both occurrences of a closed half-hour', () => {
  const date = '2027-11-07'
  const diamond = field()
  diamond.availability.timezone = 'America/New_York'
  diamond.availability.timedBlackouts = [{ date, start: '01:00', end: '01:30' }]
  const booked = blackoutBookings([diamond], [], date, date)
  expect(
    booked.map(b => [
      new Date(b.start).toISOString(),
      new Date(b.end).toISOString()
    ])
  ).deep.equals([
    ['2027-11-07T05:00:00.000Z', '2027-11-07T05:30:00.000Z'],
    ['2027-11-07T06:00:00.000Z', '2027-11-07T06:30:00.000Z']
  ])
  expect(new Set(booked.map(b => b.key)).size).equals(2)
})
