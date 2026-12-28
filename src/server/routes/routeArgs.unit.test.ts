import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import type { Request, Response, Router } from 'express'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { userIdOfValue } from '../../common/userId'
import { withQueryReplies } from '../../test/queryReplies'
import * as access from '../access'
import * as people from '../admin/people'
import * as credits from '../events/credits'
import * as withdrawn from '../games/withdrawn'
import * as rights from '../groups/rights'
import * as gumboIds from '../scoring/gumboIds'
import * as crossDivision from '../seasons/crossDivision'
import * as records from '../stats/records'
import * as boxScores from '../stats/rows'
import { listCounts, schedulePage } from './divisions'
import { playerRoutes } from './players'
import { scheduleRoutes } from './schedule'
import { teamRoutes } from './teams'

// What the routes ask for a crossover: a game of a run between two divisions.

const actor = { userId: userIdOfValue(1n), scopes: [], isAdmin: true }
const media = {} as unknown as Parameters<typeof teamRoutes>[1]

const crossover = {
  id: 'gam_1',
  home_team_id: 'hawks',
  away_team_id: 'rays',
  division_id: 'west',
  cross_division_id: 'east' as string | null,
  counts_in_both: true,
  status: 'scheduled',
  currentPlay: null,
  cancellation_reason: null
}

async function ask(
  router: Router,
  method: 'GET' | 'PUT',
  path: string,
  body?: unknown,
  query: Record<string, string> = {}
): Promise<any> {
  return await new Promise((resolve, reject) =>
    router(
      {
        method,
        url: path,
        query,
        headers: {},
        header: () => undefined,
        get: () => undefined,
        body,
        actor
      } as unknown as Request,
      { json: resolve, locals: {} } as unknown as Response,
      e => {
        reject(e ?? new Error('Route did not answer'))
      }
    )
  )
}

describe('the routes that read where a crossover counts', () => {
  beforeEach(() => {
    // A site admin, who sees every team and division.
    mock.method(access, 'visibleScopes', async () => ({
      isAdmin: true,
      leagueIds: new Set<string>(),
      divisionIds: new Set<string>(),
      teamIds: new Set<string>(),
      gameIds: new Set<string>()
    }))
  })
  afterEach(() => {
    mock.restoreAll()
  })

  it('finds a player’s highlights in the division a crossover counts in for their team', async () => {
    const userId = userIdOfValue(2n)
    mock.method(people, 'onePerson', async () => ({
      userId,
      userIds: [userId]
    }))
    mock.method(access, 'guardsPerson', async () => false)
    mock.method(
      credits,
      'creditsForPlayer',
      async () => new Map([['evt_1', [{ creditUserId: 7, teamId: 'rays' }]]])
    )
    mock.method(gumboIds, 'gumboIdsOfUsers', async () => [7])
    mock.method(withdrawn, 'withdrawnGames', async () => [])
    mock.method(crossDivision, 'elsewhereDivisions', async () => [])
    const counting: Array<{ sql: string; parameters: readonly unknown[] }> = []
    let plays = ''
    await withQueryReplies(
      query => {
        if (query.sql.includes('as credit(event_id, team_id)')) {
          counting.push(query)
          return [{ id: 'evt_1' }]
        }
        if (query.sql.includes('from "events"')) plays = query.sql
        return []
      },
      async db => {
        expect(
          await ask(
            playerRoutes(db, media),
            'GET',
            `/players/${userId}/highlights`,
            undefined,
            { divisionId: 'east' }
          )
        ).deep.include({ highlights: [], nextBefore: null })
      }
    )
    expect(counting).lengthOf(1)
    // By the game's own row: the away team's lines count in the other
    // division, for the plays credited to it.
    expect(counting[0].sql).includes('cross_division_id')
    expect(counting[0].sql).includes('games.away_team_id')
    expect(counting[0].parameters).deep.include(['rays'])
    expect(counting[0].parameters).includes('east')
    expect(plays).includes('events.id = any(')
  })

  describe('Counts in', () => {
    const named = (sql: string, parameters: readonly unknown[]): unknown[] =>
      sql.startsWith('select "name" from "divisions"')
        ? [{ name: `Demo ${String(parameters[0])}` }]
        : []

    it('answers each team’s division from the game’s row, and moves neither', async () => {
      await withQueryReplies(
        ({ sql, parameters }) => {
          if (!sql.includes('from "games"')) return named(sql, parameters)
          expect(sql).includes('"cross_division_id", "counts_in_both"')
          return [crossover]
        },
        async db => {
          const answer = await ask(
            scheduleRoutes(db),
            'GET',
            '/games/gam_1/division'
          )
          expect(answer).deep.include({
            divisionId: 'west',
            canMove: false,
            options: [
              {
                divisionId: 'west',
                name: 'Demo west',
                teamId: 'hawks',
                canMove: false
              },
              {
                divisionId: 'east',
                name: 'Demo east',
                teamId: 'rays',
                canMove: false
              }
            ]
          })
          await assert.rejects(
            ask(scheduleRoutes(db), 'PUT', '/games/gam_1/division', {
              divisionId: 'east'
            }),
            {
              status: 409,
              message:
                'This game was scheduled across divisions by the Auto-Scheduler. Clear it there to change where it counts.'
            }
          )
        }
      )
    })

    it('refuses a game that became a crossover while the move waited', async () => {
      mock.method(rights, 'canScheduleFor', async () => true)
      let updated = false
      await withQueryReplies(
        ({ sql, parameters }) => {
          if (sql.startsWith('update')) updated = true
          if (sql.includes('from "games"'))
            return [
              sql.includes('for update')
                ? crossover
                : { ...crossover, cross_division_id: null }
            ]
          if (sql.includes('from "users"'))
            return [{ is_admin: true, disabled_at: null, merged_into: null }]
          if (sql.includes('"season_id"') && !sql.includes('division_teams'))
            return [{ season_id: 'spring' }]
          if (sql.includes('from "division_teams"'))
            return [
              { division_id: parameters.includes('rays') ? 'west b' : 'west' }
            ]
          return named(sql, parameters)
        },
        async db => {
          await assert.rejects(
            ask(scheduleRoutes(db), 'PUT', '/games/gam_1/division', {
              divisionId: 'west b'
            }),
            { status: 409, message: /across divisions by the Auto-Scheduler/ }
          )
        }
      )
      expect(updated).equals(false)
    })
  })

  it('reads a box score’s teams with the columns that say where it counts', async () => {
    const divisions = mock.method(
      crossDivision,
      'gameTeamDivisions',
      async () => ({ home: 'west', away: 'east' })
    )
    mock.method(boxScores, 'statRows', async () => [])
    await withQueryReplies(
      ({ sql }) => {
        if (!sql.includes('from "games"')) return []
        if (sql.startsWith('select "home_team_id"'))
          expect(sql).includes('"cross_division_id", "counts_in_both"')
        return [crossover]
      },
      async db => {
        await ask(teamRoutes(db, media), 'GET', '/games/gam_1/box-score')
      }
    )
    for (const call of divisions.mock.calls)
      expect(call.arguments[1]).includes({
        cross_division_id: 'east',
        counts_in_both: true
      })
  })

  it('shows each side’s record in its own division on a crossover’s page', async () => {
    const row = { l: 1, t: 0, runsFor: 0, runsAgainst: 0 }
    const read = mock.method(
      records,
      'teamRecords',
      async (_db: unknown, filter: records.TeamRecordFilter = {}) =>
        [
          { ...row, teamId: 'hawks', divisionId: 'west', w: 3 },
          { ...row, teamId: 'rays', divisionId: 'east', w: 5 },
          { ...row, teamId: 'rays', divisionId: 'west', w: 9 }
        ].filter(
          each =>
            filter.divisionId === undefined ||
            each.divisionId === filter.divisionId
        )
    )
    // The reader, for whether they may share the game.
    mock.method(people, 'onePerson', async (_db: unknown, userId: string) => ({
      userId,
      userIds: [userId]
    }))
    for (const [changes, away, asked] of [
      [{}, '5–1', undefined],
      [{ counts_in_both: false }, '9–1', undefined],
      [{ cross_division_id: null }, '9–1', 'west']
    ] as Array<[Partial<typeof crossover>, string, string | undefined]>)
      await withQueryReplies(
        ({ sql }) =>
          sql.includes('from "games"') && !sql.includes('"games".*')
            ? [
                {
                  ...crossover,
                  ...changes,
                  start_at: null,
                  end_at: null,
                  linescore: null,
                  hasScoringEvents: false
                }
              ]
            : [],
        async db => {
          const page = await ask(teamRoutes(db, media), 'GET', '/games/gam_1')
          expect(page).includes({ homeRecord: '3–1', awayRecord: away })
          expect(read.mock.calls.at(-1)?.arguments[1]).deep.equals({
            teamIds: ['hawks', 'rays'],
            ...(asked != null && { divisionId: asked })
          })
        }
      )
  })

  it('names a team’s newest division from its newest game’s row', async () => {
    const listed = {
      id: 'gam_1',
      divisionId: 'west',
      homeTeamId: 'hawks',
      awayTeamId: 'rays',
      startAt: new Date('2027-03-06T16:00:00Z'),
      videoCount: 0,
      status: 'scheduled'
    }
    for (const stored of [true, false]) {
      const asked: string[] = []
      await withQueryReplies(
        ({ sql, parameters }) => {
          if (sql.includes('as "counted"')) {
            asked.push(sql)
            if (!sql.includes('from "games"')) return [{ counted: 'west' }]
            expect(parameters.at(-1)).equals('gam_1')
            return stored ? [{ counted: 'east' }] : []
          }
          return sql.includes('from "games"') && sql.includes('"videoCount"')
            ? [listed]
            : []
        },
        async db => {
          const page = await schedulePage(db, media, { teamId: 'rays' }, {
            limit: 5,
            cursor: null
          } as unknown as Parameters<typeof schedulePage>[3])
          expect(page.counts?.newestDivisionId).equals(stored ? 'east' : 'west')
          // The game's id is for this read alone.
          expect(page.counts).not.property('newestGameId')
        }
      )
      expect(asked).length(stored ? 1 : 2)
      expect(asked[0]).includes('games.cross_division_id')
    }
    // With no game of a division there is none to ask of.
    await withQueryReplies(
      () => expect.fail('asked of no game'),
      async db => {
        const counts = await listCounts(db, 'rays', [], 'desc', 0)
        expect(counts.newestDivisionId).equals(null)
      }
    )
  })
})
