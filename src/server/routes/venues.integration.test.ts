import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { openAllDay } from '../../common/fieldAvailability'
import type { LeagueTimes } from '../../common/leagueTimesSummary'
import { userIdOfGumbo } from '../../common/userId'
import type { VenueDetail, VenueSummary } from '../../common/venues'
import { accountTestPicture } from '../../test/accountHarness'
import {
  EXAMPLE_PARK,
  googlePlacesStub,
  MORE_PARKS
} from '../../test/googlePlacesStub'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import { afterCommitsSettled } from '../db/atomic'
import { googlePlaces } from '../location/googlePlaces'
import { CLAIM_WAIT_MS } from '../venues/ownership'
import { distanceKm } from '../venues/venues'

const WEEK = CLAIM_WAIT_MS

describe('venue routes', function () {
  this.timeout(120000)
  let stub: Awaited<ReturnType<typeof googlePlacesStub>>
  let f: GroupFixture
  const json = async <T>(response: Response, status = 200): Promise<T> => {
    const text = await response.text()
    expect(response.status, text).equals(status)
    return JSON.parse(text) as T
  }
  const claim = async (
    user = 101,
    leagueId = f.leagueA
  ): Promise<VenueDetail> =>
    await json<VenueDetail>(
      await f.h.request(
        'POST',
        '/venues',
        { placeId: `google:${EXAMPLE_PARK.id}`, leagueId },
        user
      ),
      201
    )
  const list = async (search: string, user = 101): Promise<VenueSummary[]> =>
    (
      await json<{ items: VenueSummary[] }>(
        await f.h.request('GET', `/venues${search}`, undefined, user)
      )
    ).items
  beforeEach(async () => {
    stub = await googlePlacesStub()
    f = await groupFixture(
      undefined,
      undefined,
      undefined,
      googlePlaces({ apiKey: 'placeholder-key', baseUrl: stub.baseUrl }),
      {},
      { googleMapsApiKey: 'placeholder-browser-key' }
    )
  })
  afterEach(async () => {
    await f?.h.close()
    await stub?.close()
  })

  it('reads a Google place, claims it into the registry, and then reads the registry’s', async () => {
    const place = (
      await json<{ items: VenueDetail[] }>(
        await f.h.request('GET', `/venues?place=${EXAMPLE_PARK.id}`)
      )
    ).items[0]
    expect(place).include({
      id: null,
      placeId: EXAMPLE_PARK.id,
      name: EXAMPLE_PARK.name,
      timezone: 'America/New_York'
    })
    expect(place.rights.canClaim).equals(true)
    expect(place.rights.claimLeagues).deep.equals([
      { id: f.leagueA, name: 'Demo League A' }
    ])
    // The map is the point and Google's browser key, plus the tile address
    // that installed builds from before Google's maps still require.
    expect(place.map).deep.equals({
      latitude: EXAMPLE_PARK.location.latitude,
      longitude: EXAMPLE_PARK.location.longitude,
      tileUrl:
        process.env.TS_EVENT_MAP_TILES ??
        'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      googleMapsApiKey: 'placeholder-browser-key'
    })
    // A place Google doesn't know is no item.
    expect(
      (
        await json<{ items: VenueDetail[] }>(
          await f.h.request('GET', '/venues?place=nope-place', undefined, 101)
        )
      ).items
    ).deep.equals([])
    const venue = await claim()
    expect(venue.id).matches(/^ven_/)
    // A venue comes into the registry with its sizeless Main field.
    expect(venue.fields.map(field => [field.name, field.sizes])).deep.equals([
      ['Main field', []]
    ])
    // A registry venue's map carries the tile address as well.
    expect((venue.map as { tileUrl?: unknown }).tileUrl).a('string')
    expect(venue).include({
      name: EXAMPLE_PARK.name,
      address: EXAMPLE_PARK.address,
      timezone: 'America/New_York',
      sizeSwitchMinutes: 0
    })
    expect(venue.owners).deep.equals([])
    expect(venue.claims.map(c => [c.kind, c.status, c.leagueName])).deep.equals(
      [['claim', 'pending', 'Demo League A']]
    )
    expect(venue.rights.canEdit).equals(true)
    const again = (
      await json<{ items: VenueDetail[] }>(
        await f.h.request('GET', `/venues?place=google:${EXAMPLE_PARK.id}`)
      )
    ).items[0]
    expect(again.id).equals(venue.id)
    // A second league is turned away while the first claim waits.
    const blocked = await f.h.request(
      'POST',
      '/venues',
      { placeId: EXAMPLE_PARK.id, leagueId: f.leagueB },
      102
    )
    expect(blocked.status).equals(409)
    expect(
      (
        await json<VenueDetail>(
          await f.h.request('GET', `/venues/${venue.id!}`, undefined, 102)
        )
      ).rights.claimBlocked
    ).includes('ask to co-own')
  })

  it('refuses a claim for a league the person does not run, and bad bodies', async () => {
    expect(
      (
        await f.h.request(
          'POST',
          '/venues',
          { placeId: EXAMPLE_PARK.id, leagueId: f.leagueA },
          102
        )
      ).status
    ).equals(403)
    expect(
      (
        await f.h.request('POST', '/venues', {
          placeId: EXAMPLE_PARK.id,
          leagueId: 'lea_missing'
        })
      ).status
    ).equals(404)
    expect((await f.h.request('POST', '/venues', 'park')).status).equals(400)
    expect(
      (await f.h.request('POST', '/venues', { leagueId: f.leagueA })).status
    ).equals(400)
    expect(
      (await f.h.request('POST', '/venues', { placeId: EXAMPLE_PARK.id }))
        .status
    ).equals(400)
    expect(
      (await f.h.request('GET', '/venues', undefined, null)).status
    ).equals(401)
    expect((await f.h.request('GET', '/venues/ven_missing')).status).equals(404)
  })

  it('lists the person’s venues first, then claimed ones nearest first, then Google’s places', async () => {
    const venue = await claim()
    f.advance(WEEK)
    // A second claimed venue farther away, and an unclaimed one.
    for (const [id, place, latitude, claimed] of [
      ['ven_far', 'place-far', 41.5, true],
      ['ven_free', 'place-free', 40.03, false]
    ] as const) {
      await f.h.db
        .insertInto('venues')
        .values({
          id,
          google_place_id: place,
          name: `Example Park ${id === 'ven_far' ? 'Far' : 'Free'}`,
          latitude,
          longitude: -75.2,
          timezone: 'America/New_York'
        })
        .execute()
      if (claimed)
        await f.h.db
          .insertInto('venue_claims')
          .values({
            id: `vcl_${id}`,
            venue_id: id,
            league_id: f.leagueB,
            kind: 'claim',
            requested_by: (
              await f.h.db
                .selectFrom('users')
                .select('id')
                .where('is_admin', '=', true)
                .executeTakeFirstOrThrow()
            ).id,
            status: 'approved',
            requested_at: new Date(),
            approves_at: new Date(Date.now() + WEEK),
            decided_at: new Date()
          })
          .execute()
    }
    const nearby = await list('?near=40,-75.2')
    expect(nearby.map(item => item.id)).deep.equals([venue.id, 'ven_far'])
    expect(nearby.map(item => item.group)).deep.equals(['yours', 'claimed'])
    expect(nearby[0].owners.map(owner => owner.name)).deep.equals([
      'Demo League A'
    ])
    expect(nearby[1].distanceKm).equals(
      Math.round(
        distanceKm(
          { latitude: 40, longitude: -75.2 },
          { latitude: 41.5, longitude: -75.2 }
        ) * 10
      ) / 10
    )
    // To user 102, whose league owns the far one, that one leads.
    expect((await list('', 102)).map(item => item.id)).deep.equals([
      'ven_far',
      venue.id
    ])
    const searched = await list('?query=Example%20Park')
    // The registry's three, then Google's other eleven parks.
    expect(searched.map(item => item.id ?? item.placeId)).deep.equals([
      venue.id,
      'ven_far',
      'ven_free',
      ...MORE_PARKS.map(name => name.toLowerCase().replace(' ', '-'))
    ])
    expect(searched.slice(3).map(item => item.name)).deep.equals(MORE_PARKS)
    // The search finds Example Park at Google too, but lists it once.
    expect(searched.filter(item => item.placeId === EXAMPLE_PARK.id)).length(1)
    const asked = stub.calls.filter(
      call => call.path === '/v1/places:searchText'
    )
    expect(asked.at(-1)!.body).deep.equals({
      textQuery: 'Example Park',
      languageCode: 'en',
      pageSize: 20
    })
    // From a point, Google is asked for places near it.
    expect(await list('?query=Example%20Park&near=40,-75.2')).length(14)
    expect(stub.calls.at(-1)!.body).deep.equals({
      textQuery: 'Example Park',
      languageCode: 'en',
      pageSize: 20,
      locationBias: {
        circle: { center: { latitude: 40, longitude: -75.2 }, radius: 50000 }
      }
    })
    const harbor = await list('?query=Harbor')
    expect(
      harbor.map(item => [item.id, item.placeId, item.claimed])
    ).deep.equals([[null, 'harbor-field', false]])
    expect(
      (await list(`?league=${f.leagueB}`)).map(item => item.id)
    ).deep.equals(['ven_far'])
    // When Google is down the registry still answers.
    stub.controls.fail = true
    expect(
      (await list('?query=Example%20Park')).map(item => item.id)
    ).deep.equals([venue.id, 'ven_far', 'ven_free'])
    for (const bad of [
      '?near=40',
      '?near=north',
      '?near=91,0',
      `?place=${EXAMPLE_PARK.id}&query=x`,
      '?query=a&query=b'
    ])
      expect((await f.h.request('GET', `/venues${bad}`)).status, bad).equals(
        400
      )
  })

  it('lists one league’s venues, those it claims and those it uses, alone or leading a search', async () => {
    const claimed = await claim()
    for (const [id, name] of [
      ['ven_used', 'Used Park'],
      ['ven_other', 'Other Park'],
      ['ven_free', 'Free Park']
    ])
      await f.h.db
        .insertInto('venues')
        .values({
          id,
          google_place_id: `place-${id}`,
          name,
          latitude: 40,
          longitude: -75,
          timezone: 'America/New_York'
        })
        .execute()
    await f.h.db
      .insertInto('venue_fields')
      .values({
        id: 'fld_used',
        venue_id: 'ven_used',
        name: 'Field 1',
        sizes: ['46/60']
      })
      .execute()
    const now = f.clock.now()
    await f.h.db
      .insertInto('venue_claims')
      .values({
        id: 'vcl_other',
        venue_id: 'ven_other',
        league_id: f.leagueB,
        kind: 'claim',
        requested_by: userIdOfGumbo(102),
        status: 'approved',
        requested_at: now,
        approves_at: new Date(now.getTime() + WEEK),
        decided_at: now
      })
      .execute()
    await f.h.db
      .insertInto('league_schedule_setups')
      .values({ league_id: f.leagueA, added_field_ids: ['fld_used'] })
      .execute()
    const told = async (
      query: string,
      user = 101
    ): Promise<Array<[string, boolean, string]>> =>
      (await list(`?league=${f.leagueA}${query}`, user))
        .filter(item => item.id != null)
        .map(item => [item.name, item.league, item.group])
    expect(await told('')).deep.equals([
      [claimed.name, true, 'yours'],
      ['Used Park', true, 'unclaimed']
    ])
    expect(await told('&query=Park')).deep.equals([
      [claimed.name, true, 'yours'],
      ['Used Park', true, 'unclaimed'],
      ['Other Park', false, 'claimed'],
      ['Free Park', false, 'unclaimed']
    ])
    // What a league uses is its administrators' to know.
    expect(await told('', 102)).deep.equals([[claimed.name, true, 'unclaimed']])
    // With no league asked for, no venue is one's.
    expect((await list('?query=Park')).some(item => item.league)).equals(false)
  })

  it('runs a claim through co-ownership, decisions, leaving and removal', async () => {
    const venue = await claim()
    const id = venue.id!
    f.advance(WEEK)
    // Reading the venue settles the claim that matured.
    const owned = await json<VenueDetail>(
      await f.h.request('GET', `/venues/${id}`)
    )
    expect(owned.owners.map(owner => owner.name)).deep.equals(['Demo League A'])
    const requested = await json<VenueDetail>(
      await f.h.request(
        'POST',
        `/venues/${id}/claims`,
        { leagueId: f.leagueB },
        102
      ),
      201
    )
    const request = requested.claims.find(c => c.leagueId === f.leagueB)!
    expect(request.kind).equals('coOwner')
    expect(
      (await json<VenueDetail>(await f.h.request('GET', `/venues/${id}`)))
        .rights.decidableClaimIds
    ).deep.equals([request.id])
    expect(
      (
        await f.h.request(
          'POST',
          `/venues/${id}/claims/${request.id}/decisions`,
          { decision: 'maybe' }
        )
      ).status
    ).equals(400)
    const declined = await json<VenueDetail>(
      await f.h.request(
        'POST',
        `/venues/${id}/claims/${request.id}/decisions`,
        {
          decision: 'reject'
        }
      )
    )
    expect(declined.claims.map(c => c.leagueId)).deep.equals([f.leagueA])
    const second = await json<VenueDetail>(
      await f.h.request(
        'POST',
        `/venues/${id}/claims`,
        { leagueId: f.leagueB },
        102
      ),
      201
    )
    const secondId = second.claims.find(c => c.leagueId === f.leagueB)!.id
    const approved = await json<VenueDetail>(
      await f.h.request(
        'POST',
        `/venues/${id}/claims/${secondId}/decisions`,
        { decision: 'approve' },
        105
      )
    )
    expect(approved.owners.map(owner => owner.name)).deep.equals([
      'Demo League A',
      'Demo League B'
    ])
    const leagueAClaim = approved.owners[0].claimId
    const left = await json<VenueDetail>(
      await f.h.request('DELETE', `/venues/${id}/claims/${leagueAClaim}`)
    )
    expect(left.owners.map(owner => owner.name)).deep.equals(['Demo League B'])
    expect(
      (
        await f.h.request(
          'DELETE',
          `/venues/${id}/claims/${secondId}`,
          undefined,
          104
        )
      ).status
    ).equals(403)
    const removed = await json<VenueDetail>(
      await f.h.request(
        'DELETE',
        `/venues/${id}/claims/${secondId}`,
        undefined,
        105
      )
    )
    expect(removed.owners).deep.equals([])
    expect(removed.rights.canClaim).equals(false) // 105 runs no league
    expect(
      (await json<VenueDetail>(await f.h.request('GET', `/venues/${id}`)))
        .rights.canClaim
    ).equals(true)
    expect(
      (await f.h.request('POST', `/venues/${id}/claims`, 'league')).status
    ).equals(400)
  })

  it('deletes the photo a new venue or field photo replaces', async () => {
    const venue = await claim()
    const id = venue.id!
    const held = async (prefix: string | null): Promise<boolean[]> => {
      // A replaced picture is let go behind the answer.
      await afterCommitsSettled()
      return [640, 1280].map(size =>
        f.h.objects.has(`/${f.h.space.bucket}/${prefix}-${size}.png`)
      )
    }
    const venuePhoto = async (): Promise<string | null> =>
      (
        await f.h.db
          .selectFrom('venues')
          .select('photo_path')
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
      ).photo_path
    await json<VenueDetail>(
      await f.h.request('PUT', `/venues/${id}`, { photo: accountTestPicture })
    )
    const first = await venuePhoto()
    expect(await held(first)).deep.equals([true, true])
    await json<VenueDetail>(
      await f.h.request('PUT', `/venues/${id}`, { photo: accountTestPicture })
    )
    expect(await venuePhoto()).not.equals(first)
    expect(await held(first)).deep.equals([false, false])
    expect(await held(await venuePhoto())).deep.equals([true, true])

    const field = (
      await json<VenueDetail>(
        await f.h.request('POST', `/venues/${id}/fields`, {
          name: 'Field 1',
          sizes: ['50/70'],
          photo: accountTestPicture
        }),
        201
      )
    ).fields[0]
    const fieldPhoto = async (): Promise<string | null> =>
      (
        await f.h.db
          .selectFrom('venue_fields')
          .select('photo_path')
          .where('id', '=', field.id)
          .executeTakeFirstOrThrow()
      ).photo_path
    const shot = await fieldPhoto()
    await json<VenueDetail>(
      await f.h.request('PUT', `/venues/${id}/fields/${field.id}`, {
        photo: accountTestPicture
      })
    )
    expect(await fieldPhoto()).not.equals(shot)
    expect(await held(shot)).deep.equals([false, false])
    expect(await held(await fieldPhoto())).deep.equals([true, true])
  })

  it('releases the photo it uploaded when the editor is refused once it is stored', async () => {
    const venue = await claim()
    const id = venue.id!
    const field = (
      await json<VenueDetail>(
        await f.h.request('POST', `/venues/${id}/fields`, {
          name: 'Field 1',
          sizes: ['50/70']
        }),
        201
      )
    ).fields[0]
    const roles = await f.h.db
      .selectFrom('scope_roles')
      .selectAll()
      .where('user_id', '=', userIdOfGumbo(101))
      .execute()
    expect(roles).not.deep.equals([])
    const writes = [
      ['PUT', `/venues/${id}`, { photo: accountTestPicture }],
      [
        'POST',
        `/venues/${id}/fields`,
        { name: 'Field 2', sizes: ['50/70'], photo: accountTestPicture }
      ],
      ['PUT', `/venues/${id}/fields/${field.id}`, { photo: accountTestPicture }]
    ] as const
    for (const [method, route, body] of writes) {
      const before = new Set(f.h.objects.keys())
      // The league stops running the venue while its photo is uploaded:
      // the write, checked again in its transaction, is refused.
      f.h.controls.beforePut = async () => {
        await f.h.db
          .deleteFrom('scope_roles')
          .where('user_id', '=', userIdOfGumbo(101))
          .execute()
      }
      const refused = await f.h.request(method, route, body)
      expect(refused.status, await refused.text()).equals(403)
      expect(f.h.controls.beforePut).equals(undefined)
      await afterCommitsSettled()
      // Every size it uploaded is gone.
      expect(
        [...f.h.objects.keys()].filter(key => !before.has(key))
      ).deep.equals([])
      await f.h.db.insertInto('scope_roles').values(roles).execute()
    }
    const photos = await f.h.db
      .selectFrom('venue_fields')
      .select(['name', 'photo_path'])
      .where('venue_id', '=', id)
      .where('id', '=', field.id)
      .execute()
    expect(photos).deep.equals([{ name: 'Field 1', photo_path: null }])
  })

  it('edits a venue and its fields for an owner, softly deletes a field, and stores photos wide', async () => {
    const venue = await claim()
    const id = venue.id!
    expect(
      (
        await f.h.request(
          'PUT',
          `/venues/${id}`,
          { sizeSwitchMinutes: 30 },
          102
        )
      ).status
    ).equals(403)
    const edited = await json<VenueDetail>(
      await f.h.request('PUT', `/venues/${id}`, {
        name: 'Example Park North',
        sizeSwitchMinutes: 30,
        defaultHours: [
          { weekday: 6, start: '08:00', end: '18:00' },
          { weekday: 2, start: '17:00', end: '21:00' }
        ],
        defaultBlackouts: ['2027-07-04'],
        photo: accountTestPicture
      })
    )
    expect(edited).include({
      name: 'Example Park North',
      sizeSwitchMinutes: 30
    })
    expect(edited.defaultHours.map(h => h.weekday)).deep.equals([2, 6])
    expect(edited.defaultBlackouts).deep.equals(['2027-07-04'])
    expect(edited.photoUrl).includes('-640.png')
    expect(edited.photoLargeUrl).includes('-1280.png')
    for (const bad of [
      { sizeSwitchMinutes: 241 },
      { defaultHours: [{ weekday: 6, start: '08:03', end: '18:00' }] },
      { defaultBlackouts: ['2027-02-30'] },
      { name: '' }
    ])
      expect(
        (await f.h.request('PUT', `/venues/${id}`, bad)).status,
        JSON.stringify(bad)
      ).equals(400)
    expect(
      (
        await f.h.request('PUT', `/venues/${id}`, {
          photo: { contentType: 'image/gif', base64: 'AAAA' }
        })
      ).status
    ).equals(415)
    const withField = await json<VenueDetail>(
      await f.h.request('POST', `/venues/${id}/fields`, {
        name: 'Field 1',
        sizes: ['50/70', '46/60'],
        pin: { latitude: 40.021, longitude: -75.221 },
        startsOn: '2026-10-01',
        endsOn: '2027-09-30',
        photo: accountTestPicture
      }),
      201
    )
    const field = withField.fields[0]
    expect(field).include({ name: 'Field 1', startsOn: '2026-10-01' })
    expect(field.sizes).deep.equals(['46/60', '50/70'])
    expect(field.hours).equals(null)
    expect(field.photoUrl).includes('-640.png')
    for (const bad of [
      { name: 'Field 2' },
      { name: 'Field 2', sizes: ['70/100'] },
      { name: 'Field 2', sizes: ['50/70'], pin: { latitude: 40 } },
      {
        name: 'Field 2',
        sizes: ['50/70'],
        startsOn: '2027-09-30',
        endsOn: '2026-10-01'
      },
      { sizes: ['50/70'] }
    ])
      expect(
        (await f.h.request('POST', `/venues/${id}/fields`, bad)).status,
        JSON.stringify(bad)
      ).equals(400)
    const changed = await json<VenueDetail>(
      await f.h.request('PUT', `/venues/${id}/fields/${field.id}`, {
        hours: [{ weekday: 6, start: '08:00', end: '22:00' }],
        blackouts: ['2027-04-17'],
        pin: null,
        photo: accountTestPicture
      })
    )
    expect(changed.fields[0].hours).deep.equals([
      { weekday: 6, start: '08:00', end: '22:00' }
    ])
    expect(changed.fields[0].pin).equals(null)
    expect(changed.fields[0].blackouts).deep.equals(['2027-04-17'])
    const unchanged = await json<VenueDetail>(
      await f.h.request('PUT', `/venues/${id}/fields/${field.id}`, {})
    )
    expect(unchanged.fields[0].hours).deep.equals(changed.fields[0].hours)
    expect(
      (
        await f.h.request('PUT', `/venues/${id}/fields/fld_missing`, {
          name: 'x'
        })
      ).status
    ).equals(404)
    expect(
      (
        await f.h.request(
          'DELETE',
          `/venues/${id}/fields/${field.id}`,
          undefined,
          102
        )
      ).status
    ).equals(403)
    const deleted = await json<VenueDetail>(
      await f.h.request('DELETE', `/venues/${id}/fields/${field.id}`)
    )
    // The venue's Main field is left.
    expect(deleted.fields.map(each => each.name)).deep.equals(['Main field'])
    const kept = await f.h.db
      .selectFrom('venue_fields')
      .select(['id', 'deleted_at'])
      .where('id', '=', field.id)
      .executeTakeFirstOrThrow()
    expect(kept.id).equals(field.id)
    expect(kept.deleted_at).not.equals(null)
    const practice = await json<VenueDetail>(
      await f.h.request('POST', `/venues/${id}/fields`, {
        name: 'Practice area',
        sizes: []
      }),
      201
    )
    const area = (detail: VenueDetail): VenueDetail['fields'][number] =>
      detail.fields.find(each => each.name === 'Practice area')!
    expect(practice.fields.map(each => each.name)).deep.equals([
      'Main field',
      'Practice area'
    ])
    expect(area(practice).sizes).deep.equals([])
    const resized = await json<VenueDetail>(
      await f.h.request('PUT', `/venues/${id}/fields/${area(practice).id}`, {
        sizes: ['50/70']
      })
    )
    expect(area(resized).sizes).deep.equals(['50/70'])
    const cleared = await json<VenueDetail>(
      await f.h.request('PUT', `/venues/${id}/fields/${area(practice).id}`, {
        sizes: []
      })
    )
    expect(area(cleared).sizes).deep.equals([])
    expect(
      (await f.h.request('DELETE', `/venues/${id}/fields/${field.id}`)).status
    ).equals(404)
  })

  describe('every league’s times for a field', () => {
    const DATED = [
      {
        from: '2027-03-01',
        until: '2027-06-30',
        hours: [{ weekday: 2, start: '17:00', end: '20:00' }]
      }
    ]
    const timesOf = async (
      path: string,
      user: number | null = 104
    ): Promise<LeagueTimes> =>
      await json<LeagueTimes>(
        await f.h.request('GET', `${path}/league-times`, undefined, user)
      )
    /** A league's times for a field, stored as its admins save them. */
    const keep = async (
      leagueId: string,
      fieldId: string,
      windows: unknown
    ): Promise<void> => {
      await f.h.db
        .insertInto('league_field_windows')
        .values({
          league_id: leagueId,
          field_id: fieldId,
          windows: windows == null ? null : JSON.stringify(windows),
          blackouts: ['2027-04-17'],
          timed_blackouts: '[]'
        })
        .execute()
    }
    /** A venue owned by league A, with Field 1 beside its Main field. */
    const owned = async (): Promise<{
      id: string
      main: string
      field: string
    }> => {
      const venue = await claim()
      const id = venue.id!
      // League A's claim counts once its seven days pass.
      f.advance(WEEK)
      const added = await json<VenueDetail>(
        await f.h.request('POST', `/venues/${id}/fields`, {
          name: 'Field 1',
          sizes: []
        }),
        201
      )
      return {
        id,
        main: venue.fields[0].id,
        field: added.fields.find(each => each.name === 'Field 1')!.id
      }
    }

    it('answers each league with times, owners first with their pictures, and the viewer’s leagues with none, to anyone signed in', async () => {
      const { id, main, field } = await owned()
      await f.h.db
        .insertInto('leagues')
        .values([
          { id: 'lea_valley', name: 'Demo League C' },
          { id: 'lea_ridge', name: 'Demo League D' }
        ])
        .execute()
      // League B's admin runs league D too, which has no times here.
      await f.h.db
        .insertInto('scope_roles')
        .values({
          id: 'scr_ridge',
          user_id: userIdOfGumbo(102),
          scope_type: 'league',
          scope_id: 'lea_ridge',
          role: 'admin',
          granted_by: userIdOfGumbo(102)
        })
        .execute()
      await f.h.db
        .updateTable('leagues')
        .set({ logo_path: 'fixtures/demo-league-a' })
        .where('id', '=', f.leagueA)
        .execute()
      await keep('lea_valley', field, [])
      await keep(f.leagueB, field, DATED)
      await keep(f.leagueA, field, null)
      // Another field's times are not this field's.
      await keep('lea_ridge', main, DATED)
      const path = `/venues/${id}/fields/${field}`
      // Someone who runs no league reads every league's times.
      const read = await timesOf(path)
      expect(read).include({
        fieldName: 'Field 1',
        venueName: EXAMPLE_PARK.name,
        byVenue: false
      })
      // Nobody gave the field or its venue windows: open all day.
      expect(read.fieldWindows).deep.equals(openAllDay())
      expect('asked' in read).equals(false)
      expect(
        read.leagues.map(league => [league.name, league.owner, league.canEdit])
      ).deep.equals([
        ['Demo League A', true, false],
        ['Demo League B', false, false],
        ['Demo League C', false, false]
      ])
      const [a, b, valley] = read.leagues
      expect(
        new URL(a.imageUrl!).pathname.endsWith('/fixtures/demo-league-a-96.png')
      ).equals(true)
      expect([b.imageUrl, valley.imageUrl]).deep.equals([null, null])
      expect(a).include({ leagueId: f.leagueA, windows: null })
      expect(b).deep.include({
        leagueId: f.leagueB,
        windows: DATED,
        blackouts: ['2027-04-17'],
        timedBlackouts: []
      })
      expect(valley.windows).deep.equals([])
      expect(read.viewerLeagues).deep.equals([])
      // Each admin may change their own league's, and is offered the leagues
      // they run with none.
      const asA = await timesOf(path, 101)
      expect(asA.leagues.map(league => league.canEdit)).deep.equals([
        true,
        false,
        false
      ])
      expect(asA.viewerLeagues).deep.equals([])
      const asB = await timesOf(path, 102)
      expect(asB.leagues.map(league => league.canEdit)).deep.equals([
        false,
        true,
        false
      ])
      expect(asB.viewerLeagues).deep.equals([
        { leagueId: 'lea_ridge', name: 'Demo League D', owner: false }
      ])
      // A site administrator runs none of them.
      const asSite = await timesOf(path, 105)
      expect(asSite.leagues.map(league => league.canEdit)).deep.equals([
        false,
        false,
        false
      ])
      expect(asSite.viewerLeagues).deep.equals([])
      // An owner with no times is offered its own, marked as the owner.
      await f.h.db
        .deleteFrom('league_field_windows')
        .where('league_id', '=', f.leagueA)
        .execute()
      expect((await timesOf(path, 101)).viewerLeagues).deep.equals([
        { leagueId: f.leagueA, name: 'Demo League A', owner: true }
      ])
      expect(
        (await f.h.request('GET', `${path}/league-times`, undefined, null))
          .status
      ).equals(401)
    })

    it('answers the league a screen asks about, in neither list, null for none, and refuses a field gone or elsewhere', async () => {
      const { id, field } = await owned()
      const path = `/venues/${id}/fields/${field}`
      // Neither league has times, and the reader runs neither.
      const asked = async (leagueId: string): Promise<unknown> =>
        (
          await json<LeagueTimes>(
            await f.h.request(
              'GET',
              `${path}/league-times?leagueId=${encodeURIComponent(leagueId)}`,
              undefined,
              104
            )
          )
        ).asked
      expect(await asked(f.leagueA)).deep.equals({
        leagueId: f.leagueA,
        name: 'Demo League A',
        imageUrl: null,
        owner: true
      })
      expect(await asked(f.leagueB)).deep.equals({
        leagueId: f.leagueB,
        name: 'Demo League B',
        imageUrl: null,
        owner: false
      })
      expect(await asked('lea_missing')).equals(null)
      // A field on another venue is not this venue's.
      await f.h.db
        .insertInto('venues')
        .values({
          id: 'ven_elsewhere',
          google_place_id: 'place-elsewhere',
          name: 'Demo Park Elsewhere',
          latitude: 40,
          longitude: -75,
          timezone: 'America/New_York'
        })
        .execute()
      expect(
        (
          await f.h.request(
            'GET',
            `/venues/ven_elsewhere/fields/${field}/league-times`,
            undefined,
            104
          )
        ).status
      ).equals(404)
      await json(
        await f.h.request(
          'DELETE',
          `/venues/${id}/fields/${field}`,
          undefined,
          101
        )
      )
      expect(
        (await f.h.request('GET', `${path}/league-times`, undefined, 104))
          .status
      ).equals(404)
    })

    it('names the field by its venue only while it is the venue’s only field, still Main field', async () => {
      const venue = await claim()
      const id = venue.id!
      const path = `/venues/${id}/fields/${venue.fields[0].id}`
      expect(await timesOf(path)).include({
        fieldName: 'Main field',
        byVenue: true
      })
      f.advance(WEEK)
      await json(await f.h.request('PUT', path, { name: 'North diamond' }))
      expect(await timesOf(path)).include({
        fieldName: 'North diamond',
        byVenue: false
      })
      await json(await f.h.request('PUT', path, { name: 'Main field' }))
      expect((await timesOf(path)).byVenue).equals(true)
      await json(
        await f.h.request('POST', `/venues/${id}/fields`, {
          name: 'Field 1',
          sizes: []
        }),
        201
      )
      expect((await timesOf(path)).byVenue).equals(false)
    })
  })
})

describe('a venue’s Main field', function () {
  this.timeout(120000)
  let stub: Awaited<ReturnType<typeof googlePlacesStub>>
  let f: GroupFixture
  const json = async <T>(response: Response, status = 200): Promise<T> => {
    const text = await response.text()
    expect(response.status, text).equals(status)
    return JSON.parse(text) as T
  }
  beforeEach(async () => {
    stub = await googlePlacesStub()
    f = await groupFixture(
      undefined,
      undefined,
      undefined,
      googlePlaces({ apiKey: 'placeholder-key', baseUrl: stub.baseUrl })
    )
  })
  afterEach(async () => {
    await f?.h.close()
    await stub?.close()
  })

  it('keeps its name until a claim counts and its id through a rename, and is never deleted while it is the last field', async () => {
    const venue = await json<VenueDetail>(
      await f.h.request('POST', '/venues', {
        placeId: EXAMPLE_PARK.id,
        leagueId: f.leagueA
      }),
      201
    )
    const id = venue.id!
    const [main] = venue.fields
    expect(main).include({ name: 'Main field' })
    expect(main.sizes).deep.equals([])
    const fieldPath = `/venues/${id}/fields/${main.id}`

    // The last field stays.
    const last = await f.h.request('DELETE', fieldPath)
    expect(last.status).equals(409)
    expect(await last.text()).includes(
      'A venue needs at least one field. Add another field before deleting this one.'
    )
    expect(
      (await json<VenueDetail>(await f.h.request('GET', `/venues/${id}`)))
        .fields
    ).deep.equals(venue.fields)

    // While the claim is pending nobody renames it, a site administrator
    // included, but its sizes can be set.
    for (const user of [101, 105]) {
      const renamed = await f.h.request(
        'PUT',
        fieldPath,
        { name: 'North diamond' },
        user
      )
      expect(renamed.status, `as ${user}`).equals(409)
      expect(await renamed.text()).includes(
        'Main field can be renamed once this venue is claimed.'
      )
    }
    const sized = await json<VenueDetail>(
      await f.h.request('PUT', fieldPath, {
        name: 'Main field',
        sizes: ['50/70']
      })
    )
    expect(
      sized.fields.map(each => [each.id, each.name, each.sizes])
    ).deep.equals([[main.id, 'Main field', ['50/70']]])

    // Once the claim's seven days pass it counts, and the owner renames it.
    f.advance(WEEK)
    await json<VenueDetail>(
      await f.h.request('PUT', fieldPath, { name: 'North diamond' })
    )
    const read = await json<VenueDetail>(
      await f.h.request('GET', `/venues/${id}`)
    )
    expect(read.fields.map(each => [each.id, each.name])).deep.equals([
      [main.id, 'North diamond']
    ])

    // With a second field, the first can go.
    const added = await json<VenueDetail>(
      await f.h.request('POST', `/venues/${id}/fields`, {
        name: 'South diamond',
        sizes: []
      }),
      201
    )
    expect(added.fields.map(each => each.name)).deep.equals([
      'North diamond',
      'South diamond'
    ])
    const left = await json<VenueDetail>(await f.h.request('DELETE', fieldPath))
    expect(left.fields.map(each => each.name)).deep.equals(['South diamond'])
  })
})

describe('a league’s use of a Google place', function () {
  this.timeout(120000)
  let stub: Awaited<ReturnType<typeof googlePlacesStub>>
  let f: GroupFixture
  const usePlace = async (
    user = 101,
    leagueId = f.leagueA,
    placeId = EXAMPLE_PARK.id
  ): Promise<Response> =>
    await f.h.request(
      'PUT',
      `/leagues/${leagueId}/places/${placeId}/use`,
      undefined,
      user
    )
  const used = async (
    response: Response
  ): Promise<{ venueId: string; fieldId: string }> => {
    const body = await response.text()
    expect(response.status, body).equals(200)
    return JSON.parse(body) as { venueId: string; fieldId: string }
  }
  /** The fields a league has added to its own, none with no setup. */
  const added = async (leagueId = f.leagueA): Promise<string[]> =>
    (
      await f.h.db
        .selectFrom('league_schedule_setups')
        .select('added_field_ids')
        .where('league_id', '=', leagueId)
        .executeTakeFirst()
    )?.added_field_ids ?? []
  const venues = async (): Promise<Array<{ id: string }>> =>
    await f.h.db.selectFrom('venues').select('id').execute()
  const liveFields = async (): Promise<Array<{ id: string; name: string }>> =>
    await f.h.db
      .selectFrom('venue_fields')
      .select(['id', 'name'])
      .where('deleted_at', 'is', null)
      .orderBy('name')
      .execute()
  const claims = async (): Promise<string[]> =>
    (await f.h.db.selectFrom('venue_claims').select('league_id').execute()).map(
      row => row.league_id
    )
  /** The registry's own venue for the place, with these fields. */
  const register = async (
    fields: Array<[id: string, name: string]>
  ): Promise<void> => {
    await f.h.db
      .insertInto('venues')
      .values({
        id: 'ven_known',
        google_place_id: EXAMPLE_PARK.id,
        name: EXAMPLE_PARK.name,
        latitude: EXAMPLE_PARK.location.latitude,
        longitude: EXAMPLE_PARK.location.longitude,
        timezone: 'America/New_York'
      })
      .execute()
    for (const [id, name] of fields)
      await f.h.db
        .insertInto('venue_fields')
        .values({ id, venue_id: 'ven_known', name, sizes: [] })
        .execute()
  }
  beforeEach(async () => {
    stub = await googlePlacesStub()
    f = await groupFixture(
      undefined,
      undefined,
      undefined,
      googlePlaces({ apiKey: 'placeholder-key', baseUrl: stub.baseUrl })
    )
  })
  afterEach(async () => {
    await f?.h.close()
    await stub?.close()
  })

  it('registers the place with its Main field and no claim, lists the field once, and is turned off with the venue kept', async () => {
    const read = async (): Promise<VenueDetail> =>
      (
        (await (
          await f.h.request('GET', `/venues?place=${EXAMPLE_PARK.id}`)
        ).json()) as { items: VenueDetail[] }
      ).items[0]
    const before = await read()
    expect(before.id).equals(null)
    expect(before.uses).deep.equals([
      { leagueId: f.leagueA, leagueName: 'Demo League A', fieldIds: [] }
    ])
    const first = await used(await usePlace())
    expect(await venues()).deep.equals([{ id: first.venueId }])
    expect(await liveFields()).deep.equals([
      { id: first.fieldId, name: 'Main field' }
    ])
    expect(await claims()).deep.equals([])
    expect(await added()).deep.equals([first.fieldId])
    // Again, by the id search answers a place under: nothing changes.
    expect(
      await used(await usePlace(101, f.leagueA, `google%3A${EXAMPLE_PARK.id}`))
    ).deep.equals(first)
    expect(await added()).deep.equals([first.fieldId])
    const after = await read()
    expect(after).include({ id: first.venueId })
    expect(after.owners).deep.equals([])
    expect(after.uses).deep.equals([
      {
        leagueId: f.leagueA,
        leagueName: 'Demo League A',
        fieldIds: [first.fieldId]
      }
    ])
    const off = await f.h.request(
      'PUT',
      `/leagues/${f.leagueA}/venues/${first.venueId}/use`,
      { addedFieldIds: [], removedFieldIds: [first.fieldId] }
    )
    expect(off.status).equals(200)
    expect(await added()).deep.equals([])
    expect(await liveFields()).deep.equals([
      { id: first.fieldId, name: 'Main field' }
    ])
  })

  it('makes one venue and one field for two leagues that use the place at once', async () => {
    // Both are past their look at the registry while Google is asked.
    stub.controls.delay = 300
    const [a, b] = await Promise.all([
      usePlace().then(used),
      usePlace(102, f.leagueB).then(used)
    ])
    expect(a).deep.equals(b)
    expect(await venues()).deep.equals([{ id: a.venueId }])
    expect(await liveFields()).deep.equals([
      { id: a.fieldId, name: 'Main field' }
    ])
    expect(await added()).deep.equals([a.fieldId])
    expect(await added(f.leagueB)).deep.equals([a.fieldId])
  })

  it('ends with one venue beside another league’s claim of the same place', async () => {
    stub.controls.delay = 300
    const [use, claimed] = await Promise.all([
      usePlace().then(used),
      f.h.request(
        'POST',
        '/venues',
        { placeId: EXAMPLE_PARK.id, leagueId: f.leagueB },
        102
      )
    ])
    expect(claimed.status).equals(201)
    expect(((await claimed.json()) as VenueDetail).id).equals(use.venueId)
    expect(await venues()).deep.equals([{ id: use.venueId }])
    expect(await liveFields()).deep.equals([
      { id: use.fieldId, name: 'Main field' }
    ])
    expect(await claims()).deep.equals([f.leagueB])
    expect(await added()).deep.equals([use.fieldId])
  })

  it('refuses a stranger before asking Google, a league whose claim counts, and a place Google does not know, writing nothing', async () => {
    expect((await usePlace(102)).status).equals(403)
    expect(stub.calls).deep.equals([])
    expect((await usePlace(101, f.leagueA, 'nope-place')).status).equals(404)
    expect(await venues()).deep.equals([])
    expect(await added()).deep.equals([])
    const claimed = await f.h.request('POST', '/venues', {
      placeId: EXAMPLE_PARK.id,
      leagueId: f.leagueA
    })
    expect(claimed.status).equals(201)
    f.advance(WEEK)
    const before = await added()
    expect((await usePlace()).status).equals(409)
    expect(await added()).deep.equals(before)
  })

  it('gives a registered venue with no field its Main field, and lists one of several without adding any', async () => {
    await register([])
    const main = await used(await usePlace())
    expect(main.venueId).equals('ven_known')
    expect(await liveFields()).deep.equals([
      { id: main.fieldId, name: 'Main field' }
    ])
    expect(await added()).deep.equals([main.fieldId])
    // With a second field, Main field is still the one.
    await f.h.db
      .insertInto('venue_fields')
      .values({
        id: 'fld_annex',
        venue_id: 'ven_known',
        name: 'Annex',
        sizes: []
      })
      .execute()
    expect(await used(await usePlace(102, f.leagueB))).deep.equals(main)
    expect(await added(f.leagueB)).deep.equals([main.fieldId])
    expect(await liveFields()).length(2)
    // Google was asked for neither.
    expect(stub.calls).deep.equals([])
  })

  it('lists the first field by name of a venue with several and no Main field', async () => {
    await register([
      ['fld_south', 'South diamond'],
      ['fld_north', 'North diamond']
    ])
    expect(await used(await usePlace())).deep.equals({
      venueId: 'ven_known',
      fieldId: 'fld_north'
    })
    expect(await added()).deep.equals(['fld_north'])
    expect((await liveFields()).map(field => field.id)).deep.equals([
      'fld_north',
      'fld_south'
    ])
  })
})

describe('a search that Google matches to a venue in the registry', function () {
  this.timeout(120000)
  /** Words that find the park at Google, and are whole in neither its name nor its address. */
  const WORDS = 'Example Park Demo City'
  const GOOGLES = MORE_PARKS.map(name => name.toLowerCase().replace(' ', '-'))
  let stub: Awaited<ReturnType<typeof googlePlacesStub>>
  let f: GroupFixture
  const list = async (
    search: Record<string, string>,
    user = 101
  ): Promise<VenueSummary[]> => {
    const response = await f.h.request(
      'GET',
      `/venues?${new URLSearchParams(search).toString()}`,
      undefined,
      user
    )
    expect(response.status).equals(200)
    return ((await response.json()) as { items: VenueSummary[] }).items
  }
  const ids = (items: VenueSummary[]): string[] =>
    items.map(item => item.id ?? item.placeId)
  /** League A uses the park, which registers it with no claim. */
  const use = async (): Promise<string> => {
    const response = await f.h.request(
      'PUT',
      `/leagues/${f.leagueA}/places/${EXAMPLE_PARK.id}/use`
    )
    expect(response.status).equals(200)
    return ((await response.json()) as { venueId: string }).venueId
  }
  /** League A claims the park. */
  const claim = async (): Promise<string> => {
    const response = await f.h.request('POST', '/venues', {
      placeId: EXAMPLE_PARK.id,
      leagueId: f.leagueA
    })
    expect(response.status).equals(201)
    return ((await response.json()) as VenueDetail).id!
  }
  /** Unclaimed venues of the registry's own whose names hold the words. */
  const register = async (count: number): Promise<void> => {
    await f.h.db
      .insertInto('venues')
      .values(
        Array.from({ length: count }, (_, index) => ({
          id: `ven_text_${index}`,
          google_place_id: `place-text-${index}`,
          name: `${WORDS} ${index}`,
          latitude: 40,
          longitude: -75.2,
          timezone: 'America/New_York'
        }))
      )
      .execute()
  }
  beforeEach(async () => {
    stub = await googlePlacesStub()
    f = await groupFixture(
      undefined,
      undefined,
      undefined,
      googlePlaces({ apiKey: 'placeholder-key', baseUrl: stub.baseUrl })
    )
  })
  afterEach(async () => {
    await f?.h.close()
    await stub?.close()
  })

  it('lists a used place nobody has claimed as the registry’s venue, by words its name and address do not hold', async () => {
    // Nobody has registered it: it is Google's.
    expect(ids(await list({ query: WORDS }))).deep.equals([
      EXAMPLE_PARK.id,
      ...GOOGLES
    ])
    const venue = await use()
    const found = await list({ query: WORDS, near: '40,-75.2' })
    expect(ids(found)).deep.equals([venue, ...GOOGLES])
    expect(found[0]).deep.equals({
      id: venue,
      placeId: EXAMPLE_PARK.id,
      name: EXAMPLE_PARK.name,
      address: EXAMPLE_PARK.address,
      owners: [],
      pendingClaim: false,
      claimed: false,
      group: 'unclaimed',
      league: false,
      distanceKm:
        Math.round(
          distanceKm(
            { latitude: 40, longitude: -75.2 },
            EXAMPLE_PARK.location
          ) * 10
        ) / 10
    })
    // Its own name matches it both ways: listed once.
    expect(ids(await list({ query: EXAMPLE_PARK.name }))).deep.equals([
      venue,
      ...GOOGLES
    ])
    // With no search it is still nobody's, and not listed.
    expect(await list({})).deep.equals([])
    // With Google down, the registry's own matches alone.
    stub.controls.fail = true
    expect(await list({ query: WORDS })).deep.equals([])
  })

  it('lists a claimed one in its own group with its owner, ahead of the unclaimed venues the words match', async () => {
    const venue = await claim()
    await register(1)
    const waiting = await list({ query: WORDS })
    // Its claim waits: the league's own already.
    expect(waiting[0]).include({
      id: venue,
      group: 'yours',
      pendingClaim: true,
      claimed: false
    })
    f.advance(WEEK)
    for (const [user, group] of [
      [101, 'yours'],
      [102, 'claimed']
    ] as const) {
      const found = await list({ query: WORDS }, user)
      expect(ids(found)).deep.equals([venue, 'ven_text_0', ...GOOGLES])
      expect(found[0]).include({ group, claimed: true, pendingClaim: false })
      expect(found[0].owners.map(owner => owner.name)).deep.equals([
        'Demo League A'
      ])
    }
  })

  it('keeps the registry’s part of the list to its limit, the place in it by the list’s order', async () => {
    const venue = await use()
    await register(50)
    const found = await list({ query: WORDS })
    expect(found.filter(item => item.id != null)).length(50)
    expect(found[0].id).equals(venue)
    expect(ids(found.slice(50))).deep.equals(GOOGLES)
  })

  it('lists a venue another league claimed in a search of a league’s venues, marked as not its own', async () => {
    const venue = await claim()
    f.advance(WEEK)
    for (const [league, own] of [
      [f.leagueB, false],
      [f.leagueA, true]
    ] as const) {
      const found = await list({ query: WORDS, league })
      expect(ids(found)).deep.equals([venue, ...GOOGLES])
      expect(found[0].league).equals(own)
    }
  })
})

describe('venue routes without a place provider', function () {
  this.timeout(120000)
  let f: GroupFixture
  beforeEach(async () => {
    f = await groupFixture()
  })
  afterEach(async () => {
    await f?.h.close()
  })
  it('answers 503 for Google places and lists the registry alone', async () => {
    expect(
      (
        await f.h.request('POST', '/venues', {
          placeId: EXAMPLE_PARK.id,
          leagueId: f.leagueA
        })
      ).status
    ).equals(503)
    expect(
      (await f.h.request('GET', `/venues?place=${EXAMPLE_PARK.id}`)).status
    ).equals(503)
    expect(
      (
        await f.h.request(
          'PUT',
          `/leagues/${f.leagueA}/places/${EXAMPLE_PARK.id}/use`
        )
      ).status
    ).equals(503)
    const response = await f.h.request('GET', '/venues?query=Example')
    expect(response.status).equals(200)
    expect(((await response.json()) as { items: unknown[] }).items).deep.equals(
      []
    )
  })
})
