import { expect } from 'chai'
import { describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import { teamHeadCoach } from '../teams/teamHeadCoach'
import { occupancy } from '../venues/occupancy'
import { gamesToReschedule, publishedStates } from './reschedule'
import { headCoachesOf } from './snapshot'

describe('manager identity and booking decisions', () => {
  it('displays an alias grant with the current account’s public name', async () => {
    await withQueryReplies(
      [
        ['from "scope_roles"', [{ user_id: 'alias' }]],
        [
          'with recursive up(',
          [
            { start: 'alias', survivor: 'coach', id: 'coach' },
            { start: 'alias', survivor: 'coach', id: 'alias' }
          ]
        ],
        [
          'from "users"',
          [{ displayName: '', firstName: 'Miguel', lastName: 'Cabrera' }]
        ]
      ],
      async db => {
        expect(await teamHeadCoach(db, 'team')).deep.equals({
          grantUserId: 'alias',
          userId: 'coach',
          name: 'Miguel C.'
        })
      }
    )
    await withQueryReplies([['from "scope_roles"', []]], async db => {
      expect(await teamHeadCoach(db, 'vacant')).equals(undefined)
    })
  })

  it('matches managers across leagues through the survivor and skips unresolved identities', async () => {
    await withQueryReplies(
      [
        ['from "scope_roles"', [{ scope_id: 'local', user_id: 'alias' }]],
        ['with recursive chain', [{ startId: 'alias', survivorId: 'coach' }]],
        [
          'from "users"',
          [{ id: 'coach' }],
          query => {
            expect(query.sql).includes('"disabled_at" is null')
            expect(query.sql).includes('"login_enabled" =')
          }
        ],
        ['with recursive closed', [{ id: 'coach' }, { id: 'alias' }]],
        [
          'from "scope_roles"',
          [
            { scope_id: 'local', user_id: 'alias' },
            { scope_id: 'outside', user_id: 'coach' },
            { scope_id: 'broken', user_id: 'loop' }
          ]
        ],
        [
          'with recursive chain',
          [
            { startId: 'alias', survivorId: 'coach' },
            { startId: 'coach', survivorId: 'coach' }
          ]
        ]
      ],
      async db => {
        expect(await headCoachesOf(db, ['local'])).deep.equals({
          local: 'coach',
          outside: 'coach'
        })
      }
    )
    await withQueryReplies([['from "scope_roles"', []]], async db => {
      expect(await headCoachesOf(db, [])).deep.equals({})
      expect(await headCoachesOf(db, ['vacant'])).deep.equals({})
    })
  })

  it('marks cleared games as resolved and keeps them out of rescheduling, including previously rejected games', async () => {
    const now = new Date('2027-03-01T00:00:00Z')
    const clock = { now: () => now }
    for (const rejectedAt of [null, now]) {
      const item = {
        game_id: 'game',
        game_key: 'slot',
        request_id: null,
        division_id: 'division',
        resolved_at: null,
        rejected_at: rejectedAt
      }
      const cleared = {
        id: 'game',
        status: 'cancelled',
        cancellation_reason: 'cleared'
      }
      await withQueryReplies(
        [
          ['from "schedule_preview_games"', [item]],
          ['from "games"', [cleared]],
          [
            'from "schedule_preview_games"',
            [item],
            q => {
              expect(q.sql).includes('"games"."cancellation_reason" not in')
              // Its division's league, whichever league's run published it.
              expect(q.sql).includes('"divisions"."league_id" in')
              expect(q.sql).not.includes('"schedule_previews"."league_id"')
              expect(q.parameters).includes.members(['rescheduled', 'cleared'])
            }
          ],
          ['from "games"', [cleared]]
        ],
        async db => {
          expect(await publishedStates(db, 'preview', clock)).deep.equals([
            { gameKey: 'slot', gameId: 'game', state: 'resolved' }
          ])
          expect(await gamesToReschedule(db, ['league'], clock)).deep.equals([])
        }
      )
    }
  })
  it('lists a game between two divisions with how it was filed, from its game or else its proposal', async () => {
    const clock = { now: () => new Date('2027-03-01T00:00:00Z') }
    const row = (key: string): Record<string, unknown> => ({
      preview_id: 'preview',
      game_key: key,
      division_id: 'west',
      home_team_id: 'hawks',
      away_team_id: 'rays',
      request_id: `request-${key}`,
      game_id: key === 'proposal' ? null : key,
      rejected_at: null,
      resolved_at: null
    })
    const game = (id: string, cross: string | null): unknown => ({
      id,
      status: 'cancelled',
      cancellation_reason: 'rainout',
      start_at: new Date('2027-04-03T17:00:00Z'),
      end_at: null,
      cross_division_id: cross,
      counts_in_both: false
    })
    await withQueryReplies(
      [
        [
          'from "schedule_preview_games"',
          [row('between'), row('proposal'), row('own')]
        ],
        [
          'from "group_requests"',
          [
            {
              id: 'request-proposal',
              status: 'declined',
              terms: {
                crossDivisionId: 'east',
                countsInBoth: true,
                game: { startAt: '2027-04-04T17:00:00Z' }
              }
            }
          ]
        ],
        ['from "games"', [game('between', 'east'), game('own', null)]],
        ['from "teams"', []]
      ],
      async db => {
        const listed = await gamesToReschedule(db, ['league'], clock)
        expect(
          Object.fromEntries(
            listed.map(({ gameKey, crossover }) => [gameKey, crossover])
          )
        ).deep.equals({
          between: { crossDivisionId: 'east', countsInBoth: false },
          own: null,
          proposal: { crossDivisionId: 'east', countsInBoth: true }
        })
      }
    )
  })
  it('preserves published states for scheduled games, replacements, manual cancellations and pending approvals', async () => {
    const now = new Date('2027-03-01T00:00:00Z')
    const games = [
      { id: 'upcoming', status: 'scheduled', cancellation_reason: null },
      {
        id: 'manually-cancelled',
        status: 'cancelled',
        cancellation_reason: 'withdrawal'
      },
      {
        id: 'replacement',
        status: 'cancelled',
        cancellation_reason: 'rescheduled'
      },
      {
        id: 'rejected-replacement',
        status: 'cancelled',
        cancellation_reason: 'rescheduled'
      },
      { id: 'rejected-game', status: 'scheduled', cancellation_reason: null }
    ]
    const rows = games.map(game => ({
      game_id: game.id,
      game_key: game.id,
      request_id: null,
      rejected_at: game.id.startsWith('rejected-') ? now : null,
      resolved_at: game.id === 'rejected-replacement' ? now : null
    }))
    const requests = [
      { id: 'waiting', status: 'pending', expires_at: new Date('2027-03-08') },
      { id: 'declined', status: 'declined', expires_at: now }
    ]
    const proposals = requests.map(request => ({
      game_id: null,
      game_key: request.id,
      request_id: request.id,
      rejected_at: null,
      resolved_at: null
    }))
    await withQueryReplies(
      [
        ['from "schedule_preview_games"', [...rows, ...proposals]],
        ['from "group_requests"', requests],
        ['from "games"', games]
      ],
      async db => {
        const states = await publishedStates(db, 'preview', { now: () => now })
        expect(
          Object.fromEntries(states.map(row => [row.gameKey, row.state]))
        ).deep.equals({
          upcoming: 'scheduled',
          'manually-cancelled': 'needsRescheduling',
          replacement: 'resolved',
          'rejected-replacement': 'rejected',
          'rejected-game': 'rejected',
          waiting: 'awaiting',
          declined: 'needsRescheduling'
        })
      }
    )
  })

  it('retains both outstanding proposals and the original time in either proposal order', async () => {
    const start = (day: number): Date => new Date(Date.UTC(2030, 0, day, 10))
    const end = (day: number): Date => new Date(Date.UTC(2030, 0, day, 11))
    const pending = (day: number): { terms: unknown } => ({
      terms: {
        gameId: 'game',
        game: {
          homeTeamId: 'external',
          awayTeamId: 'visitor',
          startAt: start(day).toISOString(),
          endAt: end(day).toISOString(),
          status: 'scheduled'
        }
      }
    })
    for (const days of [
      [2, 3],
      [3, 2]
    ]) {
      await withQueryReplies(
        [
          [
            'from "games"',
            [
              {
                id: 'game',
                home_team_id: 'external',
                away_team_id: 'visitor',
                start_at: start(1),
                end_at: end(1),
                field_id: 'old',
                division_id: 'outside'
              }
            ]
          ],
          ['from "group_requests"', days.map(pending)]
        ],
        async db => {
          const bookings = await occupancy(
            db,
            { teamIds: ['external'], keepScheduledFor: ['external'] },
            { now: () => start(1) }
          )
          expect(bookings.map(b => b.start)).deep.equals(
            [1, 2, 3].map(day => start(day).getTime())
          )
          expect(
            bookings.filter(b => b.managerOnly === true).map(b => b.start)
          ).to.have.members([start(1).getTime(), start(days[0]).getTime()])
          expect(bookings.every(b => b.key === 'game')).equals(true)
        }
      )
    }
  })
})
