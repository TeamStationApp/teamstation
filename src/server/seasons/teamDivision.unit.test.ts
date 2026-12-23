import { expect } from 'chai'
import { describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import { teamDivisionForGame } from './teamDivision'

describe('the division a team plays a game for', () => {
  it('is a crossover’s own answer, with nothing read', async () => {
    const game = (
      countsInBoth: boolean
    ): Parameters<typeof teamDivisionForGame>[3] => ({
      away_team_id: 'rays',
      cross_division_id: 'east',
      counts_in_both: countsInBoth
    })
    await withQueryReplies([], async db => {
      const of = async (team: string, both: boolean): Promise<string | null> =>
        await teamDivisionForGame(db, 'west', team, game(both))
      expect(await of('hawks', true)).equals('west')
      expect(await of('rays', true)).equals('east')
      expect(await of('hawks', false)).equals('west')
      expect(await of('rays', false)).equals('west')
      expect(await teamDivisionForGame(db, null, 'rays', game(true))).equals(
        null
      )
    })
  })

  it('is the team’s division in the game’s season otherwise, its row given or not', async () => {
    const row = {
      away_team_id: 'rays',
      cross_division_id: null,
      counts_in_both: false
    }
    for (const game of [undefined, row])
      await withQueryReplies(
        [
          ['select "season_id" from "divisions"', [{ season_id: 'spring' }]],
          [
            'from "division_teams"',
            [{ division_id: 'west b' }],
            query => {
              expect(query.sql).includes('"divisions"."season_id" = $3')
              expect(query.parameters).includes.members(['rays', 'spring'])
            }
          ]
        ],
        async db => {
          expect(await teamDivisionForGame(db, 'west', 'rays', game)).equals(
            'west b'
          )
        }
      )
    // A division with no season answers for its own teams alone.
    await withQueryReplies(
      [
        ['select "season_id" from "divisions"', [{ season_id: null }]],
        [
          'from "division_teams"',
          [],
          query => {
            expect(query.sql).includes('"division_teams"."division_id" = $3')
          }
        ]
      ],
      async db => {
        expect(await teamDivisionForGame(db, 'west', 'rays')).equals(null)
      }
    )
    await withQueryReplies([['from "divisions"', []]], async db => {
      expect(await teamDivisionForGame(db, 'gone', 'rays')).equals(null)
    })
  })
})
