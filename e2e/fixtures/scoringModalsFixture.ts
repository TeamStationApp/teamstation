import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { extname } from 'node:path'

import { POSITIONS } from '../../src/app/scoring/scoringTypes'
import type { RosterEntry, TeamLineups } from '../../src/common/api'
import type { StoredGame } from '../../src/common/scoring/session'
import { withNames } from '../../src/common/scoring/storedNames'
import { userIdOfGumbo } from '../../src/common/userId'
import { rosterEntryFromBody } from '../../src/test/mintedRosterEntry'

interface FixturePlayer {
  userId: string
  gumboId: number
  shortName: string
  jersey: string
  positions: string[]
  isPlayer: boolean
  role: string
  section: string
  staffRoles: string[]
  inheritedFrom: null
  bats: string
  throws: string
}
interface LineupPerson {
  gumboId: number
  name: string
  jersey: string
}
interface ModalFixture {
  reset: (missing?: boolean) => string
  loaded: () => string
  refuseWrites: (enabled: boolean) => void
  pauseWrites: (paused: boolean) => void
  stored: () => StoredGame
  unexpected: string[]
  close: () => Promise<void>
}

const names = [
  'Mookie Betts',
  'Mike Trout',
  'Shohei Ohtani',
  'Aaron Judge',
  'Bryce Harper',
  'Freddie Freeman',
  'Francisco Lindor',
  'Juan Soto',
  'Bobby Witt',
  'Julio Rodriguez'
]
const roster = (side: string): FixturePlayer[] =>
  names.map((name, i) => ({
    userId: userIdOfGumbo((side === 'away' ? 100 : 200) + i),
    gumboId: (side === 'away' ? 100 : 200) + i,
    shortName: name,
    jersey: String(i + 1),
    positions: [POSITIONS[i % 9]],
    isPlayer: true,
    role: 'member',
    section: 'player',
    staffRoles: [],
    inheritedFrom: null,
    bats: 'right',
    throws: 'right'
  }))
const lineup = (
  side: string,
  missing: boolean
): {
  batters: LineupPerson[]
  defense: Record<string, LineupPerson | null>
} => {
  const rows = roster(side)
  const person = (i: number): LineupPerson => ({
    gumboId: rows[i].gumboId,
    name: rows[i].shortName,
    jersey: rows[i].jersey
  })
  return {
    batters: rows.slice(0, 9).map((_, i) => person(i)),
    defense: Object.fromEntries(
      POSITIONS.map((slot, i) => [
        slot,
        missing && slot === 'P' ? null : person(i)
      ])
    )
  }
}

/** An isolated synthetic API for the real scoring app on either iOS surface. */
export async function modalFixture(
  assets: string,
  port: number
): Promise<ModalFixture> {
  assert(['localhost', '127.0.0.1'].includes(new URL(assets).hostname))
  let sequence = Date.now()
  const withoutPitcher = new Set<string>()
  const homeTeam = (gameId: string): string =>
    withoutPitcher.has(gameId) ? 'home-without-pitcher' : 'home'
  let id = ''
  let loaded = ''
  let held: StoredGame = { plays: [], currentPlay: null }
  const games = new Map<string, StoredGame>()
  const createdPlayers = new Map<string, RosterEntry[]>()
  const playerNames = new Map(
    [...roster('away'), ...roster('home')].map(player => [
      player.gumboId,
      player.shortName
    ])
  )
  const unexpected: string[] = []
  let refused = false
  let paused = false
  const waiting = new Set<() => void>()
  const pauseWrites = (value: boolean): void => {
    paused = value
    if (!paused) {
      for (const resolve of waiting) resolve()
      waiting.clear()
    }
  }
  const reset = (emptyPitcher = false): string => {
    id = `modal${++sequence}`
    if (emptyPitcher) withoutPitcher.add(id)
    loaded = ''
    held = { plays: [], currentPlay: null }
    games.set(id, held)
    return id
  }
  reset()
  const server = createServer((request, response) => {
    const respond = async (): Promise<void> => {
      const u = new URL(request.url ?? '/', 'http://localhost')
      response.setHeader('Cache-Control', 'no-store')
      response.setHeader('Access-Control-Allow-Origin', '*')
      response.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization'
      )
      response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      if (request.method === 'OPTIONS') {
        response.end()
        return
      }
      if (!u.pathname.startsWith('/api/')) {
        const asset = extname(u.pathname) === '' ? '/' : u.pathname
        const url = new URL(asset, assets)
        if (url.origin !== new URL(assets).origin) {
          response.statusCode = 404
          response.end()
          return
        }
        const upstream = await fetch(url)
        response.statusCode = upstream.status
        response.setHeader(
          'Content-Type',
          upstream.headers.get('content-type') ?? 'application/octet-stream'
        )
        response.end(Buffer.from(await upstream.arrayBuffer()))
        return
      }
      let body: unknown
      if (u.pathname === '/api/v1/node/ios-app-banner') {
        if (request.headers.accept?.includes('text/css') === true) {
          response.setHeader('Content-Type', 'text/css')
          response.end('')
          return
        }
        body = { appId: null }
      } else if (u.pathname.endsWith('/auth/me'))
        body = {
          id: userIdOfGumbo(999),
          gumboId: 999,
          displayName: 'Scorer',
          isAdmin: false
        }
      else if (u.pathname.endsWith('/me/roles'))
        body = {
          teams: {
            away: ['scorekeeper'],
            home: ['scorekeeper'],
            'home-without-pitcher': ['scorekeeper']
          },
          guardianOf: []
        }
      else if (u.pathname === '/api/v1/me/offline-scoring')
        body = { games: [], nextBoundary: null, digest: 'empty' }
      else if (u.pathname === '/api/v1/time') body = { now: Date.now() }
      else if (u.pathname === '/api/v1/me/notifications/summary')
        body = { hasPending: false }
      else if (u.pathname === '/api/v1/me/account/age')
        body = {
          band: 'adult',
          birthYear: null,
          birthMonth: null,
          isAdult: true,
          ageSource: 'self',
          ageSetAt: '2026-01-01T00:00:00Z'
        }
      else if (u.pathname === '/api/v1/analytics/events') body = {}
      else if (
        [
          '/api/v1/me/home',
          '/api/v1/users',
          '/api/v1/me/umpire-leagues',
          '/api/v1/chat/blocks',
          '/api/v1/chat/links',
          '/api/v1/chat/conversations'
        ].includes(u.pathname)
      )
        body = []
      else if (u.pathname.endsWith('/health'))
        body = {
          status: 'ok',
          version: '',
          database: 'ok',
          migrations: 0,
          dictation: true,
          dictationModels: ['gpt-6-luna', 'gpt-6-sol']
        }
      else if (u.pathname === '/api/v1/events') body = []
      else if (u.pathname.endsWith('/events')) {
        const gameId = u.pathname.split('/').at(-2) ?? ''
        // Safari restores a prior synthetic scoring tab before navigation.
        // Permit its empty read, while all writes remain scoped to this run.
        const stored =
          games.get(gameId) ??
          (request.method === 'GET' && /^modal\d+$/.test(gameId)
            ? { plays: [], currentPlay: null }
            : undefined)
        assert(stored != null, 'Only fixture games may be read or written')
        if (request.method === 'POST') {
          if (refused) {
            request.resume()
            response.statusCode = 400
            response.setHeader('Content-Type', 'application/json')
            response.end(
              JSON.stringify({
                code: 'badRequest',
                message: 'Fixture scoring edit refused'
              })
            )
            return
          }
          if (paused) await new Promise<void>(resolve => waiting.add(resolve))
          let bytes = ''
          for await (const chunk of request) bytes += String(chunk)
          const change = JSON.parse(bytes) as Partial<StoredGame> & {
            remove?: number[]
          }
          const kept = new Map(
            stored.plays.map(play => [play.about.atBatIndex, play])
          )
          for (const index of change.remove ?? []) kept.delete(index)
          for (const play of change.plays ?? [])
            kept.set(play.about.atBatIndex, play)
          stored.plays = [...kept.values()]
          if (change.currentPlay !== undefined)
            stored.currentPlay = change.currentPlay
        }
        body = {
          plays: stored.plays.map(play => ({
            id: `event${play.about.atBatIndex}`,
            gameId,
            gumbo: withNames(play, playerNames)
          })),
          currentPlay:
            stored.currentPlay == null
              ? null
              : withNames(stored.currentPlay, playerNames)
        }
      } else if (
        /^\/api\/v1\/games\/[^/]+\/plans\/[^/]+\/innings\/\d+$/.test(u.pathname)
      ) {
        // No game here has a plan: each inning's column is empty.
        const [, , , , , , teamId, , inning] = u.pathname.split('/')
        body = { teamId, inning: Number(inning), column: [] }
      } else if (/\/games\/[^/]+$/.test(u.pathname)) {
        const requestedId = u.pathname.split('/').at(-1) ?? ''
        if (requestedId === id) loaded = requestedId
        body = {
          id: requestedId,
          awayTeamId: 'away',
          homeTeamId: homeTeam(requestedId),
          awayTeamName: 'Owls',
          homeTeamName: 'Hawks',
          divisionId: null,
          startAt: null,
          venue: null,
          status: 'scheduled',
          homeScore: null,
          awayScore: null,
          ingestStatus: 'pending',
          ingestMessage: null,
          nonMemberView: false,
          canScore: true,
          videos: []
        }
      } else if (u.pathname.endsWith('/roster'))
        body = [
          ...roster(u.pathname.includes('/away/') ? 'away' : 'home'),
          ...(createdPlayers.get(u.pathname.split('/').at(-2) ?? '') ?? [])
        ]
      else if (u.pathname.endsWith('/lineups')) {
        const side = (teamId: string, teamName: string): TeamLineups => ({
          teamId,
          teamName,
          start: null,
          current: null,
          changes: []
        })
        body = {
          away: side('away', 'Owls'),
          home: side(homeTeam(u.pathname.split('/').at(-2) ?? ''), 'Hawks'),
          digest: 'fixture',
          generation: 0
        }
      } else if (u.pathname.endsWith('/default-lineup'))
        body = {
          lineup: lineup(
            u.pathname.includes('/away/') ? 'away' : 'home',
            u.pathname.includes('/home-without-pitcher/')
          ),
          fromGameId: null,
          setAt: null
        }
      else if (u.pathname.endsWith('/live-streams'))
        body = { gameId: id, mine: [], others: [], canAdd: 0, maxCameras: 3 }
      else if (
        ['/api/v1/teams', '/api/v1/live', '/api/v1/divisions'].includes(
          u.pathname
        )
      )
        body = []
      else if (
        request.method === 'POST' &&
        u.pathname.endsWith('/roster-players')
      ) {
        let bytes = ''
        for await (const chunk of request) bytes += String(chunk)
        const player = rosterEntryFromBody(
          JSON.parse(bytes === '' ? '{}' : bytes)
        )
        assert(
          player.gumboId != null,
          'Fixture player must have a scoring identity'
        )
        const teamId = u.pathname.split('/').at(-2) ?? ''
        createdPlayers.set(teamId, [
          ...(createdPlayers.get(teamId) ?? []),
          player
        ])
        playerNames.set(player.gumboId, player.shortName)
        body = player
        response.statusCode = 201
      } else {
        unexpected.push(`${request.method} ${u.pathname}`)
        body = []
      }
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify(body))
    }
    respond().catch((error: unknown) => {
      unexpected.push(String(error))
      response.statusCode = 500
      response.end('{}')
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '0.0.0.0', () => {
      server.removeListener('error', reject)
      resolve()
    })
  })
  return {
    reset,
    loaded: () => loaded,
    refuseWrites: enabled => {
      refused = enabled
    },
    pauseWrites,
    stored: () => held,
    unexpected,
    close: async () => {
      pauseWrites(false)
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) => {
        server.close(error => {
          if (error == null) resolve()
          else reject(error)
        })
      })
    }
  }
}
