import { expect } from 'chai'
import { it } from 'mocha'

import { field, input, season } from '../../common/autoScheduler/fixtures.test'
import { blackoutBookings } from './blackoutBookings'
import { ruleContext } from './placementChecks'
import { ruleProblem } from './rules'
import { deviceInput, type Snapshot } from './snapshot'

it('sends field and participant holds for in-range spans and rechecks a season closure', () => {
  const date = '2027-03-06'
  const when = { date, start: '09:00', end: '11:00' }
  const diamond = field()
  diamond.availability.timedBlackouts = [
    when,
    { ...when, end: '12:00' },
    { ...when, date: '2027-03-14', start: '02:00', end: '03:00' },
    { ...when, date: '2027-09-01' }
  ]
  const division = season({ timedBlackouts: [when] })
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
    seasons: [division],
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
    seasons: [],
    fields: [],
    teams: []
  }
  diamond.availability.timedBlackouts = []
  const checked = {
    key: 'game',
    fieldId: diamond.id,
    size: division.settings.fieldSize,
    teamIds: division.participants.slice(0, 2),
    seasonId: division.id,
    start: bookings[1].start,
    end: bookings[1].end
  }
  expect(ruleProblem(checked, ruleContext(snap, []))).equals(
    'A team already plays at this time.'
  )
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
