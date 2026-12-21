import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { DivisionSummary } from '../../common/api'
import { homeSeasons } from './homeSeasons'

/** A member division as `/me/home` serves it: no `parentNames`. */
function member(
  id: string,
  patch: Partial<DivisionSummary> = {}
): DivisionSummary & { direct: true; source: 'member' } {
  return {
    id,
    leagueId: 'lea_a',
    leagueName: 'Riverside LL',
    leaguePictureUrl: null,
    name: id,
    year: 2027,
    term: null,
    ageGroup: null,
    teams: 4,
    games: 0,
    videos: 0,
    logoUrl: null,
    season: null,
    endsOn: null,
    direct: true,
    source: 'member',
    ...patch
  }
}

describe('homeSeasons', () => {
  it('lists each season once in first-division order, counting its divisions, and skips seasonless ones', () => {
    const spring = { id: 'szn_spring', name: 'Spring 2027' }
    expect(
      homeSeasons([
        member('sea_majors', { season: spring, leaguePictureUrl: 'a.png' }),
        member('sea_10u'),
        member('sea_minors', {
          season: spring,
          leagueName: 'Other name',
          leaguePictureUrl: 'other.png'
        }),
        member('sea_fall', {
          season: { id: 'szn_fall', name: 'Fall 2026' },
          leagueId: 'lea_b',
          leagueName: 'Lakeside LL'
        })
      ])
    ).deep.equals([
      {
        id: 'szn_spring',
        name: 'Spring 2027',
        leagueId: 'lea_a',
        leagueName: 'Riverside LL',
        leaguePictureUrl: 'a.png',
        divisions: 2
      },
      {
        id: 'szn_fall',
        name: 'Fall 2026',
        leagueId: 'lea_b',
        leagueName: 'Lakeside LL',
        leaguePictureUrl: null,
        divisions: 1
      }
    ])
  })

  it('skips a division the user only follows: no row, no count', () => {
    const spring = { id: 'szn_spring', name: 'Spring 2027' }
    const followed = { ...member('sea_followed', { season: spring }) }
    expect(
      homeSeasons([
        { ...followed, source: 'follow' },
        member('sea_majors', { season: spring }),
        { season: { id: 'szn_other', name: 'Other' }, source: 'follow' }
      ])
    ).deep.equals([
      {
        id: 'szn_spring',
        name: 'Spring 2027',
        leagueId: 'lea_a',
        leagueName: 'Riverside LL',
        leaguePictureUrl: null,
        divisions: 1
      }
    ])
  })

  it('leaves the league out of a row built from an older server', () => {
    expect(
      homeSeasons([{ season: { id: 'szn_old', name: 'Old' } }])
    ).deep.equals([
      {
        id: 'szn_old',
        name: 'Old',
        leagueId: null,
        leagueName: null,
        leaguePictureUrl: null,
        divisions: 1
      }
    ])
  })
})
