import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  division,
  field,
  input
} from '../../common/autoScheduler/fixtures.test'
import { buildSchedule, engineResult } from '../../common/scheduler/engine'
import { deviceInput, type Snapshot } from './snapshot'

const snap = (): Snapshot => ({
  engine: input(),
  existing: 'workAround',
  teamIds: null,
  knownGameIds: [],
  replaceGameIds: [],
  reschedules: [],
  teams: [],
  divisions: [],
  fields: [field()]
})
describe('the input a device searches', () => {
  it('sends the device tokens for other games, outside teams, divisions and coaches, and its games name only the run’s own', async () => {
    const held = snap()
    const engine = {
      ...held.engine,
      divisions: [division({ regularGames: 1, exhibitionGames: 0 })],
      headCoaches: { tem_hawks: 'usr_coach', tem_outside: 'usr_coach' },
      bookings: [
        {
          key: 'gam_other_league',
          fieldId: null,
          size: null,
          teamIds: ['tem_outside'],
          start: Date.parse('2027-03-06T13:00:00Z'),
          end: Date.parse('2027-03-06T15:00:00Z')
        },
        // Another league's game on the run's field, which the run may
        // book over: the device learns that, and not whose it is.
        {
          key: 'gam_booked_over',
          fieldId: field().id,
          size: '50/70' as const,
          teamIds: [],
          leagueId: 'lea_other_league',
          soft: true,
          start: Date.parse('2027-03-07T13:00:00Z'),
          end: Date.parse('2027-03-07T15:00:00Z')
        }
      ],
      weeklyGames: [
        {
          divisionId: 'sea_other_league',
          fieldId: 'fld_other_league',
          teamIds: ['tem_hawks', 'tem_outside'],
          start: Date.parse('2027-03-06T13:00:00Z')
        }
      ]
    }
    held.engine = engine
    const sent = deviceInput(engine)
    const text = JSON.stringify(sent)
    for (const secret of [
      'gam_other_league',
      'gam_booked_over',
      'lea_other_league',
      'leagueId',
      'tem_outside',
      'usr_coach',
      'sea_other_league',
      'fld_other_league'
    ])
      expect(text).not.includes(secret)
    expect(sent.headCoaches).deep.equals({
      tem_hawks: 'coach:1',
      'team:1': 'coach:1'
    })
    expect(sent.bookings[0]).includes({ key: 'busy:1' })
    expect(sent.bookings[1]).includes({ key: 'busy:2', soft: true })
    expect(sent.bookings[0].teamIds).deep.equals(['team:1'])
    expect(sent.weeklyGames?.[0]).deep.includes({
      divisionId: 'division:1',
      fieldId: null,
      teamIds: ['tem_hawks', 'team:1']
    })
    expect(sent.divisions).deep.equals(engine.divisions)
    const own = new Set([
      ...engine.divisions.flatMap(each => [
        ...each.participants,
        ...each.exhibitionTeams
      ])
    ])
    const built = engineResult(await buildSchedule({ input: sent }))
    expect(built.options.length).greaterThan(0)
    for (const option of built.options)
      for (const placed of option.games)
        expect(own.has(placed.homeTeamId) && own.has(placed.awayTeamId)).equals(
          true
        )
  })
})
