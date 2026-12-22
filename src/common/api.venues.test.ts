import { expect } from 'chai'
import { describe, it } from 'mocha'

import { TeamStationClient } from './api'
import type { VenueDetail, VenueSummary } from './venues'

const detail: VenueDetail = {
  id: 'ven/1',
  placeId: 'example-park',
  name: 'Example Park',
  address: '1 Example Way',
  timezone: 'America/New_York',
  sizeSwitchMinutes: 0,
  defaultHours: [],
  defaultWindows: [],
  defaultBlackouts: [],
  defaultTimedBlackouts: [],
  photoUrl: null,
  photoLargeUrl: null,
  owners: [],
  claims: [],
  fields: [],
  rights: {
    canEdit: true,
    owns: true,
    claimLeagues: [],
    canClaim: false,
    canRequest: false,
    claimBlocked: null,
    leaveClaimIds: [],
    canRemoveOwners: false,
    decidableClaimIds: []
  },
  map: {
    latitude: 40,
    longitude: -75,
    googleMapsApiKey: undefined
  },
  uses: []
}
const summary: VenueSummary = {
  id: null,
  placeId: 'harbor-field',
  name: 'Harbor Field',
  address: '1 Demo Way',
  owners: [],
  pendingClaim: false,
  claimed: false,
  group: 'unclaimed',
  league: false,
  distanceKm: null
}

interface Call {
  url: string
  method: string
  body: unknown
}

function client(answer: unknown): { api: TeamStationClient; calls: Call[] } {
  const calls: Call[] = []
  const api = new TeamStationClient({
    baseUrl: '/api/v1',
    fetch: (async (url: unknown, init?: { method?: string; body?: string }) => {
      calls.push({
        url: String(url),
        method: init?.method ?? 'GET',
        body: init?.body == null ? undefined : JSON.parse(init.body)
      })
      return new Response(JSON.stringify(answer), { status: 200 })
    }) as unknown as typeof fetch
  })
  return { api, calls }
}

describe('api client venues', () => {
  it('lists venues by query, distance and leagues on the one collection', async () => {
    const { api, calls } = client({ items: [summary] })
    expect(await api.venues()).deep.equals([summary])
    await api.venues({
      query: ' Harbor ',
      near: { latitude: 40.5, longitude: -75.25 },
      leagueIds: ['lea_a', 'lea_b']
    })
    await api.venues({ query: ' ' })
    expect(calls.map(call => call.url)).deep.equals([
      '/api/v1/venues',
      '/api/v1/venues?query=Harbor&near=40.5%2C-75.25&league=lea_a&league=lea_b',
      '/api/v1/venues'
    ])
  })

  it('reads a place and a venue, and sends claims, decisions, edits and fields', async () => {
    const place = client({ items: [detail] })
    expect((await place.api.venueForPlace('google:example park')).name).equals(
      'Example Park'
    )
    expect(place.calls[0].url).equals(
      '/api/v1/venues?place=google%3Aexample%20park'
    )
    let missing: unknown
    await client({ items: [] })
      .api.venueForPlace('nope-place')
      .catch((error: unknown) => {
        missing = error
      })
    expect(missing).include({ code: 'notFound' })
    const { api, calls } = client(detail)
    await api.venue('ven/1')
    await api.claimPlace('example-park', 'lea_a')
    await api.claimVenue('ven/1', 'lea_b')
    await api.decideVenueClaim('ven/1', 'vcl/1', 'approve')
    await api.endVenueClaim('ven/1', 'vcl/1')
    await api.updateVenue('ven/1', { sizeSwitchMinutes: 30 })
    await api.createField('ven/1', { name: 'Field 1', sizes: ['50/70'] })
    await api.updateField('ven/1', 'fld/1', { hours: null })
    await api.deleteField('ven/1', 'fld/1')
    expect(calls.map(call => [call.method, call.url, call.body])).deep.equals([
      ['GET', '/api/v1/venues/ven%2F1', undefined],
      [
        'POST',
        '/api/v1/venues',
        { placeId: 'example-park', leagueId: 'lea_a' }
      ],
      ['POST', '/api/v1/venues/ven%2F1/claims', { leagueId: 'lea_b' }],
      [
        'POST',
        '/api/v1/venues/ven%2F1/claims/vcl%2F1/decisions',
        { decision: 'approve' }
      ],
      ['DELETE', '/api/v1/venues/ven%2F1/claims/vcl%2F1', undefined],
      ['PUT', '/api/v1/venues/ven%2F1', { sizeSwitchMinutes: 30 }],
      [
        'POST',
        '/api/v1/venues/ven%2F1/fields',
        { name: 'Field 1', sizes: ['50/70'] }
      ],
      ['PUT', '/api/v1/venues/ven%2F1/fields/fld%2F1', { hours: null }],
      ['DELETE', '/api/v1/venues/ven%2F1/fields/fld%2F1', undefined]
    ])
  })

  it('reads a league’s use of each venue, none from an older server, and sets it on the league', async () => {
    const use = { leagueId: 'lea/a', leagueName: 'Demo League', fieldIds: [] }
    const { uses, ...older } = detail
    expect(uses).deep.equals([])
    expect((await client(older).api.venue('ven/1')).uses).deep.equals([])
    expect(
      (await client({ ...detail, uses: [use] }).api.venue('ven/1')).uses
    ).deep.equals([use])
    const { api, calls } = client({ ...use, fieldIds: ['fld/1'] })
    const change = { addedFieldIds: ['fld/1'], removedFieldIds: ['fld/2'] }
    expect(await api.saveVenueUse('lea/a', 'ven/1', change)).deep.equals({
      ...use,
      fieldIds: ['fld/1']
    })
    expect(calls.map(call => [call.method, call.url, call.body])).deep.equals([
      ['PUT', '/api/v1/leagues/lea%2Fa/venues/ven%2F1/use', change]
    ])
  })

  it('uses a Google place for a league by its id, with nothing to send', async () => {
    const { api, calls } = client({
      venueId: 'ven_1',
      fieldId: 'fld_1',
      fieldIds: ['fld_1']
    })
    expect(await api.usePlace('lea/a', 'google:pla/1')).deep.equals({
      venueId: 'ven_1',
      fieldId: 'fld_1'
    })
    expect(calls.map(call => [call.method, call.url, call.body])).deep.equals([
      ['PUT', '/api/v1/leagues/lea%2Fa/places/google%3Apla%2F1/use', undefined]
    ])
  })

  it('reads every league’s times for a field, and the league a screen asks about', async () => {
    const times = {
      fieldName: 'Field 1',
      venueName: 'Example Park',
      byVenue: false,
      fieldWindows: [
        {
          from: '2027-03-01',
          hours: [{ weekday: 2, start: '17:00', end: '20:00' }]
        }
      ],
      leagues: [
        {
          leagueId: 'lea/1',
          name: 'Demo League',
          imageUrl: null,
          owner: true,
          canEdit: true,
          windows: null,
          blackouts: ['2027-04-17'],
          timedBlackouts: [],
          // A key the app does not read is left out.
          extra: true
        }
      ],
      viewerLeagues: [{ leagueId: 'lea/2', name: 'Other League', owner: false }]
    }
    const { extra, ...cleaned } = times.leagues[0]
    expect(extra).equals(true)
    const listed = client(times)
    expect(await listed.api.leagueTimes('ven/1', 'fld/1')).deep.equals({
      ...times,
      leagues: [cleaned],
      asked: undefined
    })
    const asked = {
      leagueId: 'lea/1',
      name: 'Demo League',
      imageUrl: null,
      owner: true
    }
    const named = client({ ...times, asked })
    expect(
      (await named.api.leagueTimes('ven/1', 'fld/1', 'lea/1')).asked
    ).deep.equals(asked)
    const unknown = client({ ...times, asked: null })
    expect(
      (await unknown.api.leagueTimes('ven/1', 'fld/1', 'lea/9')).asked
    ).equals(null)
    expect(
      [...listed.calls, ...named.calls, ...unknown.calls].map(call => [
        call.method,
        call.url
      ])
    ).deep.equals([
      ['GET', '/api/v1/venues/ven%2F1/fields/fld%2F1/league-times'],
      [
        'GET',
        '/api/v1/venues/ven%2F1/fields/fld%2F1/league-times?leagueId=lea%2F1'
      ],
      [
        'GET',
        '/api/v1/venues/ven%2F1/fields/fld%2F1/league-times?leagueId=lea%2F9'
      ]
    ])
    await assertRejects(
      client({
        ...times,
        viewerLeagues: [{ leagueId: 'lea/2' }]
      }).api.leagueTimes('ven/1', 'fld/1')
    )
  })
})

async function assertRejects(promise: Promise<unknown>): Promise<void> {
  let failed = false
  await promise.catch(() => {
    failed = true
  })
  expect(failed, 'a malformed answer is refused').equals(true)
}

describe('a league’s venues in the list', () => {
  it('are asked for by the league, and told from the rest; an older server tells none', async () => {
    const { league: _league, ...older } = summary
    const { api, calls } = client({
      items: [{ ...summary, league: true }, older]
    })
    const items = await api.venues({ query: ' Park ', leagueIds: ['lea a'] })
    expect(items.map(item => item.league)).deep.equals([true, false])
    expect(calls[0].url).equals('/api/v1/venues?query=Park&league=lea+a')
  })
})
