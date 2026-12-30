import { mock } from 'node:test'

import { expect } from 'chai'
import type { Request, Response, Router } from 'express'
import { afterEach, describe, it } from 'mocha'

import {
  HttpError,
  invalidLocation,
  toApiError,
  unavailable
} from '../../common/errors'
import { withQueryReplies } from '../../test/queryReplies'
import * as events from '../events/eventInfo'
import {
  type Coordinates,
  type EventGeocoder,
  mapBusy
} from '../location/eventGeocoder'
import * as limits from '../location/googleLookupLimits'
import { googleOutageReporter } from '../location/googleOutage'
import { GoogleUnavailable } from '../location/googlePlaces'
import type { MediaContext } from '../media/mediaContext'
import { eventInfoRoutes } from './eventInfo'

const media: MediaContext = {
  ffmpegPath: 'ffmpeg',
  mediaRoot: '/tmp',
  mediaSecret: 'test',
  publicUrl: 'https://example.test',
  space: {
    endpoint: '',
    region: '',
    bucket: '',
    accessKeyId: '',
    secretAccessKey: '',
    pathStyle: false
  }
}
const actor = { userId: 'manager', isAdmin: false, scopes: [] }
const tileUrl = 'https://tiles.example.test/{z}/{x}/{y}.png'
const point = { latitude: 40.5, longitude: -73.5 }
const address = '1 Demo Way, Demo City'

async function location(
  router: Router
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
      {
        method: 'GET',
        url: '/events/event/location',
        query: {},
        actor
      } as unknown as Request,
      res as unknown as Response,
      e => {
        reject(e ?? new Error('The location route did not answer'))
      }
    )
  })
}

/** The event the route resolves: an address with no saved point, unless told. */
const resolved = (details: Record<string, unknown>) => async () =>
  ({
    id: 'event',
    teamId: 'team',
    teamIds: ['team'],
    field: null,
    venue: '',
    address,
    latitude: null,
    longitude: null,
    ...details
  }) as unknown as Awaited<ReturnType<typeof events.resolveEvent>>
function event(details: Record<string, unknown> = {}): void {
  mock.method(events, 'resolveEvent', resolved(details))
}

/** A geocoder stand-in that records each lookup and answers `answer`. */
function geocoder(
  usesGoogle: boolean | undefined,
  answer: () => Promise<Coordinates>
): EventGeocoder & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    usesGoogle,
    async lookup(query) {
      calls.push(query)
      return await answer()
    }
  }
}

const teamRow: [string, unknown[]] = [
  'from "teams"',
  [{ locality: { city: 'Demo City', region: 'Demo State', country: 'US' } }]
]

/** A Google outage reporter on a clock the test moves, and what it sent. */
function outageReports(): {
  report: ReturnType<typeof googleOutageReporter>
  captured: Error[]
  warned: string[]
  clock: { at: number }
} {
  const captured: Error[] = []
  const warned: string[] = []
  const clock = { at: 1000 }
  const report = googleOutageReporter({
    capture: error => captured.push(error),
    warn: line => warned.push(line),
    now: () => clock.at
  })
  return { report, captured, warned, clock }
}

describe('event location HTTP route', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('answers null coordinates, mapUnavailable and the text it looked up while Google is down, and asks no other provider (3.harness-review.1)', async () => {
    const limit = mock.method(limits, 'limitGoogleLookup', async () => {})
    event()
    const google = geocoder(true, async () => {
      throw new GoogleUnavailable('Map lookup is unavailable', 'status 403')
    })
    const outage = outageReports()
    await withQueryReplies([teamRow], async db => {
      const router = eventInfoRoutes(db, media, {
        geocoder: google,
        tileUrl,
        googleMapsApiKey: 'placeholder-key',
        reportGoogleOutage: outage.report
      })
      expect(await location(router)).deep.equals({
        body: {
          latitude: null,
          longitude: null,
          mapUnavailable: true,
          resolvedFrom: address,
          tileUrl,
          googleMapsApiKey: 'placeholder-key'
        },
        headers: { 'Cache-Control': 'no-store' }
      })
    })
    expect(google.calls).deep.equals([address])
    expect(limit.mock.calls.map(call => call.arguments.slice(1))).deep.equals([
      ['manager', true]
    ])
    // A revoked or unbilled key reads as such, under the event map
    // (3.harness-review.2).
    expect(outage.warned).deep.equals([
      'Google Places unavailable for event map: status 403'
    ])
  })
  it('reports Google being down once across two Info reads within five minutes, without the address (2.harness-review.2)', async () => {
    mock.method(limits, 'limitGoogleLookup', async () => {})
    event()
    const google = geocoder(true, async () => {
      throw new GoogleUnavailable('City lookup is unavailable', 'timeout')
    })
    const outage = outageReports()
    await withQueryReplies([teamRow, teamRow], async db => {
      const router = eventInfoRoutes(db, media, {
        geocoder: google,
        tileUrl,
        googleMapsApiKey: '',
        reportGoogleOutage: outage.report
      })
      for (const later of [0, 4 * 60_000]) {
        outage.clock.at += later
        expect((await location(router)).body).deep.include({
          mapUnavailable: true
        })
      }
    })
    expect(google.calls).deep.equals([address, address])
    expect(outage.captured.map(error => error.message)).deep.equals([
      'Google Places unavailable for event map: timeout'
    ])
    expect(outage.warned).deep.equals(
      outage.captured.map(error => error.message)
    )
  })
  it('answers Google’s point for an address with none saved, naming the text it looked up (3.harness-review.1)', async () => {
    mock.method(limits, 'limitGoogleLookup', async () => {})
    const resolve = mock.method(events, 'resolveEvent', resolved({}))
    const google = geocoder(true, async () => point)
    await withQueryReplies([teamRow, teamRow], async db => {
      const router = eventInfoRoutes(db, media, {
        geocoder: google,
        tileUrl,
        googleMapsApiKey: ''
      })
      expect((await location(router)).body).deep.equals({
        ...point,
        resolvedFrom: address,
        tileUrl
      })
      // A venue alone is looked up, and named, with the team's locality.
      resolve.mock.mockImplementation(
        resolved({ address: '', venue: 'Harbor Field' })
      )
      expect((await location(router)).body).deep.equals({
        ...point,
        resolvedFrom: 'Harbor Field, Demo City, Demo State, US',
        tileUrl
      })
    })
    expect(google.calls).deep.equals([
      address,
      'Harbor Field, Demo City, Demo State, US'
    ])
  })
  it('passes on any other Google failure as an error', async () => {
    mock.method(limits, 'limitGoogleLookup', async () => {})
    event()
    const refused = invalidLocation('The address could not be located')
    const broken = new Error('Google answered nonsense')
    let failure: Error = refused
    const google = geocoder(true, async () => {
      throw failure
    })
    const reported: Error[] = []
    await withQueryReplies([teamRow, teamRow], async db => {
      const router = eventInfoRoutes(db, media, {
        geocoder: google,
        tileUrl,
        googleMapsApiKey: '',
        reportGoogleOutage: (_lookup, error) => reported.push(error)
      })
      const error = await location(router).catch((e: unknown) => e)
      expect(error).equals(refused)
      expect(error).instanceOf(HttpError)
      failure = broken
      expect(await location(router).catch((e: unknown) => e)).equals(broken)
    })
    expect(reported).deep.equals([])
  })
  it('passes on the geocoder’s own busy refusal as a 503 with Retry map, not as Google being down', async () => {
    mock.method(limits, 'limitGoogleLookup', async () => {})
    event()
    const busy = mapBusy()
    const google = geocoder(true, async () => {
      throw busy
    })
    const reported: Error[] = []
    await withQueryReplies([teamRow], async db => {
      const router = eventInfoRoutes(db, media, {
        geocoder: google,
        tileUrl,
        googleMapsApiKey: '',
        reportGoogleOutage: (_lookup, error) => reported.push(error)
      })
      // The route answers no body at all, so nothing says mapUnavailable.
      const error = await location(router).catch((e: unknown) => e)
      expect(error).equals(busy)
      expect(error).property('status', 503)
      expect(toApiError(error)).deep.equals({
        code: 'unavailable',
        message: 'The map is busy. Try again shortly.',
        details: { reason: 'mapBusy' }
      })
    })
    expect(google.calls).deep.equals([address])
    // Google was never asked: nothing is reported as its outage.
    expect(reported).deep.equals([])
  })
  it('passes on Photon being down as an error on a server without Google, outside the Google budget', async () => {
    const limit = mock.method(limits, 'limitGoogleLookup', async () => {})
    event({ address: '', venue: 'Harbor Field' })
    const down = unavailable('The map provider is unavailable.')
    for (const usesGoogle of [false, undefined]) {
      const photon = geocoder(usesGoogle, async () => {
        throw down
      })
      await withQueryReplies([teamRow], async db => {
        const router = eventInfoRoutes(db, media, {
          geocoder: photon,
          tileUrl,
          googleMapsApiKey: ''
        })
        expect(await location(router).catch((e: unknown) => e)).equals(down)
      })
      // A venue alone is looked up with the team's locality.
      expect(photon.calls).deep.equals([
        'Harbor Field, Demo City, Demo State, US'
      ])
    }
    expect(limit.mock.callCount()).equals(0)
  })
  it('answers a saved point, an empty location, or a registry field without any lookup', async () => {
    const limit = mock.method(limits, 'limitGoogleLookup', async () => {})
    const google = geocoder(true, async () => {
      throw unavailable('Google Places is unavailable')
    })
    const answers: unknown[] = []
    await withQueryReplies([teamRow, teamRow], async db => {
      const router = eventInfoRoutes(db, media, {
        geocoder: google,
        tileUrl,
        googleMapsApiKey: ''
      })
      const resolve = mock.method(events, 'resolveEvent', resolved(point))
      answers.push((await location(router)).body)
      resolve.mock.mockImplementation(resolved({ address: '', venue: '' }))
      answers.push((await location(router)).body)
      resolve.mock.mockImplementation(
        resolved({ field: { latitude: 41.25, longitude: -72.75 } })
      )
      answers.push((await location(router)).body)
    })
    // A saved point names the address it belongs to; an empty location and
    // a registry field's point name none.
    expect(answers).deep.equals([
      { ...point, resolvedFrom: address, tileUrl },
      { latitude: null, longitude: null, tileUrl },
      { latitude: 41.25, longitude: -72.75, tileUrl }
    ])
    expect(google.calls).deep.equals([])
    expect(limit.mock.callCount()).equals(0)
  })
})
