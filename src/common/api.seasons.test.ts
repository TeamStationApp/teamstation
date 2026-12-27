import { expect } from 'chai'
import { describe, it } from 'mocha'

import { asDivisionSummary, TeamStationClient } from './api'

interface Call {
  url: string
  method: string
  body: unknown
}

function client(answer: unknown): {
  api: TeamStationClient
  calls: Call[]
  /** The headers of each call. */
  headers: Array<Record<string, string>>
} {
  const calls: Call[] = []
  const headers: Array<Record<string, string>> = []
  const api = new TeamStationClient({
    baseUrl: '/api/v1',
    fetch: (async (
      url: unknown,
      init?: {
        method?: string
        body?: string
        headers?: Record<string, string>
      }
    ) => {
      headers.push(init?.headers ?? {})
      calls.push({
        url: String(url),
        method: init?.method ?? 'GET',
        body: init?.body == null ? undefined : JSON.parse(init.body)
      })
      return new Response(JSON.stringify(answer), { status: 200 })
    }) as unknown as typeof fetch
  })
  return { api, calls, headers }
}

const summary = {
  id: 'szn_spring',
  name: 'Spring 2027',
  startsOn: '2027-03-01',
  endsOn: '2027-05-31',
  timezone: 'America/Chicago',
  leagueId: 'lea_metro',
  divisions: [
    {
      id: 'div_regular',
      name: 'Regular',
      logoUrl: null,
      leaguePictureUrl: null,
      teams: 2
    }
  ]
}
const detail = {
  slug: 'spring2027-4f8m',
  ...summary,
  league: { id: 'lea_metro', name: 'Metro', logoUrl: null },
  canManage: true,
  canOpenAssessments: true,
  canOpenDrafts: false
}

describe('api client seasons', () => {
  it('reads a league’s seasons a page at a time', async () => {
    const { api, calls } = client({ seasons: [summary], more: true })
    expect(await api.seasons('lea_metro')).deep.equals({
      seasons: [summary],
      more: true
    })
    await api.seasons('lea_metro', { limit: 20, offset: 40 })
    expect(calls.map(call => call.url)).deep.equals([
      '/api/v1/seasons?league=lea_metro',
      '/api/v1/seasons?league=lea_metro&limit=20&offset=40'
    ])
  })

  it('reads, creates, edits, sorts and copies a season, each answering it', async () => {
    const { api, calls } = client(detail)
    expect(await api.season('szn_spring')).deep.equals(detail)
    const body = {
      leagueId: 'lea_metro',
      name: 'Spring 2027',
      startsOn: '2027-03-01',
      endsOn: '2027-05-31',
      timezone: 'America/Chicago',
      idempotencyKey: 'create-season-1'
    }
    expect(await api.createSeason(body)).deep.equals(detail)
    expect(
      await api.updateSeason('szn_spring', { endsOn: '2027-06-07' })
    ).deep.equals(detail)
    expect(
      await api.sortSeasonDivisions('szn_spring', ['div_regular'])
    ).deep.equals(detail)
    expect(
      await api.copySeasonDivisions('szn_spring', 'szn_fall', 'copy-fall-1')
    ).deep.equals(detail)
    expect(calls).deep.equals([
      { url: '/api/v1/seasons/szn_spring', method: 'GET', body: undefined },
      { url: '/api/v1/seasons', method: 'POST', body },
      {
        url: '/api/v1/seasons/szn_spring',
        method: 'PUT',
        body: { endsOn: '2027-06-07' }
      },
      {
        url: '/api/v1/seasons/szn_spring/division-order',
        method: 'PUT',
        body: { divisionIds: ['div_regular'] }
      },
      {
        url: '/api/v1/seasons/szn_spring/copy-divisions',
        method: 'POST',
        body: { fromSeasonId: 'szn_fall', idempotencyKey: 'copy-fall-1' }
      }
    ])
  })

  it('makes a season’s player by name, and saves many changes in one request', async () => {
    const player = {
      userId: 'usr_hank',
      name: 'Hank Aaron',
      avatarUrl: null,
      teams: [],
      added: true
    }
    const made = client(player)
    const body = {
      name: { firstName: 'Hank', lastName: 'Aaron', birthDate: '2014-08-16' },
      operationId: 'form-1',
      createDistinct: true as const
    }
    expect(await made.api.createSeasonPlayer('szn spring', body)).deep.equals(
      player
    )
    expect(made.calls).deep.equals([
      { url: '/api/v1/seasons/szn%20spring/players', method: 'POST', body }
    ])
    const changes = { add: ['usr_hank'], remove: ['usr_babe', 'usr_lou'] }
    const saved = client({ added: changes.add, removed: changes.remove })
    expect(
      await saved.api.saveSeasonPlayers('szn_spring', changes)
    ).deep.equals({ added: changes.add, removed: changes.remove })
    expect(saved.calls).deep.equals([
      {
        url: '/api/v1/seasons/szn_spring/players',
        method: 'PATCH',
        body: changes
      }
    ])
    expect(saved.headers[0]).not.have.property('idempotency-key')
    await saved.api.saveSeasonPlayers('szn_spring', changes, 'save-1')
    expect(saved.headers[1]).property('idempotency-key', 'save-1')
  })

  it('deletes a season, whatever the answer holds', async () => {
    const { api, calls } = client({})
    await api.deleteSeason('szn_spring')
    expect(calls).deep.equals([
      { url: '/api/v1/seasons/szn_spring', method: 'DELETE', body: undefined }
    ])
  })

  it('reads a division’s season and end, null from an older server', () => {
    const division = {
      id: 'div_regular',
      leagueId: 'lea_metro',
      name: 'Regular',
      year: 2027,
      term: null,
      ageGroup: null,
      teams: 2,
      games: 0,
      videos: 0
    }
    const older = asDivisionSummary(division)
    expect(older.season).equals(null)
    expect(older.endsOn).equals(null)
    const current = asDivisionSummary({
      ...division,
      season: { id: 'szn_spring', name: 'Spring 2027' },
      endsOn: '2027-05-31'
    })
    expect(current.season).deep.equals({
      id: 'szn_spring',
      name: 'Spring 2027'
    })
    expect(current.endsOn).equals('2027-05-31')
  })
})
