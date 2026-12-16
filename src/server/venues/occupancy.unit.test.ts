import { expect } from 'chai'
import { describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import { teamEventBookings } from '../autoScheduler/teamEventBookings'
import { type EventHolds, occupancy, teamEventHolds } from './occupancy'

const clock = { now: () => new Date('2027-01-01T00:00:00Z') }
const start = new Date('2027-03-06T16:00:00Z')
const end = new Date('2027-03-06T17:30:00Z')

/** A game on the field, its season's and teams' leagues as the read joins them. */
const gameRow = (
  id: string,
  leagues: {
    season?: string | null
    home?: string | null
    away?: string | null
  }
): Record<string, unknown> => ({
  id,
  field_id: 'field',
  field_size: '50/70',
  home_team_id: `${id}-home`,
  away_team_id: `${id}-away`,
  season_id: leagues.season == null ? null : 'season',
  start_at: start,
  end_at: end,
  season_league: leagues.season ?? null,
  home_league: leagues.home ?? null,
  away_league: leagues.away ?? null
})

/** A pending proposal on the field, with the same joined leagues. */
const proposalRow = (
  id: string,
  leagues: {
    season?: string | null
    home?: string | null
    away?: string | null
  }
): Record<string, unknown> => ({
  terms: {
    proposedGameId: id,
    game: {
      fieldId: 'field',
      fieldSize: '50/70',
      homeTeamId: `${id}-home`,
      awayTeamId: `${id}-away`,
      seasonId: leagues.season == null ? null : 'season',
      startAt: start.toISOString(),
      endAt: end.toISOString(),
      status: 'scheduled'
    }
  },
  season_league: leagues.season ?? null,
  home_league: leagues.home ?? null,
  away_league: leagues.away ?? null
})

describe('whose booking each booking is', () => {
  it('reads a game’s and a pending proposal’s league from its season, else from its teams’ one league, else none', async () => {
    const cases = {
      seasoned: { season: 'lea_a', home: 'lea_b', away: 'lea_b' },
      teams: { home: 'lea_b', away: 'lea_b' },
      mixed: { home: 'lea_a', away: 'lea_b' },
      outside: { home: 'lea_a' },
      none: {}
    }
    const expected: Record<string, string | undefined> = {
      seasoned: 'lea_a',
      teams: 'lea_b',
      mixed: undefined,
      outside: undefined,
      none: undefined
    }
    await withQueryReplies(
      query => {
        if (query.sql.includes('from "games"')) {
          // Each game's season and both its teams, in the one read.
          expect(query.sql).includes(
            'left join "seasons" on "seasons"."id" = "games"."season_id"'
          )
          expect(query.sql).includes(
            'left join "teams" as "home" on "home"."id" = "games"."home_team_id"'
          )
          return Object.entries(cases).map(([id, leagues]) =>
            gameRow(id, leagues)
          )
        }
        if (query.sql.includes('from "group_requests"')) {
          expect(query.sql).includes(
            `seasons.id = group_requests.terms->'game'->>'seasonId'`
          )
          return Object.entries(cases).map(([id, leagues]) =>
            proposalRow(`proposed-${id}`, leagues)
          )
        }
        throw new Error(query.sql)
      },
      async db => {
        const bookings = new Map(
          (await occupancy(db, { fieldIds: ['field'] }, clock)).map(booking => [
            booking.key,
            booking
          ])
        )
        for (const [id, leagueId] of Object.entries(expected)) {
          for (const key of [id, `proposed-${id}`]) {
            const booking = bookings.get(key)!
            if (leagueId == null) expect(booking).not.have.property('leagueId')
            else expect(booking.leagueId).equals(leagueId)
          }
        }
        expect(bookings.get('proposed-seasoned')?.pending).equals(true)
      }
    )
  })

  it('reads a practice’s field hold league from its season, else from its team, else none', async () => {
    const practice = {
      team_id: 'team',
      field_id: 'field',
      event_type: 'practice',
      start_at: start,
      end_at: end,
      timezone: 'UTC'
    }
    await withQueryReplies(
      [
        [
          'from "team_events"',
          [
            {
              ...practice,
              id: 'seasoned',
              season_id: 'season',
              season_timezone: 'UTC',
              season_league: 'lea_a',
              team_league: 'lea_b'
            },
            {
              ...practice,
              id: 'team',
              season_league: null,
              team_league: 'lea_b'
            },
            { ...practice, id: 'loose', season_league: null, team_league: null }
          ],
          query => {
            // The season's zone comes from the same join as its league.
            expect(query.sql).includes(
              '"seasons"."timezone" as "season_timezone"'
            )
            expect(query.sql).includes('"teams"."league_id" as "team_league"')
          }
        ]
      ],
      async db => {
        const { fieldHolds } = await teamEventHolds(db, { fieldIds: ['field'] })
        expect(fieldHolds.map(hold => [hold.key, hold.leagueId])).deep.equals([
          ['seasoned', 'lea_a'],
          ['team', 'lea_b'],
          ['loose', undefined]
        ])
        expect(fieldHolds[2]).not.have.property('leagueId')
      }
    )
  })

  it('carries each practice hold’s league onto its booking, soft or left out as the run’s role reads it', () => {
    const hold = (
      key: string,
      leagueId?: string
    ): EventHolds['fieldHolds'][number] => ({
      key,
      fieldId: 'field',
      start: +start,
      end: +end,
      practice: true as const,
      ...(leagueId != null && { leagueId })
    })
    const holds = {
      teamHolds: [],
      practiceDays: [],
      fieldHolds: [
        hold('owners', 'lea_own'),
        hold('visitors', 'lea_x'),
        hold('loose')
      ]
    }
    // With no role, every hold holds its field, as before.
    expect(
      teamEventBookings(holds, new Set()).map(booking => [
        booking.key,
        booking.leagueId,
        booking.soft
      ])
    ).deep.equals([
      ['practice-field:owners', 'lea_own', undefined],
      ['practice-field:visitors', 'lea_x', undefined],
      ['practice-field:loose', undefined, undefined]
    ])
    const owners = new Map([['field', ['lea_own']]])
    // Another league's run may book over both leagues' practices.
    expect(
      teamEventBookings(holds, new Set(), { leagueId: 'lea_y', owners }).map(
        booking => [booking.key, booking.soft]
      )
    ).deep.equals([
      ['practice-field:owners', true],
      ['practice-field:visitors', true],
      ['practice-field:loose', undefined]
    ])
    // The owner's run passes over the visitors' practice.
    expect(
      teamEventBookings(holds, new Set(), { leagueId: 'lea_own', owners }).map(
        booking => booking.key
      )
    ).deep.equals(['practice-field:owners', 'practice-field:loose'])
  })
})
