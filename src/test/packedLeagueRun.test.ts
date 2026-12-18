import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { EngineInput, PlannedGame } from '../common/autoScheduler/types'
import { gamesBookedOver, packedLeagueRun } from './packedLeagueRun'

describe('the synthetic packed league', function () {
  const asked = (input: EngineInput): Record<string, number> =>
    Object.fromEntries(
      input.divisions.map(division => [
        division.name,
        division.settings.regularGames
      ])
    )

  it('asks one game more of a division that settles at its request', function () {
    const plain = asked(packedLeagueRun())
    expect(asked(packedLeagueRun({ shortCount: true }))).deep.equals({
      ...plain,
      S4: plain.S4 + 1
    })
    expect(asked(packedLeagueRun({ shortCount: false }))).deep.equals(plain)
    expect(packedLeagueRun({ shortCount: true }).bookings).deep.equals([])
  })

  it('books two of its fields softly for another league, at wall times across the clock change', function () {
    const run = packedLeagueRun({ softBookings: true })
    expect({ ...run, bookings: [] }).deep.equals(packedLeagueRun())
    expect(new Set(run.bookings.map(booking => booking.key)).size).equals(
      run.bookings.length
    )
    const wall = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    })
    const times = new Map<string, Set<string>>()
    for (const booking of run.bookings) {
      expect(booking.soft).equals(true)
      expect(booking.teamIds).deep.equals([])
      const field = booking.fieldId ?? ''
      const at = `${wall.format(booking.start)} to ${wall.format(booking.end)}`
      times.set(field, (times.get(field) ?? new Set()).add(at))
    }
    expect([...times].map(([field, at]) => [field, [...at]])).deep.equals([
      ['fld_f3', ['Sat 09:00 to Sat 11:00']],
      ['fld_f5', ['Wed 17:30 to Wed 19:30']]
    ])
  })

  it('counts the games over a soft field hold, the division’s buffer included', function () {
    const run = packedLeagueRun({ softBookings: true })
    const s4 = run.divisions[3]
    expect(s4.settings.bufferMinutes).equals(30)
    const game = (
      startAt: string,
      endAt: string,
      fieldId = 'fld_f3'
    ): PlannedGame => ({
      key: startAt,
      divisionId: s4.id,
      homeTeamId: s4.participants[0],
      awayTeamId: s4.participants[1],
      exhibition: false,
      fieldId,
      size: '46/60',
      startAt,
      endAt
    })
    // The first booking is 09:00 to 11:00 on February 27, 17:00 to 19:00 UTC.
    const on = game('2027-02-27T17:00:00Z', '2027-02-27T19:00:00Z')
    const inBuffer = game('2027-02-27T19:25:00Z', '2027-02-27T21:25:00Z')
    const after = game('2027-02-27T19:30:00Z', '2027-02-27T21:30:00Z')
    const elsewhere = game(
      '2027-02-27T17:00:00Z',
      '2027-02-27T19:00:00Z',
      'fld_f2'
    )
    const games = [on, inBuffer, after, elsewhere]
    expect(gamesBookedOver(run, games)).deep.equals([on, inBuffer])
    // A hard booking, or one that holds only a head coach, is not booked over.
    const changed = (change: object): EngineInput => ({
      ...run,
      bookings: run.bookings.map(booking => ({ ...booking, ...change }))
    })
    expect(gamesBookedOver(changed({ soft: false }), games)).deep.equals([])
    expect(gamesBookedOver(changed({ managerOnly: true }), games)).deep.equals(
      []
    )
  })
})
