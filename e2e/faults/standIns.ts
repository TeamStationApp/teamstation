import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { WebSocketServer } from 'ws'

import {
  type FakeAnswer,
  type FakeAnthropic,
  fakeAnthropic,
  type FakeRecapScript,
  type ScriptEntry
} from '../../src/test/fakeAnthropic'
import type { PlacesOverride } from '../core/placesStub'
import { PLACES_PROBE, STAND_IN_PROBE_ID } from '../fixtures/livePlaces'
import { ScoringOutage } from './scoringOutage'
import type { MapProfile, readLivePlacesProfile } from './stackConfig'

/**
 * The services a stack's server calls that a test scripts: Tess's model, which
 * writes the recaps too, and dictation's recogniser, each on a loopback port
 * of its own, and what the fault server does on the way to the API for them, a
 * read delay and a log of the requests it forwarded. The fault server hosts
 * them; `stackConfig.ts` points the server at their ports.
 */

/** Where the scripted model listens: Tess's, dictation's and recaps' Anthropic. */
export const MODEL_PORT = 9301
/** Where the speech recogniser listens: dictation's xAI STT socket. */
export const SPEECH_PORT = 9302
/** The path the recogniser answers on, as xAI's does. */
export const SPEECH_PATH = '/v1/stt'
/** What the recogniser hears until a test says otherwise. */
export const DEFAULT_HEARD = 'Where are my team settings?'
/** How many forwarded requests the log keeps. */
const LOG_LIMIT = 5000

/** A script entry as JSON carries it: the pattern by its source and flags. */
export interface WireScriptEntry {
  match: { source: string; flags: string }
  rounds: FakeAnswer[]
}

/**
 * A script for the wire: its patterns written out. An answer that takes no
 * argument is one that only waited for something the script's maker knows
 * by now, such as the origin, and is written as what it answers; one that
 * reads the request cannot go.
 */
export function toWire(entries: readonly ScriptEntry[]): WireScriptEntry[] {
  return entries.map(entry => ({
    match: { source: entry.match.source, flags: entry.match.flags },
    rounds: entry.rounds.map(round => {
      if (typeof round !== 'function') return round
      if (round.length === 0) return (round as () => FakeAnswer)()
      throw new Error(
        `the script for /${entry.match.source}/ answers from the request, which a stack cannot run`
      )
    })
  }))
}

/** A script read off the wire, or an error saying what is wrong with it. */
export function fromWire(value: unknown): ScriptEntry[] {
  if (!Array.isArray(value)) throw new Error('the script is not a list')
  return value.map((row, index) => {
    const entry = row as Partial<WireScriptEntry>
    if (
      typeof entry.match?.source !== 'string' ||
      typeof entry.match.flags !== 'string' ||
      !Array.isArray(entry.rounds)
    ) {
      throw new Error(
        `script entry ${index} needs match.source, match.flags and rounds`
      )
    }
    return {
      match: new RegExp(entry.match.source, entry.match.flags),
      rounds: entry.rounds
    }
  })
}

/** The recogniser: what it says it heard, and what it was asked to hear. */
export interface Speech {
  heard: string
  /** Utterances started: audio after the last one ended. */
  begun: number
  /** What each finished utterance was heard as. */
  said: string[]
}

/**
 * xAI's STT socket, as `src/server/dictation/stt.ts` speaks to it: a socket
 * is ready once it says `transcript.created`; audio starts an utterance;
 * `finalize` ends it, answered with one `transcript.partial` flagged
 * `speech_final` carrying what the recogniser hears; `audio.done` ends the
 * socket.
 */
export async function startSpeech(
  speech: Speech,
  host: string,
  port: number
): Promise<{ server: Server; url: string }> {
  const server = createServer((_req, res) => {
    res.writeHead(404)
    res.end()
  })
  const sockets = new WebSocketServer({ server, path: SPEECH_PATH })
  sockets.on('connection', socket => {
    let speaking = false
    socket.send(JSON.stringify({ type: 'transcript.created' }))
    socket.on('message', (data, binary) => {
      if (binary) {
        if (!speaking) speech.begun++
        speaking = true
        return
      }
      let message: { type?: unknown }
      try {
        message = JSON.parse((data as Buffer).toString()) as { type?: unknown }
      } catch {
        return
      }
      if (message.type === 'finalize') {
        speaking = false
        speech.said.push(speech.heard)
        socket.send(
          JSON.stringify({
            type: 'transcript.partial',
            text: speech.heard,
            speech_final: true
          })
        )
      } else if (message.type === 'audio.done') {
        socket.close()
      }
    })
  })
  await listen(server, host, port)
  return { server, url: `ws://${host}:${portOf(server)}${SPEECH_PATH}` }
}

/**
 * A place a test scripts for one query, in the shape the Places answers in
 * `e2e/fixtures/placesAnswers.json` give it: `placeDetails`'s, with
 * `searchText`'s `primaryType` when it has one.
 */
export interface ScriptedPlace {
  id: string
  displayName: { text: string }
  formattedAddress: string
  location: { latitude: number; longitude: number }
  primaryType?: string
  addressComponents?: Array<{ longText: string; types: string[] }>
}

const harbor = {
  id: 'e2e-harbor-field',
  displayName: { text: 'Harbor Field' },
  formattedAddress: '1 Demo Way, Demo City',
  location: { latitude: 34, longitude: 13 },
  primaryType: 'park'
}
const features = [
  {
    properties: {
      osm_id: 1,
      osm_type: 'way',
      osm_key: 'leisure',
      name: 'Harbor Field',
      city: 'Demo City',
      state: 'Demo Region',
      country: 'US',
      street: 'Demo Way',
      housenumber: '1'
    },
    geometry: { type: 'Point', coordinates: [13, 35] }
  }
]

type MapMode = 'answer' | 'empty'
interface MapProviders {
  mode: MapMode | null
  google: number
  photon: number
}
export function placesOverride(standIns: StandIns): PlacesOverride {
  return (method, path, body) => {
    const state = standIns.mapProviders
    const pathname = new URL(path, 'http://places').pathname
    if (
      method === 'POST' &&
      pathname === '/v1/places:searchText' &&
      (body as { textQuery?: unknown } | null)?.textQuery === PLACES_PROBE
    )
      return { places: [{ ...harbor, id: STAND_IN_PROBE_ID }] }
    if (
      state.mode != null &&
      method === 'POST' &&
      pathname === '/v1/places:searchText'
    ) {
      state.google++
      return { places: state.mode === 'empty' ? [] : [harbor] }
    }
    if (method === 'GET' && pathname === '/photon/api') {
      state.photon++
      return { type: 'FeatureCollection', features }
    }
    return scriptedPlacesAnswer(standIns.places, method, path, body)
  }
}

/**
 * A lookup's query as the scripted answers key it: the text the server
 * sends (autocomplete's `input`, a text search's or a geocode's
 * `textQuery`), trimmed, lower-cased and with its spaces collapsed.
 */
export function placesQueryKey(query: string): string {
  return query.trim().replace(/\s+/g, ' ').toLowerCase()
}

function scriptedPlace(value: unknown): ScriptedPlace {
  const place = value as Partial<ScriptedPlace> | null
  const point = place?.location
  if (
    place == null ||
    typeof place.id !== 'string' ||
    place.id === '' ||
    typeof place.displayName?.text !== 'string' ||
    typeof place.formattedAddress !== 'string' ||
    typeof point?.latitude !== 'number' ||
    typeof point.longitude !== 'number' ||
    (place.primaryType != null && typeof place.primaryType !== 'string') ||
    (place.addressComponents != null &&
      (!Array.isArray(place.addressComponents) ||
        place.addressComponents.some(
          row =>
            typeof row?.longText !== 'string' ||
            !Array.isArray(row.types) ||
            row.types.some(type => typeof type !== 'string')
        )))
  ) {
    throw new Error(
      'the answer is null or a place: { id, displayName: { text }, formattedAddress, location: { latitude, longitude }, primaryType?, addressComponents? }'
    )
  }
  return {
    id: place.id,
    displayName: { text: place.displayName.text },
    formattedAddress: place.formattedAddress,
    location: { latitude: point.latitude, longitude: point.longitude },
    ...(place.primaryType == null ? {} : { primaryType: place.primaryType }),
    ...(place.addressComponents == null
      ? {}
      : { addressComponents: place.addressComponents })
  }
}

/** An autocomplete suggestion for `place`: its city, then its region and country. */
function suggestionOf(place: ScriptedPlace): unknown {
  const component = (type: string): string | undefined =>
    place.addressComponents?.find(row => row.types.includes(type))?.longText
  const secondary = [
    component('administrative_area_level_1'),
    component('country')
  ].filter(part => part != null)
  return {
    placePrediction: {
      placeId: place.id,
      structuredFormat: {
        mainText: { text: component('locality') ?? place.displayName.text },
        ...(secondary.length === 0
          ? {}
          : { secondaryText: { text: secondary.join(', ') } })
      }
    }
  }
}

/**
 * The scripted answer to a Places request, or undefined for the stand-in's
 * usual one: an autocomplete or text search (a geocode is one) whose query
 * has a scripted answer finds that place, or none for null; a details
 * lookup for a scripted place's id gets that place.
 */
export function scriptedPlacesAnswer(
  scripted: ReadonlyMap<string, ScriptedPlace | null>,
  method: string,
  path: string,
  body: unknown
): unknown {
  if (scripted.size === 0) return undefined
  const pathname = new URL(path, 'http://places').pathname
  const sent = body as { input?: unknown; textQuery?: unknown } | undefined
  if (method === 'POST' && pathname === '/v1/places:autocomplete') {
    if (typeof sent?.input !== 'string') return undefined
    const key = placesQueryKey(sent.input)
    if (!scripted.has(key)) return undefined
    const place = scripted.get(key)
    return { suggestions: place == null ? [] : [suggestionOf(place)] }
  }
  if (method === 'POST' && pathname === '/v1/places:searchText') {
    if (typeof sent?.textQuery !== 'string') return undefined
    const key = placesQueryKey(sent.textQuery)
    if (!scripted.has(key)) return undefined
    const place = scripted.get(key)
    return { places: place == null ? [] : [place] }
  }
  if (method === 'GET' && pathname.startsWith('/v1/places/')) {
    const id = decodeURIComponent(pathname.slice('/v1/places/'.length))
    for (const place of scripted.values()) {
      if (place?.id === id) return place
    }
  }
  return undefined
}

/** The API requests the fault server forwarded, newest last. */
export interface Forwarded {
  at: number
  method: string
  path: string
}

export interface StandIns {
  scoringOutage: ScoringOutage
  model: FakeAnthropic
  speech: Speech
  /** API reads held back, by path prefix, and for how long. */
  delay: { prefix: string; ms: number } | null
  /** Hits on `/__tess/beacon`, which a remote load from rich HTML makes. */
  beaconHits: number
  /** API requests answered with a status in place of the API, until cleared. */
  refusal: Refusal | null
  eventGates: Map<
    string,
    {
      mode: 'hold' | 'stale' | 'refuse'
      arrivals: number
      pending: Set<() => void>
    }
  >
  forwarded: Forwarded[]
  /** Scripted Places answers, by `placesQueryKey`; null finds no place. */
  places: Map<string, ScriptedPlace | null>
  mapProviders: MapProviders
  setMapProfile?: (profile: MapProfile) => boolean
  readLivePlaces?: () => ReturnType<typeof readLivePlacesProfile>
  speechUrl: string
  close: () => Promise<void>
}

/** The scripted model and the recogniser, on their loopback ports. */
export async function startStandIns(
  options: {
    host?: string
    modelPort?: number
    speechPort?: number
    setMapProfile?: (profile: MapProfile) => boolean
    readLivePlaces?: () => ReturnType<typeof readLivePlacesProfile>
  } = {}
): Promise<StandIns> {
  const host = options.host ?? '127.0.0.1'
  const model = await fakeAnthropic({
    host,
    port: options.modelPort ?? MODEL_PORT,
    cacheTokens: { write: 300, read: 900 }
  })
  const speech: Speech = { heard: DEFAULT_HEARD, begun: 0, said: [] }
  const recogniser = await startSpeech(
    speech,
    host,
    options.speechPort ?? SPEECH_PORT
  )
  const scoringOutage = new ScoringOutage()
  const standIns: StandIns = {
    scoringOutage,
    model,
    speech,
    delay: null,
    beaconHits: 0,
    refusal: null,
    forwarded: [],
    places: new Map(),
    mapProviders: { mode: null, google: 0, photon: 0 },
    setMapProfile: options.setMapProfile,
    readLivePlaces: options.readLivePlaces,
    eventGates: new Map(),
    speechUrl: recogniser.url,
    close: async () => {
      scoringOutage.close()
      await model.close()
      await new Promise<void>(resolve => {
        recogniser.server.close(() => {
          resolve()
        })
        recogniser.server.closeAllConnections()
      })
    }
  }
  return standIns
}

/** How long the proxy holds a request for `path` before it forwards it. */
export function delayFor(standIns: StandIns, path: string): number {
  const delay = standIns.delay
  return delay != null && path.startsWith(delay.prefix) ? delay.ms : 0
}

/** Hold only the targeted game's writes. Reads, health checks and other games pass. */
export function gateEvent(
  standIns: StandIns,
  req: IncomingMessage,
  res: ServerResponse,
  resume: () => void
): boolean {
  const game = /^\/api\/v1\/games\/([\w-]+)\/events$/.exec(
    new URL(req.url ?? '/', 'http://faults').pathname
  )?.[1]
  const gate = game == null ? undefined : standIns.eventGates.get(game)
  if (req.method !== 'POST' || gate == null) return false
  gate.arrivals++
  if (gate.mode === 'refuse') {
    req.resume()
    json(res, 400, {
      code: 'badRequest',
      message: 'The fault server refused this scoring edit'
    })
  } else if (gate.mode === 'stale') {
    req.resume()
    json(res, 409, {
      code: 'conflict',
      message: 'Somebody else changed the lineups',
      details: { stale: true }
    })
  } else {
    gate.pending.add(resume)
    res.once('close', () => gate.pending.delete(resume))
  }
  return true
}

/** What `refuse` answers in place of the API, and for which requests. */
export interface Refusal {
  /** Only this method, or every method when absent. */
  method?: string
  /** The request's path (without its query) matches this. */
  pattern: RegExp
  /** The pattern as it was given. */
  source: string
  status: number
  body: unknown
  hits: number
}

/**
 * Answers a request the refusal matches with its status and body instead of
 * forwarding it, and counts it. Answers true when it did.
 */
export function refuseRequest(
  standIns: StandIns,
  req: IncomingMessage,
  res: ServerResponse
): boolean {
  const refusal = standIns.refusal
  if (refusal == null) return false
  if (refusal.method != null && req.method !== refusal.method) return false
  const path = new URL(req.url ?? '/', 'http://faults').pathname
  if (!refusal.pattern.test(path)) return false
  refusal.hits++
  req.resume()
  json(res, refusal.status, refusal.body)
  return true
}

/** Logs a request the proxy forwards, keeping the newest. */
export function logForwarded(
  standIns: StandIns,
  method: string,
  path: string,
  at = Date.now()
): void {
  standIns.forwarded.push({ at, method, path })
  if (standIns.forwarded.length > LOG_LIMIT) standIns.forwarded.shift()
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function bodyOf(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  const text = Buffer.concat(chunks).toString()
  return text === '' ? undefined : JSON.parse(text)
}

/**
 * How a test asks for recaps to be answered: held until the next word on
 * them, failed with a status or a stop reason, or with this document.
 */
function recapScript(body: unknown): FakeRecapScript {
  const keys = ['hold', 'fail', 'document']
  const { hold, fail, document } = (body ?? {}) as Record<string, unknown>
  if (
    body == null ||
    typeof body !== 'object' ||
    Object.keys(body).some(key => !keys.includes(key)) ||
    (hold !== undefined && typeof hold !== 'boolean') ||
    (fail !== undefined &&
      typeof fail !== 'string' &&
      !(Number.isInteger(fail) && Number(fail) >= 400 && Number(fail) <= 599))
  )
    throw new Error(
      'the recap script is { hold?: boolean, fail?: a status from 400 to 599 or a stop reason, document? }'
    )
  return {
    ...(hold === undefined ? {} : { hold }),
    ...(fail === undefined ? {} : { fail: fail as number | string }),
    ...(document === undefined ? {} : { document })
  }
}

/**
 * The stand-ins' routes. `/__tess/beacon` is public, as the scripted HTML
 * reaches it; the rest are under `/__e2e/` and the caller has checked the
 * token:
 *
 *   PUT /__e2e/model/script  [{ match: { source, flags }, rounds }]
 *   GET /__e2e/model/calls   { calls, totals }
 *   PUT /__e2e/model/recap   { hold?, fail?, document? }
 *   DELETE /__e2e/model/recap  releases what is held, and resets
 *   PUT /__e2e/model/unknown  the model slugs it does not know
 *   PUT /__e2e/model/slugCheck  { status }: fails every question about a slug,
 *                               or answers again when null
 *   PUT /__e2e/model/tokens  how many tokens a character takes, or null for
 *                            the fixed counts
 *   PUT /__e2e/speech        { heard }
 *   GET /__e2e/speech        { heard, begun, said }
 *   PUT /__e2e/delay         { prefix, ms } | null
 *   PUT /__e2e/places        { query, answer: place | null } | null
 *   GET /__e2e/places        { places: { [query]: place | null } }
 *   PUT /__e2e/refuse        { method?, pattern, status, body? } | null
 *   GET /__e2e/refuse        { refusal: { method, pattern, status, hits } | null }
 *   GET /__e2e/beacon        { hits }
 *   GET /__e2e/requests?since=<ms>&path=<prefix>  { requests }
 *
 * Answers true when the route was one of these.
 */
export function standInRoute(
  standIns: StandIns,
  route: string,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL
): boolean {
  const put = (apply: (body: unknown) => unknown): void => {
    bodyOf(req)
      .then(body => {
        json(res, 200, apply(body))
      })
      .catch((error: unknown) => {
        json(res, 400, {
          error: error instanceof Error ? error.message : String(error)
        })
      })
  }
  const networkGame = /^network-gate\/([\w-]+)$/.exec(route)?.[1]
  if (networkGame != null) {
    const gate = standIns.scoringOutage
    if (req.method === 'PUT')
      put(body => {
        gate.set(networkGame, (body as { mode?: unknown } | null)?.mode)
        return gate.status(networkGame)
      })
    else if (req.method === 'GET') json(res, 200, gate.status(networkGame))
    else if (req.method === 'DELETE') {
      gate.release(networkGame)
      json(res, 200, { released: true })
    } else return false
    return true
  }
  const game = /^event-gate\/([\w-]+)$/.exec(route)?.[1]
  if (game != null) {
    const gate = standIns.eventGates.get(game)
    if (req.method === 'PUT')
      put(body => {
        const mode = (body as { mode?: unknown } | null)?.mode
        if (mode !== 'hold' && mode !== 'stale' && mode !== 'refuse')
          throw new Error('Expected hold, stale or refuse')
        if (gate != null) throw new Error('The game already has a gate')
        standIns.eventGates.set(game, { mode, arrivals: 0, pending: new Set() })
        return { mode }
      })
    else if (req.method === 'DELETE') {
      standIns.eventGates.delete(game)
      for (const resume of gate?.pending ?? []) resume()
      json(res, 200, { released: true })
    } else if (req.method === 'GET')
      json(res, 200, { arrivals: gate?.arrivals ?? 0 })
    else return false
  } else if (route === 'model/script' && req.method === 'PUT') {
    put(body => {
      standIns.model.setScript(fromWire(body))
      return { entries: (body as unknown[]).length }
    })
  } else if (route === 'model/recap' && req.method === 'PUT') {
    put(body => {
      const script = recapScript(body)
      standIns.model.setRecap(script)
      return script
    })
  } else if (route === 'model/recap' && req.method === 'DELETE') {
    standIns.model.setRecap()
    json(res, 200, { released: true })
  } else if (route === 'model/unknown' && req.method === 'PUT') {
    put(body => {
      if (!Array.isArray(body) || body.some(slug => typeof slug !== 'string'))
        throw new Error('the unknown models are a list of slugs')
      standIns.model.setUnknown(body as string[])
      return { unknown: body as string[] }
    })
  } else if (route === 'model/slugCheck' && req.method === 'PUT') {
    put(body => {
      const status = (body as { status?: unknown } | null)?.status
      if (
        status !== null &&
        !(
          Number.isInteger(status) &&
          Number(status) >= 400 &&
          Number(status) <= 599
        )
      )
        throw new Error('the slug check is { status: 400 to 599, or null }')
      standIns.model.setSlugCheck(status as number | null)
      return { status }
    })
  } else if (route === 'model/tokens' && req.method === 'PUT') {
    put(body => {
      if (body !== null && !(typeof body === 'number' && body > 0))
        throw new Error(
          'the tokens of a character are a number above 0, or null'
        )
      standIns.model.setTokens(body)
      return { perCharacter: body }
    })
  } else if (route === 'model/calls' && req.method === 'GET') {
    json(res, 200, {
      calls: standIns.model.calls,
      totals: standIns.model.totals()
    })
  } else if (route === 'speech' && req.method === 'PUT') {
    put(body => {
      const heard = (body as { heard?: unknown } | undefined)?.heard
      if (typeof heard !== 'string') throw new Error('heard is a string')
      standIns.speech.heard = heard
      return { heard }
    })
  } else if (route === 'speech' && req.method === 'GET') {
    json(res, 200, standIns.speech)
  } else if (route === 'delay' && req.method === 'PUT') {
    put(body => {
      if (body == null) {
        standIns.delay = null
        return { delay: null }
      }
      const { prefix, ms } = body as { prefix?: unknown; ms?: unknown }
      if (
        typeof prefix !== 'string' ||
        !prefix.startsWith('/') ||
        typeof ms !== 'number' ||
        ms < 0 ||
        ms > 60000
      ) {
        throw new Error('the delay is null or { prefix: "/…", ms: 0 to 60000 }')
      }
      standIns.delay = { prefix, ms }
      return { delay: standIns.delay }
    })
  } else if (route === 'map-providers' && req.method === 'GET') {
    const { google, photon } = standIns.mapProviders
    json(res, 200, { google, photon })
  } else if (route === 'map-providers' && req.method === 'PUT') {
    put(body => {
      const setting = body as { mode?: unknown; reset?: unknown } | null
      const mode = setting === null ? null : setting?.mode
      if (mode !== null && mode !== 'answer' && mode !== 'empty')
        throw new Error(
          'Choose answer or empty, or null to restore ordinary Places answers'
        )
      if (mode === null || setting?.reset === true)
        standIns.mapProviders = { mode, google: 0, photon: 0 }
      else standIns.mapProviders.mode = mode
      const { google, photon } = standIns.mapProviders
      return { google, photon }
    })
  } else if (route === 'map-providers/profile' && req.method === 'GET') {
    try {
      json(
        res,
        200,
        standIns.readLivePlaces?.() ?? { live: false, fixture: null }
      )
    } catch {
      json(res, 503, { error: 'The stack’s Places settings could not be read' })
    }
  } else if (route === 'map-providers/profile' && req.method === 'PUT') {
    put(body => {
      if (
        (body !== 'keyless' &&
          body !== 'unconfigured' &&
          body !== 'google-down' &&
          body !== 'restore') ||
        standIns.setMapProfile == null
      )
        throw new Error('Choose a map profile on a configured stack')
      return { changed: standIns.setMapProfile(body) }
    })
  } else if (route === 'places' && req.method === 'PUT') {
    put(body => {
      if (body === null) {
        standIns.places.clear()
        return scriptedPlaces(standIns)
      }
      const { query, answer } = (body ?? {}) as {
        query?: unknown
        answer?: unknown
      }
      if (
        typeof query !== 'string' ||
        placesQueryKey(query) === '' ||
        answer === undefined
      ) {
        throw new Error(
          'the places script is null or { query: "…", answer: place | null }'
        )
      }
      standIns.places.set(
        placesQueryKey(query),
        answer === null ? null : scriptedPlace(answer)
      )
      return scriptedPlaces(standIns)
    })
  } else if (route === 'places' && req.method === 'GET') {
    json(res, 200, scriptedPlaces(standIns))
  } else if (route === 'refuse' && req.method === 'PUT') {
    put(body => {
      if (body == null) {
        standIns.refusal = null
        return { refusal: null }
      }
      const {
        method,
        pattern,
        status,
        body: answer
      } = body as {
        method?: unknown
        pattern?: unknown
        status?: unknown
        body?: unknown
      }
      if (
        (method != null &&
          (typeof method !== 'string' || !/^[A-Z]+$/.test(method))) ||
        typeof pattern !== 'string' ||
        !pattern.startsWith('^/') ||
        typeof status !== 'number' ||
        !Number.isInteger(status) ||
        status < 400 ||
        status > 599
      ) {
        throw new Error(
          'the refusal is null or { method?: "GET", pattern: "^/…", status: 400 to 599, body? }'
        )
      }
      standIns.refusal = {
        ...(method == null ? {} : { method }),
        pattern: new RegExp(pattern),
        source: pattern,
        status,
        body: answer ?? {
          code: status < 500 ? 'badRequest' : 'unavailable',
          message: 'The fault server refused this request'
        },
        hits: 0
      }
      return { refusal: describeRefusal(standIns.refusal) }
    })
  } else if (route === 'refuse' && req.method === 'GET') {
    json(res, 200, {
      refusal:
        standIns.refusal == null ? null : describeRefusal(standIns.refusal)
    })
  } else if (route === 'beacon' && req.method === 'GET') {
    json(res, 200, { hits: standIns.beaconHits })
  } else if (route === 'requests' && req.method === 'GET') {
    const since = Number(url.searchParams.get('since') ?? 0)
    const prefix = url.searchParams.get('path') ?? '/'
    json(res, 200, {
      requests: standIns.forwarded.filter(
        row => row.at >= since && row.path.startsWith(prefix)
      )
    })
  } else {
    return false
  }
  return true
}

/** The scripted Places answers, as `/__e2e/places` reports them. */
function scriptedPlaces(standIns: StandIns): {
  places: Record<string, ScriptedPlace | null>
} {
  return { places: Object.fromEntries(standIns.places) }
}

/** Answers and counts `/__tess/beacon`; true when the request was it. */
export function beaconRoute(
  standIns: StandIns,
  req: IncomingMessage,
  res: ServerResponse
): boolean {
  const path = new URL(req.url ?? '/', 'http://faults').pathname
  if (path !== '/__tess/beacon') return false
  standIns.beaconHits++
  res.writeHead(204)
  res.end()
  return true
}

async function listen(
  server: Server,
  host: string,
  port: number
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve()
    })
  })
}

function portOf(server: Server): number {
  return (server.address() as AddressInfo).port
}

function describeRefusal(refusal: Refusal): {
  method: string | null
  pattern: string
  status: number
  hits: number
} {
  return {
    method: refusal.method ?? null,
    pattern: refusal.source,
    status: refusal.status,
    hits: refusal.hits
  }
}
