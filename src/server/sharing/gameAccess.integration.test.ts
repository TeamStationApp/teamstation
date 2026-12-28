import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { asBoxScore } from '../../common/api'
import { makeId } from '../../common/ids'
import { userIdOfGumbo } from '../../common/userId'
import {
  type GuardianFixture,
  guardianFixture
} from '../../test/guardianFixture'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import {
  databaseUrlOf,
  listenScreenScopes,
  openScopeSocket,
  type ScopeSocket,
  type ScreenScopeNotices
} from '../../test/screenScopeNotices'
import { deleteAccount } from '../account/deleteAccount'
import { createSession } from '../auth/sessions'
import { atomic } from '../db/atomic'
import { attachGameSocket, type GameSocketHandle } from '../socket/gameSocket'
import { grantGame } from './gameAccess'

/**
 * What one `game_access` row opens, and what it leaves shut.
 *
 * On `guardianFixture`: Hank Majeski (208), who runs a team of his own and
 * nothing here, is let into `guardian-game-1`, Demo Hawks at home to Demo
 * Visitors in Demo Regular. The Hawks' coach (104) is a member of that side
 * and Rod Carew (211) of the other. Earlier games of the division: the Hawks
 * at Demo Eagles (`guardian-game-2`), the Visitors at the Eagles, and Demo
 * Comets at the Eagles, where Alfonso batted for a team neither side sees.
 */
describe('somebody let into one game', function () {
  this.timeout(120000)

  const HOLDER = 208
  const VISITOR = 211
  const VISITING_BATTER = 212
  const holderId = userIdOfGumbo(HOLDER)

  let f: GuardianFixture
  let game: string
  let video: string
  let other: string
  let otherVideo: string
  let notices: ScreenScopeNotices
  let server: Server
  let socket: GameSocketHandle
  let socketUrl = ''
  const sockets: ScopeSocket[] = []

  const grant = async (gameId: string, userId = holderId): Promise<boolean> =>
    await atomic(f.h.db, async trx => await grantGame(trx, gameId, userId))
  const takeBack = async (): Promise<void> => {
    await f.h.db
      .deleteFrom('game_access')
      .where('user_id', '=', holderId)
      .execute()
  }
  const setStatus = async (status: 'scheduled' | 'final'): Promise<void> => {
    await f.h.db
      .updateTable('games')
      .set({ status })
      .where('id', '=', game)
      .execute()
  }
  const call = async (
    path: string,
    userId: number = HOLDER,
    method = 'GET',
    body?: unknown
  ): Promise<{ status: number; body: any }> => {
    const response = await f.h.request(method, path, body, userId)
    const text = await response.text()
    // A path no route answers is Express's own page.
    const json = response.headers.get('content-type')?.includes('json')
    return {
      status: response.status,
      body: json === true ? JSON.parse(text) : undefined
    }
  }
  const open = async (userId: number): Promise<ScopeSocket> => {
    const opened = await openScopeSocket(socketUrl, f.h.tokens.get(userId)!)
    sockets.push(opened)
    return opened
  }
  const averages = async (
    userId: number
  ): Promise<Map<string | null, number | null>> => {
    const { status, body } = await call(`/games/${game}/box-score`, userId)
    expect(status).equals(200)
    return new Map(
      asBoxScore(body).batting.map(line => [line.userId, line.divisionAvg])
    )
  }

  before(async function () {
    f = await guardianFixture()
    const { db } = f.h
    ;[game, other] = f.games.map(each => each.id)
    ;[video, otherVideo] = f.games.map(each => each.videoId)
    for (const [id, first, last] of [
      [VISITOR, 'Rod', 'Carew'],
      [VISITING_BATTER, 'Kirby', 'Puckett']
    ] as const)
      await insertFixtureUsers(db, {
        id,
        legacyId: `usr_access_${id}`,
        display_name: `${first} ${last}`,
        first_name: first,
        last_name: last,
        login_enabled: id === VISITOR,
        email: id === VISITOR ? 'visitor@example.com' : null,
        emailId: `email_access_${id}`
      })
    f.h.tokens.set(
      VISITOR,
      (await createSession(db, userIdOfGumbo(VISITOR), 'access')).token
    )
    await db
      .insertInto('memberships')
      .values(
        [VISITOR, VISITING_BATTER].map(id => ({
          id: makeId('membership'),
          user_id: userIdOfGumbo(id),
          team_id: f.standaloneTeam,
          role: 'member',
          is_player: id === VISITING_BATTER
        }))
      )
      .execute()
    const earlier = { visitors: makeId('game'), comets: makeId('game') }
    await db
      .insertInto('games')
      .values(
        (
          [
            [earlier.visitors, f.standaloneTeam],
            [earlier.comets, f.secondTeam]
          ] as const
        ).map(([id, away]) => ({
          id,
          home_team_id: f.teamB,
          away_team_id: away,
          division_id: f.divisionA,
          start_at: new Date('2026-09-06T18:00:00Z'),
          status: 'final',
          timezone: 'UTC'
        }))
      )
      .execute()
    const alfonso = f.players[0].id
    await db
      .insertInto('game_player_stats')
      .values(
        (
          [
            [game, alfonso, f.teamA, 2, 1],
            [other, alfonso, f.teamA, 4, 3],
            [earlier.comets, alfonso, f.secondTeam, 4, 0],
            [game, VISITING_BATTER, f.standaloneTeam, 3, 0],
            [earlier.visitors, VISITING_BATTER, f.standaloneTeam, 3, 2]
          ] as const
        ).map(([gameId, gumboId, teamId, ab, h]) => ({
          id: makeId('gamePlayerStats'),
          game_id: gameId,
          gumbo_id: gumboId,
          team_id: teamId,
          pa: ab,
          ab,
          h,
          singles: h
        }))
      )
      .execute()

    notices = await listenScreenScopes(db)
    server = createServer()
    socket = attachGameSocket(server, db, await databaseUrlOf(db), {
      pingMs: 60_000,
      stopSignals: null,
      screenNoticeSpreadMs: 0,
      log: () => undefined,
      fanout: { log: () => undefined },
      screenScopes: { log: () => undefined }
    })
    await socket.fanout.listening
    await socket.screenScopes.listening
    await new Promise<void>(resolve => {
      server.listen(0, '127.0.0.1', resolve)
    })
    socketUrl = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/socket`
  })

  after(async function () {
    for (const each of sockets) each.close()
    await socket?.close()
    await new Promise<void>(resolve => {
      if (server == null) {
        resolve()
        return
      }
      server.close(() => {
        resolve()
      })
      server.closeAllConnections()
    })
    await notices?.close()
    await f?.h.close()
  })

  it('reads that game as a member does, and only that one', async function () {
    const reads = (gameId: string, videoId: string): string[] => [
      `/videos/${videoId}/playback`,
      `/games/${gameId}/box-score`,
      `/games/${gameId}/events`,
      `/games/${gameId}/halves`,
      `/games/${gameId}/lineups`,
      `/games/${gameId}/line-score`,
      `/games/${gameId}/scoreboard-timeline`
    ]
    // Those this harness mounts, read by a member: the rest are not asked.
    const opened: string[] = []
    for (const path of reads(game, video)) {
      const member = await call(path, f.people.teamCoach)
      if (member.status === 200) opened.push(path)
    }
    expect(opened).includes.members(reads(game, video).slice(0, 5))
    const statuses = async (paths: string[]): Promise<number[]> => {
      const out: number[] = []
      for (const path of paths) out.push((await call(path)).status)
      return out
    }
    expect(await statuses(opened)).not.includes(200)

    expect(await grant(game)).equals(true)
    try {
      for (const path of opened)
        expect((await call(path)).status, path).equals(200)
      const detail = (await call(`/games/${game}`)).body
      expect(detail.nonMemberView).equals(false)
      expect(detail.canScore).equals(false)
      expect(detail.canDj).equals(false)
      expect(detail.coachSides).deep.equals([])
      const highlights = await call(`/videos/${video}/highlights`)
      expect(highlights.status).equals(200)
      expect(highlights.body.highlights).lengthOf(4)
      expect((await call(`/events/${game}/info`)).status).equals(200)

      // The other game of the same teams stays as it was.
      const shut = reads(other, otherVideo).filter((_, at) =>
        opened.includes(reads(game, video)[at])
      )
      expect(await statuses(shut)).not.includes(200)
      expect((await call(`/games/${other}`)).body.nonMemberView).equals(true)
    } finally {
      await takeBack()
    }
  })

  it('has the game, and no other, among their videos and their games', async function () {
    const listed = async (query: string): Promise<string[]> => {
      const { status, body } = await call(`/events?${query}`)
      expect(status).equals(200)
      return (body as Array<{ id: string }>).map(row => row.id)
    }
    expect(await listed('hasVideo=1')).deep.equals([])
    await grant(game)
    try {
      expect(await listed('hasVideo=1')).deep.equals([game])
      expect(await listed('when=finished')).deep.equals([game])
    } finally {
      await takeBack()
    }
  })

  it('opens nothing else of the teams, and writes nothing', async function () {
    const player = userIdOfGumbo(f.players[0].id)
    const closed = [
      `/teams/${f.teamA}`,
      `/teams/${f.teamA}/roster`,
      `/teams/${f.teamA}/stats`,
      `/teams/${f.standaloneTeam}`,
      `/players/${player}`,
      `/players/${player}/stats`,
      `/divisions/${f.divisionA}/stats`,
      `/events?division=${f.divisionA}`
    ]
    // A signed picture's token says when it was signed.
    const said = async (path: string): Promise<string> =>
      JSON.stringify(await call(path)).replace(/\?[^"]*/g, '')
    const before = new Map<string, string>()
    for (const path of closed) before.set(path, await said(path))

    await grant(game)
    try {
      for (const path of closed)
        expect(await said(path), path).equals(before.get(path))
      expect((await call(`/teams/${f.teamA}`)).body.canViewPrivate).equals(
        false
      )
      expect((await call(`/players/${player}`)).status).equals(404)
      expect((await call(`/players/${player}/stats`)).status).equals(404)
      expect((await call(`/divisions/${f.divisionA}/stats`)).status).equals(404)

      const info = (await call(`/events/${game}/info`)).body
      expect(info.canViewAttendance).equals(false)
      expect(JSON.stringify(info)).not.includes(player)
      const plans = await call(`/games/${game}/plans`)
      expect(plans.body).deep.equals({ away: null, home: null })

      // Before it is over, or a post of plays is refused for that first.
      await setStatus('scheduled')
      for (const [method, path, body] of [
        ['PUT', `/events/${game}/rsvps/${holderId}`, { response: 'yes' }],
        ['PATCH', `/games/${game}`, { notes: 'Mine' }],
        ['DELETE', `/videos/${video}`, undefined],
        [
          'POST',
          `/games/${game}/events`,
          { mode: 'live', source: { system: 'manual' }, plays: [] }
        ],
        [
          'POST',
          `/games/${game}/guest-players`,
          {
            side: 'home',
            firstName: 'Tony',
            lastName: 'Oliva',
            jersey: '6',
            positions: [],
            bats: null,
            throws: null
          }
        ],
        ['PUT', `/games/${game}/field`, { fenceDistanceFt: 200 }],
        ['POST', `/games/${game}/live-streams`, { label: 'Mine' }]
      ] as const) {
        const { status } = await call(path, HOLDER, method, body)
        expect(status, `${method} ${path}`).oneOf([403, 404])
      }
    } finally {
      await setStatus('final')
      await takeBack()
    }
  })

  it('reads each side’s averages to date as a member of that side does', async function () {
    await grant(game)
    try {
      const mine = await averages(HOLDER)
      const hawks = await averages(f.people.teamCoach)
      const visitors = await averages(VISITOR)
      const alfonso = userIdOfGumbo(f.players[0].id)
      const kirby = userIdOfGumbo(VISITING_BATTER)
      expect(mine.get(alfonso)).equals(hawks.get(alfonso))
      expect(mine.get(kirby)).equals(visitors.get(kirby))
      // Four hits in six, over his side's two games; the game alone is 0.500.
      expect(mine.get(alfonso)).closeTo(4 / 6, 1e-9)
      expect(mine.get(kirby)).closeTo(2 / 6, 1e-9)
    } finally {
      await takeBack()
    }
  })

  it('keeps one row however often they are let in, and loses it with the account', async function () {
    const rows = async (userId: string): Promise<string[]> =>
      (
        await f.h.db
          .selectFrom('game_access')
          .select('game_id')
          .where('user_id', '=', userId)
          .execute()
      ).map(row => row.game_id)
    expect(await grant(game)).equals(true)
    expect(await grant(game)).equals(false)
    expect(await rows(holderId)).deep.equals([game])
    await takeBack()

    const leaving = userIdOfGumbo(213)
    await insertFixtureUsers(f.h.db, {
      id: 213,
      legacyId: 'usr_access_213',
      display_name: 'Harmon Killebrew',
      first_name: 'Harmon',
      last_name: 'Killebrew',
      login_enabled: true,
      email: 'leaving@example.com',
      emailId: 'email_access_213'
    })
    await grant(game, leaving)
    await grant(game)
    await deleteAccount(f.h.db, leaving)
    expect(await rows(leaving)).deep.equals([])
    expect(await rows(holderId)).deep.equals([game])
    await takeBack()
  })

  it('tells their own Home and nobody else’s screen, once', async function () {
    const holder = await open(HOLDER)
    await holder.ask({ type: 'subscribe', scope: 'home' })
    const watching: ScopeSocket[] = []
    for (const frame of [
      { scope: 'home' },
      { scope: 'schedule' },
      { scope: 'team', teamId: f.teamA },
      { scope: 'event', gameId: game }
    ]) {
      const member = await open(f.people.teamCoach)
      expect((await member.ask({ type: 'subscribe', ...frame })).type).equals(
        'subscribed'
      )
      watching.push(member)
    }
    const heldNothing = (): void => {
      for (const member of watching) expect(member.changes()).deep.equals([])
    }
    const mark = notices.mark()
    try {
      const from = holder.frames.length
      await grant(game)
      await holder.waitFor(from, frame => frame.type === 'changed', 'changed')
      expect(await notices.since(mark)).deep.equals([{ userId: holderId }])
      // The live game opens to them with no more than that.
      expect(
        (await holder.ask({ type: 'subscribe', gameId: game })).type
      ).equals('subscribed')
      expect(
        await holder.ask({ type: 'subscribe', gameId: other })
      ).deep.include({ type: 'error', code: 'notFound' })

      const told = holder.changes().length
      await grant(game)
      expect(await notices.since(mark)).lengthOf(1)
      await new Promise(resolve => setTimeout(resolve, 400))
      expect(holder.changes()).lengthOf(told)
      heldNothing()
    } finally {
      await takeBack()
    }
  })
})
