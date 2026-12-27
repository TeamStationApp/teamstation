import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { makeId } from '../../common/ids'
import type { SessionContext } from '../../common/scoring/session'
import { userIdOfGumbo } from '../../common/userId'
import {
  demoLocality,
  type GroupFixture,
  groupFixture
} from '../../test/groupFixtures'
import { importScored, scoredPlays } from '../../test/importV1Seed'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import {
  announcedDuring,
  databaseUrlOf,
  listenScreenScopes,
  openScopeSocket,
  type ScopeSocket,
  type ScreenScopeNotices
} from '../../test/screenScopeNotices'
import { startingContext } from '../routes/lineups'
import { attachGameSocket, type GameSocketHandle } from './gameSocket'
import { announceNotedScopes } from './syncRevision'

/**
 * The writes that change what home, schedule and an event show, each heard
 * on `screen_scopes` with the id the worker matches on, once its own
 * transaction commits. A write that fails tells nobody.
 *
 * The fixture's people: 101 runs league, division and team A; 102 runs B; 103
 * runs the standalone division and team; 104 belongs to nothing.
 */
describe('notices from the writes', function () {
  this.timeout(60000)
  let f: GroupFixture
  let notices: ScreenScopeNotices
  let server: Server
  let socket: GameSocketHandle
  let socketUrl = ''
  const sockets: ScopeSocket[] = []
  const gameId = makeId('game')
  /** A game nobody has scored. */
  const unscored = makeId('game')
  /** A game only `screensSettled` names. */
  const barrierGame = makeId('game')
  let probe: ScopeSocket | undefined
  const user = (id: number): string => userIdOfGumbo(id)

  before(async () => {
    f = await groupFixture()
    await f.h.db
      .insertInto('games')
      .values(
        [gameId, unscored, barrierGame].map(id => ({
          id,
          home_team_id: f.teamA,
          away_team_id: f.standaloneTeam,
          division_id: f.divisionA,
          start_at: new Date(Date.now() + 3_600_000)
        }))
      )
      .execute()
    notices = await listenScreenScopes(f.h.db)
    server = createServer()
    socket = attachGameSocket(server, f.h.db, await databaseUrlOf(f.h.db), {
      pingMs: 60_000,
      stopSignals: null,
      // What each write tells, at once; the spread is screenScope.test's.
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

  after(async () => {
    for (const each of sockets) each.close()
    await socket?.close()
    await new Promise<void>(resolve => {
      server?.close(() => {
        resolve()
      })
      server?.closeAllConnections()
    })
    await notices?.close()
    await f?.h.close()
  })

  const ok = async (
    method: string,
    path: string,
    body: unknown,
    by: number
  ): Promise<Response> => {
    const response = await f.h.request(method, path, body, by)
    expect(
      response.status,
      `${method} ${path}: ${await response.clone().text()}`
    ).lessThan(300)
    return response
  }

  /**
   * `body`, a live TeamStation post, on the scoring the game holds now, as a
   * scorer who has read it posts.
   */
  const onScoring = async (id: string, body: object): Promise<object> => ({
    ...body,
    scoringBase:
      (
        await f.h.db
          .selectFrom('games')
          .select('scoring_mutation')
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
      ).scoring_mutation ?? null
  })

  /** A post that moves the game to `inning`, past the 1st: a change its lists show. */
  const livePost = (inning: number): object => ({
    mode: 'live',
    source: { system: 'teamstation' },
    plays: [],
    currentPlay: {
      about: { atBatIndex: 0, inning, halfInning: 'top', isComplete: false },
      result: { awayScore: 0, homeScore: 0 }
    }
  })

  /**
   * Nine players for each side of `gameId`, on its teams' rosters, so that an
   * import can name them: the game's starting context with them in it.
   */
  const nines = async (): Promise<Pick<SessionContext, 'teams' | 'setup'>> => {
    for (const [side, teamId] of [
      ['away', f.standaloneTeam],
      ['home', f.teamA]
    ] as const)
      for (let i = 0; i < 9; i++) {
        const id = (side === 'away' ? 400 : 420) + i
        await insertFixtureUsers(f.h.db, {
          id,
          legacyId: `usr_writer_notices_${id}`,
          display_name: `Demo ${side} ${i + 1}`
        })
        await f.h.db
          .insertInto('memberships')
          .values({
            id: makeId('membership'),
            user_id: user(id),
            team_id: teamId,
            role: 'member',
            is_player: true,
            jersey: String(i + 1)
          })
          .execute()
      }
    return await startingContext(
      f.h.db,
      gameId,
      { home_team_id: f.teamA, away_team_id: f.standaloneTeam },
      () => true
    )
  }

  const scopeSocket = async (by: number): Promise<ScopeSocket> => {
    const opened = await openScopeSocket(socketUrl, f.h.tokens.get(by)!)
    sockets.push(opened)
    return opened
  }

  /**
   * Waits until every notice committed so far has chosen the screens it
   * tells, so a screen subscribed after this hears nothing written before.
   * The worker starts each notice's delivery in commit order, and a delivery
   * chooses its screens before it reads anything: once this notice's frame
   * reaches the probe, each before it has chosen.
   */
  const screensSettled = async (): Promise<void> => {
    if (probe == null) {
      probe = await scopeSocket(101)
      expect(
        await probe.ask({
          type: 'subscribe',
          scope: 'event',
          gameId: barrierGame
        })
      ).deep.include({ type: 'subscribed', scope: 'event' })
    }
    const from = probe.frames.length
    await f.h.db.transaction().execute(async trx => {
      await announceNotedScopes(trx, { gameId: barrierGame })
    })
    await probe.heard(from, {
      type: 'changed',
      scope: 'event',
      gameId: barrierGame
    })
  }

  /**
   * Long enough for the worker's window to have passed: for checking that
   * nothing more came, once what should come has.
   */
  const quiet = async (): Promise<void> => {
    await new Promise(resolve => setTimeout(resolve, 400))
  }

  it('tells a live play’s game, with no revision, committed before a later read of it (Commit order)', async function () {
    const mark = notices.mark()
    await ok(
      'POST',
      `/games/${gameId}/events`,
      await onScoring(gameId, livePost(2)),
      101
    )
    const notice = await notices.named(mark, { gameId })
    expect(notice).deep.equals({ gameId, byPost: true })
    const read = await f.h.request(
      'GET',
      `/games/${gameId}/lineups`,
      undefined,
      101
    )
    expect(read.status).equals(200)
    // A list read takes no revision, and says none.
    expect(read.headers.get('x-teamstation-revision')).equals(null)
  })

  it('tells nobody of a write that fails (Rollback)', async function () {
    const mark = notices.mark()
    const refused = await f.h.request(
      'PUT',
      `/groups/team/${f.teamA}`,
      { name: 'Demo Renamed', locality: { nonsense: true } },
      101
    )
    expect(refused.status).equals(400)
    expect(await notices.since(mark)).deep.equals([])
  })

  it('tells the game of a guest player and of a moved event', async function () {
    const mark = notices.mark()
    await ok(
      'POST',
      `/games/${unscored}/guest-players`,
      {
        side: 'home',
        firstName: 'Ichiro',
        lastName: 'Suzuki',
        jersey: '51',
        positions: [],
        bats: null,
        throws: null
      },
      101
    )
    await ok(
      'PUT',
      `/events/${unscored}/info`,
      { address: '1 Demo Field Way' },
      101
    )
    const heard = await notices.since(mark)
    expect(heard.length).equals(2)
    for (const payload of heard)
      expect(payload).deep.equals({ gameId: unscored })
  })

  it('tells a team’s schedule of a team event made and moved', async function () {
    let mark = notices.mark()
    const made = await ok(
      'POST',
      '/events',
      {
        teamId: f.teamA,
        eventType: 'practice',
        startAt: new Date(Date.UTC(2027, 3, 2, 17)).toISOString(),
        timezone: 'UTC',
        venue: null,
        status: 'scheduled',
        idempotencyKey: 'writer-notices-practice'
      },
      101
    )
    const { id } = (await made.json()) as { id: string }
    await notices.named(mark, { teamId: f.teamA })
    mark = notices.mark()
    await ok('PUT', `/events/${id}/info`, { venue: 'Demo Field' }, 101)
    await notices.named(mark, { teamId: f.teamA })
  })

  it('tells a game and a team’s schedule who is coming (RSVP)', async function () {
    // A player on the team answers for themself.
    await f.h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: user(101),
        team_id: f.teamA,
        role: 'member'
      })
      .execute()
    await quiet()
    let mark = notices.mark()
    await ok(
      'PUT',
      `/events/${unscored}/rsvps/${user(101)}`,
      { response: 'no' },
      101
    )
    await notices.named(mark, { gameId: unscored })
    const made = await ok(
      'POST',
      '/events',
      {
        teamId: f.teamA,
        eventType: 'practice',
        startAt: new Date(Date.UTC(2027, 3, 3, 17)).toISOString(),
        timezone: 'UTC',
        venue: null,
        status: 'scheduled',
        idempotencyKey: 'writer-notices-rsvp-practice'
      },
      101
    )
    const { id } = (await made.json()) as { id: string }
    mark = notices.mark()
    await ok(
      'PUT',
      `/events/${id}/rsvps/${user(101)}`,
      { response: 'yes' },
      101
    )
    await notices.named(mark, { teamId: f.teamA })
  })

  it('tells a new game’s schedule', async function () {
    const mark = notices.mark()
    const made = await ok(
      'POST',
      `/teams/${f.teamA}/games`,
      {
        games: [
          {
            opponent: { name: 'Demo Opponent' },
            side: 'home',
            divisionId: f.divisionA,
            startAt: new Date(Date.UTC(2027, 3, 1, 17)).toISOString()
          }
        ]
      },
      101
    )
    const created = (
      (await made.json()) as {
        results: Array<{ result: string; gameId: string }>
      }
    ).results[0]
    expect(created.result).equals('created')
    await notices.named(mark, { gameId: created.gameId })
  })

  it('tells a team’s rename to a schedule that sees the team, and to no other (Team rename)', async function () {
    await screensSettled()
    const sees = await scopeSocket(101)
    const others = await scopeSocket(102)
    const nobody = await scopeSocket(104)
    for (const each of [sees, others, nobody])
      expect(
        await each.ask({ type: 'subscribe', scope: 'schedule' })
      ).deep.include({ type: 'subscribed' })
    const from = [sees, others, nobody].map(each => each.frames.length)
    const mark = notices.mark()
    await ok('PUT', `/groups/team/${f.teamA}`, { name: 'Demo Falcons' }, 101)
    await notices.named(mark, { teamId: f.teamA })
    await sees.heard(from[0], { type: 'changed', scope: 'schedule' })
    await quiet()
    expect(sees.changes(from[0])).deep.equals([
      { type: 'changed', scope: 'schedule' }
    ])
    expect(others.changes(from[1])).deep.equals([])
    expect(nobody.changes(from[2])).deep.equals([])
  })

  it('tells the receiving team’s schedule of a new game proposed to it, and of its withdrawal', async function () {
    await screensSettled()
    const receiving = await scopeSocket(102)
    expect(
      await receiving.ask({ type: 'subscribe', scope: 'schedule' })
    ).deep.include({ type: 'subscribed' })
    let from = receiving.frames.length
    let mark = notices.mark()
    const proposed = await ok(
      'POST',
      '/game-requests',
      {
        sender: { kind: 'team', id: f.teamA },
        game: {
          homeTeamId: f.teamA,
          awayTeamId: f.teamB,
          divisionId: null,
          startAt: '2027-04-02T19:00:00Z',
          status: 'scheduled',
          venue: 'Demo Notice Park'
        },
        idempotencyKey: 'writer-notices-proposal'
      },
      101
    )
    const request = (await proposed.json()) as {
      id: string
      status: string
      gameId: string | null
    }
    // Still a proposal: there is no game row for its id to be matched on.
    expect(request.status).equals('pending')
    expect(request.gameId).equals(null)
    await notices.named(mark, { teamId: f.teamB })
    await receiving.heard(from, { type: 'changed', scope: 'schedule' })
    expect(receiving.changes(from)).deep.include({
      type: 'changed',
      scope: 'schedule'
    })
    from = receiving.frames.length
    mark = notices.mark()
    await ok('POST', `/game-requests/${request.id}/withdraw`, {}, 101)
    await notices.named(mark, { teamId: f.teamB })
    await receiving.heard(from, { type: 'changed', scope: 'schedule' })
    expect(receiving.changes(from)).deep.include({
      type: 'changed',
      scope: 'schedule'
    })
  })

  it('tells a game’s teams and division when it goes final, and not of a play before', async function () {
    const finalGame = makeId('game')
    await f.h.db
      .insertInto('games')
      .values({
        id: finalGame,
        home_team_id: f.teamA,
        away_team_id: f.standaloneTeam,
        division_id: f.divisionA,
        start_at: new Date(Date.now() - 3_600_000)
      })
      .execute()
    const play = (atBatIndex: number, homeScore: number): object => ({
      about: { atBatIndex, inning: 1, halfInning: 'top', isScoringPlay: false },
      count: { outs: 1 },
      result: {
        eventType: 'single',
        awayScore: 0,
        homeScore,
        description: 'Single'
      },
      playEvents: [{ isPitch: true }]
    })
    // A live play: the game's own screens only, not its teams' records.
    let mark = notices.mark()
    await ok(
      'POST',
      `/games/${finalGame}/events`,
      await onScoring(finalGame, {
        mode: 'live',
        source: { system: 'teamstation' },
        plays: [play(0, 0)]
      }),
      101
    )
    const played = await notices.since(mark)
    expect(played.map(payload => payload.gameId)).deep.equals([finalGame])
    expect(played.filter(payload => payload.teamId != null)).deep.equals([])
    // The game arriving whole, with both scores: it is final, and its teams'
    // records and its division move.
    mark = notices.mark()
    await ok(
      'POST',
      `/games/${finalGame}/events`,
      { source: { system: 'teamstation' }, plays: [play(0, 0), play(1, 3)] },
      101
    )
    const row = await f.h.db
      .selectFrom('games')
      .select('status')
      .where('id', '=', finalGame)
      .executeTakeFirstOrThrow()
    expect(row.status).equals('final')
    for (const ids of [
      { gameId: finalGame },
      { teamId: f.teamA },
      { teamId: f.standaloneTeam },
      { divisionId: f.divisionA }
    ])
      await notices.named(mark, ids)
  })

  it('tells only those who can see a game of its play (Visibility)', async function () {
    await screensSettled()
    const event = await scopeSocket(101)
    const home = await scopeSocket(103)
    const stranger = await scopeSocket(104)
    expect(
      await event.ask({ type: 'subscribe', scope: 'event', gameId })
    ).deep.include({ type: 'subscribed', scope: 'event' })
    expect(await home.ask({ type: 'subscribe', scope: 'home' })).deep.include({
      type: 'subscribed'
    })
    expect(
      await stranger.ask({ type: 'subscribe', scope: 'schedule' })
    ).deep.include({ type: 'subscribed' })
    const from = [event, home, stranger].map(each => each.frames.length)
    const mark = notices.mark()
    await ok(
      'POST',
      `/games/${gameId}/events`,
      await onScoring(gameId, livePost(3)),
      101
    )
    await notices.named(mark, { gameId })
    await event.heard(from[0], {
      type: 'changed',
      scope: 'event',
      gameId,
      byPost: true
    })
    await home.heard(from[1], {
      type: 'changed',
      scope: 'home',
      gameId,
      byPost: true
    })
    await quiet()
    expect(event.changes(from[0])).deep.equals([
      { type: 'changed', scope: 'event', gameId, byPost: true }
    ])
    // The away side's administrator sees the game too.
    expect(home.changes(from[1])).deep.equals([
      { type: 'changed', scope: 'home', gameId, byPost: true }
    ])
    expect(stranger.changes(from[2])).deep.equals([])
  })

  it('sends two plays inside the window as one changed (Coalesce)', async function () {
    await screensSettled()
    const event = await scopeSocket(103)
    expect(
      await event.ask({ type: 'subscribe', scope: 'event', gameId })
    ).deep.include({ type: 'subscribed', scope: 'event' })
    // Two imports of the game at once, through import API v1: each writes
    // the game whole, three strikeouts and six, and moves its half on. Two
    // scorers' posts at once would leave one refused as stale.
    const context = await nines()
    const strikeouts = async (outs: number): Promise<unknown[]> =>
      await scoredPlays(
        { gamePk: gameId, ...context },
        Array.from({ length: outs }, () => [
          { type: 'pitch', call: 'C' } as const,
          { type: 'pitch', call: 'C' } as const,
          { type: 'pitch', call: 'C' } as const,
          { type: 'gameFlow', kind: 'closePlay' } as const
        ]).flat(),
        i => new Date(Date.now() - 3_600_000 + i * 1000).toISOString()
      )
    const [three, six] = await Promise.all([strikeouts(3), strikeouts(6)])
    const from = event.frames.length
    const mark = notices.mark()
    await Promise.all([
      importScored(f.h.db, gameId, three, context.teams),
      importScored(f.h.db, gameId, six, context.teams)
    ])
    const heard = await notices.since(mark)
    expect(heard.map(payload => payload.gameId)).deep.equals([gameId, gameId])
    await event.heard(from, {
      type: 'changed',
      scope: 'event',
      gameId,
      byPost: true
    })
    await quiet()
    expect(event.changes(from)).deep.equals([
      { type: 'changed', scope: 'event', gameId, byPost: true }
    ])
  })

  it('tells a person and the team of a membership given and taken away', async function () {
    let mark = notices.mark()
    await ok(
      'POST',
      `/manage/team/${f.teamA}/people`,
      { email: 'fixture104@example.com', admin: false, flags: [] },
      101
    )
    await notices.named(mark, { userId: user(104), teamId: f.teamA })
    mark = notices.mark()
    await ok('DELETE', `/me/groups/team/${f.teamA}`, undefined, 104)
    await notices.named(mark, { userId: user(104), teamId: f.teamA })
  })

  it('tells a follower of a follow and an unfollow, and nothing of one already held', async function () {
    let mark = notices.mark()
    await ok('PUT', `/me/follows/team/${f.teamB}`, undefined, 104)
    await notices.named(mark, { userId: user(104), teamId: f.teamB })
    mark = notices.mark()
    await ok('PUT', `/me/follows/team/${f.teamB}`, undefined, 104)
    expect(await notices.since(mark)).deep.equals([])
    mark = notices.mark()
    await ok('DELETE', `/me/follows/division/${f.divisionB}`, undefined, 104)
    expect(await notices.since(mark)).deep.equals([])
    await ok('DELETE', `/me/follows/team/${f.teamB}`, undefined, 104)
    await notices.named(mark, { userId: user(104), teamId: f.teamB })
  })

  it('tells the maker of a new team, and both sides of a team leaving a division', async function () {
    let mark = notices.mark()
    const made = await ok(
      'POST',
      '/teams',
      {
        name: 'Demo Owls',
        idempotencyKey: 'writer-notices-team',
        locality: demoLocality
      },
      103
    )
    const { id } = (await made.json()) as { id: string }
    await notices.named(mark, { userId: user(103), teamId: id })
    mark = notices.mark()
    await ok(
      'DELETE',
      `/divisions/${f.divisionA}/memberships/${f.teamA}`,
      undefined,
      101
    )
    await notices.named(mark, { divisionId: f.divisionA, teamId: f.teamA })
  })

  it('tells the game of its fence set', async function () {
    const mark = notices.mark()
    await ok('PUT', `/games/${unscored}/field`, { fenceDistanceFt: 210 }, 101)
    await notices.named(mark, { gameId: unscored })
  })

  /**
   * A post tells the screen scopes only of a change a list shows of its game,
   * as the post's (`byPost`); every viewer of the game hears each post as a
   * play frame.
   */
  describe('only shown changes', function () {
    const about = (
      atBatIndex: number,
      inning = 1,
      top = true
    ): Record<string, unknown> => ({
      atBatIndex,
      inning,
      halfInning: top ? 'top' : 'bottom',
      isTopInning: top,
      isComplete: false
    })
    const pitchesOf = (calls: readonly string[]): object[] =>
      calls.map((code, index) => ({
        type: 'pitch',
        isPitch: true,
        index,
        details: { call: { code } }
      }))
    /** The at-bat in progress, `calls` pitched, as a scorer posts it. */
    const atBat = (calls: readonly string[], at = about(0)): object => ({
      mode: 'live',
      source: { system: 'teamstation' },
      plays: [],
      currentPlay: {
        about: at,
        count: {
          balls: calls.filter(code => code === 'B').length,
          strikes: Math.min(2, calls.filter(code => code !== 'B').length),
          outs: 0
        },
        playEvents: pitchesOf(calls)
      }
    })
    /** A home run on at-bat 0 for the visitors, then at-bat 1 begins. */
    const homeRun = {
      mode: 'live',
      source: { system: 'teamstation' },
      plays: [
        {
          about: { ...about(0), isComplete: true, isScoringPlay: true },
          playEvents: pitchesOf(['B', 'X']),
          result: {
            type: 'atBat',
            eventType: 'home_run',
            awayScore: 1,
            homeScore: 0,
            rbi: 1
          }
        }
      ],
      currentPlay: {
        about: about(1),
        count: { balls: 0, strikes: 0, outs: 0 },
        playEvents: []
      }
    }

    /** A game of team A at home and the standalone team away, under way. */
    const begun = async (): Promise<string> => {
      const id = makeId('game')
      await f.h.db
        .insertInto('games')
        .values({
          id,
          home_team_id: f.teamA,
          away_team_id: f.standaloneTeam,
          division_id: f.divisionA,
          start_at: new Date(Date.now() - 600_000)
        })
        .execute()
      await ok(
        'POST',
        `/games/${id}/events`,
        await onScoring(id, atBat(['B'])),
        101
      )
      return id
    }

    /** An event screen and a game frame on the game, home for one side and schedule for the other. */
    const watching = async (
      gameId: string
    ): Promise<{
      event: ScopeSocket
      home: ScopeSocket
      schedule: ScopeSocket
    }> => {
      await screensSettled()
      const event = await scopeSocket(101)
      const home = await scopeSocket(101)
      const schedule = await scopeSocket(103)
      expect(
        await event.ask({ type: 'subscribe', scope: 'event', gameId })
      ).deep.include({ type: 'subscribed', scope: 'event' })
      expect(await event.ask({ type: 'subscribe', gameId })).deep.include({
        type: 'subscribed',
        gameId
      })
      expect(await home.ask({ type: 'subscribe', scope: 'home' })).deep.include(
        { type: 'subscribed' }
      )
      expect(
        await schedule.ask({ type: 'subscribe', scope: 'schedule' })
      ).deep.include({ type: 'subscribed' })
      return { event, home, schedule }
    }

    it('tells no screen scope of a pitch that changes only the count, and the game’s viewers hear its frame', async function () {
      const gameId = await begun()
      const { event, home, schedule } = await watching(gameId)
      const from = [event, home, schedule].map(each => each.frames.length)
      const sent = await announcedDuring(async () => {
        await ok(
          'POST',
          `/games/${gameId}/events`,
          await onScoring(gameId, atBat(['B', 'C'])),
          101
        )
        await ok(
          'POST',
          `/games/${gameId}/events`,
          await onScoring(gameId, atBat(['B', 'C', 'F'])),
          101
        )
      })
      expect(sent).deep.equals([])
      await event.waitFor(
        from[0],
        frame =>
          frame.type === 'change' &&
          frame.gameId === gameId &&
          frame.kind === 'playEdits',
        'playEdits change'
      )
      await quiet()
      expect(
        event.frames
          .slice(from[0])
          .some(
            frame =>
              frame.type === 'change' &&
              frame.gameId === gameId &&
              frame.kind === 'playEdits'
          )
      ).equals(true)
      expect(event.changes(from[0])).deep.equals([])
      expect(home.changes(from[1])).deep.equals([])
      expect(schedule.changes(from[2])).deep.equals([])
    })

    it('tells home and schedule, as the post’s, of a run, a half, an inning and a final', async function () {
      const gameId = await begun()
      const { home, schedule } = await watching(gameId)
      const shown = async (body: object): Promise<void> => {
        const from = [home.frames.length, schedule.frames.length]
        const sent = await announcedDuring(async () => {
          await ok(
            'POST',
            `/games/${gameId}/events`,
            await onScoring(gameId, body),
            101
          )
        })
        expect(sent).lengthOf(1)
        expect(sent[0]).deep.include({ gameId, byPost: true })
        for (const [index, each] of [home, schedule].entries()) {
          await each.heard(from[index], {
            type: 'changed',
            scope: index === 0 ? 'home' : 'schedule',
            gameId,
            byPost: true
          })
          expect(each.changes(from[index])).deep.include({
            type: 'changed',
            scope: index === 0 ? 'home' : 'schedule',
            gameId,
            byPost: true
          })
        }
      }
      // A run scored.
      await shown(homeRun)
      // The half turns, then the inning.
      await shown(atBat([], about(1, 1, false)))
      await shown(atBat([], about(1, 2, true)))
      // The game ends: its teams' records and division are told, as before.
      const final = {
        mode: 'live',
        source: { system: 'teamstation' },
        plays: [
          {
            about: { ...about(1, 2), isComplete: true },
            result: { eventType: 'final_score', awayScore: 1, homeScore: 0 }
          }
        ]
      }
      const sent = await announcedDuring(async () => {
        await ok(
          'POST',
          `/games/${gameId}/events`,
          await onScoring(gameId, final),
          101
        )
      })
      expect(sent).lengthOf(1)
      expect(sent[0]).deep.members([
        { gameId, byPost: true },
        { teamId: f.teamA },
        { teamId: f.standaloneTeam },
        { divisionId: f.divisionA, ofGames: true }
      ])
    })
  })
})
