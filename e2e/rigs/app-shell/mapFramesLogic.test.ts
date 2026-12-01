import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  cspFor as buildPolicy,
  finishAppBannerScript,
  integrityOf,
  originsFor
} from '../../../src/buildCsp.mjs'
import {
  directiveSources,
  googleSourcesBeyondFonts,
  jsonAnswer,
  keyedVenue,
  mapPaths,
  policyBanner,
  type PolicyBuilder,
  policyOrigins,
  scriptSources
} from './mapFramesLogic'

const cspFor = buildPolicy as PolicyBuilder

const MEDIA = 'https://media.example.test https://cdn.example.test'
const DSN = 'https://key@logs.example.test/7'

describe('map frame policy reading', function () {
  it('names the sources of one directive, and none for a directive it lacks', function () {
    const policy = cspFor(originsFor('/api/v1', MEDIA))
    expect(directiveSources(policy, 'script-src')).deep.equals([
      "'self'",
      "'wasm-unsafe-eval'"
    ])
    expect(directiveSources(policy, 'frame-src')).deep.equals([
      "'self'",
      'blob:'
    ])
    expect(directiveSources(policy, 'prefetch-src')).deep.equals([])
  })

  it('reads back the origins a same-origin build was given, so cspFor rebuilds the policy exactly', function () {
    const policy = cspFor(originsFor('/api/v1', MEDIA))
    const origins = policyOrigins(policy)
    expect(origins).deep.equals({
      api: undefined,
      socket: undefined,
      media: ['https://media.example.test', 'https://cdn.example.test'],
      logs: undefined
    })
    expect(cspFor(origins)).equals(policy)
  })

  it('reads back an absolute API with its socket and a log origin', function () {
    const policy = cspFor(
      originsFor('https://api.example.test/api/v1', MEDIA, DSN)
    )
    const origins = policyOrigins(policy)
    expect(origins.api).equals('https://api.example.test')
    expect(origins.socket).equals('wss://api.example.test')
    expect(origins.logs).equals('https://logs.example.test')
    expect(cspFor(origins)).equals(policy)
  })

  it('leaves out a second unknown connect source, so the rebuilt policy differs', function () {
    const policy = cspFor(originsFor('/api/v1', MEDIA)).replace(
      "connect-src 'self'",
      "connect-src 'self' https://one.example.test https://two.example.test"
    )
    const origins = policyOrigins(policy)
    expect(origins.logs).equals('https://one.example.test')
    expect(cspFor(origins)).not.equals(policy)
  })

  it('reads back the banner of a same-origin build, which only its script hash shows', function () {
    const policy = cspFor(
      originsFor('/api/v1', MEDIA, DSN),
      '/api/v1/node/ios-app-banner'
    )
    expect(scriptSources(policy)).deep.equals({
      sources: ["'self'", "'wasm-unsafe-eval'"],
      hashes: [`'${integrityOf(finishAppBannerScript)}'`]
    })
    const banner = policyBanner(policy)
    expect(banner).not.equals(undefined)
    expect(cspFor(policyOrigins(policy), banner)).equals(policy)
  })

  it('reads back the banner stylesheet an absolute API names', function () {
    const stylesheet = 'https://api.example.test/api/v1/node/ios-app-banner'
    const policy = cspFor(
      originsFor('https://api.example.test/api/v1', MEDIA, DSN),
      stylesheet
    )
    expect(policyBanner(policy)).equals(stylesheet)
    expect(cspFor(policyOrigins(policy), stylesheet)).equals(policy)
  })

  it('finds no banner, and no hash, in a policy built without one', function () {
    const policy = cspFor(originsFor('/api/v1', MEDIA))
    expect(policyBanner(policy)).equals(undefined)
    expect(scriptSources(policy).hashes).deep.equals([])
    expect(
      scriptSources(
        "script-src 'self' 'unsafe-inline' 'sha256-abc' 'sha512-def'"
      )
    ).deep.equals({
      sources: ["'self'", "'unsafe-inline'"],
      hashes: ["'sha256-abc'", "'sha512-def'"]
    })
  })

  it('takes a socket with no API beside it for a log origin, and an empty policy for nothing', function () {
    const policy =
      "default-src 'self'; connect-src 'self' wss://socket.example.test"
    expect(policyOrigins(policy)).deep.equals({
      api: undefined,
      socket: undefined,
      media: [],
      logs: 'wss://socket.example.test'
    })
    expect(policyOrigins('')).deep.equals({
      api: undefined,
      socket: undefined,
      media: [],
      logs: undefined
    })
  })

  it("finds Google's sources beyond its fonts, wildcards included", function () {
    expect(
      googleSourcesBeyondFonts(cspFor(originsFor('/api/v1', MEDIA)))
    ).deep.equals([])
    expect(
      googleSourcesBeyondFonts(
        "script-src 'self' https://maps.googleapis.com https://*.gstatic.com; font-src https://fonts.gstatic.com"
      )
    ).deep.equals(['https://maps.googleapis.com', 'https://*.gstatic.com'])
  })
})

describe('map frame answers and pages', function () {
  it("puts the key in the venue's map settings and keeps the rest", function () {
    const venue = {
      map: { latitude: 40.01, longitude: -75.21 },
      fields: [{ id: 'fld_1', pin: { latitude: 40.0112, longitude: -75.2091 } }]
    }
    expect(keyedVenue(venue, 'test-key')).deep.equals({
      map: { latitude: 40.01, longitude: -75.21, googleMapsApiKey: 'test-key' },
      fields: venue.fields
    })
    expect(venue.map).not.has.property('googleMapsApiKey')
  })

  it('answers JSON with a 200 and its type', function () {
    expect(jsonAnswer({ ok: true })).deep.equals({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: '{"ok":true}'
    })
  })

  it("opens the field, the venue and the game's Info tab", function () {
    expect(
      mapPaths({ venue: 'ven_1', field: 'fld_1', game: 'gam_1' })
    ).deep.equals({
      field: '/venues/ven_1/fields/fld_1',
      venue: '/venues/ven_1',
      game: '/games/gam_1?section=info'
    })
  })
})
