import { expect } from 'chai'
import { describe, it } from 'mocha'

import { homeSeasons } from './homeSeasons'

describe('homeSeasons', () => {
  it('lists each season once, counting its divisions, and skips seasonless ones', () => {
    const spring = { id: 'szn_spring', name: 'Spring 2027' }
    expect(
      homeSeasons([
        { season: spring, leagueId: 'lea_a', leaguePictureUrl: 'a.png' },
        { season: null, leagueId: 'lea_a' },
        { season: spring, leagueId: 'lea_a' },
        { season: { id: 'szn_fall', name: 'Fall 2026' }, leagueId: 'lea_b' }
      ])
    ).deep.equals([
      {
        id: 'szn_spring',
        name: 'Spring 2027',
        leagueId: 'lea_a',
        leaguePictureUrl: 'a.png',
        divisions: 2
      },
      {
        id: 'szn_fall',
        name: 'Fall 2026',
        leagueId: 'lea_b',
        leaguePictureUrl: null,
        divisions: 1
      }
    ])
  })
})
