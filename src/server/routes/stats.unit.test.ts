import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import type { Request, Response } from 'express'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { BASEBALL_STAT_FLAGS } from '../../common/statFlags'
import { userIdOfValue } from '../../common/userId'
import { withQueryReplies } from '../../test/queryReplies'
import * as access from '../access'
import * as people from '../admin/people'
import type { Database } from '../db/database'
import * as participants from '../stats/divisionTeams'
import * as lines from '../stats/rows'
import { statsRoutes } from './stats'

const PLAYER = userIdOfValue(7n)
const actor = { userId: userIdOfValue(1n), scopes: [], isAdmin: true }

/** A site admin, who sees every team and division. */
const ADMIN = {
  isAdmin: true,
  leagueIds: new Set<string>(),
  divisionIds: new Set<string>(),
  teamIds: new Set<string>()
}

async function get(
  db: Kysely<Database>,
  path: string,
  query: Record<string, string> = {}
): Promise<unknown> {
  return await new Promise((resolve, reject) =>
    statsRoutes(db)(
      { method: 'GET', url: path, query, actor } as unknown as Request,
      { json: resolve } as unknown as Response,
      e => {
        reject(e ?? new Error('Route did not answer'))
      }
    )
  )
}

describe('figures with and without exhibition games', () => {
  let read: { mock: { calls: Array<{ arguments: unknown[] }> } }
  beforeEach(() => {
    read = mock.method(lines, 'statRows', async () => [])
    mock.method(access, 'visibleScopes', async () => ADMIN)
    mock.method(people, 'onePerson', async () => ({
      userId: PLAYER,
      userIds: [PLAYER]
    }))
  })
  afterEach(() => {
    mock.restoreAll()
  })
  /** What `statRows` was last asked for. */
  const asked = (): unknown => read.mock.calls.at(-1)?.arguments[1]

  it('counts them in a division’s and a player’s statistics unless told not to', async () => {
    await withQueryReplies(
      ({ sql }) => {
        if (sql.includes('from "users"')) return [{ id: PLAYER }]
        return sql.includes('from "divisions"') ? [{ id: 'east' }] : []
      },
      async db => {
        for (const [query, counted] of [
          [{}, true],
          [{ includeExhibitions: 'true' }, true],
          [{ includeExhibitions: 'false' }, false]
        ] as Array<[Record<string, string>, boolean]>) {
          expect(await get(db, '/divisions/east/stats', query)).deep.equals({
            divisionId: 'east',
            batting: [],
            pitching: [],
            statFlags: BASEBALL_STAT_FLAGS
          })
          expect(asked()).deep.includes({
            divisionId: 'east',
            includeExhibitions: counted
          })
          await get(db, `/players/${PLAYER}/stats`, query)
          expect(asked()).deep.includes({ includeExhibitions: counted })
        }
        for (const path of [
          '/divisions/east/stats',
          '/divisions/east/standings',
          `/players/${PLAYER}/stats`
        ])
          await assert.rejects(get(db, path, { includeExhibitions: 'yes' }), {
            status: 400,
            message: 'includeExhibitions must be true or false'
          })
      }
    )
  })

  it('leaves the teams that only play exhibitions out of the standings in season', async () => {
    const team = {
      activeMember: false,
      parentMember: false,
      playsInDivision: false,
      logoPath: null
    }
    mock.method(participants, 'divisionParticipants', async () => ({
      teams: [
        { ...team, id: 'hawks', name: 'Hawks', activeMember: true },
        { ...team, id: 'guests', name: 'Guests' }
      ]
    }))
    const results = mock.method(participants, 'divisionResults', async () => [])
    await withQueryReplies(
      ({ sql }) => (sql.includes('from "divisions"') ? [{ id: 'east' }] : []),
      async db => {
        const teams = async (
          query: Record<string, string>
        ): Promise<string[]> =>
          (
            (await get(db, '/divisions/east/standings', query)) as Array<{
              teamId: string
            }>
          ).map(row => row.teamId)
        expect(await teams({})).have.members(['hawks', 'guests'])
        expect(await teams({ includeExhibitions: 'false' })).deep.equals([
          'hawks'
        ])
      }
    )
    expect(results.mock.callCount()).equals(2)
  })

  it('reads the division a play counts in from its game’s row', async () => {
    let plays = ''
    await withQueryReplies(
      ({ sql }) => {
        if (sql.includes('from "event_players"')) plays = sql
        return sql.includes('from "users"') ? [{ id: PLAYER }] : []
      },
      async db => {
        expect(
          await get(db, `/players/${PLAYER}/plays`, { divisionId: 'east' })
        ).deep.equals([])
      }
    )
    expect(plays).includes(
      'when games.counts_in_both and "event_players"."team_id" = games.away_team_id then "games"."cross_division_id"'
    )
  })
})
