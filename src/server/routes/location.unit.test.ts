import { mock } from 'node:test'

import { expect } from 'chai'
import type { Request, Response, Router } from 'express'
import { afterEach, describe, it } from 'mocha'

import { HttpError, invalidLocation, unavailable } from '../../common/errors'
import type { EventPlace } from '../../common/eventPlaces'
import { withQueryReplies } from '../../test/queryReplies'
import { EVENT_PLACE_ATTRIBUTION } from '../location/eventPlaces'
import * as limits from '../location/googleLookupLimits'
import type { GooglePlaces } from '../location/googlePlaces'
import { locationRoutes } from './location'

const actor = { userId: 'manager', isAdmin: false, scopes: [] }
const googlePlace: EventPlace = {
  id: 'google:field',
  name: 'Harbor Field',
  address: '1 Demo Way, Demo City'
}
const photonPlace: EventPlace = {
  id: 'osm:field',
  name: 'Harbor Field',
  address: '1 Demo Way, Demo City'
}

async function places(
  router: Router,
  query: Record<string, string>
): Promise<{ body: unknown; headers: Record<string, string> }> {
  return await new Promise((resolve, reject) => {
    const headers: Record<string, string> = {}
    const res = {
      set(name: string, value: string) {
        headers[name] = value
        return res
      },
      json(body: unknown) {
        resolve({ body, headers })
      }
    }
    router(
      { method: 'GET', url: '/locations', query, actor } as unknown as Request,
      res as unknown as Response,
      e => {
        reject(e ?? new Error('The location route did not answer'))
      }
    )
  })
}

/** A Google Places stand-in whose event-place search answers `answer`. */
function google(answer: () => Promise<EventPlace[]>): {
  googlePlaces: GooglePlaces
  calls: Array<[string, string]>
} {
  const calls: Array<[string, string]> = []
  const refuse = async (): Promise<never> => {
    throw new Error('Only the event-place search is expected')
  }
  return {
    calls,
    googlePlaces: {
      autocomplete: refuse,
      locality: refuse,
      coordinates: refuse,
      venueDetails: refuse,
      async eventPlaces(query, kind) {
        calls.push([query, kind])
        return await answer()
      }
    }
  }
}

/** A Photon stand-in that counts the searches it answers. */
function photon(): {
  search: (query: string, kind: string) => Promise<EventPlace[]>
  calls: Array<[string, string]>
} {
  const calls: Array<[string, string]> = []
  return {
    calls,
    async search(query, kind) {
      calls.push([query, kind])
      return [photonPlace]
    }
  }
}

describe('event venue and address suggestions HTTP route', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('answers Google’s places and attribution, within the lookup budget, and never asks Photon', async () => {
    const limit = mock.method(limits, 'limitGoogleLookup', async () => {})
    const search = photon()
    const stand = google(async () => [googlePlace])
    await withQueryReplies([], async db => {
      const router = locationRoutes(search, {
        db,
        googlePlaces: stand.googlePlaces
      })
      expect(
        await places(router, { kind: 'venue', query: 'Harbor' })
      ).deep.equals({
        body: {
          places: [googlePlace],
          provider: 'google',
          attribution: 'Powered by Google'
        },
        headers: { 'Cache-Control': 'no-store' }
      })
      expect(
        (await places(router, { kind: 'address', query: ' 1' })).body
      ).deep.equals({
        places: [googlePlace],
        provider: 'google',
        attribution: 'Powered by Google'
      })
    })
    expect(stand.calls).deep.equals([
      ['Harbor', 'venue'],
      [' 1', 'address']
    ])
    // A query under two characters is not counted against the budget.
    expect(limit.mock.calls.map(call => call.arguments.slice(1))).deep.equals([
      ['manager', false]
    ])
    expect(search.calls).deep.equals([])
  })
  it('answers no places and no attribution while Google is down, and never asks Photon', async () => {
    mock.method(limits, 'limitGoogleLookup', async () => {})
    const search = photon()
    const stand = google(async () => {
      throw unavailable('Google Places is unavailable')
    })
    await withQueryReplies([], async db => {
      const router = locationRoutes(search, {
        db,
        googlePlaces: stand.googlePlaces
      })
      expect(
        await places(router, { kind: 'address', query: '1 Demo Way' })
      ).deep.equals({
        body: { places: [], provider: 'google', attribution: '' },
        headers: { 'Cache-Control': 'no-store' }
      })
    })
    expect(stand.calls).deep.equals([['1 Demo Way', 'address']])
    expect(search.calls).deep.equals([])
  })
  it('passes on any other Google failure as an error, without asking Photon', async () => {
    mock.method(limits, 'limitGoogleLookup', async () => {})
    const search = photon()
    const refused = invalidLocation('Google refused the search')
    const broken = new Error('Google answered nonsense')
    let failure: Error = refused
    const stand = google(async () => {
      throw failure
    })
    await withQueryReplies([], async db => {
      const router = locationRoutes(search, {
        db,
        googlePlaces: stand.googlePlaces
      })
      const error = await places(router, {
        kind: 'venue',
        query: 'Harbor'
      }).catch((e: unknown) => e)
      expect(error).equals(refused)
      expect(error).instanceOf(HttpError)
      failure = broken
      expect(
        await places(router, { kind: 'venue', query: 'Harbor' }).catch(
          (e: unknown) => e
        )
      ).equals(broken)
    })
    expect(search.calls).deep.equals([])
  })
  it('answers from the place search (Photon) on a server with no Google Places key', async () => {
    const limit = mock.method(limits, 'limitGoogleLookup', async () => {})
    const search = photon()
    await withQueryReplies([], async db => {
      for (const router of [
        locationRoutes(search),
        locationRoutes(search, { db })
      ])
        expect(
          await places(router, { kind: 'venue', query: 'Harbor' })
        ).deep.equals({
          body: {
            places: [photonPlace],
            provider: 'openstreetmap',
            attribution: EVENT_PLACE_ATTRIBUTION
          },
          headers: { 'Cache-Control': 'no-store' }
        })
    })
    expect(search.calls).deep.equals([
      ['Harbor', 'venue'],
      ['Harbor', 'venue']
    ])
    expect(limit.mock.callCount()).equals(0)
  })
  it('refuses a kind other than venue or address, or a query over 120 characters', async () => {
    const search = photon()
    const router = locationRoutes(search)
    for (const query of [
      { kind: 'city', query: 'Harbor' },
      { kind: 'venue', query: 'x'.repeat(121) }
    ]) {
      const error = await places(router, query).catch((e: unknown) => e)
      expect(error).instanceOf(HttpError)
      expect((error as HttpError).code).equals('badRequest')
    }
    expect(search.calls).deep.equals([])
  })
})
