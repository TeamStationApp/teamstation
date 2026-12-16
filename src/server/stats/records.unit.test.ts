import { expect } from 'chai'
import { describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import { teamRecords } from './records'

const row = {
  teamId: 'rays',
  divisionId: 'east',
  w: '2',
  l: '1',
  t: '0',
  runsFor: '14',
  runsAgainst: '9'
}

describe('teams’ records', () => {
  it('read each side’s division, a counting crossover’s visitors in their own', async () => {
    await withQueryReplies(
      [
        [
          'case when counts_in_both then coalesce(cross_division_id, division_id)',
          [row],
          query => {
            const [home, away] = query.sql.split('union all')
            expect(home).includes('and division_id = $1')
            expect(home).not.includes('cross_division_id')
            expect(away).includes('and (cross_division_id is null or not')
            expect(away).includes(
              'or (cross_division_id = $3 and counts_in_both)'
            )
            // An exhibition is one flagged so or locked under rules that say so.
            expect(query.sql).includes(
              "and not (coalesce(games.exhibition or (games.locked_rules->>'exhibition') = 'true', false))"
            )
            expect(query.parameters).deep.equals(['east', 'east', 'east'])
          }
        ]
      ],
      async db => {
        expect(
          await teamRecords(db, {
            divisionId: 'east',
            includeExhibitions: false
          })
        ).deep.equals([
          {
            teamId: 'rays',
            divisionId: 'east',
            w: 2,
            l: 1,
            t: 0,
            runsFor: 14,
            runsAgainst: 9
          }
        ])
      }
    )
  })

  it('read every division’s, or games of none, for the teams asked for', async () => {
    await withQueryReplies(
      [
        [
          'where team_id in ($1, $2)',
          [],
          query => {
            expect(query.sql).not.includes('and division_id')
            expect(query.sql).not.includes('exhibition')
          }
        ],
        [
          'and division_id is null',
          [],
          query => {
            expect(query.parameters).deep.equals([])
          }
        ]
      ],
      async db => {
        await teamRecords(db, { teamIds: ['hawks', 'rays'] })
        await teamRecords(db, { divisionId: null })
        expect(await teamRecords(db, { teamIds: [] })).deep.equals([])
      }
    )
  })
})
