import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { extname } from 'node:path'

import express from 'express'
import { Kysely, PostgresDialect } from 'kysely'
import { Pool } from 'pg'

import { POSITIONS } from '../../src/app/scoring/scoringTypes'
import type { TeamLineups } from '../../src/common/api'
import { makeId } from '../../src/common/ids'
import type { Role } from '../../src/common/roles'
import type { StoredGame } from '../../src/common/scoring/session'
import { withNames } from '../../src/common/scoring/storedNames'
import { userIdOfGumbo } from '../../src/common/userId'
import { migrations } from '../../src/migrate/migrations'
import {
  createMigratedDatabase,
  testDatabaseUrl
} from '../../src/migrate/testDatabase'
import type { Database } from '../../src/server/db/database'
import { attachInt8Parser } from '../../src/server/db/int8'
import type { MediaContext } from '../../src/server/media/mediaContext'
import { withAudit } from '../../src/server/middleware/withAudit'
import { errorHandler } from '../../src/server/middleware/withErrors'
import { groupRoutes } from '../../src/server/routes/groups'
import { guardianRoutes } from '../../src/server/routes/guardians'
import { meRoutes } from '../../src/server/routes/me'
import { playerRoutes } from '../../src/server/routes/players'
import { statsRoutes } from '../../src/server/routes/stats'
import { teamRoutes } from '../../src/server/routes/teams'
import { insertFixtureUsers } from '../../src/test/insertFixtureUsers'

export interface RosterFixturePlayer {
  userId: string
  gumboId: number
  firstName: string
  lastName: string
  jersey: string | null
}

const people = [
  ['Mookie', 'Betts', '1'],
  ['Mike', 'Trout', '2'],
  ['Shohei', 'Ohtani', '3'],
  ['Aaron', 'Judge', '4'],
  ['Bryce', 'Harper', '5'],
  ['Freddie', 'Freeman', '6'],
  ['Francisco', 'Lindor', '7'],
  ['Juan', 'Soto', '12'],
  ['Bobby', 'Witt', '99'],
  ['Julio', 'Rodriguez', '100'],
  ['Adam', 'Duvall', null],
  ['Zack', 'Wheeler', null]
] as const
const ACTOR = 900

export interface RosterEditFixture {
  url: string
  gameId: string
  backendUrl: string
  players: (side: 'away' | 'home') => RosterFixturePlayer[]
  stored: () => StoredGame
  trace: string[]
  roles: (
    roles: readonly Role[],
    scope?: 'team' | 'division' | 'league',
    teams?: readonly string[]
  ) => Promise<void>
  rosterFailure: (enabled: boolean) => void
  saveFailure: (enabled: boolean) => void
  refuseWrites: (enabled: boolean) => void
  pauseWrites: (enabled: boolean) => void
  pauseSettings: (enabled: boolean, releasePending?: boolean) => void
  pauseRosterReads: (enabled: boolean, releasePending?: boolean) => void
  emptyRoster: (enabled: boolean) => void
  pauseSettingsResponses: (enabled: boolean, releasePending?: boolean) => void
  pauseRoleReads: (enabled: boolean) => void
  close: () => Promise<void>
}

const stop = async (server: Server): Promise<void> => {
  await new Promise<void>((resolve, reject) => {
    server.close(error => {
      error == null ? resolve() : reject(error)
    })
  })
}

/** Real roster/player authorization, isolated from the synthetic scoring log. */
export async function rosterEditFixture(
  assets: string,
  port: number
): Promise<RosterEditFixture> {
  assert(['localhost', '127.0.0.1'].includes(new URL(assets).hostname))
  assert(Number.isInteger(port) && port >= 0 && port < 65536)
  const name = `teamstation_roster_edit_${Date.now()}_${randomBytes(4).toString('hex')}`
  const url = new URL(testDatabaseUrl)
  url.pathname = `/${name}`
  attachInt8Parser()
  const admin = new Pool({ connectionString: testDatabaseUrl })
  const disposers: Array<() => Promise<void>> = [
    async () => {
      await admin.end()
    }
  ]
  let closed = false
  const cleanup = async (): Promise<void> => {
    if (closed) return
    closed = true
    const errors: unknown[] = []
    for (const dispose of disposers.reverse()) {
      try {
        await dispose()
      } catch (error: unknown) {
        errors.push(error)
      }
    }
    if (errors.length > 0)
      throw new AggregateError(errors, 'Fixture cleanup failed')
  }
  try {
    disposers.push(async () => {
      await admin.query(`drop database if exists ${name}`)
    })
    await createMigratedDatabase(admin, name, migrations)
    // Ten runs at once share a cluster of 100 connections: at the default ten
    // each they ran out, and a read was refused.
    const pool = new Pool({ connectionString: url.href, max: 5 })
    let endDatabase = async (): Promise<void> => {
      await pool.end()
    }
    disposers.push(async () => {
      await endDatabase()
    })
    const db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) })
    endDatabase = async () => {
      await db.destroy()
    }
    const rows = (side: 'away' | 'home'): RosterFixturePlayer[] =>
      people.map(([firstName, lastName, jersey], index) => ({
        userId: userIdOfGumbo((side === 'away' ? 100 : 200) + index),
        gumboId: (side === 'away' ? 100 : 200) + index,
        firstName,
        lastName,
        jersey
      }))
    await db
      .insertInto('leagues')
      .values({ id: 'league_fixture', name: 'Fixture league' })
      .execute()
    await db
      .insertInto('divisions')
      .values({
        starts_on: `2026-03-01`,
        ends_on: `2026-05-31`,
        id: 'division_fixture',
        name: 'Fixture division',
        year: 2026,
        league_id: 'league_fixture'
      })
      .execute()
    await db
      .insertInto('teams')
      .values([
        { id: 'away', name: 'Owls', league_id: 'league_fixture' },
        { id: 'home', name: 'Hawks', league_id: 'league_fixture' }
      ])
      .execute()
    await db
      .insertInto('division_team_parents')
      .values(
        ['away', 'home'].map(teamId => ({
          division_id: 'division_fixture',
          team_id: teamId
        }))
      )
      .execute()
    await db
      .insertInto('division_teams')
      .values(
        ['away', 'home'].map(teamId => ({
          division_id: 'division_fixture',
          team_id: teamId
        }))
      )
      .execute()
    await insertFixtureUsers(db, [
      {
        id: userIdOfGumbo(ACTOR),
        login_enabled: true,
        legacyId: 'usr_fixture_scorer',
        display_name: 'Roster Scorer'
      },
      ...[...rows('away'), ...rows('home')].map(player => ({
        id: player.userId,
        legacyId: `usr_fixture_${player.userId}`,
        display_name: `${player.firstName} ${player.lastName}`,
        first_name: player.firstName,
        last_name: player.lastName,
        bats: 'right' as const,
        throws: 'right' as const
      }))
    ])
    for (const side of ['away', 'home'] as const) {
      await db
        .insertInto('memberships')
        .values(
          rows(side).map((player, index) => ({
            id: makeId('membership'),
            user_id: player.userId,
            team_id: side,
            is_player: true,
            jersey: player.jersey,
            positions: [POSITIONS[index % 9]]
          }))
        )
        .execute()
    }
    const roles = async (
      values: readonly Role[],
      scope: 'team' | 'division' | 'league' = 'team',
      teams: readonly string[] = ['away', 'home']
    ): Promise<void> => {
      await db
        .deleteFrom('scope_roles')
        .where('user_id', '=', userIdOfGumbo(ACTOR))
        .execute()
      if (values.length > 0)
        await db
          .insertInto('scope_roles')
          .values(
            (scope === 'team'
              ? teams
              : [scope === 'division' ? 'division_fixture' : 'league_fixture']
            ).flatMap(side =>
              values.map(role => ({
                id: makeId('scopeRole'),
                user_id: userIdOfGumbo(ACTOR),
                scope_type: scope,
                scope_id: side,
                role,
                granted_by: null,
                granted_at: new Date()
              }))
            )
          )
          .execute()
    }
    // SCORING_KEEPER_TEAMS=home makes the actor a scorekeeper of that side
    // alone. The default is both teams, which is what the lineup QR suite drives.
    const keeperTeams = (process.env.SCORING_KEEPER_TEAMS ?? 'away,home')
      .split(',')
      .filter(team => team === 'away' || team === 'home')
    await roles(
      ['scorekeeper'],
      'team',
      keeperTeams.length === 0 ? ['away', 'home'] : keeperTeams
    )
    const media: MediaContext = {
      mediaRoot: '',
      ffmpegPath: '',
      mediaSecret: randomBytes(32).toString('hex'),
      publicUrl: `http://localhost:${port}`,
      space: {
        endpoint: '',
        region: '',
        bucket: '',
        accessKeyId: '',
        secretAccessKey: ''
      }
    }
    const app = express()
    app.use(express.json())
    app.use((req, _res, next) => {
      // Authentication is synthetic; operation permissions use the real database.
      req.actor = { userId: userIdOfGumbo(ACTOR), isAdmin: false, scopes: [] }
      next()
    })
    app.use(withAudit(db))
    app.use('/api/v1', meRoutes(db, undefined, media))
    app.use('/api/v1', playerRoutes(db, media))
    app.use('/api/v1', statsRoutes(db, media))
    // This scorer has no age attestation and cannot message a player.
    app.get('/api/v1/chat/dm-reach', (_req, res) => {
      const refusal = {
        code: 'forbidden',
        message: 'Give your age to use chat',
        details: { reason: 'ageRequired' }
      }
      res.status(403).json(refusal)
    })
    app.use(
      '/api/v1',
      guardianRoutes(db, {
        sendInvite: async () => {
          throw new Error('The scoring fixture never sends invitations.')
        }
      })
    )
    app.use('/api/v1', teamRoutes(db, media))
    app.use('/api/v1', groupRoutes(db, media))
    app.use(errorHandler)
    const backend = await new Promise<Server>((resolve, reject) => {
      const server = app.listen(0, '127.0.0.1', () => {
        resolve(server)
      })
      server.once('error', reject)
    })
    disposers.push(async () => {
      await stop(backend)
    })
    const address = backend.address()
    assert(address != null && typeof address !== 'string')
    const backendUrl = `http://127.0.0.1:${address.port}`
    const gameId = `roster${Date.now()}`
    const stored: StoredGame = { plays: [], currentPlay: null }
    const trace: string[] = []
    let nextGuest = 9000
    // The game's guests, as the server lists them on the game.
    const guests: Record<'away' | 'home', Array<Record<string, unknown>>> = {
      away: [],
      home: []
    }
    let rosterFailure = false
    let saveFailure = false
    let refused = false
    let paused = false
    let pausedSettings = false
    let pausedRosters = false
    let emptyRoster = false
    let pausedSettingsResponses = false
    let pausedRoles = false
    const waiting = new Set<() => void>()
    const settingsWaiting = new Set<() => void>()
    const rosterWaiting = new Set<() => void>()
    const settingsResponseWaiting = new Set<() => void>()
    const roleWaiting = new Set<() => void>()
    const release = (waiting: Set<() => void>): void => {
      for (const resolve of waiting) resolve()
      waiting.clear()
    }
    const pauseWrites = (enabled: boolean): void => {
      paused = enabled
      if (!paused) {
        for (const resolve of waiting) resolve()
        waiting.clear()
      }
    }
    const server = createServer((req, res) => {
      const respond = async (): Promise<void> => {
        const u = new URL(req.url ?? '/', 'http://localhost')
        res.setHeader('Access-Control-Allow-Origin', '*')
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, Authorization'
        )
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS')
        if (req.method === 'OPTIONS') {
          res.end()
          return
        }
        if (!u.pathname.startsWith('/api/')) {
          const path = extname(u.pathname) === '' ? '/' : u.pathname
          const url = new URL(path, assets)
          if (url.origin !== new URL(assets).origin) {
            res.statusCode = 404
            res.end()
            return
          }
          const response = await fetch(url)
          res.statusCode = response.status
          res.setHeader(
            'Content-Type',
            response.headers.get('content-type') ?? ''
          )
          res.end(Buffer.from(await response.arrayBuffer()))
          return
        }
        res.setHeader('Content-Type', 'application/json')
        let body: unknown
        if (u.pathname === '/api/v1/node/ios-app-banner') {
          if (req.headers.accept?.includes('text/css') === true) {
            res.setHeader('Content-Type', 'text/css')
            res.end('')
            return
          }
          body = { appId: null }
        } else if (u.pathname === '/api/v1/auth/me')
          body = {
            id: userIdOfGumbo(ACTOR),
            gumboId: ACTOR,
            displayName: 'Roster Scorer',
            isAdmin: false
          }
        else if (u.pathname === '/api/v1/time') body = { now: Date.now() }
        else if (u.pathname === '/api/v1/me/offline-scoring')
          body = { games: [], nextBoundary: null, digest: 'empty' }
        else if (u.pathname === '/api/v1/me/notifications/summary')
          body = { hasPending: false }
        else if (u.pathname === '/api/v1/health')
          body = {
            status: 'ok',
            version: 'fixture',
            database: 'ok',
            migrations: 53,
            dictation: false
          }
        else if (/\/games\/[^/]+\/events$/.test(u.pathname)) {
          if (req.method === 'POST') {
            if (refused) {
              req.resume()
              res.statusCode = 400
              res.setHeader('Content-Type', 'application/json')
              res.end(
                JSON.stringify({
                  code: 'badRequest',
                  message: 'Fixture scoring edit refused'
                })
              )
              return
            }
            if (paused) await new Promise<void>(resolve => waiting.add(resolve))
            let text = ''
            for await (const chunk of req) text += String(chunk)
            const change = JSON.parse(text) as Partial<StoredGame> & {
              remove?: number[]
            }
            trace.push(
              `POST ${u.pathname} plays ${(change.plays ?? []).length}, current ${change.currentPlay === undefined ? 'kept' : 'set'}`
            )
            const plays = new Map(
              stored.plays.map(play => [play.about.atBatIndex, play])
            )
            for (const index of change.remove ?? []) plays.delete(index)
            for (const play of change.plays ?? [])
              plays.set(play.about.atBatIndex, play)
            stored.plays = [...plays.values()]
            if (change.currentPlay !== undefined)
              stored.currentPlay = change.currentPlay
          }
          // Kept without names, as the server keeps them, and answered named
          // as the public reads them: first name, last initial.
          const names = new Map<number, string>([
            ...(['away', 'home'] as const).flatMap(side =>
              rows(side).map((row): [number, string] => [
                row.gumboId,
                `${row.firstName} ${row.lastName.charAt(0)}`
              ])
            ),
            ...[...guests.away, ...guests.home].map((row): [number, string] => [
              row.gumboId as number,
              row.shortName as string
            ])
          ])
          body = {
            plays: stored.plays.map(play => ({
              id: `event${play.about.atBatIndex}`,
              gameId,
              gumbo: withNames(play, names)
            })),
            currentPlay:
              stored.currentPlay == null
                ? stored.currentPlay
                : withNames(stored.currentPlay, names)
          }
        } else if (
          req.method === 'POST' &&
          /\/games\/[^/]+\/guest-players$/.test(u.pathname)
        ) {
          // A game-only guest, as the server makes one: a new gumbo id.
          let text = ''
          for await (const chunk of req) text += String(chunk)
          const guest = JSON.parse(text) as {
            side: 'away' | 'home'
            firstName: string
            lastName: string
            jersey?: string | null
          }
          const id = nextGuest++
          trace.push(`Guest ${guest.firstName} ${guest.lastName}`)
          res.statusCode = 201
          body = {
            userId: userIdOfGumbo(id),
            gumboId: id,
            shortName: [guest.firstName, guest.lastName]
              .filter(Boolean)
              .join(' '),
            jersey: guest.jersey ?? null,
            bats: null,
            throws: null,
            positions: [],
            isPlayer: false,
            role: 'member',
            section: 'player',
            staffRoles: [],
            inheritedFrom: null
          }
          guests[guest.side].push(body as Record<string, unknown>)
        } else if (/\/games\/[^/]+$/.test(u.pathname))
          body = {
            guests: {
              away: guests.away.map(row => row.gumboId),
              home: guests.home.map(row => row.gumboId)
            },
            guestPlayers: guests,
            id: gameId,
            awayTeamId: 'away',
            homeTeamId: 'home',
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
            assignedRoles: { away: [], home: ['scorekeeper'] },
            videos: []
          }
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
            home: side('home', 'Hawks'),
            digest: 'fixture',
            generation: 0
          }
        } else if (u.pathname.endsWith('/default-lineup')) {
          const side = u.pathname.includes('/away/') ? 'away' : 'home'
          const roster = rows(side)
          const person = (index: number): object => ({
            gumboId: roster[index].gumboId,
            name: `${roster[index].firstName} ${roster[index].lastName[0]}`,
            jersey: roster[index].jersey ?? ''
          })
          body = {
            lineup: {
              batters: roster.slice(0, 9).map((_, index) => person(index)),
              defense: Object.fromEntries(
                POSITIONS.map((position, index) => [position, person(index)])
              )
            },
            fromGameId: null,
            setAt: null
          }
        } else if (u.pathname.endsWith('/live-streams'))
          body = { gameId, mine: [], others: [], canAdd: 0, maxCameras: 3 }
        else {
          if (
            (rosterFailure && u.pathname.endsWith('/roster')) ||
            (saveFailure && req.method === 'PUT')
          ) {
            res.statusCode = 503
            res.end(
              JSON.stringify({
                code: 'unavailable',
                message: 'Fixture request temporarily unavailable'
              })
            )
            return
          }
          let text = ''
          for await (const chunk of req) text += String(chunk)
          if (req.method === 'PUT' && pausedSettings)
            await new Promise<void>(resolve => {
              trace.push(`Pending settings PUT ${u.pathname}`)
              settingsWaiting.add(resolve)
            })
          const response = await fetch(backendUrl + u.pathname + u.search, {
            method: req.method,
            ...(text === ''
              ? {}
              : { body: text, headers: { 'Content-Type': 'application/json' } })
          })
          const result = await response.text()
          if (req.method === 'PUT' && pausedSettingsResponses) {
            trace.push(`Captured settings PUT ${u.pathname}`)
            await new Promise<void>(resolve => {
              settingsResponseWaiting.add(resolve)
            })
          }
          if (u.pathname.endsWith('/me/roles') && pausedRoles) {
            trace.push('Captured roles GET')
            await new Promise<void>(resolve => {
              roleWaiting.add(resolve)
            })
          }
          // Hold a captured old read while a newer profile save finishes.
          if (
            req.method === 'GET' &&
            u.pathname.endsWith('/roster') &&
            pausedRosters
          ) {
            trace.push(`Captured roster GET ${u.pathname}${u.search}`)
            await new Promise<void>(resolve => {
              rosterWaiting.add(resolve)
            })
          }
          res.statusCode = response.status
          trace.push(
            `${req.method} ${u.pathname}${u.search}${text === '' ? '' : ` ${text}`} -> ${response.status} ${result}`
          )
          res.end(
            emptyRoster && response.ok && u.pathname.endsWith('/roster')
              ? '[]'
              : result
          )
          return
        }
        res.end(JSON.stringify(body))
      }
      respond().catch((error: unknown) => {
        trace.push(`Fixture error: ${String(error)}`)
        res.statusCode = 500
        res.end('{}')
      })
    })
    disposers.push(async () => {
      if (server.listening) await stop(server)
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '0.0.0.0', resolve)
    })
    const edgeAddress = server.address()
    assert(edgeAddress != null && typeof edgeAddress !== 'string')
    return {
      url: `http://127.0.0.1:${edgeAddress.port}`,
      gameId,
      backendUrl,
      players: rows,
      stored: () => stored,
      trace,
      roles,
      rosterFailure: enabled => {
        rosterFailure = enabled
      },
      saveFailure: enabled => {
        saveFailure = enabled
      },
      refuseWrites: enabled => {
        refused = enabled
      },
      pauseWrites,
      pauseSettings: (enabled, releasePending = true) => {
        pausedSettings = enabled
        if (!enabled && releasePending) release(settingsWaiting)
      },
      pauseRosterReads: (enabled, releasePending = true) => {
        pausedRosters = enabled
        if (!enabled && releasePending) release(rosterWaiting)
      },
      emptyRoster: enabled => {
        emptyRoster = enabled
      },
      pauseSettingsResponses: (enabled, releasePending = true) => {
        pausedSettingsResponses = enabled
        if (!enabled && releasePending) release(settingsResponseWaiting)
      },
      pauseRoleReads: enabled => {
        pausedRoles = enabled
        if (!enabled) release(roleWaiting)
      },
      close: async () => {
        pauseWrites(false)
        release(settingsWaiting)
        release(rosterWaiting)
        release(settingsResponseWaiting)
        release(roleWaiting)
        await cleanup()
      }
    }
  } catch (error: unknown) {
    // What went wrong first is the error to see: when the database cannot be
    // made, dropping it fails too.
    await cleanup().catch((failed: unknown) => {
      console.error(failed)
    })
    throw error
  }
}
