import { expect } from 'chai'
import { describe, it } from 'mocha'

import { asPublicGroup, type PublicGroup } from '../../common/publicGroups'
import { leagueTeamRows } from './leagueTeamRows'

const group = (
  kind: 'division' | 'team',
  id: string,
  name: string,
  more: object = {}
): PublicGroup =>
  asPublicGroup({ id, kind, name, imageUrl: null, locality: null, ...more })

const spring = group('division', 'spring', 'Majors', {
  startsOn: '2027-03-01',
  season: { id: 'szn', name: 'Spring 2027' }
})
const fall = group('division', 'fall', 'Fall Ball', { startsOn: '2026-09-01' })
const undated = group('division', 'undated', 'Clinic')

const none = {
  children: [],
  keptTeams: [],
  teamDivisions: [],
  teamsCreated: []
}
const names = (detail: Parameters<typeof leagueTeamRows>[0]): string[] =>
  leagueTeamRows(detail).map(row => row.team.name)

describe('the League page’s teams', function () {
  it('puts the newest division start first, whichever division a team lists first', function () {
    expect(
      names({
        ...none,
        children: [
          fall,
          spring,
          group('team', 'a', 'Autumn'),
          group('team', 'b', 'Both'),
          group('team', 'c', 'Coming')
        ],
        teamDivisions: [
          { teamId: 'a', divisionIds: ['fall'] },
          { teamId: 'b', divisionIds: ['fall', 'spring'] },
          { teamId: 'c', divisionIds: ['spring', 'fall'] }
        ],
        // The day a team was made says nothing once a division is dated.
        teamsCreated: [
          { teamId: 'a', createdOn: '2028-01-01' },
          { teamId: 'b', createdOn: '2020-01-01' }
        ]
      })
    ).deep.equals(['Both', 'Coming', 'Autumn'])
  })

  it('places a team with no dated division by the day it was made', function () {
    expect(
      names({
        children: [
          fall,
          undated,
          group('team', 'a', 'Autumn'),
          group('team', 'u', 'Undated')
        ],
        keptTeams: [
          group('team', 'new', 'New placeholder', { external: true }),
          group('team', 'old', 'Old placeholder', { external: true })
        ],
        teamDivisions: [
          { teamId: 'a', divisionIds: ['fall'] },
          { teamId: 'u', divisionIds: ['undated'] }
        ],
        teamsCreated: [
          { teamId: 'new', createdOn: '2026-10-01' },
          { teamId: 'old', createdOn: '2026-08-01' },
          { teamId: 'u', createdOn: '2026-09-15' }
        ]
      })
    ).deep.equals(['New placeholder', 'Undated', 'Autumn', 'Old placeholder'])
  })

  it('orders those of the same day by name, a number read as one, then by id', function () {
    const made = ['z', 'b', 'a', 'y'].map(teamId => ({
      teamId,
      createdOn: '2026-08-01'
    }))
    const rows = leagueTeamRows({
      ...none,
      children: [
        group('team', 'z', '10U Hawks'),
        group('team', 'b', 'Hawks'),
        group('team', 'a', 'Hawks'),
        group('team', 'y', '8U Hawks')
      ],
      teamsCreated: made
    })
    expect(rows.map(row => row.team.id)).deep.equals(['y', 'z', 'a', 'b'])
  })

  it('lists a team kept and in the league once, as the league’s own', function () {
    const both = group('team', 'k', 'Kept', { external: true })
    const rows = leagueTeamRows({
      ...none,
      children: [both],
      keptTeams: [both, group('team', 'p', 'Placeholder', { external: true })]
    })
    expect(rows.map(row => [row.team.id, row.child])).deep.equals([
      ['k', true],
      ['p', false]
    ])
  })

  it('names each division with its season, newest first, and only this league’s', function () {
    expect(
      leagueTeamRows({
        ...none,
        children: [spring, fall, group('team', 't', 'Tigers')],
        teamDivisions: [
          { teamId: 't', divisionIds: ['fall', 'elsewhere', 'spring'] }
        ]
      })[0].divisions
    ).deep.equals([
      { id: 'spring', label: 'Spring 2027 · Majors' },
      { id: 'fall', label: 'Fall Ball' }
    ])
  })

  it('puts the dates beside divisions of one name, and those with none last, by name', function () {
    const tenU = (id: string, dates: object): PublicGroup =>
      group('division', id, '10U', dates)
    expect(
      leagueTeamRows({
        ...none,
        children: [
          tenU('old', { startsOn: '2025-03-01', endsOn: '2025-05-31' }),
          tenU('new', { startsOn: '2026-03-02', endsOn: '2026-06-06' }),
          group('division', 'camp', 'Camp'),
          undated,
          fall,
          group('team', 't', 'Tigers')
        ],
        teamDivisions: [
          {
            teamId: 't',
            divisionIds: ['undated', 'old', 'camp', 'fall', 'new']
          }
        ]
      })[0].divisions
    ).deep.equals([
      { id: 'fall', label: 'Fall Ball' },
      { id: 'new', label: '10U · Mar 2, 2026 – Jun 6, 2026' },
      { id: 'old', label: '10U · Spring 2025' },
      { id: 'camp', label: 'Camp' },
      { id: 'undated', label: 'Clinic' }
    ])
  })

  it('puts a team an older server says nothing of last', function () {
    expect(
      names({
        ...none,
        children: [group('team', 'a', 'Alpha'), group('team', 'b', 'Bravo')],
        teamsCreated: [{ teamId: 'b', createdOn: '2020-01-01' }]
      })
    ).deep.equals(['Bravo', 'Alpha'])
  })
})
