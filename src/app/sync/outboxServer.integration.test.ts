import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import {
  asGameLineupsResponse,
  asRosterEntry,
  type SaveLineupsBody,
  TeamStationClient
} from '../../common/api'
import { tagTargets } from '../../common/eventTags'
import { GAME_SOCKET_PROTOCOL, PROTOCOL_HEADER } from '../../common/gameSocket'
import type { GumboPlay } from '../../common/gumboPlay'
import { makeId } from '../../common/ids'
import {
  dictatedAction,
  SCORING_FEATURES,
  type ScoringAction
} from '../../common/scoring/actions'
import { baseIds } from '../../common/scoring/lineup'
import { nextDecision } from '../../common/scoring/rules'
import type { ScoringMutation } from '../../common/scoring/scoringMutation'
import { ScoringSession } from '../../common/scoring/session'
import { setupOf } from '../../common/scoring/state'
import { SCORING_FEATURE_HEADER } from '../../common/scoring/teamRecord'
import { userIdOfGumbo } from '../../common/userId'
import { PLAYS_CHANGED as SERVER_PLAYS_CHANGED } from '../../server/games/resetSwap'
import { startingContext } from '../../server/routes/lineups'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { nodeSqliteExecutor } from '../../test/nodeSqliteExecutor'
import { addGame, addScorableTeams } from '../../test/scoreboardKit'
import { listenScreenScopes } from '../../test/screenScopeNotices'
import { seedSettingsCleanup3 } from '../../test/settingsCleanup3Fixture'
import { cacheFileName, openCacheStore } from './cacheStore'
import { CachingClient } from './cachingClient'
import { PLAYS_CHANGED, TEAMS_CHANGED } from './outbox'

/**
 * The phone's outbox against the real server: a `CachingClient` on
 * `node:sqlite`, sending to the HTTP harness through a transport the test
 * holds, drops, or lets through.
 */

const livePlay = (atBatIndex: number): GumboPlay =>
  ({
    about: { atBatIndex, inning: 1, halfInning: 'top', isScoringPlay: false },
    count: { outs: 1 },
    result: {
      eventType: 'single',
      awayScore: 0,
      homeScore: 0,
      description: 'Single'
    },
    playEvents: [{ isPitch: true }]
  }) as unknown as GumboPlay

const newPlayer = (
  firstName: string
): Parameters<CachingClient['createRosterPlayer']>[1] => ({
  firstName,
  lastName: 'Betts',
  jersey: '50',
  positions: ['RF'],
  bats: 'right',
  throws: 'right'
})

/** How the phone's requests fare on their way. */
interface Transport {
  /** The scoring records this phone says it can replay, in place of its own. */
  features?: string
  /** Nothing leaves the phone. */
  held: boolean
  /** The next request reaches the server, and its answer is lost. */
  dropNext: boolean
  /** Every POST sent, with its key. */
  posts: Array<{
    path: string
    key: string | undefined
    status: number
    body: Record<string, unknown>
    /** What the phone sent. */
    request: Record<string, unknown>
  }>
  dropRecovered?: 'waiting' | 'armed'
  /** Run once as a swap leaves the phone, before the server has it. */
  onSwap?: () => Promise<void>
  /** Nothing leaves the phone after this many more POSTs. */
  holdAfterPosts?: number
  dropRecoveryRead?: 'waiting' | 'armed'
  /** Run as each POST's answer is about to reach the phone. */
  onAnswer?: () => Promise<void>
}

function phoneOn(
  f: GroupFixture,
  dir: string,
  user = 101
): { client: CachingClient; transport: Transport } {
  const transport: Transport = { held: false, dropNext: false, posts: [] }
  const fetchThrough = (async (url: string, init: RequestInit) => {
    if (transport.held) throw new TypeError('Load failed')
    if (url.endsWith('/swap-sides')) {
      const run = transport.onSwap
      transport.onSwap = undefined
      await run?.()
    }
    if (transport.features != null)
      init = {
        ...init,
        headers: {
          ...(init.headers as Record<string, string>),
          [SCORING_FEATURE_HEADER]: transport.features
        }
      }
    if (transport.dropRecoveryRead === 'armed' && init.method !== 'POST') {
      transport.dropRecoveryRead = undefined
      throw new TypeError('Connection lost while reading canonical scoring.')
    }
    const response = await fetch(url, init)
    if (
      transport.dropRecoveryRead === 'waiting' &&
      (response.status === 409 ||
        (init.method === 'POST' &&
          response.ok &&
          ((await response.clone().json()) as { superseded?: boolean })
            .superseded === true))
    )
      transport.dropRecoveryRead = 'armed'
    if (init.method === 'POST') {
      const body = JSON.parse(init.body as string) as Record<string, unknown>
      expect(body).not.has.property('deviceLineupRecovery')
      expect(body).not.has.property('lineupRecovery')
    }
    if (init.method === 'POST')
      transport.posts.push({
        path: url.replace(`${f.h.origin}/api/v1`, ''),
        key: (init.headers as Record<string, string>)['idempotency-key'],
        status: response.status,
        body: (await response.clone().json()) as Record<string, unknown>,
        request: JSON.parse(init.body as string) as Record<string, unknown>
      })
    if (init.method === 'POST') await transport.onAnswer?.()
    if (
      init.method === 'POST' &&
      transport.dropRecovered === 'armed' &&
      response.ok
    ) {
      transport.dropRecovered = undefined
      await response.text()
      throw new TypeError('The recovered response was lost.')
    }
    if (
      init.method === 'POST' &&
      transport.dropRecovered === 'waiting' &&
      response.status === 409
    )
      transport.dropRecovered = 'armed'
    if (transport.dropNext) {
      transport.dropNext = false
      await response.text()
      throw new TypeError('The network connection was lost.')
    }
    if (
      init.method === 'POST' &&
      transport.holdAfterPosts != null &&
      --transport.holdAfterPosts === 0
    ) {
      transport.holdAfterPosts = undefined
      transport.held = true
    }
    return response
  }) as unknown as typeof fetch
  const client = new CachingClient({
    baseUrl: `${f.h.origin}/api/v1`,
    token: f.h.tokens.get(user),
    fetch: fetchThrough,
    openCache: async (userId, apiBaseUrl) =>
      await openCacheStore(
        nodeSqliteExecutor(
          join(
            dir,
            cacheFileName(
              userId,
              new URL(apiBaseUrl, 'https://app.example.test').href
            )
          )
        )
      ),
    outbox: {
      setTimer: () => 0,
      clearTimer: () => undefined
    }
  })
  client.openFor(userIdOfGumbo(user))
  return { client, transport }
}

/** The home side's lineup as the game opens on it, its order turned round. */
async function homeLineup(
  f: GroupFixture,
  gameId: string
): Promise<SaveLineupsBody> {
  const context = await startingContext(
    f.h.db,
    gameId,
    { home_team_id: f.teamA, away_team_id: f.teamB },
    () => true
  )
  const setup = context.setup
  const side = setup.sides.home
  const index = (id: number): number => side.players.indexOf(id)
  const read = asGameLineupsResponse(
    await (
      await f.h.request('GET', `/games/${gameId}/lineups`, undefined, 101)
    ).json()
  )
  return {
    side: 'home',
    base: read.digest,
    players: side.players.map(id => ({
      gumboId: setup.players[id].id,
      fullName: setup.players[id].fullName,
      jersey: setup.players[id].jersey
    })),
    battingOrder: side.battingOrder.map(index).reverse(),
    defense: Object.fromEntries(
      Object.entries(side.defense)
        .filter(([, id]) => id != null)
        .map(([position, id]) => [position, index(id!)])
    )
  }
}

async function playCount(f: GroupFixture, gameId: string): Promise<number> {
  const row = await f.h.db
    .selectFrom('events')
    .select(eb => eb.fn.countAll<string>().as('count'))
    .where('gameId', '=', gameId)
    .executeTakeFirstOrThrow()
  return Number(row.count)
}

async function playersNamed(
  f: GroupFixture,
  teamId: string,
  firstName: string
): Promise<string[]> {
  return (
    await f.h.db
      .selectFrom('memberships')
      .innerJoin('users', 'users.id', 'memberships.user_id')
      .select('users.id')
      .where('memberships.team_id', '=', teamId)
      .where('users.first_name', '=', firstName)
      .execute()
  ).map(row => row.id)
}

describe('the outbox against the server', function () {
  this.timeout(60000)
  let f: GroupFixture
  let dir: string

  before(async () => {
    f = await groupFixture()
    await seedSettingsCleanup3(f)
    dir = mkdtempSync(join(tmpdir(), 'teamstation-outbox-server-'))
  })
  after(async () => {
    rmSync(dir, { recursive: true, force: true })
    await f?.h.close()
  })

  for (const scenario of ['append', 'conflict', 'final'] as const)
    it(`recovers only verified legacy queued scoring after restart (${scenario})`, async () => {
      const context = await addScorableTeams(f.h.db, {
        home: 'Owls',
        away: 'Gulls'
      })
      const gameId = await addGame(f.h.db, {
        homeTeamId: context.teams.home.id,
        awayTeamId: context.teams.away.id,
        startAt: new Date()
      })
      const ownDir = mkdtempSync(join(dir, 'legacy-protocol-'))
      let a = phoneOn(f, ownDir)
      const b = phoneOn(f, mkdtempSync(join(dir, 'legacy-peer-')))
      const open = async (client: CachingClient): Promise<ScoringSession> =>
        await ScoringSession.open(
          {
            load: async id => await client.gameEvents(id),
            save: async (id, change) => await client.saveGameEvents(id, change)
          },
          gameId,
          { gamePk: gameId, ...context },
          { setTimer: () => null, clearTimer: () => undefined }
        )
      const peer = await open(b.client)
      expect(peer.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
      await peer.flush()
      const accepted = await b.client.gameEvents(gameId)
      // The real screen caches these before offline scoring; replay reads its
      // setup locally and obtains the accepted scoring history from the server.
      await a.client.game(gameId)
      await a.client.roster(context.teams.home.id)
      await a.client.roster(context.teams.away.id)
      const ours = await open(a.client)
      a.transport.held = true
      expect(ours.apply({ type: 'pitch', call: 'C' }).problems).deep.equals([])
      await ours.flush()
      expect((await a.client.outboxSummary()).count).equals(1)
      ours.close()
      await a.client.sessionRefused()
      const file = nodeSqliteExecutor(
        join(ownDir, cacheFileName(userIdOfGumbo(101), f.h.origin))
      )
      try {
        const kept = file.db.prepare('SELECT * FROM outbox').all()
        expect(kept).length(1)
        expect(kept[0].log).not.equals(null)
        file.db.exec(
          "UPDATE outbox SET fold_version = 5, body = json_remove(body, '$.scoringBase', '$.scoringMutation', '$.scoringHistory')"
        )
      } finally {
        await file.close()
      }
      if (scenario === 'conflict')
        expect(peer.apply({ type: 'pitch', call: 'S' }).problems).deep.equals(
          []
        )
      if (scenario === 'final') {
        expect(
          peer.apply({ type: 'result', eventType: 'intent_walk' }).problems
        ).deep.equals([])
        expect(
          peer.apply({ type: 'gameFlow', kind: 'closePlay' }).problems
        ).deep.equals([])
        expect(
          peer.apply({ type: 'gameFlow', kind: 'endGame' }).problems
        ).deep.equals([])
      }
      await peer.flush()
      const before = await b.client.gameEvents(gameId)
      a = phoneOn(f, ownDir)
      try {
        a.client.wakeOutbox(true)
        await a.client.drainOutbox()
        const summary = await a.client.outboxSummary()
        const after = await b.client.gameEvents(gameId)
        expect(a.transport.posts.some(post => post.status === 400)).equals(
          false
        )
        if (scenario === 'append') {
          expect(summary.count).equals(0)
          expect(after.currentPlay?.count).deep.includes({
            balls: 1,
            strikes: 1
          })
          expect(after.scoringMutation?.id).not.equals(
            accepted.scoringMutation?.id
          )
          expect(
            a.transport.posts
              .filter(post => post.path.endsWith('/events'))
              .map(post => post.status)
          ).deep.equals([200])
        } else {
          expect(summary.count).equals(1)
          expect(summary.games[gameId]?.state).equals('parked')
          expect(after).deep.equals(before)
          expect(
            a.transport.posts.filter(post => post.path.endsWith('/events'))
          ).length(0)
        }
      } finally {
        peer.close()
        await a.client.sessionRefused()
        await b.client.sessionRefused()
      }
    })

  for (const choice of [true, false])
    it(`holds a fold-6 queued save only where a third-out fielder's choice was scored (${choice ? 'choice' : 'none'})`, async () => {
      const context = await addScorableTeams(f.h.db, {
        home: 'Owls',
        away: 'Gulls'
      })
      const gameId = await addGame(f.h.db, {
        homeTeamId: context.teams.home.id,
        awayTeamId: context.teams.away.id,
        startAt: new Date()
      })
      const ownDir = mkdtempSync(join(dir, 'fold-six-'))
      const first = phoneOn(f, ownDir)
      let a = first
      const b = phoneOn(f, mkdtempSync(join(dir, 'fold-six-peer-')))
      let peer: ScoringSession | undefined
      let ours: ScoringSession | undefined
      let firstRefused = false
      // Every client this test opens is closed, whichever assertion fails.
      try {
        const open = async (client: CachingClient): Promise<ScoringSession> =>
          await ScoringSession.open(
            {
              load: async id => await client.gameEvents(id),
              save: async (id, change) =>
                await client.saveGameEvents(id, change)
            },
            gameId,
            { gamePk: gameId, ...context },
            { setTimer: () => null, clearTimer: () => undefined }
          )
        const scorer = await open(b.client)
        peer = scorer
        const take = (action: ScoringAction): void => {
          expect(
            scorer.apply(action).problems,
            JSON.stringify(action)
          ).deep.equals([])
          if (nextDecision(scorer.state) === 'close')
            expect(
              scorer.apply({ type: 'gameFlow', kind: 'closePlay' }).problems
            ).deep.equals([])
        }
        const ball: ScoringAction = { type: 'pitch', call: 'B' }
        const strike: ScoringAction = { type: 'pitch', call: 'C' }
        // A walk and two strikeouts: two out, a runner on first.
        for (const action of [ball, ball, ball, ball]) take(action)
        for (const action of [strike, strike, strike, strike, strike, strike])
          take(action)
        if (choice) {
          // A fielder's choice to short: the batter safe at first, the runner
          // forced at second for the third out.
          const line = peer.state.liveData.linescore
          const runner = line.offense.first!.id
          const batter = line.offense.batter!.id
          const defense = peer.state.liveData.boxscore.teams.home.defense
          take({ type: 'ballInPlay', contact: 'swing', fielder: defense.SS! })
          take({ type: 'result', eventType: 'fielders_choice' })
          take({ type: 'runnerMovement', runner: batter, to: '1B' })
          take({
            type: 'runnerMovement',
            runner,
            to: '2B',
            out: true,
            fielders: [defense.SS!, defense['2B']!]
          })
          expect(peer.state.liveData.linescore.isTopInning).equals(false)
        }
        await peer.flush()
        await a.client.game(gameId)
        await a.client.roster(context.teams.home.id)
        await a.client.roster(context.teams.away.id)
        ours = await open(a.client)
        a.transport.held = true
        expect(ours.apply(ball).problems).deep.equals([])
        await ours.flush()
        expect((await a.client.outboxSummary()).count).equals(1)
        ours.close()
        ours = undefined
        await a.client.sessionRefused()
        firstRefused = true
        // The save was queued by a build that folds plays as fold 6 did.
        const file = nodeSqliteExecutor(
          join(ownDir, cacheFileName(userIdOfGumbo(101), f.h.origin))
        )
        try {
          file.db.exec(
            "UPDATE outbox SET fold_version = 6, body = json_remove(body, '$.scoringBase', '$.scoringMutation', '$.scoringHistory')"
          )
        } finally {
          await file.close()
        }
        const before = await b.client.gameEvents(gameId)
        a = phoneOn(f, ownDir)
        a.client.wakeOutbox(true)
        await a.client.drainOutbox()
        const summary = await a.client.outboxSummary()
        const sent = a.transport.posts.filter(post =>
          post.path.endsWith('/events')
        )
        if (choice) {
          expect(summary.count).equals(1)
          expect(summary.games[gameId]?.state).equals('parked')
          expect(sent).length(0)
          expect(await b.client.gameEvents(gameId)).deep.equals(before)
        } else {
          expect(summary.count).equals(0)
          expect(sent.map(post => post.status)).deep.equals([200])
        }
      } finally {
        ours?.close()
        peer?.close()
        if (!firstRefused) await first.client.sessionRefused()
        if (a !== first) await a.client.sessionRefused()
        await b.client.sessionRefused()
      }
    })

  for (const peerAdvances of [false, true])
    it(`keeps browser input after an accepted lost reply, unless a peer advanced (${peerAdvances})`, async () => {
      const context = await addScorableTeams(f.h.db, {
        home: 'Owls',
        away: 'Gulls'
      })
      const gameId = await addGame(f.h.db, {
        homeTeamId: context.teams.home.id,
        awayTeamId: context.teams.away.id,
        startAt: new Date()
      })
      let drop = true
      const client = new TeamStationClient({
        baseUrl: `${f.h.origin}/api/v1`,
        token: f.h.tokens.get(101),
        fetch: (async (url: string, init: RequestInit) => {
          const response = await fetch(url, init)
          if (drop && init.method === 'POST' && response.ok) {
            drop = false
            await response.text()
            throw new TypeError('Accepted browser reply was lost')
          }
          return response
        }) as typeof fetch
      })
      const open = async (): Promise<ScoringSession> =>
        await ScoringSession.open(
          {
            load: async id => await client.gameEvents(id),
            save: async (id, change) => await client.saveGameEvents(id, change)
          },
          gameId,
          { gamePk: gameId, ...context },
          { setTimer: () => null, clearTimer: () => undefined }
        )
      const ours = await open()
      try {
        expect(ours.apply({ type: 'pitch', call: 'B' }).problems).deep.equals(
          []
        )
        await ours.flush()
        expect(ours.offline).equals(true)
        if (peerAdvances) {
          const peer = await open()
          expect(peer.apply({ type: 'pitch', call: 'S' }).problems).deep.equals(
            []
          )
          await peer.flush()
          peer.close()
        }
        expect(ours.apply({ type: 'pitch', call: 'C' }).problems).deep.equals(
          []
        )
        await ours.flush()
        expect(ours.pending).equals(0)
        expect(ours.problem).equals(null)
        const reloaded = await open()
        expect(reloaded.actions).deep.equals([
          { type: 'pitch', call: 'B' },
          { type: 'pitch', call: peerAdvances ? 'S' : 'C' }
        ])
        reloaded.close()
      } finally {
        ours.close()
      }
    })

  for (const tag of ['great pitch', null])
    it(`retries identical scoring after a lost reply and delayed tag acknowledgment (${tag})`, async () => {
      const context = await addScorableTeams(f.h.db, {
        home: 'Owls',
        away: 'Gulls'
      })
      const gameId = await addGame(f.h.db, {
        homeTeamId: context.teams.home.id,
        awayTeamId: context.teams.away.id,
        startAt: new Date()
      })
      let drop = false
      const bodies: string[] = []
      const client = new TeamStationClient({
        baseUrl: `${f.h.origin}/api/v1`,
        token: f.h.tokens.get(101),
        fetch: (async (url: string, init: RequestInit) => {
          if (init.method === 'POST' && /\/events(?:\?|$)/.test(String(url)))
            bodies.push(typeof init.body === 'string' ? init.body : '')
          const response = await fetch(url, init)
          if (drop && init.method === 'POST' && response.ok) {
            drop = false
            await response.text()
            throw new TypeError('Accepted scoring reply was lost')
          }
          return response
        }) as typeof fetch
      })
      const session = await ScoringSession.open(
        {
          load: async id => await client.gameEvents(id),
          save: async (id, change) => await client.saveGameEvents(id, change)
        },
        gameId,
        { gamePk: gameId, ...context },
        {
          setTimer: () => null,
          clearTimer: () => undefined
        }
      )
      try {
        session.apply({ type: 'pitch', call: 'B' })
        await session.flush()
        const target = session.eventTargets[0]
        if (tag == null) {
          await client.saveEventTag(gameId, target.id, 'great pitch')
          session.setEventTag(target.id, 'great pitch')
        }
        drop = true
        session.apply({ type: 'pitch', call: 'C' })
        await session.flush()
        expect(session.offline).equals(true)
        await client.saveEventTag(gameId, target.id, tag)
        expect(session.setEventTag(target.id, tag)).equals(true)
        await session.flush()
        expect(session.readOnly).equals(false)
        expect(session.problem).equals(null)
        expect(session.pending).equals(0)
        expect(session.actions).deep.equals([
          { type: 'pitch', call: 'B' },
          { type: 'pitch', call: 'C' }
        ])

        expect(bodies).length(3)
        expect(bodies[2]).equals(bodies[1])
        expect(session.eventTargets[0].tag).equals(tag)
        const canonical = await client.gameEvents(gameId)
        expect(canonical.currentPlay?.count).deep.equals({
          balls: 1,
          strikes: 1,
          outs: 0
        })
        expect(tagTargets(canonical.currentPlay!)[0].tag).equals(tag)
        session.apply({ type: 'pitch', call: 'B' })
        await session.flush()
        expect(
          (await client.gameEvents(gameId)).currentPlay?.count
        ).deep.equals({ balls: 2, strikes: 1, outs: 0 })
      } finally {
        session.close()
      }
    })

  for (const scenario of ['undo', 'coach', 'coach-undo', 'coach-read-failure'])
    it(`recovers an ambiguous save before later input (${scenario})`, async () => {
      const context = await addScorableTeams(f.h.db, {
        home: 'Owls',
        away: 'Gulls'
      })
      const gameId = await addGame(f.h.db, {
        homeTeamId: context.teams.home.id,
        awayTeamId: context.teams.away.id,
        startAt: new Date()
      })
      let drop = false
      let failRead = false
      const client = new TeamStationClient({
        baseUrl: `${f.h.origin}/api/v1`,
        token: f.h.tokens.get(101),
        fetch: (async (url: string, init: RequestInit) => {
          if (failRead && init.method === 'GET') {
            failRead = false
            throw new TypeError('Recovery read unavailable')
          }
          const response = await fetch(url, init)
          if (drop && init.method === 'POST' && response.ok) {
            drop = false
            await response.text()
            throw new TypeError('Accepted reply unavailable')
          }
          return response
        }) as typeof fetch
      })
      const open = async (): Promise<ScoringSession> =>
        await ScoringSession.open(
          {
            load: async id => await client.gameEvents(id),
            save: async (id, change) => await client.saveGameEvents(id, change)
          },
          gameId,
          { gamePk: gameId, ...context },
          { setTimer: () => null, clearTimer: () => undefined }
        )
      const scorer = await open()
      try {
        scorer.apply({ type: 'pitch', call: 'B' })
        await scorer.flush()
        drop = true
        scorer.apply({ type: 'pitch', call: 'C' })
        await scorer.flush()
        expect(scorer.offline).equals(true)
        const order = [...setupOf(scorer.state).sides.away.battingOrder]
        if (scenario.startsWith('coach')) {
          const coach = await open()
          try {
            ;[order[2], order[3]] = [order[3], order[2]]
            expect(
              coach.apply({
                type: 'lineup',
                kind: 'battingOrder',
                side: 'away',
                order
              }).problems
            ).deep.equals([])
            await coach.flush()
            expect(coach.pending).equals(0)
          } finally {
            coach.close()
          }
        }
        if (scenario.endsWith('undo'))
          expect(scorer.undo().problems).deep.equals([])
        if (scenario === 'coach-read-failure') failRead = true
        await scorer.flush()
        if (scenario === 'coach-read-failure') {
          expect(scorer.offline).equals(true)
          await scorer.flush()
        }
        expect(scorer.offline).equals(false)
        expect(scorer.pending).equals(0)
        expect(scorer.problem).equals(null)
        expect(setupOf(scorer.state).sides.away.battingOrder).deep.equals(order)
        scorer.apply({ type: 'pitch', call: 'B' })
        await scorer.flush()
        const canonical = await open()
        try {
          expect(setupOf(canonical.state).sides.away.battingOrder).deep.equals(
            order
          )
          expect(canonical.state.liveData.plays.currentPlay?.count).deep.equals(
            {
              balls: 2,
              strikes: scenario.endsWith('undo') ? 0 : 1,
              outs: 0
            }
          )
          expect(scorer.actions).deep.equals(canonical.actions)
        } finally {
          canonical.close()
        }
      } finally {
        scorer.close()
      }
    })

  it('recovers an older full-history acknowledgment after SQLite restart without rescoring', async () => {
    const context = await addScorableTeams(f.h.db, {
      home: 'Owls',
      away: 'Gulls'
    })
    const gameId = await addGame(f.h.db, {
      homeTeamId: context.teams.home.id,
      awayTeamId: context.teams.away.id,
      startAt: new Date()
    })
    const ownDir = mkdtempSync(join(dir, 'history-ack-'))
    const a = phoneOn(f, ownDir)
    const session = await ScoringSession.open(
      {
        load: async id => await a.client.gameEvents(id),
        save: async (id, change) => await a.client.saveGameEvents(id, change)
      },
      gameId,
      { gamePk: gameId, ...context },
      { setTimer: () => null, clearTimer: () => undefined }
    )
    expect(
      session.apply({ type: 'result', eventType: 'home_run' }).problems
    ).deep.equals([])
    expect(
      session.apply({ type: 'gameFlow', kind: 'closePlay' }).problems
    ).deep.equals([])
    await session.flush()
    a.transport.held = true
    expect(session.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
    await session.flush()
    session.close()
    await a.client.sessionRefused()
    const file = nodeSqliteExecutor(
      join(ownDir, cacheFileName(userIdOfGumbo(101), f.h.origin))
    )
    let row: { path: string; body: string; idempotency_key: string }
    try {
      row = file.db
        .prepare('SELECT path, body, idempotency_key FROM outbox')
        .get() as unknown as typeof row
    } finally {
      await file.close()
    }
    const body = JSON.parse(row.body)
    expect(body.scoringHistory).length(1)
    // The previous build sent the stored full body and lost its successful reply.
    const landed = await fetch(`${f.h.origin}/api/v1${row.path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${f.h.tokens.get(101)}`,
        'idempotency-key': row.idempotency_key,
        [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL),
        [SCORING_FEATURE_HEADER]: SCORING_FEATURES
      },
      body: row.body
    })
    expect(landed.status).equals(200)
    const restarted = phoneOn(f, ownDir)
    try {
      restarted.client.wakeOutbox(true)
      await restarted.client.drainOutbox()
      expect((await restarted.client.outboxSummary()).count).equals(0)
      expect(restarted.transport.posts.map(post => post.status)).deep.equals([
        409, 200
      ])
      expect(restarted.transport.posts[0].body.code).equals(
        'idempotencyKeyReused'
      )
      expect(restarted.transport.posts.map(post => post.key)).deep.equals([
        row.idempotency_key,
        row.idempotency_key
      ])
      const stored = await restarted.client.gameEvents(gameId)
      expect(stored.plays).length(1)
      expect(stored.currentPlay?.count).deep.includes({ balls: 1 })
    } finally {
      await restarted.client.sessionRefused()
    }
  })

  it('never composes a known losing queued ancestor into a new canonical action', async () => {
    const context = await addScorableTeams(f.h.db, {
      home: 'Owls',
      away: 'Gulls'
    })
    const gameId = await addGame(f.h.db, {
      homeTeamId: context.teams.home.id,
      awayTeamId: context.teams.away.id,
      startAt: new Date()
    })
    const ownDir = mkdtempSync(join(dir, 'known-loser-'))
    const a = phoneOn(f, ownDir)
    const b = phoneOn(f, mkdtempSync(join(dir, 'known-winner-')))
    let at = Date.now() - 3000
    const open = async (client: CachingClient): Promise<ScoringSession> =>
      await ScoringSession.open(
        {
          load: async id => await client.gameEvents(id),
          save: async (id, change) => await client.saveGameEvents(id, change)
        },
        gameId,
        { gamePk: gameId, ...context },
        {
          now: () => new Date(at),
          setTimer: () => null,
          clearTimer: () => undefined
        }
      )
    const ours = await open(a.client)
    const peer = await open(b.client)
    a.transport.held = true
    expect(ours.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
    await ours.flush()
    at += 100
    expect(
      ours.apply({ type: 'result', eventType: 'home_run' }).problems
    ).deep.equals([])
    expect(
      ours.apply({ type: 'gameFlow', kind: 'closePlay' }).problems
    ).deep.equals([])
    await ours.flush()
    at += 100
    expect(
      peer.apply({ type: 'result', eventType: 'single' }).problems
    ).deep.equals([])
    expect(
      peer.apply({ type: 'gameFlow', kind: 'closePlay' }).problems
    ).deep.equals([])
    await peer.flush()
    a.transport.held = false
    // The two saves go together first, and the peer's write stands: the
    // first then goes alone, and the signal is lost after it.
    a.transport.holdAfterPosts = 2
    a.client.wakeOutbox(true)
    await a.client.drainOutbox()
    expect((await a.client.outboxSummary()).count).equals(1)
    expect(
      (await a.client.gameEvents(gameId)).plays[0].result.eventType
    ).equals('single')
    await a.client.sessionRefused()
    const restarted = phoneOn(f, ownDir)
    restarted.transport.held = true
    const resumed = await open(restarted.client)
    expect(resumed.state.liveData.plays.allPlays[0].result.eventType).equals(
      'single'
    )
    at += 100
    expect(resumed.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
    await resumed.flush()
    const cached = (await restarted.client.gameEvents(gameId)).plays.map(
      p => p.result.eventType
    )
    restarted.transport.held = false
    restarted.client.wakeOutbox(true)
    await restarted.client.drainOutbox()
    const raw = (
      await f.h.db
        .selectFrom('events')
        .select('gumbo')
        .where('gameId', '=', gameId)
        .execute()
    ).map(r => (r.gumbo as GumboPlay).result.eventType)
    expect(cached).deep.equals(['single'])
    expect(raw).deep.equals(['single'])
    await restarted.client.sessionRefused()
    await b.client.sessionRefused()
  })

  it('rejects a mounted session’s late child after its rejected parent drained', async () => {
    const context = await addScorableTeams(f.h.db, {
      home: 'Falcons',
      away: 'Terns'
    })
    const gameId = await addGame(f.h.db, {
      homeTeamId: context.teams.home.id,
      awayTeamId: context.teams.away.id,
      startAt: new Date()
    })
    const ownDir = mkdtempSync(join(dir, 'late-child-a-'))
    const a = phoneOn(f, ownDir)
    const b = phoneOn(f, mkdtempSync(join(dir, 'late-child-b-')))
    let at = Date.now() - 1000
    const open = async (client: CachingClient): Promise<ScoringSession> =>
      await ScoringSession.open(
        {
          load: async id => await client.gameEvents(id),
          save: async (id, change) => await client.saveGameEvents(id, change)
        },
        gameId,
        { gamePk: gameId, ...context },
        {
          now: () => new Date(at),
          setTimer: () => null,
          clearTimer: () => undefined
        }
      )
    const ours = await open(a.client)
    const peer = await open(b.client)
    const hit = async (
      session: ScoringSession,
      eventType: 'single' | 'double' | 'home_run'
    ): Promise<void> => {
      expect(session.apply({ type: 'result', eventType }).problems).deep.equals(
        []
      )
      expect(
        session.apply({ type: 'gameFlow', kind: 'closePlay' }).problems
      ).deep.equals([])
      await session.flush()
      expect(session.problem).equals(null)
    }
    a.transport.held = true
    await hit(ours, 'single')
    at += 100
    await hit(peer, 'double')
    a.transport.held = false
    a.client.wakeOutbox(true)
    await a.client.drainOutbox()
    expect((await a.client.outboxSummary()).count).equals(0)
    expect(
      (await a.client.gameEvents(gameId)).plays[0].result.eventType
    ).equals('double')
    at += 100
    a.transport.held = true
    await hit(ours, 'home_run')
    expect(
      (await a.client.gameEvents(gameId)).plays.map(
        play => play.result.eventType
      )
    ).deep.equals(['double'])
    await a.client.sessionRefused()
    const restarted = phoneOn(f, ownDir)
    restarted.transport.held = true
    const resumed = await open(restarted.client)
    expect(
      resumed.state.liveData.plays.allPlays.map(play => play.result.eventType)
    ).deep.equals(['double'])
    at += 100
    expect(resumed.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
    await resumed.flush()
    restarted.transport.held = false
    restarted.client.wakeOutbox(true)
    await restarted.client.drainOutbox()
    expect((await restarted.client.outboxSummary()).count).equals(0)
    const raw = await f.h.db
      .selectFrom('events')
      .select('gumbo')
      .where('gameId', '=', gameId)
      .orderBy('atBatIndex', 'asc')
      .execute()
    expect(
      raw.map(row => (row.gumbo as GumboPlay).result.eventType)
    ).deep.equals(['double'])
    expect(
      (await restarted.client.gameEvents(gameId)).currentPlay?.count
    ).deep.includes({ balls: 1 })
    await restarted.client.sessionRefused()
    await b.client.sessionRefused()
  })

  it('rebases a skipped automatic close before acknowledging the peer scoring base', async () => {
    const context = await addScorableTeams(f.h.db, {
      home: 'Falcons',
      away: 'Terns'
    })
    const gameId = await addGame(f.h.db, {
      homeTeamId: context.teams.home.id,
      awayTeamId: context.teams.away.id,
      startAt: new Date()
    })
    const a = phoneOn(f, mkdtempSync(join(dir, 'skipped-a-')))
    const b = phoneOn(f, mkdtempSync(join(dir, 'skipped-b-')))
    let at = Date.now() - 1000
    const open = async (client: CachingClient): Promise<ScoringSession> =>
      await ScoringSession.open(
        {
          load: async id => await client.gameEvents(id),
          save: async (id, change) => await client.saveGameEvents(id, change)
        },
        gameId,
        { gamePk: gameId, ...context },
        {
          now: () => new Date(at),
          setTimer: () => null,
          clearTimer: () => undefined
        }
      )
    const ours = await open(a.client)
    const peer = await open(b.client)
    a.transport.held = true
    expect(
      ours.apply({ type: 'result', eventType: 'hit_by_pitch' }).problems
    ).deep.equals([])
    await ours.flush()
    at += 100
    expect(
      peer.apply({ type: 'result', eventType: 'intent_walk' }).problems
    ).deep.equals([])
    expect(
      peer.apply({ type: 'gameFlow', kind: 'closePlay' }).problems
    ).deep.equals([])
    await peer.flush()
    a.transport.held = false
    a.client.wakeOutbox(true)
    await a.client.drainOutbox()
    a.transport.held = true
    expect(
      ours.apply({ type: 'gameFlow', kind: 'closePlay' }).problems
    ).deep.equals([])
    await ours.flush()
    expect(ours.problem).equals(null)
    expect(
      ours.state.liveData.plays.allPlays.map(p => p.result.eventType)
    ).deep.equals(['intent_walk'])
    at += 100
    expect(ours.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
    await ours.flush()
    a.transport.held = false
    a.client.wakeOutbox(true)
    await a.client.drainOutbox()
    expect((await a.client.outboxSummary()).count).equals(0)
    const raw = await f.h.db
      .selectFrom('events')
      .select('gumbo')
      .where('gameId', '=', gameId)
      .execute()
    expect(
      raw.map(row => (row.gumbo as GumboPlay).result.eventType)
    ).deep.equals(['intent_walk'])
    expect(
      (await a.client.gameEvents(gameId)).currentPlay?.count
    ).deep.includes({ balls: 1 })
    await a.client.sessionRefused()
    await b.client.sessionRefused()
  })

  it('saves a dictated correction of the outs with both runners on, and refuses the game to an app that would clear them', async () => {
    const context = await addScorableTeams(f.h.db, {
      home: 'Owls',
      away: 'Gulls'
    })
    const gameId = await addGame(f.h.db, {
      homeTeamId: context.teams.home.id,
      awayTeamId: context.teams.away.id,
      startAt: new Date()
    })
    const a = phoneOn(f, mkdtempSync(join(dir, 'kept-bases-a-')))
    const b = phoneOn(f, mkdtempSync(join(dir, 'kept-bases-b-')))
    const open = async (client: CachingClient): Promise<ScoringSession> =>
      await ScoringSession.open(
        {
          load: async id => await client.gameEvents(id),
          save: async (id, change) => await client.saveGameEvents(id, change)
        },
        gameId,
        { gamePk: gameId, ...context },
        { setTimer: () => null, clearTimer: () => undefined }
      )
    const scorer = await open(a.client)
    const pitches = (call: 'B' | 'C', count: number): ScoringAction[] => [
      ...Array.from(
        { length: count },
        () => ({ type: 'pitch', call }) as const
      ),
      { type: 'gameFlow', kind: 'closePlay' }
    ]
    for (const action of [
      ...pitches('C', 3),
      ...pitches('B', 4),
      ...pitches('B', 4)
    ])
      expect(scorer.apply(action).problems).deep.equals([])
    const order = context.setup.sides.away.battingOrder
    const on = [order[2], order[1], null]
    expect(scorer.state.liveData.linescore.outs).equals(1)
    expect(baseIds(scorer.state)).deep.equals(on)
    const said = dictatedAction('gameFlow', { kind: 'override', outs: 2 })
    if ('problem' in said) throw new Error(said.problem.message)
    expect(scorer.apply(said.action).problems).deep.equals([])
    await scorer.flush()
    expect(scorer.problem).equals(null)

    const second = await open(b.client)
    expect(second.state.liveData.linescore.outs).equals(2)
    expect(baseIds(second.state)).deep.equals(on)
    const saved = await b.client.gameEvents(gameId)
    expect(
      (
        saved.currentPlay as unknown as {
          teamStation: { requiredFeatures?: string[] }
        }
      ).teamStation.requiredFeatures
    ).deep.equals(['kept-bases-v1'])

    const row = async (): Promise<unknown> =>
      await f.h.db
        .selectFrom('games')
        .select(['currentPlay', 'scoring_mutation', 'play_generation'])
        .where('id', '=', gameId)
        .executeTakeFirstOrThrow()
    const before = await row()
    for (const method of ['GET', 'POST']) {
      const response = await fetch(
        `${f.h.origin}/api/v1/games/${gameId}/events`,
        {
          method,
          headers: {
            authorization: `Bearer ${f.h.tokens.get(101)}`,
            'content-type': 'application/json',
            [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL),
            [SCORING_FEATURE_HEADER]:
              'deferred-lineups-v1,live-scoring-v1,runner-chain-v1'
          },
          ...(method === 'POST'
            ? {
                body: JSON.stringify({
                  plays: [],
                  currentPlay: null,
                  mode: 'live',
                  source: { system: 'teamstation' }
                })
              }
            : {})
        }
      )
      expect(response.status, method).equals(409)
      expect(((await response.json()) as { message: string }).message).contains(
        'Update TeamStation'
      )
    }
    expect(await row()).deep.equals(before)
    await a.client.sessionRefused()
    await b.client.sessionRefused()
  })

  it('takes an older app’s save once the correction is undone, though the first save held it', async () => {
    const context = await addScorableTeams(f.h.db, {
      home: 'Owls',
      away: 'Gulls'
    })
    const gameId = await addGame(f.h.db, {
      homeTeamId: context.teams.home.id,
      awayTeamId: context.teams.away.id,
      startAt: new Date()
    })
    const a = phoneOn(f, mkdtempSync(join(dir, 'undone-bases-')))
    const scorer = await ScoringSession.open(
      {
        load: async id => await a.client.gameEvents(id),
        save: async (id, change) => await a.client.saveGameEvents(id, change)
      },
      gameId,
      { gamePk: gameId, ...context },
      { setTimer: () => null, clearTimer: () => undefined }
    )
    const said = dictatedAction('gameFlow', { kind: 'override', outs: 1 })
    if ('problem' in said) throw new Error(said.problem.message)
    const pitch: ScoringAction = { type: 'pitch', call: 'B' }
    const featuresOf = async (): Promise<Record<string, unknown>> => {
      const row = await f.h.db
        .selectFrom('games')
        .select(['currentPlay', 'pregame'])
        .where('id', '=', gameId)
        .executeTakeFirstOrThrow()
      const play = row.currentPlay as {
        teamStation: { requiredFeatures?: string[] }
      }
      const pregame = row.pregame as { requiredFeatures?: string[] }
      return {
        play: play.teamStation.requiredFeatures,
        pregame: pregame.requiredFeatures
      }
    }

    // The game's first save already holds the correction.
    for (const action of [said.action, pitch])
      expect(scorer.apply(action).problems).deep.equals([])
    await scorer.flush()
    expect(scorer.problem).equals(null)
    expect(await featuresOf()).deep.equals({
      play: ['kept-bases-v1'],
      pregame: undefined
    })

    for (let step = 0; step < 2; step++)
      expect(scorer.undo().problems).deep.equals([])
    expect(scorer.apply(pitch).problems).deep.equals([])
    await scorer.flush()
    expect(scorer.problem).equals(null)
    expect(await featuresOf()).deep.equals({
      play: undefined,
      pregame: undefined
    })
    // The same phone, as an app from before the correction scores on.
    a.transport.features = 'deferred-lineups-v1,live-scoring-v1,runner-chain-v1'
    expect(scorer.apply(pitch).problems).deep.equals([])
    await scorer.flush()
    expect(scorer.problem).equals(null)
    const last = a.transport.posts.at(-1)
    expect(last?.path).includes(`/games/${gameId}/events`)
    expect(last?.status).equals(200)
    expect(
      (await a.client.gameEvents(gameId)).currentPlay?.count
    ).deep.includes({ balls: 2 })
    await a.client.sessionRefused()
  })

  it('requires deferred-lineup support for reads and locked writes while current clients round-trip it', async () => {
    const context = await addScorableTeams(f.h.db, {
      home: 'Owls',
      away: 'Gulls'
    })
    const gameId = await addGame(f.h.db, {
      homeTeamId: context.teams.home.id,
      awayTeamId: context.teams.away.id,
      startAt: new Date()
    })
    const a = phoneOn(f, mkdtempSync(join(dir, 'compatibility-')))
    const session = await ScoringSession.open(
      {
        load: async id => await a.client.gameEvents(id),
        save: async (id, change) => await a.client.saveGameEvents(id, change)
      },
      gameId,
      { gamePk: gameId, ...context },
      { setTimer: () => null, clearTimer: () => undefined }
    )
    expect((await f.h.request('GET', `/games/${gameId}/events`)).status).equals(
      200
    )
    // The deployed release advertises deferred lineups only.
    const previousClient = async (method: 'GET' | 'POST'): Promise<Response> =>
      await fetch(`${f.h.origin}/api/v1/games/${gameId}/events`, {
        method,
        headers: {
          authorization: `Bearer ${f.h.tokens.get(101)}`,
          [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL),
          [SCORING_FEATURE_HEADER]: 'deferred-lineups-v1',
          'content-type': 'application/json'
        },
        ...(method === 'POST'
          ? {
              body: JSON.stringify({
                plays: [],
                currentPlay: null,
                mode: 'live',
                source: { system: 'teamstation' }
              })
            }
          : {})
      })
    const setup = setupOf(session.state)
    ;[setup.sides.home.defense.P, setup.sides.home.defense.C] = [
      setup.sides.home.defense.C,
      setup.sides.home.defense.P
    ]
    expect(
      session.apply({
        type: 'lineup',
        kind: 'roster',
        side: 'home',
        setup,
        effectiveAtBat: 1,
        effectiveSides: ['home']
      }).problems
    ).deep.equals([])
    expect(session.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
    await session.flush()
    expect(session.problem).equals(null)
    const saved = await a.client.gameEvents(gameId)
    expect(
      (saved.currentPlay as unknown as { teamStation: { version: number } })
        .teamStation.version
    ).equals(4)
    expect((await previousClient('GET')).status).equals(200)
    const read = await f.h.request('GET', `/games/${gameId}/events`)
    expect(read.status).equals(409)
    expect(((await read.json()) as { message: string }).message).contains(
      'Update TeamStation'
    )
    const post = await f.h.request('POST', `/games/${gameId}/events`, {
      plays: [],
      currentPlay: null,
      mode: 'live',
      source: { system: 'teamstation' }
    })
    expect(post.status).equals(409)
    expect(((await post.json()) as { message: string }).message).contains(
      'Update TeamStation'
    )
    expect((await a.client.gameEvents(gameId)).currentPlay).deep.equals(
      saved.currentPlay
    )
    expect(
      session.apply({ type: 'gameFlow', kind: 'endGame' }).problems
    ).deep.equals([])
    await session.flush()
    expect(session.problem).equals(null)
    const final = await a.client.gameEvents(gameId)
    expect(final.currentPlay).equals(null)
    expect(final.plays.at(-1)!.about.atBatIndex).equals(9999)
    expect(final.plays.at(-1)!.result.awayScore).equals(0)
    for (const response of [
      await f.h.request('GET', `/games/${gameId}/events`),
      await previousClient('GET'),
      await previousClient('POST')
    ]) {
      expect(response.status).equals(409)
      expect(((await response.json()) as { message: string }).message).contains(
        'Update TeamStation'
      )
    }
    await a.client.sessionRefused()
  })

  for (const restart of [
    false,
    true,
    'recovery-offline',
    'superseded-offline'
  ] as const)
    it(`preserves the independent roster in a superseded mixed scoring save (restart ${restart})`, async () => {
      const context = await addScorableTeams(f.h.db, {
        home: 'Owls',
        away: 'Gulls'
      })
      const gameId = await addGame(f.h.db, {
        homeTeamId: context.teams.home.id,
        awayTeamId: context.teams.away.id,
        startAt: new Date()
      })
      const ownDir = mkdtempSync(join(dir, 'lineup-child-a-'))
      let a = phoneOn(f, ownDir)
      const b = phoneOn(f, mkdtempSync(join(dir, 'lineup-child-b-')))
      await f.h.db
        .updateTable('games')
        .set({ fence_distance_ft: 400 })
        .where('id', '=', gameId)
        .execute()
      await a.client.game(gameId)
      let at = Date.now() - 2000
      const open = async (client: CachingClient): Promise<ScoringSession> =>
        await ScoringSession.open(
          {
            load: async id => await client.gameEvents(id),
            save: async (id, change) =>
              await client.saveGameEvents(
                id,
                // This initial appearance has no completed history. A full
                // history writer can be acknowledged as superseded directly,
                // before the queue reads the canonical lineup to recover it.
                restart === 'superseded-offline' && client === a.client
                  ? { ...change, scoringBase: null, scoringHistory: [] }
                  : change
              )
          },
          gameId,
          { gamePk: gameId, ...context, fenceDistanceFt: 400 },
          {
            now: () => new Date(at),
            setTimer: () => null,
            clearTimer: () => undefined
          }
        )
      const ours = await open(a.client)
      const peer = await open(b.client)
      const order = [...setupOf(ours.state).sides.away.battingOrder]
      ;[order[4], order[5]] = [order[5], order[4]]
      a.transport.held = true
      expect(
        ours.apply({
          type: 'lineup',
          kind: 'battingOrder',
          side: 'away',
          order
        }).problems
      ).deep.equals([])
      expect(ours.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
      await ours.flush()
      at += 100
      expect(peer.apply({ type: 'pitch', call: 'C' }).problems).deep.equals([])
      await peer.flush()
      if (restart === true) {
        await a.client.sessionRefused()
        a = phoneOn(f, ownDir)
      }
      if (restart === 'recovery-offline' || restart === 'superseded-offline')
        a.transport.dropRecoveryRead = 'waiting'
      a.transport.held = false
      a.client.wakeOutbox(true)
      await a.client.drainOutbox()
      if (restart === 'recovery-offline' || restart === 'superseded-offline') {
        if (restart === 'superseded-offline')
          expect(a.transport.posts.at(-1)?.status).equals(200)
        expect((await a.client.outboxSummary()).count).equals(1)
        expect(
          (await a.client.outboxSummary()).games[gameId]?.state
        ).not.equals('parked')
        a.client.wakeOutbox(true)
        await a.client.drainOutbox()
      }
      expect((await a.client.outboxSummary()).count).equals(0)
      const final = await open(b.client)
      expect(final.state.liveData.plays.currentPlay?.count).deep.includes({
        balls: 0,
        strikes: 1
      })
      expect(setupOf(final.state).sides.away.battingOrder).deep.equals(order)
      await a.client.sessionRefused()
      await b.client.sessionRefused()
    })

  for (const restart of [false, true])
    it(`preserves peer pitcher while recovering mixed losing lineup (restart ${restart})`, async () => {
      const context = await addScorableTeams(f.h.db, {
        home: 'Owls',
        away: 'Gulls'
      })
      const gameId = await addGame(f.h.db, {
        homeTeamId: context.teams.home.id,
        awayTeamId: context.teams.away.id,
        startAt: new Date()
      })
      const ownDir = mkdtempSync(join(dir, 'lineup-child-a-'))
      let a = phoneOn(f, ownDir)
      const b = phoneOn(f, mkdtempSync(join(dir, 'lineup-child-b-')))
      await f.h.db
        .updateTable('games')
        .set({ fence_distance_ft: 400 })
        .where('id', '=', gameId)
        .execute()
      await a.client.game(gameId)
      let at = Date.now() - 2000
      const open = async (client: CachingClient): Promise<ScoringSession> =>
        await ScoringSession.open(
          {
            load: async id => await client.gameEvents(id),
            save: async (id, change) => await client.saveGameEvents(id, change)
          },
          gameId,
          { gamePk: gameId, ...context, fenceDistanceFt: 400 },
          {
            now: () => new Date(at),
            setTimer: () => null,
            clearTimer: () => undefined
          }
        )
      const ours = await open(a.client)
      const peer = await open(b.client)
      const original = peer.state.liveData.plays.currentPlay!.matchup.pitcher.id
      a.transport.held = true
      expect(
        ours.apply({ type: 'result', eventType: 'hit_by_pitch' }).problems
      ).deep.equals([])
      expect(
        ours.apply({ type: 'gameFlow', kind: 'closePlay' }).problems
      ).deep.equals([])
      const home = setupOf(ours.state)
      ;[home.sides.home.defense.P, home.sides.home.defense.C] = [
        home.sides.home.defense.C,
        home.sides.home.defense.P
      ]
      expect(
        ours.apply({
          type: 'lineup',
          kind: 'roster',
          side: 'home',
          setup: home,
          keepSlot: true
        }).problems
      ).deep.equals([])
      await ours.flush()
      at += 100
      expect(peer.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
      await peer.flush()
      if (restart) {
        await a.client.sessionRefused()
        a = phoneOn(f, ownDir)
      }
      a.transport.held = false
      a.client.wakeOutbox(true)
      await a.client.drainOutbox()
      expect((await a.client.outboxSummary()).count).equals(0)
      const final = await open(b.client)
      expect(final.state.liveData.plays.currentPlay?.count).deep.includes({
        balls: 1,
        strikes: 0
      })
      expect(final.state.liveData.plays.currentPlay!.matchup.pitcher.id).equals(
        original
      )
      expect(
        final.apply({ type: 'result', eventType: 'hit_by_pitch' }).problems
      ).deep.equals([])
      expect(
        final.apply({ type: 'gameFlow', kind: 'closePlay' }).problems
      ).deep.equals([])
      await final.flush()
      const continued = await open(b.client)
      expect(
        continued.state.liveData.plays.allPlays[0].matchup.pitcher.id
      ).equals(original)
      expect(
        continued.state.liveData.plays.currentPlay!.matchup.pitcher.id
      ).equals(home.sides.home.defense.P)
      expect(continued.state.deferredLineups).equals(undefined)
      await a.client.sessionRefused()
      await b.client.sessionRefused()
    })

  for (const restart of [false, true])
    it(`retains lineup-only edit across peer pending fielding (restart ${restart})`, async () => {
      const context = await addScorableTeams(f.h.db, {
        home: 'Owls',
        away: 'Gulls'
      })
      const gameId = await addGame(f.h.db, {
        homeTeamId: context.teams.home.id,
        awayTeamId: context.teams.away.id,
        startAt: new Date()
      })
      const ownDir = mkdtempSync(join(dir, 'lineup-child-a-'))
      let a = phoneOn(f, ownDir)
      const b = phoneOn(f, mkdtempSync(join(dir, 'lineup-child-b-')))
      await f.h.db
        .updateTable('games')
        .set({ fence_distance_ft: 400 })
        .where('id', '=', gameId)
        .execute()
      await a.client.game(gameId)
      let at = Date.now() - 2000
      const open = async (client: CachingClient): Promise<ScoringSession> =>
        await ScoringSession.open(
          {
            load: async id => await client.gameEvents(id),
            save: async (id, change) => await client.saveGameEvents(id, change)
          },
          gameId,
          { gamePk: gameId, ...context, fenceDistanceFt: 400 },
          {
            now: () => new Date(at),
            setTimer: () => null,
            clearTimer: () => undefined
          }
        )
      const ours = await open(a.client)
      const peer = await open(b.client)
      const original = peer.state.liveData.plays.currentPlay!.matchup.pitcher.id
      a.transport.held = true
      const home = setupOf(ours.state)
      ;[home.sides.home.defense.P, home.sides.home.defense.C] = [
        home.sides.home.defense.C,
        home.sides.home.defense.P
      ]
      expect(
        ours.apply({
          type: 'lineup',
          kind: 'roster',
          side: 'home',
          setup: home,
          keepSlot: true
        }).problems
      ).deep.equals([])
      await ours.flush()
      at += 100
      expect(
        peer.apply({ type: 'result', eventType: 'field_error' }).problems
      ).deep.equals([])
      await peer.flush()
      if (restart) {
        await a.client.sessionRefused()
        a = phoneOn(f, ownDir)
      }
      a.transport.held = false
      a.client.wakeOutbox(true)
      await a.client.drainOutbox()
      expect((await a.client.outboxSummary()).count).equals(0)
      const final = await open(b.client)
      expect(final.state.deferredLineups).has.length(1)
      expect(final.state.liveData.plays.currentPlay!.matchup.pitcher.id).equals(
        original
      )
      const fielder = setupOf(final.state).sides.home.defense.SS!
      expect(
        final.apply({
          type: 'fieldingPlay',
          fielders: [fielder],
          error: fielder
        }).problems
      ).deep.equals([])
      expect(
        final.apply({ type: 'gameFlow', kind: 'closePlay' }).problems
      ).deep.equals([])
      await final.flush()
      const continued = await open(b.client)
      expect(
        continued.state.liveData.plays.allPlays[0].matchup.pitcher.id
      ).equals(original)
      expect(
        continued.state.liveData.plays.currentPlay!.matchup.pitcher.id
      ).equals(home.sides.home.defense.P)
      expect(continued.state.deferredLineups).equals(undefined)
      await a.client.sessionRefused()
      await b.client.sessionRefused()
    })

  for (const variant of [
    'lineup',
    'undo',
    'coach',
    'coach-return',
    'late',
    'restart',
    'lost-recovery',
    'recovery-offline',
    'fence',
    'roster',
    'roster-undo',
    'roster-both-undo'
  ] as const)
    it(`rebases a queued lineup descendant onto the winning pitch (${variant})`, async () => {
      const context = await addScorableTeams(f.h.db, {
        home: 'Owls',
        away: 'Gulls'
      })
      const gameId = await addGame(f.h.db, {
        homeTeamId: context.teams.home.id,
        awayTeamId: context.teams.away.id,
        startAt: new Date()
      })
      const ownDir = mkdtempSync(join(dir, 'lineup-child-a-'))
      let a = phoneOn(f, ownDir)
      const b = phoneOn(f, mkdtempSync(join(dir, 'lineup-child-b-')))
      await f.h.db
        .updateTable('games')
        .set({ fence_distance_ft: 400 })
        .where('id', '=', gameId)
        .execute()
      await a.client.game(gameId)
      let at = Date.now() - 2000
      const open = async (client: CachingClient): Promise<ScoringSession> =>
        await ScoringSession.open(
          {
            load: async id => await client.gameEvents(id),
            save: async (id, change) => await client.saveGameEvents(id, change)
          },
          gameId,
          { gamePk: gameId, ...context, fenceDistanceFt: 400 },
          {
            now: () => new Date(at),
            setTimer: () => null,
            clearTimer: () => undefined
          }
        )
      const ours = await open(a.client)
      const peer = await open(b.client)
      const initialOrder = [...setupOf(ours.state).sides.away.battingOrder]
      const order = [...initialOrder]
      ;[order[2], order[3]] = [order[3], order[2]]
      a.transport.held = true
      expect(ours.apply({ type: 'pitch', call: 'B' }).problems).deep.equals([])
      await ours.flush()
      at += 100
      if (variant === 'fence') {
        expect(
          peer.apply({
            type: 'ballInPlay',
            contact: 'swing',
            location: { x: 0, z: -118 },
            fielder: setupOf(peer.state).sides.home.defense.CF!
          }).problems
        ).deep.equals([])
        expect(
          peer.apply({ type: 'result', eventType: 'double' }).problems
        ).deep.equals([])
      } else
        expect(peer.apply({ type: 'pitch', call: 'C' }).problems).deep.equals(
          []
        )
      await peer.flush()
      const peerCurrent = (await b.client.gameEvents(gameId)).currentPlay
      if (variant === 'late' || variant === 'restart') {
        a.transport.held = false
        a.client.wakeOutbox(true)
        await a.client.drainOutbox()
        expect((await a.client.outboxSummary()).count).equals(0)
        a.transport.held = true
      }
      at += 100
      const roster = setupOf(ours.state)
      roster.sides.away.battingOrder = order
      if (variant === 'roster-both-undo')
        roster.sides.home.battingOrder.reverse()
      expect(
        ours.apply(
          variant.startsWith('roster')
            ? {
                type: 'lineup',
                kind: 'roster',
                setup: roster,
                confirmed: ['away', 'home'],
                keepSlot: true
              }
            : {
                type: 'lineup',
                kind: 'battingOrder',
                side: 'away',
                order
              }
        ).problems
      ).deep.equals([])
      await ours.flush()
      if (variant.includes('undo')) {
        expect(ours.undo().problems).deep.equals([])
        await ours.flush()
      }
      let expectedOrder = variant.includes('undo') ? initialOrder : order
      let expectedHome = setupOf(peer.state).sides.home.battingOrder
      if (variant.startsWith('roster')) {
        expectedHome = [...expectedHome]
        ;[expectedHome[4], expectedHome[5]] = [expectedHome[5], expectedHome[4]]
        at += 100
        expect(
          peer.apply({
            type: 'lineup',
            kind: 'battingOrder',
            side: 'home',
            order: expectedHome
          }).problems
        ).deep.equals([])
        await peer.flush()
      }
      if (variant.startsWith('coach')) {
        at += 100
        const coachOrder = [...initialOrder]
        ;[coachOrder[4], coachOrder[5]] = [coachOrder[5], coachOrder[4]]
        expect(
          peer.apply({
            type: 'lineup',
            kind: 'battingOrder',
            side: 'away',
            order: coachOrder
          }).problems
        ).deep.equals([])
        await peer.flush()
        expectedOrder = coachOrder
        if (variant === 'coach-return') {
          at += 100
          expect(
            peer.apply({
              type: 'lineup',
              kind: 'battingOrder',
              side: 'away',
              order: initialOrder
            }).problems
          ).deep.equals([])
          await peer.flush()
          expectedOrder = initialOrder
        }
      }
      if (variant === 'restart') {
        await a.client.sessionRefused()
        a = phoneOn(f, ownDir)
      }
      if (variant === 'lost-recovery') a.transport.dropRecovered = 'waiting'
      if (variant === 'recovery-offline')
        a.transport.dropRecoveryRead = 'waiting'
      a.transport.held = false
      a.client.wakeOutbox(true)
      await a.client.drainOutbox()
      if (variant === 'recovery-offline') {
        expect((await a.client.outboxSummary()).count).equals(1)
        expect(
          (await a.client.outboxSummary()).games[gameId]?.state
        ).not.equals('parked')
        a.client.wakeOutbox(true)
        await a.client.drainOutbox()
      }
      if (variant === 'lost-recovery') {
        expect((await a.client.outboxSummary()).count).equals(1)
        a.client.wakeOutbox(true)
        await a.client.drainOutbox()
        const posts = a.transport.posts
        expect(posts.at(-1)!.key).equals(posts.at(-2)!.key)
        expect(posts.at(-2)!.key).not.equals(posts.at(-3)!.key)
        expect(posts.slice(-3).map(post => post.status)).deep.equals([
          409, 200, 200
        ])
      }
      expect((await a.client.outboxSummary()).count).equals(0)
      const final = await open(b.client)
      if (variant !== 'fence')
        expect(final.state.liveData.plays.currentPlay?.count).deep.includes({
          balls: 0,
          strikes: 1
        })
      expect(setupOf(final.state).sides.away.battingOrder).deep.equals(
        expectedOrder
      )
      expect(setupOf(final.state).sides.home.battingOrder).deep.equals(
        expectedHome
      )
      if (variant === 'fence') {
        const saved = await b.client.gameEvents(gameId)
        const hit = saved.plays[0] ?? saved.currentPlay
        const hits = (play: unknown): unknown[] =>
          (
            (play as { playEvents?: Array<{ hitData?: unknown }> } | null)
              ?.playEvents ?? []
          ).flatMap(event => (event.hitData == null ? [] : [event.hitData]))
        expect(hits(peerCurrent).length).greaterThan(0)
        expect(hits(hit)).deep.equals(hits(peerCurrent))
        expect(
          (
            await f.h.db
              .selectFrom('games')
              .select('fence_distance_ft')
              .where('id', '=', gameId)
              .executeTakeFirstOrThrow()
          ).fence_distance_ft
        ).equals(400)
      }
      if (variant === 'coach-return')
        expect(final.actions.filter(action => action.type === 'lineup')).length(
          2
        )
      await a.client.sessionRefused()
      await b.client.sessionRefused()
    })

  for (const scenario of [
    'superseded',
    'accepted',
    'advanced-earlier'
  ] as const)
    it(`rebuilds a lost response as the current winner (${scenario})`, async () => {
      const acceptedFirst = scenario !== 'superseded'
      const advanced = scenario === 'advanced-earlier'
      const ownDir = mkdtempSync(join(dir, 'lost-scoring-'))
      const { client, transport } = phoneOn(f, ownDir)
      const gameId = makeId('game')
      await f.h.db
        .insertInto('games')
        .values({
          id: gameId,
          home_team_id: f.teamA,
          away_team_id: f.teamB,
          division_id: f.divisionA,
          start_at: new Date()
        })
        .execute()
      await client.gameEvents(gameId)
      const at = Date.now() - 1000
      const change = (
        n: number
      ): Parameters<CachingClient['saveGameEvents']>[1] => ({
        plays: [
          {
            ...livePlay(0),
            result: {
              ...livePlay(0).result,
              eventType: n === 1 ? 'single' : 'double'
            }
          }
        ],
        remove: [],
        currentPlay: null,
        scoringBase: null,
        scoringMutation: {
          at: advanced && n === 2 ? at - 100 : at + n,
          id: `lost-${n}`,
          revision: 0,
          frontier: 1
        }
      })
      transport.held = !acceptedFirst
      transport.dropNext = acceptedFirst
      await client.saveGameEvents(gameId, change(1))
      const peer = await f.h.request(
        'POST',
        `/games/${gameId}/events`,
        {
          ...change(2),
          scoringBase: advanced ? change(1).scoringMutation : null,
          mode: 'live',
          source: { system: 'teamstation' }
        },
        101
      )
      expect(peer.status).equals(200)
      if (!acceptedFirst) {
        transport.held = false
        transport.dropNext = true
        client.wakeOutbox(true)
        await client.drainOutbox()
      }
      expect((await client.outboxSummary()).count).equals(1)
      client.wakeOutbox(true)
      await client.drainOutbox()
      expect((await client.outboxSummary()).count).equals(0)
      expect(transport.posts.at(-1)?.body.superseded === true).equals(
        !acceptedFirst
      )
      const winner = await client.gameEvents(gameId)
      expect(winner.plays[0].result.eventType).equals(
        acceptedFirst && !advanced ? 'single' : 'double'
      )
      expect(winner.scoringMutation?.id).equals(
        acceptedFirst && !advanced ? 'lost-1' : 'lost-2'
      )
      expect(new Set(transport.posts.map(post => post.key)).size).equals(1)
      await client.sessionRefused()
    })

  for (const nextAtBat of [false, true])
    it(`restarts with a rejected parent and rejects its newer queued scoring child (${nextAtBat})`, async () => {
      const ownDir = mkdtempSync(join(dir, 'scoring-order-'))
      const first = phoneOn(f, ownDir)
      const gameId = makeId('game')
      await f.h.db
        .insertInto('games')
        .values({
          id: gameId,
          home_team_id: f.teamA,
          away_team_id: f.teamB,
          division_id: f.divisionA,
          start_at: new Date()
        })
        .execute()
      await first.client.gameEvents(gameId)
      const at = Date.now() - 1000
      const change = (
        n: number
      ): Parameters<CachingClient['saveGameEvents']>[1] => ({
        plays: [
          {
            ...livePlay(nextAtBat && n === 3 ? 1 : 0),
            result: {
              ...livePlay(0).result,
              eventType: n === 1 ? 'single' : n === 2 ? 'double' : 'home_run'
            }
          }
        ],
        remove: [],
        currentPlay: null,
        scoringBase: null,
        scoringMutation: {
          at: at + n,
          id: `device-${n}`,
          revision: 0,
          frontier: nextAtBat && n === 3 ? 2 : 1
        }
      })
      first.transport.held = true
      await first.client.saveGameEvents(gameId, change(1))
      await first.client.saveGameEvents(gameId, {
        ...change(3),
        scoringBase: change(1).scoringMutation
      })
      expect((await first.client.outboxSummary()).count).equals(2)
      const peer = await f.h.request(
        'POST',
        `/games/${gameId}/events`,
        {
          ...change(2),
          mode: 'live',
          source: { system: 'teamstation' }
        },
        101
      )
      expect(peer.status).equals(200)
      await first.client.sessionRefused()
      const restarted = phoneOn(f, ownDir)
      restarted.client.wakeOutbox(true)
      await restarted.client.drainOutbox()
      expect((await restarted.client.outboxSummary()).count).equals(0)
      const result = await restarted.client.gameEvents(gameId)
      expect(result.plays.map(play => play.result.eventType)).deep.equals([
        'double'
      ])
      expect(result.scoringMutation?.id).equals('device-2')
      // Sent together first, and superseded by the peer's: each then alone.
      expect(restarted.transport.posts.map(post => post.status)).deep.equals([
        200, 200, 200
      ])
      expect(restarted.transport.posts[0].key?.startsWith('m-')).equals(true)
      await restarted.client.sessionRefused()
    })

  it('sends four queued saves as one write, leaving the game as four saves one at a time do', async () => {
    const context = await addScorableTeams(f.h.db, {
      home: 'Owls',
      away: 'Gulls'
    })
    const game = async (): Promise<string> =>
      await addGame(f.h.db, {
        homeTeamId: context.teams.home.id,
        awayTeamId: context.teams.away.id,
        startAt: new Date()
      })
    const alone = await game()
    const queued = await game()
    const { client, transport } = phoneOn(
      f,
      mkdtempSync(join(dir, 'queued-run-'))
    )
    const reader = phoneOn(f, mkdtempSync(join(dir, 'queued-run-reader-')))
    // Four pitches, each saved as it is scored: the session's last scoring.
    const score = async (
      gameId: string,
      /** Before the first pitch, once the game is open. */
      opened: () => void = () => undefined
    ): Promise<unknown> => {
      const session = await ScoringSession.open(
        {
          load: async id => await client.gameEvents(id),
          save: async (id, change) => await client.saveGameEvents(id, change)
        },
        gameId,
        { gamePk: gameId, ...context },
        { setTimer: () => null, clearTimer: () => undefined }
      )
      try {
        opened()
        for (const call of ['B', 'C', 'B', 'S'] as const) {
          expect(session.apply({ type: 'pitch', call }).problems).deep.equals(
            []
          )
          await session.flush()
        }
        return session.observedScoringMutation
      } finally {
        session.close()
      }
    }
    const writes = (gameId: string): Array<[number, boolean]> =>
      transport.posts
        .filter(post => post.path === `/games/${gameId}/events`)
        .map(post => [post.status, post.key?.startsWith('m-') === true])
    await score(alone)
    expect(writes(alone)).deep.equals([
      [200, false],
      [200, false],
      [200, false],
      [200, false]
    ])
    // The same four with no signal, from a game opened online, sent once it
    // comes back.
    const last = await score(queued, () => {
      transport.held = true
    })
    expect((await client.outboxSummary()).count).equals(4)
    transport.held = false
    client.wakeOutbox(true)
    await client.drainOutbox()
    expect((await client.outboxSummary()).count).equals(0)
    expect(writes(queued)).deep.equals([[200, true]])
    // The case's request log, for its proving artifact: four saves one at a
    // time, then the queued four under one merged key.
    if (process.env.TS_TEST_REQUEST_LOG === '1')
      for (const post of transport.posts)
        process.stdout.write(
          `POST ${post.path} idempotency-key=${post.key} -> ${post.status}\n`
        )
    const separate = await reader.client.gameEvents(alone)
    const together = await reader.client.gameEvents(queued)
    expect(together.scoringMutation).deep.equals(last)
    expect(together.currentPlay?.count).deep.equals(separate.currentPlay?.count)
    expect(together.currentPlay?.count).deep.includes({
      balls: 2,
      strikes: 2
    })
    expect(together.plays.length).equals(separate.plays.length)
    expect(await playCount(f, queued)).equals(await playCount(f, alone))
    await client.sessionRefused()
    await reader.client.sessionRefused()
  })

  it('sends a write again when its answer was lost, and the server keeps one of each (Lost response)', async function () {
    const { client, transport } = phoneOn(f, dir)
    const gameId = makeId('game')
    await f.h.db
      .insertInto('games')
      .values({
        id: gameId,
        home_team_id: f.teamA,
        away_team_id: f.teamB,
        division_id: f.divisionA,
        start_at: new Date(Date.now() + 3_600_000)
      })
      .execute()
    const lineupGame = 'gam_settings3_scheduled'
    await client.gameEvents(gameId)
    await client.gameLineups(lineupGame)
    await client.roster(f.teamA)

    // A live play: the server commits it, the phone never hears.
    transport.dropNext = true
    const queued = await client.saveGameEvents(gameId, {
      plays: [livePlay(0)],
      scoringBase: null,
      remove: []
    })
    expect(queued.playsDigest).match(/^local-/)
    expect(await playCount(f, gameId)).equals(1)
    // A roster player, the same.
    transport.dropNext = true
    const local = await client.createRosterPlayer(
      f.teamA,
      newPlayer('Vladimir')
    )
    expect(await playersNamed(f, f.teamA, 'Vladimir')).length(1)
    // And a lineup.
    const lineup = await homeLineup(f, lineupGame)
    const notices = await listenScreenScopes(f.h.db)
    const digest = async (): Promise<string | null> =>
      (
        await f.h.db
          .selectFrom('games')
          .select('lineups_digest')
          .where('id', '=', lineupGame)
          .executeTakeFirstOrThrow()
      ).lineups_digest
    const unsaved = await digest()
    transport.dropNext = true
    await client.saveLineups(lineupGame, lineup)
    // The save committed: the game keeps its lineups.
    const stored = await digest()
    expect(stored).not.equals(unsaved)
    const saved = notices.mark()
    expect((await client.outboxSummary()).count).equals(3)

    client.wakeOutbox(true)
    await client.drainOutbox()
    expect((await client.outboxSummary()).count).equals(0)
    // Each was sent twice with one key, and answered the second time from
    // what the server stored.
    const keys = new Map<string, number>()
    for (const post of transport.posts)
      keys.set(post.key!, (keys.get(post.key!) ?? 0) + 1)
    expect([...keys.values()]).deep.equals([2, 2, 2])
    // The live post asked for no answer both times, so the replay's answer
    // is every play: the whole game the phone writes as its own copy.
    expect(
      transport.posts
        .filter(post => post.path.startsWith(`/games/${gameId}/events`))
        .map(post => [post.path, post.status])
    ).deep.equals([
      [`/games/${gameId}/events`, 200],
      [`/games/${gameId}/events`, 200]
    ])
    expect(await playCount(f, gameId)).equals(1)
    const made = await playersNamed(f, f.teamA, 'Vladimir')
    expect(made).length(1)
    // Answered from what was stored, the second sends wrote nothing.
    expect(await notices.since(saved)).deep.equals([])
    expect(await digest()).equals(stored)
    await notices.close()
    // The phone's copies are the server's now.
    const roster = await client.roster(f.teamA)
    const entry = roster.find(row => row.userId === made[0])!
    expect(entry.gumboId).not.equals(local.gumboId)
    expect(roster.some(row => row.gumboId === local.gumboId)).equals(false)
    expect((await client.gameEvents(gameId)).playsDigest).not.match(/^local-/)
  })
})

describe('S8: a stale game parks, and the other chain still lands', function () {
  this.timeout(60000)
  let f: GroupFixture
  let dir: string
  let started = 0
  const note = (line: string): void => {
    console.log(`      ${String(Date.now() - started).padStart(5)}ms ${line}`)
  }

  before(async () => {
    f = await groupFixture()
    await seedSettingsCleanup3(f)
    dir = mkdtempSync(join(tmpdir(), 'teamstation-outbox-park-'))
    started = Date.now()
  })
  after(async () => {
    rmSync(dir, { recursive: true, force: true })
    await f?.h.close()
  })

  it('parks the scoring row, lands the roster create, and leaves the other client’s lineup', async function () {
    const gameId = 'gam_settings3_scheduled'
    const { client, transport } = phoneOn(f, dir)
    const read = await client.gameEvents(gameId)
    await client.gameLineups(gameId)
    await client.roster(f.teamA)
    note(
      `phone read the game: lineupsDigest ${read.lineupsDigest!.slice(0, 12)}…`
    )

    transport.held = true
    note('transport held: nothing leaves the phone')
    await client.saveGameEvents(gameId, {
      scoringBase: null,
      plays: [livePlay(0)],
      remove: [],
      lineupsBase: read.lineupsDigest
    })
    const local = await client.createRosterPlayer(f.teamA, newPlayer('Jazz'))
    const queued = await client.outboxSummary()
    note(
      `outbox holds ${queued.count}: game:<gameId> scoring row, team:<teamId> roster create`
    )
    expect(queued.count).equals(2)

    const theirs = await f.h.request(
      'POST',
      `/games/${gameId}/lineups`,
      await homeLineup(f, gameId),
      101
    )
    expect(theirs.status).equals(200)
    const saved = asGameLineupsResponse(await theirs.json()).digest
    note(`second client saved the lineup: digest ${saved.slice(0, 12)}…`)

    transport.held = false
    note('transport released, outbox drains')
    client.wakeOutbox(true)
    await client.drainOutbox()
    for (const post of transport.posts)
      note(
        `  → POST ${post.path.replace(gameId, ':gameId').replace(f.teamA, ':teamId')} ← ${post.status}`
      )

    const summary = await client.outboxSummary()
    note(`outbox: ${JSON.stringify(summary).replace(gameId, ':gameId')}`)
    expect(summary.count).equals(1)
    expect(summary.games[gameId]).deep.equals({
      state: 'parked',
      message: 'Somebody else changed the lineups since this game was read'
    })
    expect(summary.teams).deep.equals({})

    const made = await playersNamed(f, f.teamA, 'Jazz')
    note(`server roster has the new player: ${made.length === 1}`)
    expect(made).length(1)
    const listed = asRosterEntry(
      (await client.roster(f.teamA)).find(row => row.userId === made[0])
    )
    expect(listed.gumboId).not.equals(local.gumboId)

    const plays = await playCount(f, gameId)
    note(`server plays for the game: ${plays}`)
    expect(plays).equals(0)
    const now = asGameLineupsResponse(
      await (
        await f.h.request('GET', `/games/${gameId}/lineups`, undefined, 102)
      ).json()
    )
    note(
      `server lineups digest is the second client's: ${now.digest === saved}`
    )
    expect(now.digest).equals(saved)
    // The phone keeps the game as it scored it.
    const kept = await client.gameEvents(gameId)
    note(`phone still shows its play: ${kept.plays.length === 1}`)
    expect(kept.plays).length(1)
  })
})

describe('home and away swapped on a phone with no signal', function () {
  this.timeout(60000)
  let f: GroupFixture
  let dir: string
  let made = 0

  before(async () => {
    f = await groupFixture()
    dir = mkdtempSync(join(tmpdir(), 'teamstation-outbox-placeholder-'))
    // A coach, and no administrator of the service, who knows everybody.
    await f.h.db
      .updateTable('users')
      .set({ is_admin: false })
      .where('id', 'in', [101, 102].map(userIdOfGumbo))
      .execute()
  })
  after(async () => {
    rmSync(dir, { recursive: true, force: true })
    await f?.h.close()
  })

  type Phone = ReturnType<typeof phoneOn>
  interface Offline {
    phone: Phone
    ownDir: string
    gameId: string
    home: string
    away: string
    /** Another scorer's pitches, on the game as the server has it. */
    other: (calls: ReadonlyArray<'B' | 'C'>) => Promise<void>
  }

  /** Two teams of nine who play for them, scored by either of two coaches. */
  async function scorable(): ReturnType<typeof addScorableTeams> {
    const context = await addScorableTeams(f.h.db, {
      home: `Hawks ${++made}`,
      away: `Owls ${made}`
    })
    const { home } = context.teams
    for (const side of ['home', 'away'] as const)
      for (const id of context.setup.sides[side].players)
        await f.h.db
          .insertInto('memberships')
          .values({
            id: makeId('membership'),
            user_id: userIdOfGumbo(context.setup.players[id].id),
            team_id: context.teams[side].id,
            is_player: true
          })
          .execute()
    for (const user of [101, 102])
      for (const role of ['coach', 'scorekeeper'] as const)
        await f.h.db
          .insertInto('scope_roles')
          .values({
            id: makeId('scopeRole'),
            user_id: userIdOfGumbo(user),
            scope_type: 'team',
            scope_id: home.id,
            role
          })
          .execute()
    return context
  }

  /**
   * With no signal: somebody who exists is added to the home team, saved in
   * its lineup in the last place, a pitch is scored (but for a plain swap),
   * home and away are swapped as `swap` says, and two pitches are scored. The
   * server has not heard of any of it, and will hold his add for approval
   * or refuse it. With `none` nobody is added. Left on the `bench`, whoever
   * was added is in no lineup, and none is saved.
   */
  async function offline(
    add: 'held' | 'refused' | 'none',
    /**
     * `reset` after a pitch, `swap` before the first one, as the app asks;
     * `twice` resets and swaps again after two more pitches.
     */
    swap: 'none' | 'swap' | 'reset' | 'twice',
    /**
     * `begun`: the server took the pitch before the signal went. `lineup`:
     * it did, and the home batting order is changed after it, unsent.
     */
    first?: 'begun' | 'lineup',
    bench = false
  ): Promise<Offline> {
    const context = await scorable()
    const { home, away } = context.teams
    // Mookie Betts signs in himself and plays for a team this coach has
    // nothing to do with: the add asks him first.
    const betts = 7000 + made
    await insertFixtureUsers(f.h.db, {
      id: userIdOfGumbo(betts),
      legacyId: `usr_placeholder_${made}`,
      display_name: 'Mookie Betts',
      first_name: 'Mookie',
      last_name: 'Betts',
      login_enabled: true
    })
    await f.h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userIdOfGumbo(betts),
        team_id: f.standaloneTeam,
        is_player: true
      })
      .execute()
    const gameId = await addGame(f.h.db, {
      homeTeamId: home.id,
      awayTeamId: away.id,
      startAt: new Date()
    })
    const ownDir = mkdtempSync(join(dir, `phone-${made}-`))
    const phone = phoneOn(f, ownDir)
    const { client, transport } = phone
    await client.game(gameId)
    await client.gameEvents(gameId)
    const read = await client.gameLineups(gameId)
    for (const team of [home.id, away.id]) {
      await client.roster(team)
      await client
        .roster(team, { includeFullNames: true })
        .catch(() => undefined)
    }

    transport.held = first == null
    if (add === 'refused')
      // Meanwhile he joined the other team of this game.
      await f.h.db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: userIdOfGumbo(betts),
          team_id: away.id,
          is_player: true
        })
        .execute()
    const setup = JSON.parse(
      JSON.stringify(context.setup)
    ) as typeof context.setup
    if (add !== 'none') {
      const userId = userIdOfGumbo(betts)
      const answer = await client.addExistingRosterPlayer(
        home.id,
        { userId, jersey: '50', positions: [] },
        { background: true, deviceNames: { [userId]: 'Mookie B' } }
      )
      const localId = (answer as { entry: { gumboId: number } }).entry.gumboId

      // He joins the home lineup, batting last; the server takes no lineup that
      // leaves out somebody available.
      setup.players[localId] = {
        ...setup.players[setup.sides.home.players[8]],
        id: localId,
        fullName: 'Mookie Betts',
        jersey: '50'
      }
      setup.sides.home.players.push(localId)
      setup.tagOrder.push(localId)
      const side = setup.sides.home
      if (!bench) side.battingOrder.push(localId)
      const index = (id: number): number => side.players.indexOf(id)
      if (!bench)
        await client.saveLineups(
          gameId,
          {
            side: 'home',
            base: read.digest,
            players: side.players.map(id => ({
              gumboId: setup.players[id].id,
              fullName: setup.players[id].fullName,
              jersey: setup.players[id].jersey
            })),
            battingOrder: side.battingOrder.map(index),
            defense: Object.fromEntries(
              Object.entries(side.defense)
                .filter(([, id]) => id != null)
                .map(([position, id]) => [position, index(id!)])
            )
          },
          { background: true }
        )
    }
    const score = async (
      calls: ReadonlyArray<'B' | 'C'>,
      opened: Parameters<typeof ScoringSession.open>[2],
      by: CachingClient = client
    ): Promise<ScoringMutation | undefined> => {
      const session = await ScoringSession.open(
        {
          load: async id => await by.gameEvents(id),
          save: async (id, change) => await by.saveGameEvents(id, change)
        },
        gameId,
        opened,
        { setTimer: () => null, clearTimer: () => undefined }
      )
      try {
        for (const call of calls) {
          expect(session.apply({ type: 'pitch', call }).problems).deep.equals(
            []
          )
          await session.flush()
        }
        return session.shownScoringMutation
      } finally {
        session.close()
      }
    }
    const opened = { gamePk: gameId, teams: context.teams, setup }
    let seen = swap === 'swap' ? undefined : await score(['B'], opened)
    if (first != null) {
      expect(transport.posts.map(post => post.status)).deep.equals([200])
      transport.posts.length = 0
      transport.held = true
    }
    if (first === 'lineup') {
      const { players, battingOrder, defense } = setup.sides.home
      const index = (id: number): number => players.indexOf(id)
      await client.saveLineups(
        gameId,
        {
          side: 'home',
          base: (await client.gameLineups(gameId)).digest,
          players: players.map(id => ({
            gumboId: setup.players[id].id,
            fullName: setup.players[id].fullName,
            jersey: setup.players[id].jersey
          })),
          battingOrder: [...battingOrder.slice(1), battingOrder[0]].map(index),
          defense: Object.fromEntries(
            Object.entries(defense)
              .filter(([, id]) => id != null)
              .map(([position, id]) => [position, index(id!)])
          )
        },
        { background: true }
      )
    }
    if (swap !== 'none')
      await client.queueSwap(gameId, swap === 'swap' ? 'swap' : 'reset', seen)
    seen = await score(
      ['C', 'B'],
      swap !== 'none'
        ? {
            gamePk: gameId,
            teams: { home: away, away: home },
            setup: {
              ...setup,
              sides: { home: setup.sides.away, away: setup.sides.home }
            }
          }
        : opened
    )
    if (swap === 'twice') {
      await client.queueSwap(gameId, 'reset', seen)
      await score(['B', 'B', 'C'], opened)
    }
    expect(transport.posts).deep.equals([])
    const other: Offline['other'] = async calls => {
      const second = phoneOn(f, mkdtempSync(join(dir, 'second-')), 102)
      await second.client.game(gameId)
      await second.client.gameLineups(gameId)
      await score(
        calls,
        { gamePk: gameId, teams: context.teams, setup: context.setup },
        second.client
      )
      await second.client.drainOutbox()
      expect(second.transport.posts.map(post => post.status)).deep.equals(
        calls.map(() => 200)
      )
      await second.client.sessionRefused()
    }
    return { phone, ownDir, gameId, home: home.id, away: away.id, other }
  }

  async function drain({ client, transport }: Phone): Promise<void> {
    // What set out with no signal has failed first.
    await client.drainOutbox()
    transport.held = false
    client.wakeOutbox(true)
    for (let round = 0; round < 4; round++) await client.drainOutbox()
  }

  /** Another device swaps home and away, and resets the game's plays if asked. */
  async function otherSwaps(at: Offline, reset = false): Promise<void> {
    const game = await f.h.db
      .selectFrom('games')
      .select(['home_team_id', 'away_team_id'])
      .where('id', '=', at.gameId)
      .executeTakeFirstOrThrow()
    const read = reset
      ? ((await (
          await f.h.request('GET', `/games/${at.gameId}/events`, undefined, 102)
        ).json()) as { playsDigest: string; generation: number })
      : undefined
    const answer = await f.h.request(
      'POST',
      `/games/${at.gameId}/swap-sides`,
      {
        homeTeamId: game.home_team_id,
        awayTeamId: game.away_team_id,
        ...(read == null
          ? {}
          : { playsDigest: read.playsDigest, generation: read.generation })
      },
      102
    )
    expect(answer.status, await answer.text()).equals(200)
  }

  /** All a swap or a write of the phone's could change of the game. */
  async function asStored(at: Offline): Promise<unknown> {
    const game = await f.h.db
      .selectFrom('games')
      .select([
        'home_team_id',
        'away_team_id',
        'currentPlay',
        'guests',
        'play_generation',
        'scoring_mutation'
      ])
      .where('id', '=', at.gameId)
      .executeTakeFirstOrThrow()
    const plays = await f.h.db
      .selectFrom('events')
      .select('gumbo')
      .where('gameId', '=', at.gameId)
      .execute()
    const archives = await f.h.db
      .selectFrom('game_play_archives')
      .select('id')
      .where('game_id', '=', at.gameId)
      .execute()
    return { game, plays, archives: archives.length }
  }

  /** The phone's writes still waiting, and why its game is held. */
  async function waiting(at: Offline): Promise<[number, string | undefined]> {
    const { count, games } = await at.phone.client.outboxSummary()
    return [count, games[at.gameId]?.message ?? undefined]
  }

  async function tryAgain(at: Offline): Promise<void> {
    await at.phone.client.retryGame(at.gameId)
    await drain(at.phone)
  }

  /** The count of the at-bat in progress, and the home team, as stored. */
  async function counted(
    at: Offline
  ): Promise<{ home: string; count: unknown }> {
    const row = await f.h.db
      .selectFrom('games')
      .select(['home_team_id', 'currentPlay'])
      .where('id', '=', at.gameId)
      .executeTakeFirstOrThrow()
    const { balls, strikes } = (
      row.currentPlay as { count: { balls: number; strikes: number } }
    ).count
    return { home: row.home_team_id, count: [balls, strikes] }
  }

  /** Another scorer's two strikes are the game's, and the phone's rows wait. */
  async function expectStopped(at: Offline, rows: number): Promise<void> {
    const stored = await asStored(at)
    expect(stored).deep.include({ archives: 0 })
    expect(await counted(at)).deep.equals({ home: at.home, count: [0, 2] })
    expect(await waiting(at)).deep.equals([rows, PLAYS_CHANGED])
    await tryAgain(at)
    expect(await waiting(at)).deep.equals([rows, PLAYS_CHANGED])
    expect(await asStored(at)).deep.equals(stored)
    // Use Server's Copy: the phone shows the other scorer's game.
    expect(await at.phone.client.discardGame(at.gameId)).equals(true)
    expect((await waiting(at))[0]).equals(0)
    const read = await at.phone.client.gameEvents(at.gameId)
    expect(read.currentPlay?.count).deep.include({ balls: 0, strikes: 2 })
    await at.phone.client.sessionRefused()
  }

  /**
   * Closes the phone, runs `change` on the body of the row that goes to
   * `path`, its reset unless told, and opens it again. With `refused` the
   * row was stopped by the server with those words.
   */
  async function reopened(
    at: Offline,
    change: (body: Record<string, unknown>) => Record<string, unknown>,
    path = '%/swap-sides',
    refused?: string
  ): Promise<Offline> {
    await at.phone.client.sessionRefused()
    const file = nodeSqliteExecutor(
      join(at.ownDir, cacheFileName(userIdOfGumbo(101), f.h.origin))
    )
    const row = file.db
      .prepare('SELECT id, body FROM outbox WHERE path LIKE ?')
      .get(path) as { id: string; body: string }
    file.db
      .prepare('UPDATE outbox SET body = ? WHERE id = ?')
      .run(
        JSON.stringify(change(JSON.parse(row.body) as Record<string, unknown>)),
        row.id
      )
    if (refused != null)
      file.db
        .prepare("UPDATE outbox SET state = 'dead', message = ? WHERE id = ?")
        .run(refused, row.id)
    await file.close()
    const phone = phoneOn(f, at.ownDir)
    phone.transport.held = true
    await phone.client.game(at.gameId)
    return { ...at, phone }
  }
  /** The row as the app before this build stored it. */
  const asShipped = ({
    seen: _seen,
    ...body
  }: Record<string, unknown>): Record<string, unknown> => body

  /** `run` while the scorer of `at` may not score its game. */
  async function withoutRight(
    at: Offline,
    run: () => Promise<void>
  ): Promise<void> {
    const roles = await f.h.db
      .selectFrom('scope_roles')
      .selectAll()
      .where('user_id', '=', userIdOfGumbo(101))
      .where('scope_id', '=', at.home)
      .execute()
    await f.h.db
      .deleteFrom('scope_roles')
      .where(
        'id',
        'in',
        roles.map(role => role.id)
      )
      .execute()
    await run()
    await f.h.db.insertInto('scope_roles').values(roles).execute()
  }

  it('says of plays changed since what the server says', function () {
    expect(PLAYS_CHANGED).equals(SERVER_PLAYS_CHANGED)
  })

  it('knows the refusal of a side that has not the team named by the server’s words', async function () {
    const at = await offline('none', 'none')
    const answer = await f.h.request(
      'POST',
      `/games/${at.gameId}/guest-players`,
      {
        side: 'away',
        teamId: at.home,
        firstName: 'Mookie',
        lastName: 'Betts',
        jersey: null,
        positions: [],
        bats: 'right',
        throws: 'right'
      }
    )
    expect([answer.status, await answer.json()]).deep.equals([
      409,
      { code: 'conflict', message: TEAMS_CHANGED }
    ])
    await at.phone.client.sessionRefused()
  })

  for (const first of [undefined, 'begun', 'lineup'] as const)
    it(`resets and swaps a game nobody else scored, ${first == null ? 'its own pitch' : first === 'begun' ? 'nothing' : 'its own lineup'} landing just before`, async function () {
      const at = await offline('none', 'reset', first)
      await drain(at.phone)
      expect(await waiting(at)).deep.equals([0, undefined])
      expect(await counted(at)).deep.equals({ home: at.away, count: [1, 1] })
      expect(at.phone.transport.posts.map(post => post.status)).satisfies(
        (all: number[]) => all.every(status => status === 200)
      )
      await at.phone.client.sessionRefused()
    })

  for (const held of [false, true])
    it(`keeps another scorer's strikes when its Reset and Swap waited ${held ? 'on a held game, tried again' : 'for the signal'}, and every change of its own from it on`, async function () {
      const at = await offline('none', 'reset')
      if (held)
        await withoutRight(at, async () => {
          await drain(at.phone)
          expect((await waiting(at))[1]).is.a('string')
        })
      await at.other(['C', 'C'])
      if (held) await tryAgain(at)
      else await drain(at.phone)
      // Its pitch lost to theirs, as any does; the reset and the two pitches
      // behind it wait.
      await expectStopped(at, 3)
    })

  it("keeps a strike made between the phone's read and its Reset and Swap: the server refuses it, in the same words and state", async function () {
    const at = await offline('none', 'reset', 'begun')
    at.phone.transport.onSwap = async () => {
      await at.other(['C'])
    }
    await drain(at.phone)
    expect(
      at.phone.transport.posts.map(post => [post.status, post.body.message])
    ).deep.equals([[409, PLAYS_CHANGED]])
    expect(await waiting(at)).deep.equals([3, PLAYS_CHANGED])
    const stored = await asStored(at)
    expect(await counted(at)).deep.equals({ home: at.home, count: [1, 1] })
    await tryAgain(at)
    expect(await waiting(at)).deep.equals([3, PLAYS_CHANGED])
    expect(await asStored(at)).deep.equals(stored)
    await at.phone.client.sessionRefused()
  })

  for (const held of [false, true])
    it(`sends its pitches where another device already made the same Reset and Swap, ${held ? 'on a held game, tried again' : 'after waiting for the signal'}`, async function () {
      const at = await offline('none', 'reset', 'begun')
      if (held)
        await withoutRight(at, async () => {
          await drain(at.phone)
          expect((await waiting(at))[1]).is.a('string')
        })
      await otherSwaps(at, true)
      if (held) await tryAgain(at)
      else await drain(at.phone)
      expect(await waiting(at)).deep.equals([0, undefined])
      expect(await counted(at)).deep.equals({ home: at.away, count: [1, 1] })
      await at.phone.client.sessionRefused()
    })

  for (const first of [undefined, 'begun'] as const)
    for (const scored of [false, true])
      it(`${scored ? "keeps another scorer's strikes from" : 'sends'} a Reset and Swap the app before this build stored, with ${first == null ? 'its own pitch' : 'nothing'} ahead of it`, async function () {
        const at = await reopened(
          await offline('none', 'reset', first),
          asShipped
        )
        if (scored) await at.other(['C', 'C'])
        await drain(at.phone)
        if (!scored) {
          expect(await waiting(at)).deep.equals([0, undefined])
          expect(await counted(at)).deep.equals({
            home: at.away,
            count: [1, 1]
          })
          await at.phone.client.sessionRefused()
        } else if (first == null) await expectStopped(at, 3)
        else {
          expect(await waiting(at)).deep.equals([3, PLAYS_CHANGED])
          expect(await counted(at)).deep.equals({
            home: at.home,
            count: [1, 2]
          })
          await at.phone.client.sessionRefused()
        }
      })

  const SWAPS = {
    none: 'with no swap (control)',
    swap: 'with home and away swapped since',
    reset: 'with the game reset and swapped since',
    twice: 'with the game reset and swapped twice since'
  } as const
  for (const add of ['held', 'refused'] as const)
    for (const [swap, bench] of [
      ['none', false],
      ['swap', false],
      ['reset', false],
      ['twice', false],
      ['swap', true],
      ['reset', true]
    ] as const)
      it(`sends everything scored after an add the server ${add === 'held' ? 'holds for approval' : 'refuses'}, ${bench ? 'left out of the lineup, ' : ''}${SWAPS[swap]}`, async function () {
        const at = await offline(add, swap, undefined, bench)
        await drain(at.phone)
        const { posts } = at.phone.transport
        expect(
          posts
            .filter(post => post.path.endsWith('/roster-players'))
            .map(post => post.status)
        ).deep.equals([add === 'held' ? 202 : 409])
        expect(
          posts
            .filter(post => post.path.endsWith('/guest-players'))
            .map(post => [
              post.status,
              post.request.side,
              post.request.teamId,
              post.request.firstName
            ])
        ).deep.equals([[201, 'home', at.home, `HAWKS ${made}`]])
        expect((await at.phone.client.outboxSummary()).count).equals(0)
        const row = await f.h.db
          .selectFrom('games')
          .select(['home_team_id', 'currentPlay', 'guests'])
          .where('id', '=', at.gameId)
          .executeTakeFirstOrThrow()
        const swapped = swap === 'swap' || swap === 'reset'
        expect(row.home_team_id).equals(swapped ? at.away : at.home)
        const count = (
          row.currentPlay as { count: { balls: number; strikes: number } }
        ).count
        expect([count.balls, count.strikes]).deep.equals(
          swapped ? [1, 1] : [2, 1]
        )
        const guests = row.guests as Record<string, unknown[]>
        expect([
          guests[at.home].length,
          (guests[at.away] ?? []).length
        ]).deep.equals([1, 0])
        await at.phone.client.sessionRefused()
      })

  for (const reset of [false, true])
    it(`leaves the game as another device ${reset ? 'reset and swapped' : 'swapped'} it, with a pitch held and this phone's own swap behind it, and keeps every change, swapped back or not`, async function () {
      const at = await offline('none', 'reset')
      if (reset) await at.other(['C'])
      await otherSwaps(at, reset)
      const stored = await asStored(at)
      await drain(at.phone)
      const [count, why] = await waiting(at)
      expect(count).greaterThan(2)
      expect(why).is.a('string')
      expect(await asStored(at)).deep.equals(stored)
      await tryAgain(at)
      expect(await waiting(at)).deep.equals([count, why])
      expect(await asStored(at)).deep.equals(stored)

      await otherSwaps(at)
      const back = await asStored(at)
      await tryAgain(at)
      // The lineups the pitch was scored on have changed twice since.
      expect(await waiting(at)).deep.equals([count, why])
      expect(await asStored(at)).deep.equals(back)
      await at.phone.client.sessionRefused()
    })

  it('sends a held placeholder and its lineup once the game another device reset is swapped back, and nothing scored before the reset', async function () {
    const at = await offline('held', 'reset')
    await at.other(['C'])
    await otherSwaps(at, true)
    const stored = await asStored(at)
    await drain(at.phone)
    const [count, why] = await waiting(at)
    expect(why).equals("This game's teams changed. Open it again.")
    expect(await asStored(at)).deep.equals(stored)
    await otherSwaps(at)
    await tryAgain(at)
    const guests = at.phone.transport.posts.filter(post =>
      post.path.endsWith('/guest-players')
    )
    expect(guests.map(post => post.status)).deep.equals([409, 201])
    // The pitches and this phone's own reset are what is left.
    const [left, next] = await waiting(at)
    expect([left, next == null]).deep.equals([count - 2, false])
    const game = (await asStored(at)) as {
      game: { currentPlay: unknown }
      plays: unknown[]
    }
    expect([game.game.currentPlay, game.plays]).deep.equals([null, []])
    await at.phone.client.sessionRefused()
  })

  it('sends the pitches behind its own refused swap onto the sides another device already swapped to', async function () {
    const at = await offline('none', 'swap')
    await withoutRight(at, async () => {
      await drain(at.phone)
      expect((await waiting(at))[1]).is.a('string')
    })
    await otherSwaps(at)
    await tryAgain(at)
    expect(await waiting(at)).deep.equals([0, undefined])
    const row = await f.h.db
      .selectFrom('games')
      .select(['home_team_id', 'currentPlay'])
      .where('id', '=', at.gameId)
      .executeTakeFirstOrThrow()
    expect(row.home_team_id).equals(at.away)
    expect(
      (row.currentPlay as { count: Record<string, number> }).count
    ).deep.include({ balls: 1, strikes: 1 })
    await at.phone.client.sessionRefused()
  })

  /** The placeholder as the app before this build left it: for the side after the swap. */
  async function stuckAt(
    add: 'held' | 'refused',
    swap: 'swap' | 'reset',
    refused = true
  ): Promise<Offline> {
    const at = await offline(add, swap)
    // The add's answer comes, and nothing after it.
    at.phone.transport.holdAfterPosts = 1
    await drain(at.phone)
    return await reopened(
      at,
      body => ({ ...body, side: 'away' }),
      '%/guest-players',
      refused ? TEAMS_CHANGED : undefined
    )
  }
  const guestsSent = (at: Offline): unknown[] =>
    at.phone.transport.posts
      .filter(post => post.path.endsWith('/guest-players'))
      .map(post => [post.status, post.request.side])

  for (const add of ['held', 'refused'] as const)
    for (const swap of ['swap', 'reset'] as const)
      it(`sends what the app before this build left stuck behind a placeholder for the wrong side, its add ${add}, with a ${swap === 'swap' ? 'swap' : 'Reset and Swap'} waiting`, async function () {
        const at = await stuckAt(add, swap)
        await drain(at.phone)
        expect(await waiting(at)).deep.equals([0, undefined])
        expect(guestsSent(at)).deep.equals([[201, 'home']])
        expect(await counted(at)).deep.equals({ home: at.away, count: [1, 1] })
        await at.phone.client.sessionRefused()
      })

  it('leaves a placeholder whose answer never came as it was until the server refuses it', async function () {
    const at = await stuckAt('held', 'reset', false)
    await drain(at.phone)
    expect(await waiting(at)).deep.equals([0, undefined])
    expect(guestsSent(at)).deep.equals([
      [409, 'away'],
      [201, 'home']
    ])
    await at.phone.client.sessionRefused()
  })

  it('keeps another scorer’s strikes once a stuck placeholder is put right', async function () {
    const at = await stuckAt('held', 'reset')
    await at.other(['C', 'C'])
    await drain(at.phone)
    expect((await waiting(at))[1]).equals(PLAYS_CHANGED)
    expect(await counted(at)).deep.equals({ home: at.home, count: [0, 2] })
    expect(await asStored(at)).deep.include({ archives: 0 })
    await at.phone.client.sessionRefused()
  })

  it('keeps a placeholder refused with no swap of its own behind it, however often the app opens', async function () {
    const at = await offline('held', 'none')
    at.phone.transport.holdAfterPosts = 1
    await drain(at.phone)
    await otherSwaps(at)
    at.phone.transport.holdAfterPosts = undefined
    await drain(at.phone)
    const [count, why] = await waiting(at)
    expect(why).equals(TEAMS_CHANGED)
    const again = await reopened(at, body => body, '%/guest-players')
    await drain(again.phone)
    expect(await waiting(again)).deep.equals([count, TEAMS_CHANGED])
    expect(guestsSent(again)).deep.equals([])
    await again.phone.client.sessionRefused()
  })

  for (const [behind, swaps] of [
    ['no swap (control)', 0],
    ['a Reset and Swap', 1],
    ['two of them', 2]
  ] as const)
    for (const peer of ['scoring', 'sheet', 'nobody'] as const)
      it(`always opens its own game while a lineup saved behind ${peer === 'nobody' ? 'nobody else’s (control)' : peer === 'sheet' ? "another coach's lineup sheet" : "another scorer's lineup"} is sent, with ${behind} waiting`, async function () {
        const context = await scorable()
        const gameId = await addGame(f.h.db, {
          homeTeamId: context.teams.home.id,
          awayTeamId: context.teams.away.id,
          startAt: new Date()
        })
        await f.h.db
          .updateTable('games')
          .set({ fence_distance_ft: 400 })
          .where('id', '=', gameId)
          .execute()
        /** The game as `by`'s screen opens it, on the sides it stands on. */
        const open = async (by: CachingClient): Promise<ScoringSession> => {
          const { homeTeamId } = await by.game(gameId)
          const { teams, setup } = context
          return await ScoringSession.open(
            {
              load: async id => await by.gameEvents(id),
              save: async (id, change) => await by.saveGameEvents(id, change)
            },
            gameId,
            {
              gamePk: gameId,
              fenceDistanceFt: 400,
              ...(homeTeamId === teams.home.id
                ? context
                : {
                    teams: { home: teams.away, away: teams.home },
                    setup: {
                      ...setup,
                      sides: { home: setup.sides.away, away: setup.sides.home }
                    }
                  })
            },
            { setTimer: () => null, clearTimer: () => undefined }
          )
        }
        const apply = async (
          session: ScoringSession,
          action: ScoringAction
        ): Promise<void> => {
          expect(session.apply(action).problems).deep.equals([])
          await session.flush()
        }
        const { client, transport } = phoneOn(
          f,
          mkdtempSync(join(dir, 'rebuilt-'))
        )
        await client.gameLineups(gameId)
        let ours = await open(client)
        // Four walks and a ball.
        for (let pitch = 0; pitch < 17; pitch++)
          await apply(ours, { type: 'pitch', call: 'B' })
        const second = phoneOn(f, mkdtempSync(join(dir, 'peer-')), 102)
        const theirs = await open(second.client)

        transport.held = true
        const order = [...setupOf(ours.state).sides.away.battingOrder]
        ;[order[6], order[7]] = [order[7], order[6]]
        await apply(ours, {
          type: 'lineup',
          kind: 'battingOrder',
          side: 'away',
          order
        })
        for (let swap = 0; swap < swaps; swap++) {
          const seen = ours.shownScoringMutation
          ours.close()
          await client.queueSwap(gameId, 'reset', seen)
          ours = await open(client)
          await apply(ours, { type: 'pitch', call: 'C' })
        }
        ours.close()

        const side = setupOf(theirs.state).sides.home
        const homeOrder = [...side.battingOrder]
        ;[homeOrder[4], homeOrder[5]] = [homeOrder[5], homeOrder[4]]
        if (peer === 'scoring')
          await apply(theirs, {
            type: 'lineup',
            kind: 'battingOrder',
            side: 'home',
            order: homeOrder
          })
        if (peer === 'sheet') {
          const index = (id: number): number => side.players.indexOf(id)
          await second.client.saveLineups(gameId, {
            side: 'home',
            base: (await second.client.gameLineups(gameId)).digest,
            players: side.players.map(id => ({
              gumboId: id,
              fullName: context.setup.players[id].fullName,
              jersey: context.setup.players[id].jersey
            })),
            battingOrder: homeOrder.map(index),
            defense: Object.fromEntries(
              Object.entries(side.defense)
                .filter(([, id]) => id != null)
                .map(([position, id]) => [position, index(id!)])
            )
          })
        }
        theirs.close()

        /** What the phone's screen reads: its sides, plays, count, and why not. */
        const read = async (): Promise<unknown[]> => {
          const session = await open(client)
          const { plays } = session.state.liveData
          const { balls, strikes } = plays.currentPlay!.count
          const read = [
            session.state.gameData.teams.home.id,
            plays.allPlays.length,
            [balls, strikes],
            session.problem
          ]
          session.close()
          return read
        }
        const own = await read()
        expect(own.slice(2)).deep.equals([swaps === 0 ? [1, 0] : [0, 1], null])
        const reads: unknown[][] = []
        transport.onAnswer = async () => {
          reads.push(await read())
        }
        transport.held = false
        client.wakeOutbox(true)
        for (let round = 0; round < 4; round++) await client.drainOutbox()
        transport.onAnswer = undefined
        reads.push(await read())
        expect((await client.outboxSummary()).count).equals(0)
        expect(
          transport.posts
            .filter(post => post.request.lineupsBase != null)
            .map(post => post.status)
            .slice(17, peer === 'nobody' ? 18 : 19)
        ).deep.equals(peer === 'nobody' ? [200] : [409, 200])
        expect(reads).deep.equals(reads.map(() => own))
        // Both lineups stand, or a reset took them back with the plays.
        const last = await open(second.client)
        const { home, away } = setupOf(last.state).sides
        const orders = Object.fromEntries(
          [away, home].map((stood, at) => [
            last.state.gameData.teams[at === 0 ? 'away' : 'home'].id,
            stood.battingOrder
          ])
        )
        const began = context.setup.sides
        expect(orders).deep.equals({
          [context.teams.away.id]:
            swaps === 0 ? order : began.away.battingOrder,
          [context.teams.home.id]:
            swaps === 0 && peer !== 'nobody'
              ? homeOrder
              : began.home.battingOrder
        })
        last.close()
        await client.sessionRefused()
        await second.client.sessionRefused()
      })
})
