import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { ScheduleGamesResponse } from '../../common/scheduleGames'
import { withQueryReplies } from '../../test/queryReplies'
import * as access from '../access'
import * as attention from '../autoScheduler/attention'
import * as opponentFixed from '../games/opponentFixed'
import * as rights from '../groups/rights'
import * as teamDivision from '../seasons/teamDivision'
import * as gameChanges from '../socket/gameChanges'
import * as syncRevision from '../socket/syncRevision'
import * as merges from '../teams/followMerges'
import * as umpires from '../umpires/assignments'
import * as gameApprovals from './gameApprovals'
import { scheduleGames } from './scheduleGames'

/**
 * Which other division a batch row's game names when its administrator's
 * consent is asked, on every way a row finds its game. The rights are
 * stubbed; the batch's own statements are answered here.
 */

const actor = { userId: 'usr_coach', isAdmin: false, scopes: [] }
const startAt = '2029-07-01T19:00:00.000Z'
const NORTH = {
  id: 'sea_north',
  name: 'Demo North',
  year: 2029,
  startsOn: '2029-06-01',
  endsOn: '2029-08-01'
}

/** A crossover: the Hawks of North at home to the Tide of South. */
const CROSSOVER = {
  id: 'gam_1',
  home_team_id: 'tem_hawks',
  away_team_id: 'tem_tide',
  division_id: 'sea_north',
  cross_division_id: 'sea_south' as string | null,
  start_at: new Date(startAt),
  end_at: null,
  venue: 'Demo Field',
  field_id: null,
  field_size: null,
  status: 'scheduled',
  currentPlay: 0,
  outside_tournament: false,
  cancellation_reason: null,
  exhibition: false,
  timezone: 'UTC',
  fence_distance_ft: null
}

describe('a batch row’s game, when its administrator’s consent is asked', () => {
  /** The games of each time consent was asked, as status and other division. */
  let asked: Array<Array<{ status?: string; crossDivisionId?: string | null }>>

  beforeEach(() => {
    asked = []
    mock.method(rights, 'currentActor', async () => actor)
    mock.method(rights, 'requireGroupAdmin', async () => {})
    mock.method(access, 'hierarchyReady', async () => true)
    mock.method(access, 'adminScopes', async () => ({
      isAdmin: false,
      teamIds: new Set(['tem_hawks']),
      divisionIds: new Set()
    }))
    mock.method(
      gameApprovals,
      'requireImmediateGameConsent',
      async (
        _db: unknown,
        _actor: unknown,
        games: Array<{ status?: string; crossDivisionId?: string | null }>
      ) => {
        asked.push(
          games.map(({ status, crossDivisionId }) => ({
            status,
            crossDivisionId
          }))
        )
      }
    )
    mock.method(merges, 'followMerges', async (_db: unknown, id: string) => id)
    mock.method(opponentFixed, 'scoredInTeamStation', async () => {
      return new Set(['gam_1'])
    })
    mock.method(teamDivision, 'teamDivisionForGame', async () => null)
    mock.method(umpires, 'recheckUmpireAssignments', async () => {})
    mock.method(attention, 'gameNeedsAttention', async () => {})
    mock.method(gameChanges, 'notifyGameChange', async () => {})
    mock.method(syncRevision, 'noteGameFigures', async () => {})
  })
  afterEach(() => {
    mock.restoreAll()
  })

  /**
   * Sends one row for the Hawks, over the games given: the one the row's own
   * id holds, and the one between the same teams at the same moment.
   */
  async function send(
    row: Record<string, unknown>,
    games: { held?: typeof CROSSOVER; twin?: typeof CROSSOVER }
  ): Promise<ScheduleGamesResponse> {
    let stored = games.held ?? games.twin
    let answer: ScheduleGamesResponse | undefined
    await withQueryReplies(
      ({ sql, parameters }) => {
        if (sql.startsWith('select pg_advisory')) return []
        // No change of the game waits, and neither team is a placeholder.
        if (sql.startsWith('update "group_requests"')) return []
        if (sql.startsWith('\n    with freed as (')) return []
        if (sql.includes('from "external_ids" inner join "games"'))
          return games.held == null ? [] : [games.held]
        if (sql.includes('from "external_ids" left join "teams"')) return []
        if (sql.includes('from "division_teams"')) return [NORTH]
        if (sql.includes('from "divisions"')) return [{ timezone: 'UTC' }]
        if (sql.includes('from "teams"'))
          return [
            parameters[0] === 'tem_hawks'
              ? { id: 'tem_hawks', name: 'Demo Hawks', kind: 'full' }
              : {
                  id: 'tem_tide',
                  name: 'Demo Tide',
                  kind: 'external',
                  merged_into: null
                }
          ]
        if (sql.includes('from "events"')) return []
        if (sql.startsWith('insert into "games"')) {
          stored = { ...CROSSOVER, cross_division_id: null }
          return []
        }
        if (sql.startsWith('update "games"')) {
          stored = { ...stored!, status: 'cancelled' }
          return []
        }
        if (sql.startsWith('insert into')) return []
        // The twin is looked for by its division; every other read is by id.
        if (sql.includes('"division_id" in'))
          return games.twin == null ? [] : [games.twin]
        if (sql.includes('from "games"')) return [stored]
        throw new Error('Unexpected SQL: ' + sql)
      },
      async db => {
        answer = await scheduleGames(db, {
          teamId: 'tem_hawks',
          actor,
          rows: [
            { startAt, externalId: { system: 'otherLeague', id: 'g1' }, ...row }
          ]
        })
      }
    )
    return answer!
  }

  it('names the other division before and after, for a game the row’s id holds, and for its opponent’s new id', async () => {
    const { results } = await send(
      {
        status: 'cancelled',
        opponent: {
          teamId: 'tem_tide',
          externalId: { system: 'otherLeague', kind: 'team', id: 't1' }
        }
      },
      { held: CROSSOVER }
    )
    expect(results[0]).include({ result: 'updated', status: 'cancelled' })
    expect(asked).deep.equals([
      [{ status: 'scheduled', crossDivisionId: 'sea_south' }],
      [
        { status: 'scheduled', crossDivisionId: 'sea_south' },
        { status: 'cancelled', crossDivisionId: 'sea_south' }
      ]
    ])
  })

  it('names it for the game the other team already scheduled', async () => {
    const { results } = await send(
      { status: 'cancelled', opponent: { teamId: 'tem_tide' }, side: 'home' },
      { twin: CROSSOVER }
    )
    expect(results[0]).include({ result: 'updated', gameId: 'gam_1' })
    expect(asked).deep.equals([
      [
        { status: 'scheduled', crossDivisionId: 'sea_south' },
        { status: 'cancelled', crossDivisionId: 'sea_south' }
      ]
    ])
  })

  it('names none for a new game', async () => {
    const { results } = await send(
      { opponent: { teamId: 'tem_tide' }, side: 'home' },
      {}
    )
    expect(results[0].result).equals('created')
    expect(asked).deep.equals([
      [{ status: 'scheduled', crossDivisionId: null }]
    ])
  })
})
