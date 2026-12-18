import { expect } from 'chai'
import { describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import { pendingSchedule } from './pendingProjection'

describe('pending games on public schedules', () => {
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
