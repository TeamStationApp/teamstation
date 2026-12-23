import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'
import WebSocket from 'ws'

import { validateRecap } from '../../src/common/gameRecap'
import { googlePlaces } from '../../src/server/location/googlePlaces'
import { speechSettings } from '../../src/server/replay/speech'
import { asServerConfig } from '../../src/server/serverConfigSchema'
import { text } from '../../src/test/fakeAnthropic'
import { startPlacesStub } from '../core/placesStub'
import { PLACES_PROBE, STAND_IN_PROBE_ID } from '../fixtures/livePlaces'
import {
  parseStackConfigArgs,
  rewriteConfigFile,
  standInConfig
} from './stackConfig'
import {
  beaconRoute,
  DEFAULT_HEARD,
  delayFor,
  fromWire,
  gateEvent,
  logForwarded,
  placesOverride,
  placesQueryKey,
  refuseRequest,
  scriptedPlacesAnswer,
  standInRoute,
  type StandIns,
  startStandIns,
  toWire
} from './standIns'

/** A server answering only the stand-ins' routes, as the fault server mounts them. */
async function host(
  standIns: StandIns
): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    if (beaconRoute(standIns, req, res)) return
    if (refuseRequest(standIns, req, res)) return
    if (gateEvent(standIns, req, res, () => res.end())) return
    const url = new URL(req.url ?? '/', 'http://faults')
    const route = url.pathname.slice('/__e2e/'.length)
    if (!standInRoute(standIns, route, req, res, url)) {
      res.writeHead(404)
      res.end()
    }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    server,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }
}

async function call(
  url: string,
  method: string,
  body?: unknown
): Promise<{ status: number; body: any }> {
  return await new Promise((resolve, reject) => {
    const req = request(url, { method }, res => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString()
        resolve({
          status: res.statusCode ?? 0,
          body: text === '' ? undefined : JSON.parse(text)
        })
      })
    })
    req.on('error', reject)
    if (body !== undefined) req.write(JSON.stringify(body))
    req.end()
  })
}

describe('the stack stand-ins', function () {
  let standIns: StandIns
  let served: { server: Server; url: string }
  before(async function () {
    standIns = await startStandIns({ modelPort: 0, speechPort: 0 })
    served = await host(standIns)
  })
  after(async function () {
    served.server.close()
    await standIns.close()
  })

  it('sends a script as patterns and answers, and refuses a function answer', function () {
    const wire = toWire([{ match: /settings/i, rounds: [text('Here.')] }])
    expect(wire[0].match).deep.equals({ source: 'settings', flags: 'i' })
    const back = fromWire(JSON.parse(JSON.stringify(wire)))
    expect(back[0].match.test('Team SETTINGS')).equals(true)
    expect(
      toWire([{ match: /x/, rounds: [() => text('known by now')] }])[0].rounds
    ).deep.equals([text('known by now')])
    expect(() =>
      toWire([{ match: /x/, rounds: [request => text(request.said)] }])
    ).throws(/from the request/)
    expect(() => fromWire({})).throws(/not a list/)
    expect(() => fromWire([{ match: 'x' }])).throws(/entry 0/)
  })

  it('answers the model from the script it was given, and reports its calls', async function () {
    const script = toWire([{ match: /hello/i, rounds: [text('Hi there.')] }])
    expect(
      (await call(`${served.url}/__e2e/model/script`, 'PUT', script)).body
    ).deep.equals({ entries: 1 })
    const answer = await call(`${standIns.model.baseUrl}/messages`, 'POST', {
      model: 'claude-sonnet-5-5',
      max_tokens: 100,
      tools: [{ name: 'lookup' }],
      messages: [{ role: 'user', content: 'Hello' }]
    })
    expect(JSON.stringify(answer.body)).includes('Hi there.')
    const calls = await call(`${served.url}/__e2e/model/calls`, 'GET')
    expect(calls.body.calls.length).greaterThan(0)
    expect(calls.body.totals.requests).greaterThan(0)
    expect(
      (await call(`${served.url}/__e2e/model/script`, 'PUT', { no: 1 })).status
    ).equals(400)
  })

  it('says which models it does not know, fails the slug check and answers again, and counts tokens by length', async function () {
    const base = standIns.model.baseUrl
    const set = async (route: string, body: unknown): Promise<any> =>
      await call(`${served.url}/__e2e/model/${route}`, 'PUT', body)
    const slug = async (id: string): Promise<number> =>
      (await call(`${base}/models/${id}`, 'GET')).status
    const ask = {
      model: 'claude-demo-1',
      max_tokens: 100,
      tools: [{ name: 'lookup' }],
      messages: [{ role: 'user', content: 'Hello' }]
    }

    expect((await set('unknown', ['claude-demo-2'])).status).equals(200)
    expect(await slug('claude-demo-1')).equals(200)
    expect(await slug('claude-demo-2')).equals(404)
    // Nor does it answer a message for one.
    expect(
      (
        await call(`${base}/messages`, 'POST', {
          ...ask,
          model: 'claude-demo-2'
        })
      ).status
    ).equals(404)

    expect((await set('slugCheck', { status: 503 })).status).equals(200)
    expect(await slug('claude-demo-1')).equals(503)
    expect((await call(`${base}/messages`, 'POST', ask)).status).equals(200)
    await set('slugCheck', { status: null })
    await set('unknown', [])
    expect(await slug('claude-demo-2')).equals(200)

    const counted = async (): Promise<number> =>
      (await call(`${base}/messages/count_tokens`, 'POST', ask)).body
        .input_tokens
    const fixed = await counted()
    const { characters } = standIns.model.calls.at(-1)!
    expect((await set('tokens', 2)).body).deep.equals({ perCharacter: 2 })
    expect(await counted()).equals(characters! * 2)
    expect(
      (await call(`${base}/messages`, 'POST', ask)).body.usage.input_tokens
    ).equals(characters! * 2)
    await set('tokens', null)
    expect(await counted()).equals(fixed)

    for (const [route, body] of [
      ['unknown', 'claude-demo-2'],
      ['unknown', [5]],
      ['slugCheck', { status: 200 }],
      ['slugCheck', {}],
      ['tokens', 0],
      ['tokens', '2']
    ] as const)
      expect((await set(route, body)).status, route).equals(400)
  })

  it('holds, releases, fails and scripts the recaps, listing each as it arrives', async function () {
    const route = `${served.url}/__e2e/model/recap`
    const game = {
      date: 'June 6, 2026',
      away: { name: 'Owls', score: 1 },
      home: { name: 'Hawks', score: 2 },
      plays: [{ play: 4, text: 'Casey B singled.' }]
    }
    const ask = async (): Promise<{ status: number; body: any }> =>
      await call(`${standIns.model.baseUrl}/messages`, 'POST', {
        model: 'claude-test',
        messages: [{ role: 'user', content: JSON.stringify(game) }],
        output_config: { format: { type: 'json_schema' } }
      })
    const recaps = async (): Promise<any[]> =>
      (await call(`${served.url}/__e2e/model/calls`, 'GET')).body.calls.filter(
        (one: any) => one.recap != null
      )
    const written = (answer: { body: any }): any =>
      JSON.parse(answer.body.content[0].text)
    const { requests } = standIns.model.totals()

    // By default, a recap of the game given, which the app would take.
    const document = written(await ask())
    expect(document.headline).equals('Owls 1, Hawks 2')
    expect(
      validateRecap(document, { dateLine: game.date, plays: new Set([4]) })
    ).deep.equals(document)

    // Held: on the list, and not answered until it is released.
    expect((await call(route, 'PUT', { hold: true })).body).deep.equals({
      hold: true
    })
    let answered = false
    const held = ask().then(answer => {
      answered = true
      return answer
    })
    while ((await recaps()).length < 2)
      await new Promise(resolve => setTimeout(resolve, 5))
    expect((await recaps())[1]).deep.include({
      model: 'claude-test',
      recap: game
    })
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(answered).equals(false)
    expect((await call(route, 'DELETE')).body).deep.equals({ released: true })
    expect(written(await held)).deep.equals(document)

    // Failed, by status or by why it stopped, and scripted.
    await call(route, 'PUT', { fail: 503 })
    expect((await ask()).status).equals(503)
    await call(route, 'PUT', { fail: 'refusal' })
    expect((await ask()).body.stop_reason).equals('refusal')
    await call(route, 'PUT', { document: { headline: 'Mine' } })
    expect(written(await ask())).deep.equals({ headline: 'Mine' })
    await call(route, 'DELETE')
    expect(written(await ask())).deep.equals(document)

    // A recap's tokens are not Tess's to add up.
    expect(standIns.model.totals().requests).equals(requests)
    for (const wrong of [
      undefined,
      [1],
      { hold: 1 },
      { fail: 200 },
      { fail: true },
      { held: true }
    ])
      expect((await call(route, 'PUT', wrong)).status).equals(400)
  })

  it('hears its sentence for each utterance, and counts each one begun', async function () {
    expect(
      (await call(`${served.url}/__e2e/speech`, 'PUT', { heard: 'Ball one.' }))
        .body
    ).deep.equals({ heard: 'Ball one.' })
    expect(
      (await call(`${served.url}/__e2e/speech`, 'PUT', { heard: 3 })).status
    ).equals(400)
    const socket = new WebSocket(standIns.speechUrl)
    const messages: any[] = []
    socket.on('message', data =>
      messages.push(JSON.parse((data as Buffer).toString()))
    )
    await new Promise<void>(resolve =>
      socket.once('open', () => {
        resolve()
      })
    )
    socket.send(Buffer.from([1, 2, 3, 4]))
    socket.send(Buffer.from([5, 6]))
    socket.send('not json')
    socket.send(JSON.stringify({ type: 'finalize' }))
    socket.send(Buffer.from([7, 8]))
    socket.send(JSON.stringify({ type: 'finalize' }))
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(messages[0]).deep.equals({ type: 'transcript.created' })
    expect(messages.slice(1)).deep.equals([
      { type: 'transcript.partial', text: 'Ball one.', speech_final: true },
      { type: 'transcript.partial', text: 'Ball one.', speech_final: true }
    ])
    const closed = new Promise(resolve => socket.once('close', resolve))
    socket.send(JSON.stringify({ type: 'audio.done' }))
    await closed
    const heard = (await call(`${served.url}/__e2e/speech`, 'GET')).body
    expect(heard).deep.equals({
      heard: 'Ball one.',
      begun: 2,
      said: ['Ball one.', 'Ball one.']
    })
    standIns.speech.heard = DEFAULT_HEARD
  })

  it('holds only the reads under its prefix, and clears', async function () {
    expect(delayFor(standIns, '/api/v1/teams/t1')).equals(0)
    await call(`${served.url}/__e2e/delay`, 'PUT', {
      prefix: '/api/v1/teams',
      ms: 700
    })
    expect(delayFor(standIns, '/api/v1/teams/t1')).equals(700)
    expect(delayFor(standIns, '/api/v1/games/g1')).equals(0)
    expect(
      (await call(`${served.url}/__e2e/delay`, 'PUT', { prefix: 'x', ms: 1 }))
        .status
    ).equals(400)
    expect(
      (await call(`${served.url}/__e2e/delay`, 'PUT', null)).body
    ).deep.equals({ delay: null })
    expect(delayFor(standIns, '/api/v1/teams/t1')).equals(0)
  })

  it('answers a gated game’s scoring edits stale or refused, counts them, and refuses another mode', async function () {
    const events = `${served.url}/api/v1/games/g1/events`
    const gate = `${served.url}/__e2e/event-gate/g1`
    expect((await call(gate, 'PUT', { mode: 'refuse' })).body).deep.equals({
      mode: 'refuse'
    })
    expect(await call(events, 'POST', { events: [] })).deep.equals({
      status: 400,
      body: {
        code: 'badRequest',
        message: 'The fault server refused this scoring edit'
      }
    })
    expect((await call(gate, 'GET')).body).deep.equals({ arrivals: 1 })
    expect((await call(gate, 'DELETE')).body).deep.equals({ released: true })
    await call(gate, 'PUT', { mode: 'stale' })
    const stale = await call(events, 'POST', { events: [] })
    expect(stale.status).equals(409)
    expect(stale.body.details).deep.equals({ stale: true })
    await call(gate, 'DELETE')
    expect(await call(gate, 'PUT', { mode: 'drop' })).deep.equals({
      status: 400,
      body: { error: 'Expected hold, stale or refuse' }
    })
  })

  it('recognizes a live-provider probe even when the stack runs its ordinary stand-in', async () => {
    const endpoint = served.url + '/__e2e/map-providers/profile'
    expect((await call(endpoint, 'GET')).body).deep.equals({
      live: false,
      fixture: null
    })
    const answer = placesOverride(standIns)('POST', '/v1/places:searchText', {
      textQuery: PLACES_PROBE
    })
    expect((answer as { places: Array<{ id: string }> }).places[0].id).equals(
      STAND_IN_PROBE_ID
    )
  })

  it('sets a map profile, google-down included, only on a stack that can', async () => {
    const endpoint = served.url + '/__e2e/map-providers/profile'
    expect((await call(endpoint, 'PUT', 'google-down')).status).equals(400)
    const asked: string[] = []
    standIns.setMapProfile = profile => {
      asked.push(profile)
      return profile !== 'restore'
    }
    try {
      for (const profile of [
        'keyless',
        'unconfigured',
        'google-down',
        'restore'
      ])
        expect((await call(endpoint, 'PUT', profile)).body).deep.equals({
          changed: profile !== 'restore'
        })
      expect((await call(endpoint, 'PUT', 'fail')).status).equals(400)
      expect(asked).deep.equals([
        'keyless',
        'unconfigured',
        'google-down',
        'restore'
      ])
    } finally {
      standIns.setMapProfile = undefined
    }
  })

  it('scripts a place for a query, a query with none, and clears them all', async function () {
    const places = `${served.url}/__e2e/places`
    expect((await call(places, 'GET')).body).deep.equals({ places: {} })
    expect(
      (await call(places, 'PUT', { query: '  Fenway   PARK ', answer: FENWAY }))
        .body
    ).deep.equals({ places: { 'fenway park': FENWAY } })
    expect(
      (await call(places, 'PUT', { query: 'Nowhere', answer: null })).body
    ).deep.equals({ places: { 'fenway park': FENWAY, nowhere: null } })
    expect((await call(places, 'GET')).body).deep.equals({
      places: { 'fenway park': FENWAY, nowhere: null }
    })
    // The same query again replaces its answer.
    await call(places, 'PUT', { query: 'nowhere', answer: FENWAY })
    expect(standIns.places.get('nowhere')).deep.equals(FENWAY)
    expect((await call(places, 'PUT', null)).body).deep.equals({ places: {} })
    expect(standIns.places.size).equals(0)
  })

  it('refuses a places script with no query, no answer, or an answer that is not a place', async function () {
    const places = `${served.url}/__e2e/places`
    for (const body of [
      { answer: FENWAY },
      { query: '   ', answer: FENWAY },
      { query: 'Fenway' },
      { query: 'Fenway', answer: { id: 'x' } },
      { query: 'Fenway', answer: { ...FENWAY, location: { latitude: 1 } } },
      {
        query: 'Fenway',
        answer: { ...FENWAY, addressComponents: [{ longText: 'Boston' }] }
      }
    ]) {
      const refused = await call(places, 'PUT', body)
      expect(refused.status, JSON.stringify(body)).equals(400)
      expect(refused.body.error).matches(/places script|answer is null/)
    }
    expect(standIns.places.size).equals(0)
  })

  it('answers matching requests with the refusal until it is cleared, and counts them', async function () {
    const refuse = `${served.url}/__e2e/refuse`
    expect(
      (
        await call(refuse, 'PUT', {
          method: 'GET',
          pattern: '^/api/v1/teams/[^/]+/roster$',
          status: 503
        })
      ).body
    ).deep.equals({
      refusal: {
        method: 'GET',
        pattern: '^/api/v1/teams/[^/]+/roster$',
        status: 503,
        hits: 0
      }
    })
    expect(
      await call(`${served.url}/api/v1/teams/t1/roster`, 'GET')
    ).deep.equals({
      status: 503,
      body: {
        code: 'unavailable',
        message: 'The fault server refused this request'
      }
    })
    // Another method or path goes on as before.
    expect(
      (await call(`${served.url}/api/v1/teams/t1/roster`, 'PUT', {})).status
    ).equals(404)
    expect((await call(`${served.url}/api/v1/teams/t1`, 'GET')).status).equals(
      404
    )
    expect((await call(refuse, 'GET')).body.refusal.hits).equals(1)
    await call(refuse, 'PUT', {
      pattern: '^/api/v1/games/g1/events$',
      status: 400,
      body: { code: 'badRequest', message: 'edit refused' }
    })
    expect(
      await call(`${served.url}/api/v1/games/g1/events`, 'POST', {})
    ).deep.equals({
      status: 400,
      body: { code: 'badRequest', message: 'edit refused' }
    })
    expect((await call(refuse, 'PUT', null)).body).deep.equals({
      refusal: null
    })
    expect(
      (await call(`${served.url}/api/v1/games/g1/events`, 'POST', {})).status
    ).equals(404)
    for (const bad of [
      { pattern: '/no-anchor', status: 503 },
      { pattern: '^/x', status: 200 },
      { method: 'get', pattern: '^/x', status: 503 }
    ]) {
      expect((await call(refuse, 'PUT', bad)).status).equals(400)
    }
  })

  it('counts the beacon and lists the requests it forwarded', async function () {
    expect((await call(`${served.url}/__tess/beacon`, 'GET')).status).equals(
      204
    )
    expect((await call(`${served.url}/__e2e/beacon`, 'GET')).body).deep.equals({
      hits: 1
    })
    logForwarded(standIns, 'GET', '/api/v1/teams/t1', 1000)
    logForwarded(standIns, 'GET', '/api/v1/games/g1', 2000)
    const rows = (
      await call(
        `${served.url}/__e2e/requests?since=1500&path=/api/v1/games`,
        'GET'
      )
    ).body.requests
    expect(rows).deep.equals([
      { at: 2000, method: 'GET', path: '/api/v1/games/g1' }
    ])
    for (let i = 0; i < 5001; i++) logForwarded(standIns, 'GET', '/x', 3000)
    expect(standIns.forwarded.length).equals(5000)
    expect((await call(`${served.url}/__e2e/elsewhere`, 'GET')).status).equals(
      404
    )
  })
})

/** A place as `placesAnswers.json` gives one, for a query a test scripts. */
const FENWAY = {
  id: 'e2e-fenway',
  displayName: { text: 'Fenway Park' },
  formattedAddress: '4 Jersey St, Boston, MA 02215, USA',
  location: { latitude: 42.3467, longitude: -71.0972 },
  primaryType: 'stadium',
  addressComponents: [
    { longText: 'Boston', types: ['locality'] },
    { longText: 'Massachusetts', types: ['administrative_area_level_1'] },
    { longText: 'United States', types: ['country'] }
  ]
}

describe('the scripted Places answers', function () {
  let standIns: StandIns
  let served: { server: Server; url: string }
  let places: { server: Server; url: string }
  let google: ReturnType<typeof googlePlaces>
  before(async function () {
    standIns = await startStandIns({ modelPort: 0, speechPort: 0 })
    served = await host(standIns)
    // As the fault server starts it beside the stand-ins.
    places = await startPlacesStub(
      '127.0.0.1',
      undefined,
      0,
      undefined,
      placesOverride(standIns)
    )
    google = googlePlaces({ apiKey: 'e2e', baseUrl: places.url })
  })
  after(async function () {
    places.server.close()
    served.server.close()
    await standIns.close()
  })
  const script = async (query: string, answer: unknown): Promise<void> => {
    await call(`${served.url}/__e2e/places`, 'PUT', { query, answer })
  }

  it('keys a query on its trimmed, lower-cased text with its spaces collapsed', function () {
    expect(placesQueryKey('  Fenway \t PARK\n')).equals('fenway park')
    expect(
      scriptedPlacesAnswer(new Map(), 'POST', '/v1/places:searchText', {
        textQuery: 'x'
      })
    ).equals(undefined)
  })

  it('answers an unscripted query with the file’s place, as before', async function () {
    await script('Fenway Park', FENWAY)
    expect(await google.eventPlaces('Somewhere else', 'venue')).deep.equals([
      {
        id: 'google:e2e-venue',
        name: 'Neutral Field',
        address: '100 Neutral Way, Springfield, IL 62701, USA'
      }
    ])
    expect(await google.autocomplete('Spring', 's1')).deep.equals([
      {
        id: 'google:e2e-city',
        primary: 'Springfield',
        secondary: 'Illinois, USA'
      }
    ])
    expect(await google.coordinates('1 Other Rd')).deep.equals({
      latitude: 39.8,
      longitude: -89.65
    })
    await call(`${served.url}/__e2e/places`, 'PUT', null)
  })

  it('finds a scripted query’s place in a search, a geocode, an autocomplete and its details', async function () {
    await script('Fenway Park', FENWAY)
    expect(await google.eventPlaces(' fenway  park ', 'venue')).deep.equals([
      {
        id: 'google:e2e-fenway',
        name: 'Fenway Park',
        address: '4 Jersey St, Boston, MA 02215, USA'
      }
    ])
    expect(await google.coordinates('FENWAY PARK')).deep.equals({
      latitude: 42.3467,
      longitude: -71.0972
    })
    expect(await google.autocomplete('Fenway Park', 's1')).deep.equals([
      {
        id: 'google:e2e-fenway',
        primary: 'Boston',
        secondary: 'Massachusetts, United States'
      }
    ])
    const venue = await google.venueDetails('e2e-fenway')
    expect(venue).deep.includes({
      placeId: 'e2e-fenway',
      name: 'Fenway Park',
      latitude: 42.3467,
      longitude: -71.0972
    })
    expect(await google.locality('e2e-fenway')).deep.includes({
      city: 'Boston',
      country: 'United States',
      region: 'Massachusetts'
    })
    // Another id still gets the file's details.
    expect((await google.venueDetails('e2e-venue')).name).equals(
      'Neutral Field'
    )
    await call(`${served.url}/__e2e/places`, 'PUT', null)
  })

  it('finds no place for a query scripted null', async function () {
    await script('Atlantis', null)
    expect(await google.eventPlaces('atlantis', 'venue')).deep.equals([])
    expect(await google.autocomplete('Atlantis', 's1')).deep.equals([])
    const missing = await google.coordinates('Atlantis').then(
      () => undefined,
      (error: unknown) => error
    )
    expect(String(missing)).includes('could not be located')
    await call(`${served.url}/__e2e/places`, 'PUT', null)
    expect((await google.eventPlaces('atlantis', 'venue')).length).equals(1)
  })
})

describe('the stack config', function () {
  it('points Places, Tess, recaps and dictation at the stand-ins, and keeps the rest', function () {
    const config = standInConfig(
      {
        sessionSecret: 's',
        tess: { cacheHours: 1 },
        dictation: { model: 'grok-4.3' }
      },
      '127.0.0.1:9300'
    )
    expect(config.sessionSecret).equals('s')
    expect(config.googlePlaces).deep.equals({
      apiKey: 'stub',
      baseUrl: 'http://127.0.0.1:9300'
    })
    expect(config.tess).deep.equals({
      cacheHours: 1,
      apiKey: 'stub',
      baseUrl: 'http://127.0.0.1:9301/v1'
    })
    // Which model is a setting in the database, never a stack's file.
    expect(config.tess).not.have.property('model')
    expect(config.recap).deep.equals({
      apiKey: 'stub',
      baseUrl: 'http://127.0.0.1:9301/v1'
    })
    expect(config.dictation).deep.include({
      model: 'grok-4.3',
      sttUrl: 'ws://127.0.0.1:9302/v1/stt',
      baseUrl: 'http://127.0.0.1:9301/v1'
    })
    expect(standInConfig({}, 'h:1').dictation).deep.include({ apiKey: 'stub' })
  })

  /** The narration the server would run with `config`, read through its schema. */
  const narration = (
    config: Record<string, unknown>
  ): ReturnType<typeof speechSettings> =>
    speechSettings({
      speech: asServerConfig.shape.speech(config.speech),
      dictation: asServerConfig.shape.dictation(config.dictation)
    })

  it('turns narration off, so no placeholder key reaches xAI’s speech', function () {
    const config = standInConfig(
      { speech: { voice: 'leo' }, dictation: { apiKey: 'real' } },
      'h:1'
    )
    expect(config.speech).deep.equals({ voice: 'leo', apiKey: '' })
    expect(narration(config)).equals(null)
    expect(narration(standInConfig({}, 'h:1'))).equals(null)
  })

  it('leaves narration off on real dictation until speech gets its key too', function () {
    // The runner's real-dictation writes its sections over the file afterwards.
    const dictation = { apiKey: 'xai-key', baseUrl: 'https://api.x.ai/v1' }
    expect(narration({ ...standInConfig({}, 'h:1'), dictation })).equals(null)
    expect(
      narration({
        ...standInConfig({}, 'h:1'),
        dictation,
        speech: { apiKey: 'xai-key' }
      })
    ).deep.include({ apiKey: 'xai-key', baseUrl: 'https://api.x.ai/v1' })
  })

  it('rewrites the server config file in place', function () {
    const file = join(mkdtempSync(join(tmpdir(), 'stack-config-')), 'c.json')
    writeFileSync(file, JSON.stringify({ sessionSecret: 's' }))
    rewriteConfigFile(file, '127.0.0.1:9300')
    const written = JSON.parse(readFileSync(file, 'utf8'))
    expect(written.sessionSecret).equals('s')
    expect(written.tess.baseUrl).equals('http://127.0.0.1:9301/v1')
  })

  it('reads the file and the Places address, and refuses anything else', function () {
    expect(
      parseStackConfigArgs(['serverConfig.json', '--places', '127.0.0.1:9300'])
    ).deep.equals({ file: 'serverConfig.json', places: '127.0.0.1:9300' })
    expect(parseStackConfigArgs(['--places', 'h:1', 'c.json'])).deep.equals({
      file: 'c.json',
      places: 'h:1'
    })
    expect(() => parseStackConfigArgs(['c.json'])).throws(/usage/)
    expect(() => parseStackConfigArgs(['c.json', '--places', 'nope'])).throws(
      /usage/
    )
  })
})
