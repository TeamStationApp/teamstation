import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { describe, it } from 'mocha'

import { apiRoutes, routesOf } from '../../test/routeTable'
import type { Database } from '../db/database'
import type { MediaContext } from '../media/mediaContext'
import { chatRoutes } from '../routes/chat'
import { chatAttachmentRoutes } from '../routes/chatAttachments'
import { chatEpochRoutes } from '../routes/chatEpochs'
import { chatKeyRoutes } from '../routes/chatKeys'
import { chatMessageRoutes } from '../routes/chatMessages'
import { followRoutes } from '../routes/follows'
import { guardianRoutes } from '../routes/guardians'
import {
  API_KEY_FAMILIES,
  belowApiPrefix,
  ignoresSession,
  KEYLESS,
  keyNeeds,
  SESSIONLESS
} from './apiKeyFamilies'

const db = {} as unknown as Kysely<Database>
const media: MediaContext = {
  ffmpegPath: '/usr/bin/ffmpeg',
  mediaRoot: '/tmp',
  mediaSecret: 'secret',
  publicUrl: 'http://127.0.0.1',
  space: {
    endpoint: '',
    region: '',
    bucket: '',
    accessKeyId: '',
    secretAccessKey: '',
    pathStyle: false
  }
}

/** Every route the server mounts under `/api/v1`, by shape. */
function mounted(): string[] {
  return [
    ...new Set([
      ...apiRoutes(),
      ...routesOf(followRoutes(db, media)),
      ...routesOf(
        guardianRoutes(db, {
          sendInvite: async () => undefined,
          publicUrl: 'http://127.0.0.1'
        })
      ),
      ...routesOf(chatRoutes(db, media)),
      ...routesOf(chatKeyRoutes(db)),
      ...routesOf(chatEpochRoutes(db)),
      ...routesOf(chatMessageRoutes(db, media)),
      ...routesOf(
        chatAttachmentRoutes(db, { space: media.space, uploadsDir: '/tmp' })
      ),
      'GET /openapi.json'
    ])
  ]
}

/** A route of the families as a mounted route would write it. */
function matchesMounted(entry: string, route: string): boolean {
  const [method, path] = entry.split(' ')
  const [mountedMethod, mountedPath] = route.split(' ')
  if (method !== mountedMethod) return false
  const want = path.split('/')
  const have = mountedPath.split('/')
  return (
    want.length === have.length &&
    want.every(
      (segment, i) =>
        segment === have[i] ||
        (/^\{[^}]+\}$/.test(have[i]) && !segment.startsWith('{')) ||
        (/^\{[^}]+\}$/.test(have[i]) && /^\{[^}]+\}$/.test(segment))
    )
  )
}

/** A concrete path for a route, with `x` for each parameter. */
const concrete = (path: string): string => path.replace(/\{[^}]+\}/g, 'x')

describe('what an API key may call', function () {
  const routes = mounted()

  it('names only routes the server mounts', function () {
    for (const [area, entries] of Object.entries(API_KEY_FAMILIES))
      for (const entry of entries)
        expect(
          routes.some(route => matchesMounted(entry, route)),
          `${area}: ${entry}`
        ).equals(true)
    for (const entry of KEYLESS) expect(routes, entry).includes(entry)
  })

  it('leaves out every area the issue keeps from a key', function () {
    const outside = [
      /^\w+ \/me\/account\/password/,
      /^DELETE \/me\/account$/,
      /^\w+ \/me\/account\/catalog-picture/,
      /^\w+ \/pictures/,
      /^\w+ \/me\/onboarding/,
      /^\w+ \/me\/follows/,
      /^\w+ \/teams\/\{teamId\}\/follow$/,
      /^\w+ \/me\/team-follows/,
      /^\w+ \/me\/notifications/,
      /^\w+ \/invites/,
      /^\w+ \/join\//,
      /^\w+ \/manage\//,
      /^\w+ \/(teams|divisions|leagues)\/\{id\}\/people/,
      /^\w+ \/venues/,
      /^\w+ \/locations?/,
      /^\w+ \/location-suggestions/,
      /^\w+ \/parent-(links|previews)/,
      /^\w+ \/relationship-requests/,
      /^\w+ \/games\/\{gameId\}\/live-streams/,
      /^\w+ \/live$/,
      /^\w+ \/videos\//,
      /^\w+ \/director\//,
      /^\w+ \/device-event-control/,
      /^\w+ \/node\//,
      /^\w+ \/users/,
      /walk-up-song/,
      /^\w+ \/games\/\{gameId\}\/narrations/,
      /^\w+ \/chat\//,
      /^\w+ \/admin\//,
      /^\w+ \/me\/tess/,
      /^\w+ \/oauth\//,
      /^\w+ \/auth\//,
      /^\w+ \/me\/api-keys/,
      /^\w+ \/push\//,
      /^\w+ \/me\/push-registrations/,
      /^\w+ \/me\/builds/
    ]
    const leaked = routes.filter(route => {
      if (route === 'GET /node/ios-app-banner') return false
      if (!outside.some(rule => rule.test(route))) return false
      const [method, path] = route.split(' ')
      const needs = keyNeeds(method, concrete(path))
      return needs !== null
    })
    expect(leaked).deep.equals([])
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
    expect(keyNeeds('POST', '/events')).equals('schedule:write')
    expect(keyNeeds('GET', '/players/usr_1/name')).equals('gameEvents:read')
    expect(keyNeeds('GET', '/players/usr_1/highlights')).equals(null)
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
    // Its use of a Google place adds a venue, which no key may.
    expect(routes).includes('PUT /leagues/{leagueId}/places/{placeId}/use')
    expect(keyNeeds('PUT', '/leagues/lea_1/places/pla_1/use')).equals(null)
  })

  it('keeps a league’s seasons in the league family: reads under read, writes under write', function () {
    for (const [method, path] of [
      ['GET', '/seasons'],
      ['HEAD', '/seasons'],
      ['GET', '/seasons/szn_1'],
      // Every division of the league, which Add existing division lists.
      ['GET', '/league-divisions'],
      ['HEAD', '/league-divisions']
    ])
      expect(keyNeeds(method, path), `${method} ${path}`).equals('league:read')
    for (const [method, path] of [
      ['POST', '/seasons'],
      ['PUT', '/seasons/szn_1'],
      ['DELETE', '/seasons/szn_1'],
      ['POST', '/seasons/szn_1/copy-divisions'],
      ['PUT', '/seasons/szn_1/division-order']
    ])
      expect(keyNeeds(method, path), `${method} ${path}`).equals('league:write')
    // Every season route the server mounts is listed, and only in league.
    const seasonRoutes = routes.filter(route => / \/seasons(\/|$)/.test(route))
    expect(seasonRoutes).length(7)
    for (const route of seasonRoutes) {
      const [method, path] = route.split(' ')
      expect(API_KEY_FAMILIES.league, route).includes(route)
      expect(keyNeeds(method, concrete(path)), route).equals(
        method === 'GET' ? 'league:read' : 'league:write'
      )
    }
    expect(API_KEY_FAMILIES.league).includes('GET /league-divisions')
    expect(routes).includes('GET /league-divisions')
    expect(keyNeeds('POST', '/league-divisions')).equals(null)
    expect(keyNeeds('PATCH', '/seasons/szn_1')).equals(null)
    expect(keyNeeds('GET', '/seasons/szn_1/copy-divisions')).equals(null)
  })

  it('matches as Express does: any case, one trailing slash, one segment a parameter', function () {
    expect(keyNeeds('get', '/ME/Account/')).equals('account:read')
    expect(keyNeeds('GET', '/me/account//')).equals(null)
    expect(keyNeeds('GET', '/teams/a/b/games')).equals(null)
    expect(keyNeeds('GET', '/teams/search')).equals(null)
    expect(keyNeeds('GET', '/teams/tem_1')).equals('team:read')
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
