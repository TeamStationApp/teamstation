import { expect } from 'chai'
import { describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import {
  joinedLastBefore,
  knownTeamDivisions,
  type SeasonMembership,
  teamDivisionForGame
} from './teamDivision'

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

describe('the division a team is known to have played a game in', () => {
  const day = (date: string): Date => new Date(`${date}T17:00:00Z`)
  const in_ = (
    division: string,
    joined: string,
    active = false
  ): SeasonMembership => ({
    division_id: division,
    active,
    joined_at: day(joined)
  })

  it('is its active one, joined on or before the start and after every other', () => {
    const game = day('2027-04-10')
    expect(joinedLastBefore([in_('west', '2027-03-01', true)], game)).equals(
      'west'
    )
    expect(joinedLastBefore([in_('west', '2027-04-10', true)], game)).equals(
      'west'
    )
    // It moved from East to West before the game.
    expect(
      joinedLastBefore(
        [in_('east', '2027-03-01'), in_('west', '2027-04-01', true)],
        game
      )
    ).equals('west')
  })

  it('cannot be told for a team in none, or that may have moved since', () => {
    const game = day('2027-04-10')
    expect(joinedLastBefore([], game)).equals(null)
    // It left its only division.
    expect(joinedLastBefore([in_('west', '2027-03-01')], game)).equals(null)
    // It joined, or moved, after the game.
    expect(joinedLastBefore([in_('west', '2027-04-11', true)], game)).equals(
      null
    )
    expect(
      joinedLastBefore(
        [in_('east', '2027-03-01'), in_('west', '2027-04-20', true)],
        game
      )
    ).equals(null)
    // It went back to West, which it had left for East.
    expect(
      joinedLastBefore(
        [in_('west', '2027-03-01', true), in_('east', '2027-04-01')],
        game
      )
    ).equals(null)
  })

  it('is read once for both teams of a game', async () => {
    const game = day('2027-04-10')
    await withQueryReplies(
      [
        [
          'from "division_teams"',
          [
            { team_id: 'rays', ...in_('east', '2027-03-01', true) },
            { team_id: 'hawks', ...in_('west', '2027-04-20', true) }
          ],
          query => {
            expect(query.parameters).deep.equals(['west', 'hawks', 'rays'])
          }
        ]
      ],
      async db => {
        expect(
          await knownTeamDivisions(db, 'west', ['hawks', 'rays'], game)
        ).deep.equals(['east'])
      }
    )
  })
})
