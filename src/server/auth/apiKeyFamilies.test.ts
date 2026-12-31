import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { ApiKeyArea } from '../../common/apiKeys'
import { apiRoutes } from '../../test/routeTable'
import {
  ANY_READ,
  API_KEY_FAMILIES,
  belowApiPrefix,
  ignoresSession,
  KEPT_REFUSED,
  keptRefused,
  KEYLESS,
  keyNeeds,
  SESSIONLESS
} from './apiKeyFamilies'

/**
 * Every route the server mounts under `/api/v1`, by shape. One whose
 * parameter chooses its area is there once for each value it takes.
 */
function mounted(): string[] {
  return [...new Set([...apiRoutes(), 'GET /openapi.json'])].flatMap(route =>
    route === GROUP_SAVE
      ? ['league', 'division', 'team'].map(kind =>
          route.replace('{kind}', kind)
        )
      : [route]
  )
}
const GROUP_SAVE = 'PUT /groups/{kind}/{id}'

/** A route without its parameters' names, which two spellings may differ in. */
const shape = (route: string): string => route.replace(/\{[^}]+\}/g, '{}')

/** A concrete path for a route, with `x` for each parameter. */
const concrete = (path: string): string => path.replace(/\{[^}]+\}/g, 'x')

const FAMILIES = Object.entries(API_KEY_FAMILIES) as Array<
  [ApiKeyArea, readonly string[]]
>

/** Every place a mounted route is listed: one, or the lists are wrong. */
function placesOf(route: string): string[] {
  const [method, path] = route.split(' ')
  const listed = (entries: readonly string[]): boolean =>
    entries.some(entry => shape(entry) === shape(route))
  return [
    ...FAMILIES.filter(([, entries]) => listed(entries)).map(([area]) => area),
    ...(listed(ANY_READ) ? ['anyRead'] : []),
    ...(listed(KEYLESS) ? ['keyless'] : []),
    ...(keptRefused(method, concrete(path)) ? ['refused'] : [])
  ]
}

describe('what an API key may call', function () {
  const routes = mounted()

  it('puts every mounted route in exactly one place, and asks for that', function () {
    const wrong: string[] = []
    for (const route of routes) {
      const places = placesOf(route)
      if (places.length !== 1) {
        wrong.push(`${route}: in [${places.join(', ')}]`)
        continue
      }
      const [method, path] = route.split(' ')
      const [place] = places
      expect(keyNeeds(method, concrete(path)), route).equals(
        place === 'refused'
          ? null
          : place === 'anyRead' || place === 'keyless'
            ? place
            : `${place}:${method === 'GET' ? 'read' : 'write'}`
      )
    }
    expect(wrong, 'see apiKeyFamilies.ts').deep.equals([])
    // A scan that found nothing would pass.
    expect(routes.length).greaterThan(300)
  })

  it('names only routes the server mounts', function () {
    const shapes = new Set(routes.map(shape))
    for (const [area, entries] of FAMILIES)
      for (const entry of entries)
        expect(shapes.has(shape(entry)), `${area}: ${entry}`).equals(true)
    for (const entry of [...KEYLESS, ...ANY_READ])
      expect(routes, entry).includes(entry)
    for (const entry of KEPT_REFUSED) {
      const [method, whole] = entry.split(' ')
      const path = concrete(whole.replace(/\/\*\*$/, ''))
      expect(
        routes.some(route => {
          const [mountedMethod, mountedPath] = route.split(' ')
          const have = concrete(mountedPath)
          return (
            (method === '*' || method === mountedMethod) &&
            (have === path ||
              (whole.endsWith('/**') && have.startsWith(`${path}/`)))
          )
        }),
        `kept refused: ${entry}`
      ).equals(true)
    }
  })

  it('reads its routes from every router the server mounts', function () {
    const read = (file: string): string =>
      readFileSync(join(__dirname, '../..', file), 'utf8')
    const names = (text: string, pattern: RegExp): string[] =>
      [...new Set([...text.matchAll(pattern)].map(match => match[1]))].sort()
    // The analytics router is mounted by the service `index.ts` starts.
    const server = names(
      read('server/index.ts') + read('server/observability/service.ts'),
      /app\.use\(\s*(?:'\/api\/v1',\s*)?(\w+Routes)\(/g
    )
    // Mounted outside `/api/v1`: local media files and app link files.
    const outside = ['appLinkRoutes', 'devMediaRoutes']
    expect(server).includes.members(outside)
    expect(
      names(read('test/routeTable.ts'), /routesOf\(\s*(\w+Routes)\(/g)
    ).deep.equals(server.filter(name => !outside.includes(name)))
  })

  it('has no two entries that match one request with as much written out', function () {
    const entries = FAMILIES.flatMap(([, listed]) => listed)
    const literals = (path: string): number =>
      path.split('/').filter(segment => !segment.startsWith('{')).length
    const ties: string[] = []
    entries.forEach((one, i) => {
      const [method, path] = one.split(' ')
      const segments = path.split('/')
      for (const other of entries.slice(i + 1)) {
        const [otherMethod, otherPath] = other.split(' ')
        const others = otherPath.split('/')
        if (
          method === otherMethod &&
          segments.length === others.length &&
          literals(path) === literals(otherPath) &&
          segments.every(
            (segment, at) =>
              segment === others[at] ||
              segment.startsWith('{') ||
              others[at].startsWith('{')
          )
        )
          ties.push(`${one} and ${other}`)
      }
    })
    expect(ties).deep.equals([])
  })

  it('lets the entry with more of its path written out decide', function () {
    // `team` lists `/teams/{id}` before `social` lists the search.
    expect(keyNeeds('GET', '/teams/search')).equals('social:read')
    expect(keyNeeds('GET', '/teams/SEARCH/')).equals('social:read')
    expect(keyNeeds('GET', '/teams/tem_1')).equals('team:read')
    // A league's hours on a field are the schedule's; the field is not.
    expect(keyNeeds('GET', '/venues/ven_1/fields/fld_1/league-times')).equals(
      'schedule:read'
    )
    expect(keyNeeds('PUT', '/venues/ven_1/fields/fld_1')).equals('venue:write')
  })

  it('refuses every key what is the person’s own, or the node’s', function () {
    for (const [method, path] of [
      ['POST', '/auth/logout'],
      ['GET', '/oauth/approvals/oap_1'],
      ['GET', '/join/CODE1'],
      ['DELETE', '/me/account'],
      ['PUT', '/me/account/password'],
      ['POST', '/me/account/password/reset'],
      ['GET', '/me/api-keys'],
      ['DELETE', '/me/api-keys/uak_1'],
      ['PUT', '/me/account/age'],
      ['PUT', '/people/usr_1/age'],
      ['PUT', '/manage/league/lea_1/safesport'],
      ['POST', '/teams/tem_1/players/usr_1/guardians'],
      ['DELETE', '/teams/tem_1/players/usr_1/guardians/usr_2'],
      ['GET', '/chat/conversations'],
      ['POST', '/chat/conversations/cnv_1/messages'],
      ['GET', '/admin/chat/reports'],
      ['GET', '/node/logins'],
      ['GET', '/node/sessions'],
      ['PUT', '/node/settings'],
      ['PUT', '/node/sponsor-sample'],
      ['PUT', '/me/push-registrations/psh_1'],
      ['GET', '/push/web-key'],
      ['GET', '/me/builds'],
      ['GET', '/device-event-control/key'],
      ['POST', '/director/events/gam_1/claim'],
      ['POST', '/me/tess/messages']
    ])
      for (const written of [path, `${path.toUpperCase()}/`])
        expect(keyNeeds(method, written), `${method} ${written}`).equals(null)
    // The rest of the account beside them stays open.
    expect(keptRefused('PUT', '/me/account/name')).equals(false)
    expect(keptRefused('HEAD', '/me/api-keys')).equals(true)
    // One that only begins the same is not below it.
    expect(keptRefused('GET', '/chats')).equals(false)
  })

  it('asks each new area for read on a read and write on a change', function () {
    for (const [area, read, change] of [
      ['people', '/manage/team/tem_1', 'POST /invites'],
      ['venue', '/locations', 'POST /venues/ven_1/claims'],
      ['live', '/games/gam_1/live-streams', 'POST /games/gam_1/live-streams'],
      ['video', '/videos/vid_1/playback', 'DELETE /videos/vid_1'],
      ['sponsor', '/sponsor-rows', 'PATCH /sponsors/rows/ser_1'],
      ['social', '/me/notifications', 'PUT /teams/tem_1/follow']
    ]) {
      const [method, path] = change.split(' ')
      expect(keyNeeds('GET', read), read).equals(`${area}:read`)
      expect(keyNeeds('HEAD', read), read).equals(`${area}:read`)
      expect(keyNeeds(method, path), change).equals(`${area}:write`)
    }
    // A recording is sent in, and fetched back, as video.
    expect(keyNeeds('GET', '/videos/vid_1/download')).equals('video:read')
    expect(keyNeeds('GET', '/director/uploads/dup_1')).equals('video:read')
    for (const [method, path] of [
      ['POST', '/director/uploads'],
      ['PUT', '/director/uploads/dup_1/parts/0'],
      ['POST', '/director/uploads/dup_1/finish'],
      ['DELETE', '/director/uploads/dup_1']
    ])
      expect(keyNeeds(method, path), `${method} ${path}`).equals('video:write')
    // A merge is a change, and there is nothing of one to read.
    for (const path of ['/me/merges', '/me/merges/codes', '/member-merges'])
      expect(keyNeeds('POST', path), path).equals('merge:write')
    // A child's guardians may be read, and not changed.
    expect(keyNeeds('GET', '/teams/tem_1/players/usr_1/guardians')).equals(
      'people:read'
    )
  })

  it('asks read of a read and write of a change, in its own area', function () {
    expect(keyNeeds('GET', '/me/account')).equals('account:read')
    expect(keyNeeds('HEAD', '/me/account')).equals('account:read')
    expect(keyNeeds('PUT', '/me/account/name')).equals('account:write')
    expect(keyNeeds('GET', '/teams/tem_1/games')).equals('schedule:read')
    expect(keyNeeds('GET', '/divisions/sea_1/games')).equals('schedule:read')
    expect(keyNeeds('POST', '/teams/tem_1/games')).equals('schedule:write')
    expect(keyNeeds('PUT', '/schedule-previews/preview/result')).equals(
      'schedule:write'
    )
    // The scoring log and the calendar share a name, not a family.
    expect(keyNeeds('POST', '/games/gam_1/events')).equals('gameEvents:write')
    expect(keyNeeds('POST', '/games/gam_1/reopen')).equals('gameEvents:write')
    expect(keyNeeds('POST', '/events')).equals('schedule:write')
    expect(keyNeeds('GET', '/players/usr_1/name')).equals('gameEvents:read')
    expect(keyNeeds('GET', '/players/usr_1/highlights')).equals('video:read')
    expect(keyNeeds('PUT', '/groups/league/lea_1')).equals('league:write')
    expect(keyNeeds('PUT', '/groups/team/tem_1')).equals('team:write')
    expect(keyNeeds('PUT', '/groups/club/x')).equals(null)
    expect(keyNeeds('DELETE', '/leagues/lea_1/umpire-types/uty_1')).equals(
      'umpire:write'
    )
    // Umpire availability and commitments are in the umpire family.
    expect(keyNeeds('GET', '/leagues/lea_1/me/umpire-availability')).equals(
      'umpire:read'
    )
    expect(keyNeeds('PUT', '/leagues/lea_1/me/umpire-availability')).equals(
      'umpire:write'
    )
    expect(keyNeeds('GET', '/leagues/lea_1/umpires/usr_1/commitments')).equals(
      'umpire:read'
    )
    // So is the league's division order.
    expect(keyNeeds('PUT', '/leagues/lea_1/umpire-division-priority')).equals(
      'umpire:write'
    )
    // And an admin's own Umpire Management Notifications.
    expect(keyNeeds('GET', '/leagues/lea_1/umpire-notifications')).equals(
      'umpire:read'
    )
    expect(keyNeeds('PUT', '/leagues/lea_1/umpire-notifications')).equals(
      'umpire:write'
    )
    // A league's use of a venue writes its setup's lists, as the setup's
    // own save does: a schedule key's write, on the league's route.
    expect(routes).includes('PUT /leagues/{leagueId}/venues/{venueId}/use')
    expect(keyNeeds('PUT', '/leagues/lea_1/venues/ven_1/use')).equals(
      'schedule:write'
    )
    expect(keyNeeds('PUT', '/leagues/lea_1/schedule-setup')).equals(
      'schedule:write'
    )
    expect(keyNeeds('GET', '/leagues/lea_1/venues/ven_1/use')).equals(null)
    // So is its use of a Google place, which adds the venue first.
    expect(routes).includes('PUT /leagues/{leagueId}/places/{placeId}/use')
    expect(keyNeeds('PUT', '/leagues/lea_1/places/pla_1/use')).equals(
      'schedule:write'
    )
    // The assessment's people, and a draft's choices and divisions, are league
    // reads.
    expect(keyNeeds('GET', '/leagues/lea_1/assessments/asm_1/people')).equals(
      'league:read'
    )
    expect(keyNeeds('GET', '/leagues/lea_1/drafts/drf_1/choices')).equals(
      'league:read'
    )
    expect(keyNeeds('GET', '/leagues/lea_1/drafts/drf_1/divisions')).equals(
      'league:read'
    )
    expect(keyNeeds('POST', '/leagues/lea_1/assessments/asm_1/people')).equals(
      null
    )
  })

  it('reads a player’s registration in a league under league read, and saves it under write', function () {
    const path = '/leagues/lea_1/player-registrations/usr_1'
    for (const written of [path, `${path.toUpperCase()}/`]) {
      expect(keyNeeds('GET', written), written).equals('league:read')
      expect(keyNeeds('HEAD', written), written).equals('league:read')
      expect(keyNeeds('PUT', written), written).equals('league:write')
      expect(keptRefused('GET', written), written).equals(false)
      expect(keptRefused('PUT', written), written).equals(false)
    }
    // Nothing else is mounted there.
    expect(keyNeeds('DELETE', path)).equals(null)
    expect(keyNeeds('GET', '/leagues/lea_1/player-registrations')).equals(null)
    // The person's own age, and a child's, stay theirs to say.
    expect(keyNeeds('PUT', '/people/usr_1/age')).equals(null)
  })

  it('answers requests and opens accounts under people write, and finds people under read', function () {
    const opened = [
      'GET /users',
      'GET /users/{userId}/account',
      'GET /users/{userId}/administration',
      'PUT /users/{userId}/account/name',
      'PUT /users/{userId}/account/photo',
      'DELETE /users/{userId}/account/photo',
      'PUT /users/{userId}/account/catalog-picture',
      'PATCH /users/{userId}/administration',
      'POST /relationship-requests',
      'POST /relationship-requests/{id}/accept',
      'POST /relationship-requests/{id}/decline',
      'POST /relationship-requests/{id}/withdraw',
      'POST /relationship-requests/{id}/resend'
    ]
    // Every route mounted there, and no other.
    expect(
      routes
        .filter(route => / \/(users|relationship-requests)(\/|$)/.test(route))
        .map(shape)
        .sort()
    ).deep.equals(opened.map(shape).sort())
    for (const route of opened) {
      const [method, path] = route.split(' ')
      const needs = method === 'GET' ? 'people:read' : 'people:write'
      for (const written of [
        concrete(path),
        `${concrete(path).toUpperCase()}/`
      ]) {
        expect(keyNeeds(method, written), route).equals(needs)
        expect(keptRefused(method, written), route).equals(false)
      }
    }
    expect(keyNeeds('HEAD', '/users')).equals('people:read')
    // Nothing else below them opens with them.
    for (const [method, path] of [
      ['POST', '/users'],
      ['DELETE', '/users/usr_1/account'],
      ['GET', '/users/usr_1/account/password'],
      ['GET', '/relationship-requests'],
      ['GET', '/relationship-requests/req_1']
    ])
      expect(keyNeeds(method, path), `${method} ${path}`).equals(null)
  })

  it('keeps a league’s seasons in the league family: reads under read, writes under write', function () {
    for (const [method, path] of [
      ['GET', '/seasons'],
      ['HEAD', '/seasons'],
      ['GET', '/seasons/szn_1'],
      ['GET', '/seasons/szn_1/players']
    ])
      expect(keyNeeds(method, path), `${method} ${path}`).equals('league:read')
    for (const [method, path] of [
      ['POST', '/seasons'],
      ['PATCH', '/seasons/szn_1/players'],
      ['PUT', '/seasons/szn_1'],
      ['DELETE', '/seasons/szn_1'],
      ['POST', '/seasons/szn_1/copy-divisions'],
      ['PUT', '/seasons/szn_1/division-order'],
      ['POST', '/seasons/szn_1/players'],
      ['DELETE', '/seasons/szn_1/players/usr_1']
    ])
      expect(keyNeeds(method, path), `${method} ${path}`).equals('league:write')
    // Every season route the server mounts is listed, and only in league.
    const seasonRoutes = routes.filter(route => / \/seasons(\/|$)/.test(route))
    expect(seasonRoutes).length(11)
    for (const route of seasonRoutes) {
      const [method, path] = route.split(' ')
      expect(API_KEY_FAMILIES.league, route).includes(route)
      expect(keyNeeds(method, concrete(path)), route).equals(
        method === 'GET' ? 'league:read' : 'league:write'
      )
    }
    expect(keyNeeds('PATCH', '/seasons/szn_1')).equals(null)
    expect(keyNeeds('GET', '/seasons/szn_1/copy-divisions')).equals(null)
  })

  it('matches as Express does: any case, one trailing slash, one segment a parameter', function () {
    expect(keyNeeds('get', '/ME/Account/')).equals('account:read')
    expect(keyNeeds('GET', '/me/account//')).equals(null)
    expect(keyNeeds('GET', '/teams/a/b/games')).equals(null)
    expect(keyNeeds('OPTIONS', '/me/account')).equals(null)
  })

  it('skips the session only for a sessionless read below the API prefix', function () {
    for (const route of SESSIONLESS) expect(KEYLESS).includes(route)
    for (const [method, path, skips] of [
      ['GET', '/api/v1/node/ios-app-banner', true],
      ['get', '/api/v1/node/ios-app-banner/', true],
      ['HEAD', '/api/v1/node/ios-app-banner', true],
      ['PUT', '/api/v1/node/ios-app-banner', false],
      ['GET', '/node/ios-app-banner', false],
      ['GET', '/api/v2/node/ios-app-banner', false],
      ['GET', '/api/v1/node/settings', false],
      ['GET', '/api/v1/health', false]
    ] as const)
      expect(ignoresSession(method, path), `${method} ${path}`).equals(skips)
    expect(belowApiPrefix('/api/v1')).equals('')
    expect(belowApiPrefix('/api/v1/time')).equals('/time')
    expect(belowApiPrefix('/api/v10/time')).equals(null)
  })

  it('lets every key read health, the time and the API document', function () {
    expect(keyNeeds('GET', '/node/ios-app-banner')).equals('keyless')
    expect(keyNeeds('PUT', '/node/ios-app-banner')).equals(null)
    expect(keyNeeds('GET', '/health')).equals('keyless')
    expect(keyNeeds('HEAD', '/time')).equals('keyless')
    expect(keyNeeds('GET', '/openapi.json')).equals('keyless')
    expect(keyNeeds('POST', '/health')).equals(null)
  })

  it('lets any read send a GraphQL query, which asks each field’s family itself', function () {
    expect(keyNeeds('POST', '/graphql')).equals('anyRead')
    expect(keyNeeds('GET', '/graphql')).equals(null)
  })
})
