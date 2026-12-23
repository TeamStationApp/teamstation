import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { GameRequestTerms } from '../../common/gameApprovals'
import { withQueryReplies } from '../../test/queryReplies'
import { pendingSchedule, proposalDivisions } from './pendingProjection'

describe('pending games on public schedules', () => {
  it('are on the schedules of the divisions that host them, and of the away team’s for a crossover that counts in both', () => {
    const terms = (rest: object): GameRequestTerms =>
      ({ game: { divisionId: 'west' }, ...rest }) as unknown as GameRequestTerms
    expect(proposalDivisions(terms({}))).deep.equals(['west'])
    expect(
      proposalDivisions(terms({ hostDivisionIds: ['old', 'west'] }))
    ).deep.equals(['old', 'west'])
    const crossover = { hostDivisionIds: ['west'], crossDivisionId: 'east' }
    expect(
      proposalDivisions(terms({ ...crossover, countsInBoth: true }))
    ).deep.equals(['west', 'east'])
    expect(
      proposalDivisions(terms({ ...crossover, countsInBoth: false }))
    ).deep.equals(['west'])
    expect(
      proposalDivisions(terms({ game: { divisionId: null } }))
    ).deep.equals([])
  })

  it('limits every team, division and published-game lookup to released requests that are still pending', async () => {
    const now = new Date('2027-05-27T12:00:00Z')
    for (const lookup of [
      { teamId: 'team' },
      { divisionIds: ['division'] },
      { publishedGameIds: ['game'], includeNew: false }
    ]) {
      await withQueryReplies(
        [
          [
            'from "group_requests"',
            [],
            q => {
              expect(q.sql).matches(/"held" = \$\d+/)
              expect(q.parameters).includes.members([
                false,
                'pending',
                'game',
                now
              ])
            }
          ]
        ],
        async db => {
          expect(await pendingSchedule(db, undefined, now, lookup)).deep.equals(
            []
          )
        }
      )
    }
  })
})
