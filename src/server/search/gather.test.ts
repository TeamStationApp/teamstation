import { mock } from 'node:test'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import * as access from '../access'
import { gather, keepsPerson } from './gather'

describe('keepsPerson', function () {
  it('keeps for Add Existing Player only somebody every typed word found', function () {
    // "Jose Ramirez": "jose" finds Jose Altuve, "ramirez" finds nobody.
    expect(keepsPerson(['jose', 'ramirez'], ['jose'], true)).equals(false)
    expect(keepsPerson(['jose', 'ramirez'], [], true)).equals(false)
    expect(keepsPerson(['jose', 'ramirez'], ['jose', 'ramirez'], true)).equals(
      true
    )
  })

  it('keeps for Add Existing Player somebody one typed word alone found', function () {
    expect(keepsPerson(['jose'], ['jose'], true)).equals(true)
    expect(keepsPerson(['jose'], [], true)).equals(false)
  })

  it('keeps everybody listed with nothing typed', function () {
    expect(keepsPerson([], [], true)).equals(true)
    expect(keepsPerson([], [], false)).equals(true)
  })

  it('keeps for the search elsewhere anybody one typed word found', function () {
    expect(keepsPerson(['jose', 'ramirez'], ['jose'], false)).equals(true)
    expect(keepsPerson(['jose', 'ramirez'], [], false)).equals(false)
  })
})

describe('people search reach', () => {
  it('uses managing and active participant teams to resolve people within the caller’s reachable league', async () => {
    const wards = mock.method(access, 'guardedRows', async () => [])
    try {
      await withQueryReplies(
        [
          ['own_teams', [{ kind: 'league', id: 'own-league' }]],
          [
            'inside_teams',
            [],
            query => {
              expect(query.parameters).to.deep.include(['own-league'])
              expect(query.sql).includes('from season_team_parents')
              expect(query.sql).includes('where active and season_id')
            }
          ]
        ],
        async db => {
          const result = await gather(
            db,
            { userId: 'organizer', scopes: [], isAdmin: false },
            { mode: 'people', text: 'Runner', location: null }
          )
          expect(result.candidates).deep.equals([])
        }
      )
    } finally {
      wards.mock.restore()
    }
  })
})
