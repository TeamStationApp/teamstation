import type { ApiKeyArea, ApiKeyPermission } from '../../common/apiKeys'

/**
 * What a user API key may call: every route of the API, by family, and
 * nothing else. A key holding `<area>:read` may send `GET` and `HEAD` to its
 * area's routes; `<area>:write` may send `POST`, `PUT`, `PATCH` and `DELETE`.
 * Each entry is `METHOD path` in the OpenAPI spelling, below `/api/v1`.
 *
 * `apiKeyFamilies.test.ts` holds every entry to a route the server mounts,
 * and every mounted route to exactly one place: a family here, `ANY_READ`,
 * `KEYLESS` or `KEPT_REFUSED`. A new route in none of them fails it.
 */
export const API_KEY_FAMILIES: Record<
  Exclude<ApiKeyArea, 'import'>,
  readonly string[]
> = {
  account: [
    'GET /me/account',
    'PUT /me/account/name',
    'PUT /me/account/photo',
    'DELETE /me/account/photo',
    'POST /me/account/emails/request',
    'POST /me/account/emails/confirm',
    'PUT /me/account/emails/primary',
    'GET /me/groups',
    'GET /me/roles',
    'DELETE /me/groups/{kind}/{id}',
    'DELETE /me/groups/{kind}/{id}/roles/{role}',
    'GET /me/home',
    'GET /me/affiliations',
    'GET /pictures',
    'PUT /me/account/catalog-picture',
    'GET /me/onboarding',
    'PUT /me/onboarding/name',
    'PUT /me/onboarding/photo'
  ],
  league: [
    'GET /leagues',
    'POST /leagues',
    'GET /leagues/{id}',
    'PUT /groups/league/{id}',
    'PUT /parent-links',
    'POST /parent-previews',
    'PUT /manage/{scopeType}/{scopeId}/field',
    'GET /leagues/{leagueId}/assessments',
    'POST /leagues/{leagueId}/assessments',
    'GET /leagues/{leagueId}/assessments/{assessmentId}',
    'PATCH /leagues/{leagueId}/assessments/{assessmentId}',
    'PUT /leagues/{leagueId}/assessments/{assessmentId}/rubric',
    'POST /leagues/{leagueId}/assessments/{assessmentId}/numbering',
    'POST /leagues/{leagueId}/assessments/{assessmentId}/season-players',
    'PUT /leagues/{leagueId}/assessments/{assessmentId}/players/{userId}',
    'DELETE /leagues/{leagueId}/assessments/{assessmentId}/players/{userId}',
    'PUT /leagues/{leagueId}/assessments/{assessmentId}/assessors/{userId}',
    'DELETE /leagues/{leagueId}/assessments/{assessmentId}/assessors/{userId}',
    'PUT /leagues/{leagueId}/assessments/{assessmentId}/entries/{playerId}/{ratingId}',
    'PUT /leagues/{leagueId}/assessments/{assessmentId}/inclusions/{playerId}/{assessorId}',
    'POST /leagues/{leagueId}/assessments/{assessmentId}/enrollment/preview',
    'POST /leagues/{leagueId}/assessments/{assessmentId}/enrollment/commit',
    'GET /leagues/{leagueId}/assessments/{assessmentId}/results',
    'GET /leagues/{leagueId}/assessments/{assessmentId}/people',
    'GET /leagues/{leagueId}/drafts',
    'POST /leagues/{leagueId}/drafts',
    'GET /leagues/{leagueId}/drafts/{draftId}',
    'GET /leagues/{leagueId}/drafts/{draftId}/choices',
    'PATCH /leagues/{leagueId}/drafts/{draftId}',
    'POST /leagues/{leagueId}/drafts/{draftId}/announcements/preview',
    'POST /leagues/{leagueId}/drafts/{draftId}/announcements/send',
    'POST /leagues/{leagueId}/drafts/{draftId}/import-preview',
    'POST /leagues/{leagueId}/drafts/{draftId}/picks',
    'POST /leagues/{leagueId}/drafts/{draftId}/publication/commit',
    'POST /leagues/{leagueId}/drafts/{draftId}/publication/preview',
    'POST /leagues/{leagueId}/drafts/{draftId}/state',
    // A league's seasons, which group its divisions.
    'GET /seasons',
    'POST /seasons',
    'GET /seasons/{seasonId}',
    'PUT /seasons/{seasonId}',
    'DELETE /seasons/{seasonId}',
    'POST /seasons/{seasonId}/copy-divisions',
    'PUT /seasons/{seasonId}/division-order',
    'GET /seasons/{seasonId}/players',
    'POST /seasons/{seasonId}/players',
    'DELETE /seasons/{seasonId}/players/{userId}'
  ],
  division: [
    'GET /divisions',
    'POST /divisions',
    'GET /divisions/{id}',
    'GET /divisions/{divisionId}/teams',
    'PUT /groups/division/{id}',
    // Includes the exhibition flag.
    'PUT /divisions/{divisionId}/memberships/{teamId}',
    'DELETE /divisions/{divisionId}/memberships/{teamId}'
  ],
  team: [
    'GET /teams',
    'POST /teams',
    'GET /teams/{id}',
    'PUT /groups/team/{id}',
    'PUT /teams/{teamId}/logo',
    'POST /teams/{teamId}/adults',
    'GET /teams/{teamId}/staff',
    'PUT /teams/{teamId}/players/{userId}/avatar'
  ],
  gameEvents: [
    // The scoring log. `/events` alone is the calendar, under schedule.
    'GET /games/{gameId}/events',
    'POST /games/{gameId}/events',
    'PATCH /games/{gameId}/events',
    'GET /games/{gameId}/box-score',
    'GET /games/{gameId}/line-score',
    'GET /scoreboard/{gameId}',
    'GET /scoreboard/{gameId}/dashboard',
    'GET /games/{gameId}/scoreboard-overlay',
    'GET /games/{gameId}/scoreboard-timeline',
    'GET /games/{gameId}/halves',
    'POST /games/{gameId}/swap-sides',
    'GET /games/{gameId}/lineups',
    'POST /games/{gameId}/lineups',
    'GET /teams/{teamId}/default-lineup',
    'POST /games/{gameId}/guest-players',
    'PUT /games/{gameId}/unroster',
    'PUT /events/{id}/rsvps/{userId}',
    'GET /teams/{teamId}/roster',
    'POST /teams/{teamId}/roster-players',
    'POST /teams/{teamId}/players',
    // A player's page and the full name, as the roster's people; GraphQL
    // reads them for its players.
    'GET /players/{userId}',
    'GET /players/{userId}/name',
    'GET /teams/{teamId}/stats',
    'GET /players/{userId}/stats',
    'GET /players/{userId}/plays',
    'GET /divisions/{divisionId}/stats',
    'GET /divisions/{divisionId}/standings',
    'PUT /teams/{teamId}/players/{userId}/settings',
    'PUT /players/{userId}/settings',
    'GET /tags',
    'PUT /games/{gameId}/tags/{targetId}',
    'DELETE /games/{gameId}/tags/{targetId}',
    'GET /games/{gameId}/plans',
    'PUT /games/{gameId}/plans/{teamId}',
    'GET /games/{gameId}/plans/{teamId}/innings/{inning}',
    'PUT /games/{gameId}/guest-players/{userId}',
    'POST /games/{gameId}/guests/external',
    'GET /me/offline-scoring',
    'GET /games/{gameId}/dj',
    'GET /games/{gameId}/narrations/{stepKey}',
    'PUT /teams/{teamId}/players/{userId}/walk-up-song',
    'DELETE /teams/{teamId}/players/{userId}/walk-up-song'
  ],
  schedule: [
    'GET /teams/{teamId}/games',
    'GET /divisions/{divisionId}/games',
    'GET /games/{gameId}',
    // Whose division the game counts in.
    'GET /games/{gameId}/division',
    'PUT /games/{gameId}/division',
    'GET /games/{gameId}/scheduling',
    'GET /game-requests',
    'GET /events',
    'GET /events/{id}/info',
    'GET /events/{id}/location',
    'GET /leagues/{leagueId}/games-to-reschedule',
    'GET /practice-previews/{id}',
    'POST /leagues/{leagueId}/practice-previews/preparations',
    'PUT /practice-previews/{id}/result',
    'POST /practice-previews/{id}/publications',
    'DELETE /practice-previews/{id}/preparation',
    'DELETE /practice-previews/{id}',
    'GET /schedule-previews/{previewId}',
    'GET /divisions/{divisionId}/schedule-settings',
    'GET /divisions/{divisionId}/practice-settings',
    'GET /leagues/{leagueId}/fields/{fieldId}/league-hours',
    'GET /leagues/{leagueId}/schedule-setup',
    'POST /teams/{teamId}/games',
    'PUT /games/{gameId}/field',
    'POST /events',
    'PUT /events/{id}/info',
    'POST /game-requests',
    'POST /game-requests/{id}/withdraw',
    'POST /game-requests/{id}/resend',
    'DELETE /game-requests/{id}/schedule-entry',
    'POST /games/{gameId}/withdrawals',
    'POST /leagues/{leagueId}/schedule-clearings',
    'POST /leagues/{leagueId}/schedule-sends',
    'POST /leagues/{leagueId}/schedule-previews',
    'POST /leagues/{leagueId}/schedule-previews/preparations',
    'PUT /schedule-previews/{previewId}',
    'PUT /schedule-previews/{previewId}/result',
    'POST /schedule-previews/{previewId}/publications',
    'PUT /divisions/{divisionId}/schedule-settings',
    'PUT /divisions/{divisionId}/practice-settings',
    'PUT /leagues/{leagueId}/fields/{fieldId}/league-hours',
    'PUT /leagues/{leagueId}/schedule-setup',
    'PUT /leagues/{leagueId}/venues/{venueId}/use',
    'GET /leagues/{leagueId}/schedule-previews/latest',
    'DELETE /schedule-previews/{previewId}/preparation',
    'POST /game-requests/{id}/accept',
    'POST /game-requests/{id}/decline',
    'POST /leagues/{leagueId}/fields/{fieldId}/league-hours',
    'GET /venues/{venueId}/fields/{fieldId}/league-times',
    'GET /teams/{teamId}/schedule'
  ],
  umpire: [
    'GET /leagues/{leagueId}/umpire-settings',
    'PUT /leagues/{leagueId}/umpire-settings',
    'GET /leagues/{leagueId}/umpire-notifications',
    'PUT /leagues/{leagueId}/umpire-notifications',
    'GET /leagues/{leagueId}/umpire-types',
    'POST /leagues/{leagueId}/umpire-types',
    'DELETE /leagues/{leagueId}/umpire-types/{typeId}',
    'GET /leagues/{leagueId}/umpire-levels',
    'POST /leagues/{leagueId}/umpire-levels',
    'DELETE /leagues/{leagueId}/umpire-levels/{levelId}',
    'GET /leagues/{leagueId}/umpire-requirements',
    'PUT /leagues/{leagueId}/umpire-requirements',
    'PUT /leagues/{leagueId}/umpire-division-priority',
    'GET /leagues/{leagueId}/umpire-candidates',
    'GET /leagues/{leagueId}/umpires',
    'PUT /leagues/{leagueId}/umpires',
    'POST /leagues/{leagueId}/umpires',
    'DELETE /leagues/{leagueId}/umpires/{userId}',
    'PUT /leagues/{leagueId}/umpires/{userId}/certifications',
    'GET /leagues/{leagueId}/umpires/{userId}/commitments',
    'GET /leagues/{leagueId}/me/umpire-availability',
    'PUT /leagues/{leagueId}/me/umpire-availability',
    'GET /leagues/{leagueId}/umpire-schedule',
    'GET /leagues/{leagueId}/umpire-leaderboard',
    'GET /leagues/{leagueId}/umpire-note-types',
    'POST /leagues/{leagueId}/umpire-note-types',
    'DELETE /leagues/{leagueId}/umpire-note-types/{typeId}',
    'PUT /games/{gameId}/umpire-notes/{typeId}',
    'POST /games/{gameId}/umpire-slots',
    'DELETE /games/{gameId}/umpire-slots',
    'GET /me/umpire-leagues'
  ],
  people: [
    'GET /teams/{id}/people/{userId}',
    'GET /divisions/{id}/people',
    'GET /divisions/{id}/people/{userId}',
    'GET /leagues/{id}/people',
    'GET /leagues/{id}/people/{userId}',
    'GET /manage/{scopeType}/{scopeId}',
    'POST /manage/{scopeType}/{scopeId}/people',
    'DELETE /manage/{scopeType}/{scopeId}/people/{userId}',
    'PUT /manage/{scopeType}/{scopeId}/people/{userId}/role',
    'PUT /manage/{scopeType}/{scopeId}/people/{userId}/roles',
    'PUT /manage/{scopeType}/{scopeId}/people/{userId}/roles/{role}',
    'DELETE /manage/{scopeType}/{scopeId}/people/{userId}/roles/{role}',
    'GET /invites',
    'POST /invites',
    'DELETE /invites/{id}',
    // Read only: linking and unlinking a guardian is `KEPT_REFUSED`.
    'GET /teams/{teamId}/players/{userId}/guardians'
  ],
  venue: [
    'GET /venues',
    'POST /venues',
    'GET /venues/{venueId}',
    'PUT /venues/{venueId}',
    'POST /venues/{venueId}/claims',
    'DELETE /venues/{venueId}/claims/{claimId}',
    'POST /venues/{venueId}/claims/{claimId}/decisions',
    'POST /venues/{venueId}/fields',
    'PUT /venues/{venueId}/fields/{fieldId}',
    'DELETE /venues/{venueId}/fields/{fieldId}',
    'GET /locations',
    'GET /locations/{id}',
    'POST /location-suggestions'
  ],
  live: [
    'GET /games/{gameId}/live-streams',
    'POST /games/{gameId}/live-streams',
    'PATCH /games/{gameId}/live-streams/{streamId}',
    'DELETE /games/{gameId}/live-streams/{streamId}',
    'POST /games/{gameId}/live-streams/{streamId}/reveal',
    'POST /games/{gameId}/live-streams/{streamId}/rotate',
    'POST /games/{gameId}/live-streams/{streamId}/revoke',
    'POST /games/{gameId}/live-streams/{streamId}/end',
    'POST /games/{gameId}/live-streams/{streamId}/discard',
    'GET /games/{gameId}/stream-access'
  ],
  video: [
    'GET /live',
    'GET /videos/{videoId}/playback',
    'GET /videos/{videoId}/hls/{file}',
    'GET /videos/{videoId}/still',
    'GET /videos/{videoId}/stills/{file}',
    'GET /videos/{videoId}/wall-timeline',
    'GET /games/{gameId}/game-clock',
    'GET /videos/{videoId}/highlights',
    'GET /videos/{videoId}/download',
    'GET /videos/{videoId}/download/file',
    'DELETE /videos/{videoId}',
    'GET /players/{userId}/highlights',
    'POST /director/uploads',
    'GET /director/uploads/{uploadId}',
    'DELETE /director/uploads/{uploadId}',
    'PUT /director/uploads/{uploadId}/parts/{index}',
    'POST /director/uploads/{uploadId}/finish'
  ],
  sponsor: [
    'GET /leagues/{leagueId}/sponsors',
    'GET /leagues/{leagueId}/sponsors/sample',
    'POST /leagues/{leagueId}/sponsors/media',
    'POST /leagues/{leagueId}/sponsors/logos',
    'POST /leagues/{leagueId}/sponsors/reels',
    'POST /leagues/{leagueId}/sponsors/rows',
    'PATCH /sponsors/logos/{logoId}',
    'POST /sponsors/logos/{logoId}/deactivate',
    'PATCH /sponsors/reels/{reelId}',
    'POST /sponsors/reels/{reelId}/deactivate',
    'PATCH /sponsors/rows/{rowId}',
    'DELETE /sponsors/rows/{rowId}',
    'GET /sponsor-rows',
    'GET /games/{gameId}/sponsors'
  ],
  social: [
    'GET /me/follows',
    'PUT /me/follows/{kind}/{id}',
    'DELETE /me/follows/{kind}/{id}',
    'GET /me/team-follows',
    'PUT /teams/{teamId}/follow',
    'DELETE /teams/{teamId}/follow',
    // The search for teams to follow, not a team called `search`.
    'GET /teams/search',
    'GET /me/notifications',
    'GET /me/notifications/summary',
    'GET /me/notifications/{id}',
    'PUT /me/notifications/{id}/viewed',
    'PUT /me/notifications/{id}/dismissed'
  ],
  merge: ['POST /me/merges/codes', 'POST /me/merges', 'POST /member-merges']
}

/**
 * The `import` area: Import API v1's routes, below `IMPORT_PREFIX`, but its
 * own document and `IMPORT_REFUSED`. No other permission opens one, and
 * `import` opens nothing else. `apiKeyFamilies.test.ts` holds it to the routes the server mounts.
 */
export const IMPORT_FAMILY: readonly string[] = [
  'GET /games',
  'POST /games',
  'GET /people',
  'POST /games/{gameId}/people',
  'PUT /games/{gameId}/plays',
  'POST /games/{gameId}/plays'
]

/**
 * Import API v1's routes no key may call: a team's people come with their
 * names, and a key's tool asks for the ids it knows at `GET /people`.
 */
export const IMPORT_REFUSED: readonly string[] = ['GET /teams/{teamId}/people']

/** Import API v1's own document, which ignores the key. */
export const IMPORT_KEYLESS: readonly string[] = ['GET /openapi.json']

/**
 * What no key may call, whatever it holds. `*` is any method, and a path
 * ending `/**` is that path and everything below it. These belong to the
 * signed-in person, or to the node: who they are and how they sign in, their
 * age and SafeSport settings, a player's private birth date in a league, whom
 * a child is linked to, chat, which only their own devices can read, and the
 * node's administration. A route that would take two permissions is here too.
 */
export const KEPT_REFUSED: readonly string[] = [
  // Signing in and out, TV pairing, OAuth approvals and join codes.
  '* /auth/**',
  '* /oauth/**',
  '* /join/**',
  // The account itself, and its keys.
  'DELETE /me/account',
  '* /me/account/password/**',
  '* /me/api-keys/**',
  // Age and SafeSport.
  '* /me/account/age',
  'PUT /people/{userId}/age',
  '* /leagues/{leagueId}/player-registrations/{userId}',
  'PUT /manage/league/{leagueId}/safesport',
  // Linking a guardian, or anybody to anybody.
  'POST /teams/{teamId}/players/{userId}/guardians',
  'DELETE /teams/{teamId}/players/{userId}/guardians/{guardianId}',
  '* /relationship-requests/**',
  '* /chat/**',
  // A league's use of a Google place: it adds a venue (`venue:write`) and has
  // the league schedule there (`schedule:write`), and a key is asked for one.
  'PUT /leagues/{leagueId}/places/{placeId}/use',
  // The node and the site.
  '* /admin/**',
  '* /users/**',
  '* /node/jev-key',
  '* /node/logins',
  '* /node/mail',
  '* /node/ownership-preflight',
  '* /node/sessions',
  '* /node/settings',
  '* /node/sponsor-sample',
  '* /analytics/**',
  // The person's own devices, and what the Director's own app does.
  '* /push/**',
  '* /me/push-registrations/**',
  '* /me/builds',
  '* /device-event-control/**',
  '* /director/events/**',
  '* /me/tess/**'
]

/**
 * Routes a key may call with any read it holds but `import:read`. GraphQL is
 * one: each field is then read from its own REST route, which asks that
 * field's family.
 */
export const ANY_READ: readonly string[] = ['POST /graphql']

/** Where the API mounts. The route lists here are below it. */
export const API_PREFIX = '/api/v1'

/** Where Import API v1 mounts. `IMPORT_FAMILY` is below it. */
export const IMPORT_PREFIX = '/api/import/v1'

/**
 * Public reads that answer everybody alike, so `withActor` does not look up
 * whoever is signed in: the parsing Safari page reads the banner with its
 * cookie.
 */
export const SESSIONLESS: readonly string[] = ['GET /node/ios-app-banner']

/** Routes any key may call, whatever it holds: they ignore the key. */
export const KEYLESS: readonly string[] = [
  'GET /health',
  ...SESSIONLESS,
  'GET /time',
  'GET /openapi.json'
]

interface Entry {
  method: string
  pattern: RegExp
  area: ApiKeyArea | null
  /** How many of its segments are written out, rather than a `{param}`. */
  literals: number
}

function entryOf(route: string, area: ApiKeyArea | null): Entry {
  const [method, whole] = route.split(' ')
  const below = whole.endsWith('/**')
  const path = below ? whole.slice(0, -'/**'.length) : whole
  const segments = path.split('/')
  const source = path
    .split('/')
    .map(segment =>
      /^\{[^}]+\}$/.test(segment)
        ? '[^/]+'
        : segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    )
    .join('/')
  return {
    method,
    pattern: new RegExp(`^${source}${below ? '(/.*)?' : '/?'}$`, 'i'),
    area,
    literals: segments.filter(segment => !segment.startsWith('{')).length
  }
}

const REFUSED_ENTRIES = KEPT_REFUSED.map(route => entryOf(route, null))
const KEYLESS_ENTRIES = KEYLESS.map(route => entryOf(route, null))
const SESSIONLESS_ENTRIES = SESSIONLESS.map(route => entryOf(route, null))
const ANY_READ_ENTRIES = ANY_READ.map(route => entryOf(route, null))
const IMPORT_ENTRIES = IMPORT_FAMILY.map(route => entryOf(route, 'import'))
const IMPORT_KEYLESS_ENTRIES = IMPORT_KEYLESS.map(route => entryOf(route, null))
/** The most literal first, so `/teams/search` is not `/teams/{id}`. */
const ENTRIES: Entry[] = (
  Object.entries(API_KEY_FAMILIES) as Array<[ApiKeyArea, readonly string[]]>
)
  .flatMap(([area, routes]) => routes.map(route => entryOf(route, area)))
  .sort((a, b) => b.literals - a.literals)

/** Read for `GET` and `HEAD`, write for anything else. */
function accessOf(method: string): 'read' | 'write' {
  return method === 'GET' || method === 'HEAD' ? 'read' : 'write'
}

/** A request path below `API_PREFIX`, or null for one outside the API. */
export function belowApiPrefix(path: string): string | null {
  return path === API_PREFIX || path.startsWith(`${API_PREFIX}/`)
    ? path.slice(API_PREFIX.length)
    : null
}

/** Whether a request (its whole path) is a `SESSIONLESS` read. */
export function ignoresSession(method: string, path: string): boolean {
  const below = belowApiPrefix(path)
  const routed = asRouted(method)
  return (
    below != null &&
    SESSIONLESS_ENTRIES.some(
      entry => entry.method === routed && entry.pattern.test(below)
    )
  )
}

/** `HEAD` as `GET`, which Express answers it with; any case. */
function asRouted(method: string): string {
  const upper = method.toUpperCase()
  return upper === 'HEAD' ? 'GET' : upper
}

/** Whether `method path` (below `/api/v1`) is on `KEPT_REFUSED`. */
export function keptRefused(method: string, path: string): boolean {
  const routed = asRouted(method)
  return REFUSED_ENTRIES.some(
    entry =>
      (entry.method === '*' || entry.method === routed) &&
      entry.pattern.test(path)
  )
}

/**
 * A key on `method path` (below `/api/v1`): `keyless` for a route that
 * ignores the key, `anyRead` for one any read permission opens, the
 * permission it needs, or null for a route no key may call. Of the entries
 * that match, the one with more literal segments decides.
 */
export function keyNeeds(
  method: string,
  path: string
): ApiKeyPermission | 'keyless' | 'anyRead' | null {
  const routed = asRouted(method)
  const matches = (entry: Entry): boolean =>
    entry.method === routed && entry.pattern.test(path)
  if (KEYLESS_ENTRIES.some(matches)) return 'keyless'
  if (ANY_READ_ENTRIES.some(matches)) return 'anyRead'
  if (keptRefused(method, path)) return null
  const entry = ENTRIES.find(matches)
  if (entry?.area == null) return null
  return `${entry.area}:${accessOf(method.toUpperCase())}`
}

/** `keyNeeds`, of `method path` below `IMPORT_PREFIX`. */
export function importKeyNeeds(
  method: string,
  path: string
): ApiKeyPermission | 'keyless' | null {
  const routed = asRouted(method)
  const matches = (entry: Entry): boolean =>
    entry.method === routed && entry.pattern.test(path)
  if (IMPORT_KEYLESS_ENTRIES.some(matches)) return 'keyless'
  return IMPORT_ENTRIES.some(matches)
    ? `import:${accessOf(method.toUpperCase())}`
    : null
}

/** What a key needs for a request, by its whole path. */
export function keyNeedsAt(
  method: string,
  path: string
): ApiKeyPermission | 'keyless' | 'anyRead' | null {
  const below = belowApiPrefix(path)
  if (below != null) return keyNeeds(method, below)
  return path.startsWith(`${IMPORT_PREFIX}/`)
    ? importKeyNeeds(method, path.slice(IMPORT_PREFIX.length))
    : null
}
