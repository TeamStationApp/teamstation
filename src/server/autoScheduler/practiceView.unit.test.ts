import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { PlannedPractice } from '../../common/practiceScheduler/types'
import { practiceDeviceFixture } from '../../test/practiceDeviceFixture'
import { type LeaguePractices, storedPractices } from './practiceView'

/** A league whose one division practices on a field of its own. */
function league(
  id: string,
  division: string,
  teamIds: string[],
  headCoaches: Record<string, string>
): LeaguePractices {
  const input = practiceDeviceFixture()
  input.divisions[0].settings.blocks[0].shareTeams = 2
  const field = `${id}-field`
  return {
    leagueId: id,
    input: {
      ...input,
      divisions: [{ ...input.divisions[0], id: division, teamIds }],
      fields: [{ ...input.fields[0], id: field }],
      headCoaches
    },
    teamNames: Object.fromEntries(teamIds.map(team => [team, team])),
    divisionNames: { [division]: division },
    fields: [
      {
        id: field,
        name: 'Practice area',
        venueName: `${id} Park`,
        byVenue: false,
        timezone: 'UTC'
      }
    ]
  }
}
const practice = (
  divisionId: string,
  teamId: string,
  fieldId: string
): PlannedPractice => ({
  key: 'as the device called it',
  divisionId,
  teamId,
  fieldId,
  startAt: '2027-03-01T16:00:00.000Z',
  endAt: '2027-03-01T17:30:00.000Z'
})
const start = Date.parse('2027-03-01T16:00:00.000Z')
const end = Date.parse('2027-03-01T17:30:00.000Z')

describe('what a schedule preview stores of its practices', () => {
  const west = league('west', 'majors', ['hawks', 'owls'], {
    hawks: 'usr_one',
    cubs: 'usr_one',
    outsiders: 'usr_one',
    owls: 'usr_two'
  })
  // Published: the Terns, who left the run, practice in the Hawks' slot.
  west.teamNames.terns = 'Terns'
  west.input.fieldBusy = [
    {
      fieldId: 'west-field',
      start,
      end,
      divisionId: 'majors',
      teamId: 'terns'
    },
    { fieldId: 'west-field', start, end, divisionId: 'majors', teamId: 'owls' }
  ]
  const east = league('east', 'minors', ['rays'], {})
  east.input.softFieldBusy = [
    { fieldId: 'east-field', start, end, ref: 'soft:1' }
  ]
  east.softBookings = { 'soft:1': { league: 'Northside', kind: 'game' } }
  let made = 0
  const stored = storedPractices(
    [west, east],
    [
      {
        practices: [
          practice('majors', 'hawks', 'west-field'),
          practice('minors', 'rays', 'east-field')
        ],
        shortfalls: []
      },
      { failed: true }
    ],
    {
      runTeams: new Set(['hawks', 'owls', 'rays', 'cubs']),
      keyOf: () => `practice:${++made}`
    }
  )

  it('is each option’s practices under keys of its own, or that they failed', () => {
    expect(stored.options).length(2)
    expect(stored.options[0].practices?.map(({ key }) => key)).deep.equals([
      'practice:1',
      'practice:2'
    ])
    expect(stored.options[0].shortfalls).deep.equals([])
    expect(stored.options[1]).deep.equals({ practicesFailed: true })
  })

  it('names the teams each joins, and the league each is booked over', () => {
    const [option] = stored.options
    expect(Object.keys(option.joinedTeamIds ?? {})).deep.equals(['practice:1'])
    expect(option.joinedTeamIds?.['practice:1']).have.members(['terns', 'owls'])
    // Only the one the preview's own teams do not name.
    expect(stored.joinedTeams).deep.equals([{ id: 'terns', name: 'Terns' }])
    expect(option.bookedOver).deep.equals({
      'practice:2': { league: 'Northside', kind: 'game' }
    })
  })

  it('has each used field’s names and zone, whichever league it is of', () => {
    expect(stored.practiceFields).deep.equals([
      ...west.fields!,
      ...east.fields!
    ])
    const none = storedPractices(
      [west, east],
      [{ practices: [], shortfalls: [] }],
      {
        runTeams: new Set(),
        keyOf: () => ''
      }
    )
    expect(none.practiceFields).deep.equals([])
  })

  it('lists the run’s teams that share a head coach, and names no coach', () => {
    expect(stored.sharedCoaches).deep.equals([
      { divisionIds: ['majors'], teams: [['hawks', 'cubs']] }
    ])
    expect(JSON.stringify(stored)).not.includes('usr_')
  })
})
