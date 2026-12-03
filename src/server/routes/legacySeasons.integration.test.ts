import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import { after, before, describe, it } from 'mocha'

import {
  GAME_SOCKET_PROTOCOL,
  MINIMUM_APP_PROTOCOL,
  PROTOCOL_HEADER
} from '../../common/gameSocket'
import { errorHandler } from '../middleware/withErrors'
import { LEGACY_SEASON_MESSAGE, legacySeasonRoutes } from './legacySeasons'

describe('legacySeasonRoutes', function () {
  let server: Server
  let base = ''
  before(async function () {
    // The routes as `index.ts` mounts them, behind the JSON body parser, with
    // every request they pass on answered by a stand-in for the routers
    // behind them.
    const app = express()
    app.use(express.json())
    app.use('/api/v1', legacySeasonRoutes())
    app.use('/api/v1', (req, res) => {
      res.json({ passed: `${req.method} ${req.originalUrl}` })
    })
    app.use(errorHandler)
    await new Promise<void>(resolve => {
      server = app.listen(0, '127.0.0.1', () => {
        resolve()
      })
    })
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`
  })
  after(async function () {
    await new Promise(resolve => server.close(resolve))
  })

  /** `method path`, naming `protocol` as an app does, or none, with `body`. */
  const send = async (
    method: string,
    path: string,
    protocol?: string,
    body?: unknown
  ): Promise<Response> =>
    await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(protocol == null ? {} : { [PROTOCOL_HEADER]: protocol }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' })
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
  const expectRefused = async (response: Response): Promise<void> => {
    expect(response.status).equals(503)
    expect(await response.json()).deep.equals({
      code: 'unavailable',
      message: LEGACY_SEASON_MESSAGE,
      details: { reason: 'updateRequired' }
    })
  }
  const expectPassed = async (
    response: Response,
    method: string,
    path: string
  ): Promise<void> => {
    expect(response.status).equals(200)
    expect(await response.json()).deep.equals({
      passed: `${method} /api/v1${path}`
    })
  }

  const refused: Array<[string, string]> = [
    ['GET', '/seasons/sea_x'],
    ['GET', '/seasons/sea_x/standings'],
    ['PUT', '/groups/season/sea_x'],
    ['GET', '/me/follows/season/sea_x'],
    ['GET', '/me/groups/season/sea_x'],
    ['GET', '/manage/season/sea_x'],
    ['GET', '/seasons'],
    ['GET', '/seasons/'],
    ['GET', '/seasons?view=public'],
    ['POST', '/seasons'],
    ['PUT', '/leagues/lea_x/umpire-season-priority'],
    ['GET', '/events?season=sea_x'],
    ['GET', '/teams/tem_x/stats?seasonId=sea_x'],
    ['GET', '/teams?view=public&relatedSeason=sea_x'],
    ['GET', '/leagues/lea_x/umpire-schedule?priorSeasons=false'],
    ['GET', '/leagues/lea_x/umpire-schedule?sort=-seasonPriority'],
    ['GET', '/leagues/lea_x/umpire-schedule?sort=date,season']
  ]
  for (const [method, path] of refused)
    it(`tells a 1.x app to update at ${method} ${path}`, async function () {
      await expectRefused(await send(method, path))
    })

  const passed: Array<[string, string]> = [
    ['GET', '/divisions/sea_x'],
    ['GET', '/divisions/sea_x/standings'],
    ['GET', '/divisions'],
    ['POST', '/divisions'],
    ['GET', '/seasons/szn_x'],
    ['GET', '/seasons?league=lea_x'],
    ['GET', '/seasons?league=lea_x&limit=20&offset=20'],
    ['PUT', '/seasons/szn_x'],
    ['DELETE', '/seasons/szn_x'],
    ['PUT', '/seasons/szn_x/division-order'],
    ['GET', '/events?division=sea_x'],
    ['GET', '/teams/tem_x/stats?divisionId=sea_x'],
    ['GET', '/teams?view=public&relatedDivision=sea_x'],
    ['GET', '/groups/division/sea_x'],
    ['PUT', '/leagues/lea_x/umpire-division-priority'],
    ['GET', '/leagues/lea_x/umpire-schedule?priorDivisions=false'],
    ['GET', '/leagues/lea_x/umpire-schedule?sort=-divisionPriority'],
    ['GET', '/events?season=2026'],
    ['GET', '/health']
  ]
  for (const [method, path] of passed)
    it(`passes ${method} ${path} on to the 2.0 routes`, async function () {
      await expectPassed(await send(method, path), method, path)
    })

  describe('an app older than protocol 7', function () {
    it('is the protocol 2.0 apps name', function () {
      expect(MINIMUM_APP_PROTOCOL).equals(7)
      expect(GAME_SOCKET_PROTOCOL).gte(MINIMUM_APP_PROTOCOL)
    })

    it('is told to update on a 2.0 path, or naming no number', async function () {
      await expectRefused(await send('GET', '/me/home', '6'))
      await expectRefused(await send('GET', '/me/home', '1'))
      await expectRefused(await send('GET', '/me/home', 'six'))
    })

    it('still scores a game it is part way through', async function () {
      for (const [method, path] of [
        ['POST', '/games/gam_x/events'],
        ['POST', '/games/gam_x/events?answer=edits'],
        ['GET', '/games/gam_x/events'],
        ['POST', '/games/gam_x/lineups'],
        ['PUT', '/games/gam_x/unroster'],
        ['POST', '/games/gam_x/swap-sides'],
        ['PUT', '/games/gam_x/tags/evt_x'],
        ['DELETE', '/games/gam_x/tags/evt_x'],
        ['GET', '/time']
      ])
        await expectPassed(await send(method, path, '6'), method, path)
    })

    it('is told to update on the game’s other writes and reads', async function () {
      for (const [method, path] of [
        ['PATCH', '/games/gam_x/events'],
        ['GET', '/games/gam_x/lineups'],
        ['POST', '/games/gam_x/guest-players'],
        ['PUT', '/games/gam_x/guest-players/usr_x'],
        ['POST', '/teams/tem_x/roster-players'],
        ['GET', '/games/gam_x/events/extra']
      ])
        await expectRefused(await send(method, path, '6'))
    })

    it('passes a 2.0 app, and a request naming no protocol', async function () {
      await expectPassed(await send('GET', '/me/home', '7'), 'GET', '/me/home')
      await expectPassed(
        await send('GET', '/me/home', String(GAME_SOCKET_PROTOCOL)),
        'GET',
        '/me/home'
      )
      await expectPassed(await send('GET', '/me/home'), 'GET', '/me/home')
    })

    it('is told to update at a 1.x path even on a save it may make', async function () {
      await expectRefused(await send('GET', '/seasons/sea_x', '7'))
      await expectRefused(await send('GET', '/seasons/sea_x'))
    })

    it('is told to update at a thin season’s address', async function () {
      await expectRefused(await send('GET', '/seasons?league=lea_x', '6'))
      await expectRefused(
        await send('POST', '/seasons', '6', { leagueId: 'lea_x' })
      )
    })
  })

  describe('a thin season', function () {
    const create = {
      leagueId: 'lea_x',
      name: 'Spring 2027',
      startsOn: '2027-03-01',
      endsOn: '2027-05-31',
      timezone: 'America/Los_Angeles'
    }

    it('is created with its league, whatever protocol the app names', async function () {
      await expectPassed(
        await send('POST', '/seasons', undefined, create),
        'POST',
        '/seasons'
      )
      await expectPassed(
        await send('POST', '/seasons', '7', create),
        'POST',
        '/seasons'
      )
    })

    it('copies divisions from another season of its league', async function () {
      await expectPassed(
        await send('POST', '/seasons/szn_x/copy-divisions', undefined, {
          fromSeasonId: 'szn_y'
        }),
        'POST',
        '/seasons/szn_x/copy-divisions'
      )
    })

    it('is a 1.x create with no league', async function () {
      const { leagueId: _leagueId, ...noLeague } = create
      await expectRefused(await send('POST', '/seasons', undefined, noLeague))
      await expectRefused(await send('POST', '/seasons', undefined, []))
      await expectRefused(await send('POST', '/seasons/', '7', noLeague))
    })

    it('takes a division moved into it or created in it', async function () {
      for (const [method, path, body] of [
        ['PUT', '/groups/division/sea_x', { seasonId: 'szn_x' }],
        ['PUT', '/groups/division/sea_x', { datesOverridden: false }],
        [
          'POST',
          '/divisions',
          {
            name: 'C',
            seasonId: 'szn_x',
            parent: { kind: 'league', id: 'lea_x' }
          }
        ],
        [
          'PUT',
          '/parent-links',
          {
            actions: [
              {
                operation: 'attach',
                child: { kind: 'division', id: 'sea_x' },
                parent: { kind: 'league', id: 'lea_x' },
                seasonId: 'szn_x'
              }
            ]
          }
        ]
      ] as Array<[string, string, unknown]>)
        await expectPassed(
          await send(method, path, undefined, body),
          method,
          path
        )
    })
  })

  describe('a body or query that names a division by a 1.x key or kind', function () {
    const refusedBodies: Array<[string, string, unknown]> = [
      [
        'POST',
        '/teams',
        { name: 'Hawks', season: { name: 'Spring', year: 2026 } }
      ],
      ['POST', '/teams', { name: 'Hawks', season: 'sea_x' }],
      [
        'POST',
        '/teams',
        { name: 'Hawks', parent: { kind: 'season', id: 'sea_x' } }
      ],
      [
        'POST',
        '/teams',
        { name: 'Hawks', custodian: { kind: 'season', id: 'sea_x' } }
      ],
      ['PUT', '/groups/team/tem_x', { seasonId: 'sea_x' }],
      ['PATCH', '/groups/team/tem_x', { parentSeasonIds: ['lea_x', 'sea_x'] }],
      ['PUT', '/leagues/lea_x/schedule-setup', { seasonIds: ['sea_x'] }],
      ['POST', '/teams/tem_x/games', { game: { seasonId: 'sea_x' } }],
      ['POST', '/teams/tem_x/games', { game: { hostSeasonIds: ['sea_x'] } }],
      [
        'POST',
        '/teams/tem_x/games',
        { games: [{ name: 'One' }, { name: 'Two', seasonId: 'sea_x' }] }
      ],
      ['POST', '/teams/tem_x/games', { notes: { seasonId: 'sea_x' } }],
      ['POST', '/chat/reports', { senderScopeType: 'season' }]
    ]
    for (const [method, path, body] of refusedBodies)
      it(`is told to update at ${method} ${path} ${JSON.stringify(body)}`, async function () {
        await expectRefused(await send(method, path, undefined, body))
        // Whatever protocol it names.
        await expectRefused(await send(method, path, '7', body))
      })

    for (const path of [
      '/game-requests?scopeKind=season',
      '/search?q=Hawks&kind=season',
      '/chat/reports?senderScopeType=season'
    ])
      it(`is told to update at GET ${path}`, async function () {
        await expectRefused(await send('GET', path))
      })

    const passedBodies: Array<[string, string, unknown]> = [
      // A 1.x analytics batch: its season page counts as a season's.
      [
        'POST',
        '/analytics/events',
        {
          events: [
            { pg: 'season', ty: 'season', id: 'sea_x', seasonId: 'sea_x' }
          ]
        }
      ],
      ['PUT', '/groups/team/tem_x', { seasonId: 'szn_x' }],
      ['POST', '/teams', { name: 'Hawks', season: 'szn_x' }],
      ['POST', '/teams/tem_x/games', { game: { seasonId: 'szn_x' } }],
      ['POST', '/teams/tem_x/games', { games: [{ seasonId: 'szn_x' }] }],
      ['PUT', '/groups/team/tem_x', { divisionId: 'sea_x' }],
      ['POST', '/teams', { name: 'Hawks', division: { name: 'Spring' } }],
      [
        'POST',
        '/teams',
        { name: 'Hawks', parent: { kind: 'division', id: 'sea_x' } }
      ],
      [
        'POST',
        '/teams',
        { name: 'Hawks', custodian: { kind: 'division', id: 'sea_x' } }
      ],
      ['PUT', '/leagues/lea_x/schedule-setup', { divisionIds: ['sea_x'] }],
      ['POST', '/teams/tem_x/games', { game: { divisionId: 'sea_x' } }],
      ['POST', '/teams/tem_x/games', { games: [{ divisionId: 'sea_x' }] }],
      ['POST', '/chat/reports', { senderScopeType: 'division' }],
      // A season as a time span is not a division.
      ['POST', '/teams/tem_x/notes', { text: 'Last season', inSeason: true }]
    ]
    for (const [method, path, body] of passedBodies)
      it(`passes ${method} ${path} ${JSON.stringify(body)}`, async function () {
        await expectPassed(
          await send(method, path, undefined, body),
          method,
          path
        )
      })

    for (const path of [
      '/game-requests?scopeKind=division',
      '/search?q=Hawks&kind=division',
      '/chat/reports?senderScopeType=division'
    ])
      it(`passes GET ${path}`, async function () {
        await expectPassed(await send('GET', path), 'GET', path)
      })
  })
})
