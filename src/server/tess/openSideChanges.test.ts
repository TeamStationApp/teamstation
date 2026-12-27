import { expect } from 'chai'
import { describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import { openSidesFilled } from './openSideChanges'

describe('the changes Tess proposes that fill an open side', () => {
  it('counts the open sides each scoring write would fill, from one read', async () => {
    await withQueryReplies(
      [
        [
          'from "games"',
          [
            { id: 'gam_one', home_team_id: 'tem_hawks', away_team_id: null },
            { id: 'gam_both', home_team_id: null, away_team_id: null }
          ],
          query => {
            expect(query.parameters).deep.equals([
              'gam_one',
              'gam_both',
              'gam_named'
            ])
          }
        ]
      ],
      async db => {
        expect(
          await openSidesFilled(db, [
            { method: 'POST', path: '/games/gam_one/events' },
            { method: 'POST', path: '/games/gam_one/events?answer=edits' },
            { method: 'POST', path: '/games/gam_both/lineups/' },
            { method: 'POST', path: '/games/gam_both/guest-players' },
            { method: 'POST', path: '/games/gam_one/guests/external' },
            { method: 'POST', path: '/Games/gam%5Fone/swap-sides' },
            { method: 'PUT', path: '/games/gam_one/unroster' },
            { method: 'PUT', path: '/games/gam_one/guest-players/usr_1' },
            { method: 'POST', path: '/games/gam_named/events' },
            // An import's times fill nothing, nor does any other write.
            { method: 'PATCH', path: '/games/gam_one/events' },
            { method: 'POST', path: '/game-requests' }
          ])
        ).deep.equals([1, 1, 2, 2, 1, 1, 1, 1, 0, 0, 0])
      }
    )
  })

  it('reads nothing when no write could', async () => {
    await withQueryReplies([], async db => {
      expect(
        await openSidesFilled(db, [
          { method: 'PUT', path: '/me/follows/team/tem_hawks' }
        ])
      ).deep.equals([0])
    })
  })
})
