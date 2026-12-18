import { type Request, Router } from 'express'

import { updateRequired } from '../../common/errors'
import { MINIMUM_APP_PROTOCOL, PROTOCOL_HEADER } from '../../common/gameSocket'

/** What a 1.x app is told when it asks for a season by its old address. */
export const LEGACY_SEASON_MESSAGE =
  'Update TeamStation to keep using divisions.'

/**
 * The paths 1.x builds used for what 2.0 calls a division. A path under
 * `/seasons/` counts only when its next segment is a division id (`sea_`).
 */
const LEGACY_PATHS = [
  /^\/seasons\/sea_/,
  /^\/(?:groups|me\/groups|me\/follows|manage)\/season(?:\/|$)/
]
/**
 * The list and the create, which 2.0 serves at `/divisions`. A thin season's
 * list names its league (`?league=`) and its create a `leagueId`.
 */
const LEGACY_LIST = /^\/seasons\/?$/
const LEGACY_PRIORITY = /^\/leagues\/[^/]+\/umpire-season-priority\/?$/
/** The umpire schedule's sort keys that named the division's field. */
const LEGACY_SORT_KEYS = new Set(['season', 'seasonPriority'])
/** A key naming a group's kind: `kind`, `type`, or one ending in either. */
const KIND_KEY = /^(?:kind|type)$|(?:Kind|Type)$/
/** How deep into a body or a query the 1.x names are looked for. */
const MOST_DEPTH = 4

/** A query value as its strings, whether it came once or repeated. */
function valuesOf(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Whether one key and what it holds is a 1.x name for a division: a key
 * naming a season holding a division id (`sea_`), or a list holding one, or
 * a `season` holding the object to make one from; or a group's kind given as
 * `season`.
 */
function isLegacyPair(key: string, held: unknown): boolean {
  if (/season/i.test(key)) {
    if (valuesOf(held).some(id => id.startsWith('sea_'))) return true
    if (key === 'season' && isRecord(held)) return true
  }
  return KIND_KEY.test(key) && valuesOf(held).includes('season')
}

/** Whether `value`, a parsed body or query, holds a 1.x pair at any depth. */
function holdsLegacyPair(value: unknown, depth = 0): boolean {
  if (depth > MOST_DEPTH) return false
  if (Array.isArray(value))
    return value.some(item => holdsLegacyPair(item, depth + 1))
  if (!isRecord(value)) return false
  return Object.entries(value).some(
    ([key, held]) => isLegacyPair(key, held) || holdsLegacyPair(held, depth + 1)
  )
}

/**
 * An analytics batch names no protocol. A 1.x build's `season` page and
 * entity are counted as a season's until it updates.
 */
function isAnalyticsBatch(req: Pick<Request, 'method' | 'path'>): boolean {
  return req.method === 'POST' && req.path === '/analytics/events'
}

/**
 * Whether a request's address is one only a 1.x build or a caller written
 * for it sends: a path that names a season where 2.0 names a division, or a
 * query that does, by a key or a kind. `path` is below `/api/v1`. What it
 * reads is there before the body is, so the API key ceiling asks it too.
 */
export function isLegacySeasonAddress(
  req: Pick<Request, 'method' | 'path' | 'query'>
): boolean {
  const { method, path } = req
  if (LEGACY_PATHS.some(pattern => pattern.test(path))) return true
  const query = req.query as Record<string, unknown>
  // A create's `leagueId` is in its body, which `isLegacySeasonRequest` reads.
  if (method === 'GET' && LEGACY_LIST.test(path) && query.league === undefined)
    return true
  if (method === 'PUT' && LEGACY_PRIORITY.test(path)) return true
  if (isAnalyticsBatch(req)) return false
  if (query.priorSeasons !== undefined) return true
  if (
    valuesOf(query.sort)
      .flatMap(sort => sort.split(','))
      .some(key => LEGACY_SORT_KEYS.has(key.replace(/^-/, '')))
  )
    return true
  return holdsLegacyPair(query)
}

/**
 * Whether a request is one only a 1.x build or a caller written for it
 * sends: its address (`isLegacySeasonAddress`), a create at `/seasons` with
 * no `leagueId`, or a JSON body (as `jsonBody` parsed it ahead of this
 * router) that names a season by a key or a kind. A route would read the
 * unknown name as absent: answer every row, or make a team in no division.
 * Any protocol and none: a script that names none sends these too. A thin
 * season's id (`szn_`) is not a division's, and passes.
 */
export function isLegacySeasonRequest(
  req: Pick<Request, 'method' | 'path' | 'query' | 'body'>
): boolean {
  const body = req.body as unknown
  return (
    isLegacySeasonAddress(req) ||
    (req.method === 'POST' &&
      LEGACY_LIST.test(req.path) &&
      !(isRecord(body) && body.leagueId !== undefined)) ||
    (!isAnalyticsBatch(req) && holdsLegacyPair(body))
  )
}

/**
 * What a live scoring session sends that an app below `MINIMUM_APP_PROTOCOL`
 * may still send. A phone part way through scoring a game when its server
 * moves to 2.0 delivers the saves it already queued, rather than stranding
 * them; its first call outside this list brings up its update notice, and
 * nothing more is entered until it is updated. Neither the bodies nor the
 * answers of any of these
 * carry a name the rename changed, so a 1.x app reads them as it always did.
 * Nothing else is let through: a guest player added or renamed, or a roster
 * player added, is answered with the level a role came from
 * (`inheritedFrom.level`), which 1.x cannot read as `division`.
 */
export const OLDER_APP_SCORING: ReadonlyArray<{
  method: string
  path: RegExp
}> = [
  // A game's plays and its at-bat in progress (`currentPlay` rides in the
  // same post), live or whole: plays, digests and a generation.
  { method: 'POST', path: /^\/games\/[^/]+\/events\/?$/ },
  // The same game read again, as a save refused as stale is followed by.
  { method: 'GET', path: /^\/games\/[^/]+\/events\/?$/ },
  // One side's lineup, answered with both sides' lineups and a digest.
  { method: 'POST', path: /^\/games\/[^/]+\/lineups\/?$/ },
  // A player left off one side or put back: a side, a user id, a flag.
  { method: 'PUT', path: /^\/games\/[^/]+\/unroster\/?$/ },
  // Home and away swapped: the sides' team ids, digests and what a reset
  // deleted.
  { method: 'POST', path: /^\/games\/[^/]+\/swap-sides\/?$/ },
  // A tag put on a play or taken off: the target, the tag, a revision.
  { method: 'PUT', path: /^\/games\/[^/]+\/tags\/[^/]+\/?$/ },
  { method: 'DELETE', path: /^\/games\/[^/]+\/tags\/[^/]+\/?$/ },
  // The server's clock, which every stamp of the session is measured by.
  { method: 'GET', path: /^\/time\/?$/ }
]

/**
 * Whether a request is from an app older than `MINIMUM_APP_PROTOCOL`: one
 * that names its protocol and names an older one. A request naming none, as
 * an API key's or a script's does, is not.
 */
export function isOlderApp(req: Pick<Request, 'get'>): boolean {
  const named = req.get(PROTOCOL_HEADER)
  return named !== undefined && !(Number(named) >= MINIMUM_APP_PROTOCOL)
}

/** Whether a request is one `OLDER_APP_SCORING` lets an older app make. */
function isOlderAppScoring(req: Pick<Request, 'method' | 'path'>): boolean {
  return OLDER_APP_SCORING.some(
    save => save.method === req.method && save.path.test(req.path)
  )
}

/**
 * Season became Division in 2.0, and no 2.0 route answers at a season
 * address. A 1.x app asking for one is told to update, as the 503
 * `updateRequired` it already turns into its update notice, rather than
 * reaching a 404, or a route that would read an unknown filter as absent and
 * answer every row. So is any other request from an app older than
 * `MINIMUM_APP_PROTOCOL`, which would misread the division names in what it
 * is sent, but for the live scoring `OLDER_APP_SCORING` lists. Mounted before
 * every other router; anything else passes.
 */
export function legacySeasonRoutes(): Router {
  const router = Router()
  router.use((req, res, next) => {
    if (
      isLegacySeasonRequest(req) ||
      (isOlderApp(req) && !isOlderAppScoring(req))
    ) {
      next(updateRequired(LEGACY_SEASON_MESSAGE))
      return
    }
    next()
  })
  return router
}
