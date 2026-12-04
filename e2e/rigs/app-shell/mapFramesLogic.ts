/**
 * What the map scenarios read off a built page's Content-Security-Policy,
 * as values: no page, frame or device here.
 */

/** The origins `cspFor` (`src/buildCsp.mjs`) builds a policy from. */
export interface PolicyOrigins {
  api: string | undefined
  socket: string | undefined
  media: string[]
  logs: string | undefined
}

/** The sources one directive of a `<meta>` policy names, in order. */
export function directiveSources(policy: string, name: string): string[] {
  for (const directive of policy.split(';')) {
    const [head, ...sources] = directive.trim().split(/\s+/)
    if (head === name) return sources
  }
  return []
}

/**
 * The origins a page's policy was built with, read back from it: the media
 * origins `media-src` names beside the page itself, and in `connect-src` the
 * API with its socket and the origin the page logs to. A stack's build takes
 * these from its own deployment, which a test does not know; rebuilding the
 * policy from them proves it holds nothing `cspFor` would not have put there.
 */
export function policyOrigins(policy: string): PolicyOrigins {
  const media = directiveSources(policy, 'media-src').filter(
    source => source !== "'self'" && source !== 'blob:'
  )
  const connect = directiveSources(policy, 'connect-src').filter(
    source => source !== "'self'" && !media.includes(source)
  )
  const socket = connect.find(source => /^wss?:\/\//i.test(source))
  const api =
    socket == null
      ? undefined
      : connect.find(source => source === socket.replace(/^ws/i, 'http'))
  const paired = api == null ? [] : [api, socket]
  // Anything else is the log origin; a second one is left out, so a policy
  // rebuilt from these differs from one that names it.
  const logs = connect.find(source => !paired.includes(source))
  return {
    api,
    socket: api == null ? undefined : socket,
    media,
    logs
  }
}

/**
 * `cspFor`'s signature. TypeScript reads the JavaScript default of its
 * second parameter, `undefined`, as that parameter's only type.
 */
export type PolicyBuilder = (
  origins: PolicyOrigins,
  bannerStylesheet?: string
) => string

/** Where the iOS app banner's stylesheet is, under the build's API. */
export const BANNER_STYLESHEET_PATH = '/node/ios-app-banner'

/** A hash source (`'sha256-…'`, `'sha384-…'`, `'sha512-…'`). */
const HASH = /^'sha(256|384|512)-[^']+'$/

/**
 * `script-src`'s sources: the hashes of the inline scripts it lets run, and
 * every other source.
 */
export function scriptSources(policy: string): {
  sources: string[]
  hashes: string[]
} {
  const all = directiveSources(policy, 'script-src')
  return {
    sources: all.filter(source => !HASH.test(source)),
    hashes: all.filter(source => HASH.test(source))
  }
}

/**
 * The banner stylesheet a page's policy was built with (`cspFor`'s second
 * argument), read back from it. Under an absolute API, `style-src` names it.
 * Under the page's own API, `cspFor` writes only the hash of the banner's
 * inline script, so any name stands for it. Undefined for a policy built
 * without the banner, whose `script-src` holds no hash.
 */
export function policyBanner(policy: string): string | undefined {
  const named = directiveSources(policy, 'style-src').find(source =>
    source.endsWith(BANNER_STYLESHEET_PATH)
  )
  if (named != null) return named
  return scriptSources(policy).hashes.length > 0
    ? `/api/v1${BANNER_STYLESHEET_PATH}`
    : undefined
}

/**
 * Google's sources a policy names other than its fonts, wildcards included.
 * The maps draw in a frame of their own, so the page names none.
 */
export function googleSourcesBeyondFonts(policy: string): string[] {
  return policy
    .split(/[\s;]+/)
    .filter(source => /^https:.*(googleapis|gstatic)\.com$/.test(source))
    .filter(source => !source.slice('https://'.length).startsWith('fonts.'))
}

/** The venue read the map scenarios use: its map settings and its fields. */
export interface VenueRead {
  map: Record<string, unknown>
  fields: Array<{
    id: string
    pin: { latitude: number; longitude: number } | null
  }>
}

/** A venue read with Google's key put in its map settings. */
export function keyedVenue(venue: VenueRead, key: string): VenueRead {
  return { ...venue, map: { ...venue.map, googleMapsApiKey: key } }
}

/** A mocked JSON answer, as maestro-d's `mockNetwork` takes it. */
export function jsonAnswer(body: unknown): {
  status: number
  headers: Record<string, string>
  body: string
} {
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  }
}

/** The pages the map scenarios open, from the map-venue world's ids. */
export function mapPaths(ids: Record<string, string>): {
  field: string
  venue: string
  game: string
} {
  return {
    field: `/venues/${ids.venue}/fields/${ids.field}`,
    venue: `/venues/${ids.venue}`,
    game: `/games/${ids.game}?section=info`
  }
}
