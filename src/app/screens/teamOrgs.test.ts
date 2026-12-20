import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asGroupDetail,
  asPublicGroup,
  type GroupDetail
} from '../../common/publicGroups'
import { teamOrgs } from './teamOrgs'

const group = (
  fields: Record<string, unknown>
): ReturnType<typeof asPublicGroup> =>
  asPublicGroup({ imageUrl: null, locality: null, ...fields })

const detail = (fields: Partial<Record<string, unknown>>): GroupDetail =>
  asGroupDetail({
    group: group({ id: 'tea_tigers', kind: 'team', name: 'Tigers' }),
    parents: [],
    children: [],
    participatingDivisions: [],
    competingTeams: [],
    staff: [],
    games: [],
    nonMemberView: false,
    canManage: false,
    canViewPrivate: true,
    ...fields
  })

describe('teamOrgs', () => {
  it('lists nothing before the team is read', () => {
    expect(teamOrgs(undefined)).deep.equals({ league: null, divisions: [] })
  })

  it('names its parent league', () => {
    const orgs = teamOrgs(
      detail({
        parents: [
          group({
            id: 'lea_river',
            kind: 'league',
            name: 'Riverside LL',
            imageUrl: 'https://img/river.png'
          })
        ]
      })
    )
    expect(orgs.league).deep.equals({
      id: 'lea_river',
      name: 'Riverside LL',
      imageUrl: 'https://img/river.png'
    })
    expect(orgs.divisions).deep.equals([])
  })

  it('lists each division once, from its parents and the divisions it plays in', () => {
    const twelve = group({
      id: 'div_12u',
      kind: 'division',
      name: '12U',
      leagueId: 'lea_river',
      parentNames: ['Riverside LL'],
      leaguePictureUrl: 'https://img/river.png',
      season: { id: 'szn_spring', name: 'Spring 2027' },
      startsOn: '2027-03-08'
    })
    const classic = group({
      id: 'div_classic',
      kind: 'division',
      name: 'Labor Day Classic',
      parentNames: ['Somebody']
    })
    const orgs = teamOrgs(
      detail({
        parents: [twelve],
        participatingDivisions: [twelve, classic]
      })
    )
    expect(orgs.league).equals(null)
    expect(orgs.divisions).deep.equals([
      {
        id: 'div_12u',
        name: '12U',
        imageUrl: null,
        leagueId: 'lea_river',
        leagueName: 'Riverside LL',
        leaguePictureUrl: 'https://img/river.png',
        season: { id: 'szn_spring', name: 'Spring 2027' },
        startsOn: '2027-03-08'
      },
      {
        id: 'div_classic',
        name: 'Labor Day Classic',
        imageUrl: null,
        leagueId: null,
        // A division with no league names none, whatever its parents.
        leagueName: null,
        leaguePictureUrl: null,
        season: null,
        startsOn: null
      }
    ])
  })
})
