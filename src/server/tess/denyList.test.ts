import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { apiRoutes } from '../../test/routeTable'
import { API_KEY_FAMILIES, keptRefused } from '../auth/apiKeyFamilies'
import {
  ALLOWED_PERSON_ROUTES,
  type ApiMethod,
  apiPathOf,
  checkApiRequest,
  DENIED,
  refusalOf
} from './denyList'
import { instructions } from './prompt'

const refused = (method: ApiMethod, path: string): boolean =>
  typeof checkApiRequest(method, path) === 'string'

/** A route's method, and its path with `x` for each parameter. */
function concrete(route: string): [ApiMethod, string] {
  const [method, path] = route.split(' ')
  return [method as ApiMethod, path.replace(/\{[^}]+\}/g, 'x')]
}
const ROUTES = [...new Set(apiRoutes())]
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const

/**
 * What the list refused before an API key's routes opened to her: every
 * route it allowed is still hers.
 */
function refusedBefore(method: ApiMethod, path: string): boolean {
  const any = [
    /^\/auth(\/|$)/,
    /^\/oauth(\/|$)/,
    /^\/me\/tess/,
    /^\/dictation(\/|$)/,
    /^\/me\/account/,
    /^\/me\/api-keys(\/|$)/,
    /^\/me\/onboarding(\/|$)/,
    /^\/me\/builds(\/|$)/,
    /^\/device-event-control(\/|$)/,
    /^\/node\/(logins|sessions)(\/|$)/,
    /^\/users\/[^/]+\/account(\/|$)/,
    /^\/push(\/|$)/,
    /^\/me\/push-registrations(\/|$)/,
    /^\/videos\/[^/]+\/download(\/|$)/,
    /^\/me\/merges(\/|$)/,
    /^\/member-merges(\/|$)/
  ]
  const writes = [
    /^\/games\/[^/]+\/(events|lineups|unroster|guest-players|swap-sides|live-streams)(\/|$)/,
    /^\/games\/[^/]+\/guests\/external$/,
    /^\/director(\/|$)/
  ]
  return (
    any.some(rule => rule.test(path)) ||
    (method === 'GET' && /^\/users\/[^/]+\/administration$/.test(path)) ||
    (method !== 'GET' && writes.some(rule => rule.test(path)))
  )
}

/**
 * The chat routes that take a key, a box, a signature or a sealed message,
 * which only the person's own app can make. She has the chat tools in their
 * place, and these are the only routes she ever lost.
 */
const SEALED_CHAT_ROUTES = [
  'POST /chat/conversations/{conversationId}/epochs',
  'POST /chat/conversations/{conversationId}/messages',
  'POST /chat/devices',
  'POST /chat/devices/{deviceId}/resume',
  'POST /chat/grants',
  'POST /chat/identity/reset',
  'POST /chat/links/{linkId}/approve',
  'POST /chat/puk',
  'POST /chat/reports',
  'PUT /chat/attachments/{attachmentId}/parts/{index}',
  'PUT /chat/identity'
]

/**
 * What a node administrator's API key reaches of other people's accounts and
 * Tess does not: the only routes a key may call that she may not.
 */
const KEYS_ALONE = [
  'DELETE /users/{userId}/account/photo',
  'GET /users/{userId}/account',
  'GET /users/{userId}/administration',
  'PUT /users/{userId}/account/catalog-picture',
  'PUT /users/{userId}/account/name',
  'PUT /users/{userId}/account/photo'
]

describe("Tess's deny list", function () {
  it('refuses nothing an API key could reach, but other people’s accounts', function () {
    const denied = ROUTES.map(concrete).filter(
      ([method, path]) => refusalOf(method, path) != null
    )
    expect(
      denied
        .filter(([method, path]) => !keptRefused(method, path))
        .map(route => route.join(' '))
        .sort()
    ).deep.equals(KEYS_ALONE.map(route => concrete(route).join(' ')).sort())
    // Every rule refuses a route there is, but for dictation's: a socket,
    // which no list of routes holds.
    for (const { route, methods } of DENIED) {
      const matched = denied.some(
        ([method, path]) =>
          route.test(path) && (methods == null || methods.includes(method))
      )
      expect(matched, String(route)).equals(!route.test('/dictation'))
    }
  })

  it('opens every route an API key reaches, each in her index of the API but the five that answer media', function () {
    const index = instructions().split('## API index')[1].split('\n')
    const shapes = new Set(
      index.map(line =>
        (/^[A-Z]+ [^:]+/.exec(line)?.[0] ?? '').replace(/\{[^}]+\}/g, '{}')
      )
    )
    const missing: string[] = []
    const all = Object.values(API_KEY_FAMILIES).flat()
    expect(all).includes.members(KEYS_ALONE)
    const routes = all.filter(route => !KEYS_ALONE.includes(route))
    expect(routes.length).greaterThan(200)
    for (const route of routes) {
      expect(refusalOf(...concrete(route)), route).equals(null)
      const shape = route.replace(/\{[^}]+\}/g, '{}')
      // A route that takes several kinds is a line for all of them.
      const kinds = shape.replace(
        /\/groups\/(league|division|team)/,
        '/groups/{}'
      )
      if (!shapes.has(shape) && !shapes.has(kinds)) missing.push(route)
    }
    expect(missing.sort()).deep.equals([
      'GET /videos/{videoId}/download/file',
      'GET /videos/{videoId}/hls/{file}',
      'GET /videos/{videoId}/playback',
      'GET /videos/{videoId}/still',
      'GET /videos/{videoId}/stills/{file}'
    ])
  })

  it('still allows every route it ever did, but the chat routes that take something sealed', function () {
    const allowed = ROUTES.filter(route => !refusedBefore(...concrete(route)))
    expect(allowed.length).greaterThan(200)
    const shape = (route: string): string => route.replace(/\{[^}]+\}/g, '{}')
    expect(
      allowed
        .filter(route => refusalOf(...concrete(route)) != null)
        .map(shape)
        .sort()
    ).deep.equals(SEALED_CHAT_ROUTES.map(shape).sort())
    // Two of them no key may call.
    for (const [method, path] of [
      ['GET', '/director/events/gam_1/stream'],
      ['POST', '/analytics/events']
    ] as const) {
      expect(refused(method, path), path).equals(false)
      expect(keptRefused(method, path), path).equals(true)
    }
  })

  it('names the chat tools where it refuses a chat route, and leaves the others open', function () {
    for (const route of SEALED_CHAT_ROUTES) {
      const [method, path] = concrete(route)
      for (const written of [path, `/api/v1${path.toUpperCase()}/`]) {
        const answer = checkApiRequest(method, written)
        expect(answer, route).to.be.a('string')
        for (const tool of ['chat_list', 'chat_read', 'chat_change'])
          expect(answer, route).includes(tool)
      }
    }
    for (const [method, path] of [
      ['GET', '/chat/conversations'],
      ['GET', '/chat/conversations/cnv_1/messages'],
      ['POST', '/chat/dms'],
      ['GET', '/chat/devices'],
      ['PUT', '/chat/conversations/cnv_1/preferences'],
      ['GET', '/chat/identities/cid_1'],
      ['POST', '/chat/attachments']
    ] as const)
      expect(refused(method, path), `${method} ${path}`).equals(false)
  })

  it('opens scoring, live streams, uploads, downloads, merging and the account’s own details', function () {
    for (const [method, path] of [
      ['POST', '/games/gam_1/events'],
      ['PATCH', '/Games/gam_1/Events/'],
      ['POST', '/games/gam_1/lineups'],
      ['PUT', '/games/gam_1/unroster'],
      ['POST', '/games/gam_1/swap-sides'],
      ['POST', '/games/gam_1/live-streams'],
      ['POST', '/games/gam_1/live-streams/str_1/reveal'],
      ['POST', '/director/uploads'],
      ['POST', '/director/uploads/upl_1/finish'],
      ['GET', '/videos/vid_1/download'],
      ['POST', '/me/merges'],
      ['POST', '/me/merges/codes'],
      ['POST', '/member-merges'],
      ['GET', '/me/account'],
      ['PUT', '/me/account/name'],
      ['POST', '/me/account/emails/confirm'],
      ['PUT', '/me/account/catalog-picture'],
      ['PUT', '/me/onboarding/name'],
      // Age and SafeSport, and who is linked to whom, where the person may.
      ['PUT', '/people/usr_1/age'],
      ['PUT', '/manage/league/lea_1/safesport'],
      ['POST', '/relationship-requests'],
      ['POST', '/teams/tem_1/players/usr_1/guardians'],
      ['DELETE', '/teams/tem_1/players/usr_1/guardians/usr_2'],
      ['GET', '/leagues/lea_1/me/umpire-availability'],
      ['PUT', '/leagues/lea_1/me/umpire-availability'],
      ['GET', '/leagues/lea_1/umpires/usr_1/commitments']
    ] as const)
      expect(refused(method, path), `${method} ${path}`).equals(false)
  })

  it('keeps sign-in, passwords, the person’s own age, deletion, keys, their devices and her own routes from her, and says which', function () {
    for (const [path, says, methods] of [
      ['/auth/logout', 'sign anybody in or out', METHODS],
      ['/auth', 'sign anybody in or out', METHODS],
      ['/oauth/approvals/abc', 'another app', METHODS],
      ['/me/tess', 'her own routes', METHODS],
      ['/me/tess/changes/abc/confirm', 'her own routes', METHODS],
      ['/dictation', 'dictate', METHODS],
      ['/me/account/password', 'password', METHODS],
      ['/me/account/password/reset', 'password', METHODS],
      ['/me/account/age', 'own age', METHODS],
      ['/me/account', 'delete an account', ['DELETE']],
      ['/me/api-keys', 'API keys', METHODS],
      ['/me/api-keys/key_1', 'API keys', METHODS],
      ['/me/builds', 'test builds', METHODS],
      ['/device-event-control/key', 'event-control key', METHODS],
      ['/push/config', 'push notifications', METHODS],
      ['/me/push-registrations', 'push notifications', METHODS],
      ['/director/events/gam_1/claim', "TS Director's camera", ['POST', 'PUT']],
      ['/node/logins', 'sign-ins', METHODS],
      ['/users/usr_1/account/name', "another person's account", METHODS],
      ['/users/usr_1/administration', "another person's account", ['GET']]
    ] as const)
      for (const method of methods)
        for (const written of [
          path,
          // However Express would still match it.
          `${path.toUpperCase()}/`,
          `/api/v1${path}`,
          path.replace(
            /([a-z])$/,
            last => `%${last.charCodeAt(0).toString(16)}`
          )
        ]) {
          const answer = checkApiRequest(method, written)
          expect(answer, `${method} ${written}`).to.be.a('string')
          expect(answer, `${method} ${written}`).includes(says)
          // None of what she may now do is named as refused.
          expect(answer).not.match(/scoring,|lineup|merge|download/i)
        }
    for (const path of [
      '/me/account/password',
      '/me/account/age',
      '/me/api-keys'
    ])
      expect(refusalOf('PUT', path)).includes('Account page')
    // Near misses are not those routes.
    for (const path of ['/me/roles', '/authors', '/me/buildsx', '/pushes'])
      expect(refused('GET', path), path).equals(false)
    expect(refused('GET', '/me/account')).equals(false)
  })

  it('refuses a path outside /api/v1, a URL, .. and other tricks', function () {
    for (const path of [
      'teams',
      '//example.test/api/v1/teams',
      'https://example.test/api/v1/teams',
      'javascript:alert(1)',
      '/teams/../me/account',
      '/teams/%2e%2e/me/account',
      '/teams/t1/..',
      '/teams\\t1',
      '/teams//t1',
      '/teams/t1%2fgames',
      '/teams/%E0%A4%A',
      '/teams/\u0000',
      '/redirect?to=https://example.test'
    ]) {
      const checked = apiPathOf(path)
      expect(typeof checked, path).equals(
        path.startsWith('/redirect') ? 'object' : 'string'
      )
    }
    expect(refusalOf('GET', '/teams/%E0%A4%A')).includes('encoded')
  })

  it('refuses a dot segment, which the URL would drop to reach a denied route', function () {
    // What the loopback's URL makes of each: a route the list denies.
    for (const [method, path, reached] of [
      ['DELETE', '/me/./account', '/api/v1/me/account'],
      ['DELETE', '/me/%2e/account', '/api/v1/me/account'],
      ['DELETE', '/me/%2E/account', '/api/v1/me/account'],
      ['PUT', '/me/account/./password', '/api/v1/me/account/password'],
      ['PUT', '/me/account/%2E/age', '/api/v1/me/account/age'],
      [
        'POST',
        '/./director/events/g1/claim',
        '/api/v1/director/events/g1/claim'
      ],
      ['POST', '/./auth/logout', '/api/v1/auth/logout'],
      ['GET', '/./oauth/approvals/abc', '/api/v1/oauth/approvals/abc'],
      ['DELETE', '/me/account/.', '/api/v1/me/account/'],
      ['GET', '/api/v1/./me/tess', '/api/v1/me/tess']
    ] as const) {
      expect(
        new URL(`/api/v1${path.replace(/^\/api\/v1/, '')}`, 'http://127.0.0.1')
          .pathname,
        path
      ).equals(reached)
      expect(refused(method, reached), reached).equals(true)
      expect(refused(method, path), `${method} ${path}`).equals(true)
      expect(apiPathOf(path), path).equals('That path is not allowed')
    }
    // A dot inside a segment is only a name.
    expect(refused('GET', '/teams/t.1/games')).equals(false)
    expect(refused('GET', '/teams/.well')).equals(false)
  })

  it('allows ordinary reads and writes: schedule a game, edit a roster, change a setting', function () {
    expect(checkApiRequest('POST', '/teams/tem_1/games')).deep.equals({
      path: '/teams/tem_1/games',
      search: ''
    })
    expect(
      checkApiRequest('GET', '/api/v1/teams?division=sea_1#top')
    ).deep.equals({ path: '/teams', search: '?division=sea_1' })
    expect(checkApiRequest('GET', '/api/v1')).deep.equals({
      path: '/',
      search: ''
    })
    expect(refused('POST', '/teams/tem_1/players')).equals(false)
    expect(refused('PUT', '/teams/tem_1/players/usr_1/settings')).equals(false)
    expect(refused('PUT', '/leagues/lea_1/umpire-settings')).equals(false)
    // An admin's own umpire notices: read, and changed with their confirmation.
    expect(refused('GET', '/leagues/lea_1/umpire-notifications')).equals(false)
    expect(refused('PUT', '/leagues/lea_1/umpire-notifications')).equals(false)
    expect(refused('PUT', '/games/gam_1/field')).equals(false)
  })

  it("may propose a game's own rules, their choices and a re-apply, as an API key may", function () {
    expect(refused('GET', '/games/gam_1/rules')).equals(false)
    expect(refused('PUT', '/games/gam_1/rules')).equals(false)
    expect(refused('PUT', '/games/gam_1/rules/choices')).equals(false)
    expect(refused('POST', '/games/gam_1/rules/reapply')).equals(false)
  })

  it('may propose a forfeit and taking it back, as an API key may', function () {
    expect(refused('POST', '/games/gam_1/forfeit')).equals(false)
    expect(refused('DELETE', '/games/gam_1/forfeit')).equals(false)
  })

  it('denies or explicitly allows every mounted route for the person alone', function () {
    const gated = personRoutes()
    // The routes this guards today, so a scan that finds nothing fails.
    for (const known of [
      'GET /device-event-control/key',
      'GET /me/builds',
      'DELETE /me/account',
      'PUT /me/account/password',
      'POST /me/account/password/reset',
      'GET /me/account/age',
      'PUT /me/account/age',
      'GET /locations'
    ])
      expect(gated, known).includes(known)
    // And those that open to her with the person's Confirm ask otherwise.
    for (const open of [
      'GET /me/account',
      'PUT /me/account/name',
      'PUT /me/account/catalog-picture',
      'GET /me/onboarding',
      'POST /me/merges'
    ])
      expect(gated, open).not.includes(open)
    const mounted = new Set(apiRoutes())
    const unsorted = gated.filter(route => {
      expect(mounted.has(route), `${route} is mounted`).equals(true)
      const [method, path] = route.split(' ')
      const denied =
        refusalOf(method as ApiMethod, path.replace(/\{[^}]+\}/g, 'x')) != null
      return !denied && !ALLOWED_PERSON_ROUTES.includes(route)
    })
    expect(
      unsorted,
      `neither denied nor allowed in denyList.ts: ${unsorted.join(', ')}`
    ).deep.equals([])
    for (const allowed of ALLOWED_PERSON_ROUTES)
      expect(gated, allowed).includes(allowed)
  })

  it('leaves no check for the person alone that a request of Tess’s would pass', function () {
    // A check written against `apiTokenId` alone lets Tess through as the
    // person; `isMachine` refuses both. These are the checks that are
    // meant to let her through.
    const meant: Record<string, string> = {
      // `isMachine` itself.
      'auth/sessions.ts': 'isMachine',
      // Managing organizations: Tess's confirmed changes need it.
      'groups/rights.ts': 'currentActor',
      'groups/publicSummary.ts': 'canManage, as currentActor',
      'seasons/seasons.ts': "a season's canManage, as currentActor",
      'schedule/pendingProjection.ts': 'pending games, as currentActor',
      // `/auth/me`, which the deny list keeps from her.
      'routes/auth.ts': 'viaApiToken'
    }
    const found = serverSources()
      .filter(({ text }) => /apiTokenId\s*[!=]=/.test(text))
      .map(({ file }) => file)
    expect(found.sort()).deep.equals(Object.keys(meant).sort())
  })

  it('refuses a machine token alone only where she has been let in on purpose', function () {
    const found = serverSources()
      .filter(({ text }) => /\bisApiToken\(/.test(text))
      .map(({ file }) => file)
    expect(found.sort()).deep.equals([
      'auth/sessions.ts',
      'routes/account.ts',
      'routes/merges.ts',
      'routes/onboarding.ts',
      'routes/pictures.ts'
    ])
  })

  it('keeps User Management’s people to a node administrator’s own eyes', function () {
    for (const path of [
      '/node/logins',
      '/node/sessions?cursor=abc',
      '/users/usr_1/account',
      '/users/usr_1/account/name',
      '/users/usr_1/administration',
      '/users?view=directory&q=ruth',
      '/users?q=ruth&VIEW=Directory'
    ])
      expect(refused('GET', path), path).equals(true)
    for (const path of ['/users?view=administration', '/users?q=directory'])
      expect(refused('GET', path), path).equals(false)
    // A node role or a suspension is changed as before.
    expect(refused('PATCH', '/users/usr_1/administration')).equals(false)
  })
})

/** Every non-test TypeScript file of the server, by its path below it. */
function serverSources(): Array<{ file: string; text: string }> {
  const root = join(__dirname, '..')
  const out: Array<{ file: string; text: string }> = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const file = dir === '' ? entry.name : `${dir}/${entry.name}`
      if (entry.isDirectory()) walk(file)
      else if (
        file.endsWith('.ts') &&
        !/\.(test|spec|e2e|integration)\.ts$/.test(file)
      )
        out.push({ file, text: readFileSync(join(root, file), 'utf8') })
    }
  }
  walk('')
  return out
}

/**
 * The API routes whose handler asks whether the caller is the person
 * themselves (`activeHuman`, `isMachine`), directly or through a helper of
 * the same file, read from the routers' source: `METHOD /path` as
 * `apiRoutes` writes them.
 */
function personRoutes(): string[] {
  const gate = /\b(activeHuman|isMachine)\(/
  const out: string[] = []
  for (const { file, text } of serverSources()) {
    if (!/^(routes|oauth)\/[^/]+\.ts$/.test(file)) continue
    // The file's own helpers that ask, besides its router.
    const helpers = text
      .split(/\n(?=(?:export )?(?:async )?function |const )/)
      .filter(chunk => !chunk.includes('Router()') && gate.test(chunk))
      .flatMap(chunk => {
        const name = /^(?:export )?(?:async )?(?:function|const) (\w+)/.exec(
          chunk
        )?.[1]
        return name == null ? [] : [name]
      })
    const asks = new RegExp(
      `\\b(${['activeHuman', 'isMachine', ...helpers].join('|')})\\(`
    )
    const calls = [
      ...text.matchAll(/router\.(get|post|put|patch|delete|use)\(\s*'([^']+)'/g)
    ]
    calls.forEach((call, at) => {
      if (call[1] === 'use') return
      const block = text.slice(call.index, calls[at + 1]?.index ?? text.length)
      if (!asks.test(block)) return
      // The OAuth router also answers outside the API, where Tess is not.
      if (file.startsWith('oauth/') && !call[2].startsWith('/api/v1/')) return
      const path = call[2]
        .replace(/^\/api\/v1(?=\/)/, '')
        .replace(/:([A-Za-z0-9_]+)/g, '{$1}')
      out.push(`${call[1].toUpperCase()} ${path}`)
    })
  }
  return out
}
