import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import type { Request, Response } from 'express'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { GAME_SOCKET_PROTOCOL, PROTOCOL_HEADER } from '../../common/gameSocket'
import type { GumboPlay } from '../../common/gumboPlay'
import { SCORING_FEATURES } from '../../common/scoring/actions'
import { foldFinal } from '../../common/scoring/gumbo'
import { setupOf } from '../../common/scoring/state'
import { SCORING_FEATURE_HEADER } from '../../common/scoring/teamRecord'
import { userIdOfGumbo } from '../../common/userId'
import { withQueryReplies } from '../../test/queryReplies'
import { game, TEAMS } from '../../test/scoringGames'
import * as access from '../access'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import * as eventTags from '../events/eventTags'
import * as visibility from '../events/requireVisibleGame'
import { forgetNamedGames } from '../games/openSides'
import type { MediaContext } from '../media/mediaContext'
import * as statistics from '../scoring/gameStatistics'
import * as naming from '../scoring/openRow'
import { eventRoutes } from './events'
import { teamRoutes } from './teams'

const previous = 'deferred-lineups-v1'
const final = foldFinal(game(), {
  setupBefore: setupOf(game()),
  actions: [{ type: 'gameFlow', kind: 'endGame' }],
  liveScoring: true
})
const chainFinal = foldFinal(game(), {
  setupBefore: setupOf(game()),
  actions: [
    {
      type: 'pitch',
      call: 'B',
      beforeErrors: [{ runners: [2], error: 'SS', reason: 'Fielding Error' }]
    }
  ],
  liveScoring: true
})
// An older writer saved the event index with no explicit feature marker.
const interleaved = [
  {
    type: 'runnerMovement',
    runner: 4,
    to: 'home',
    reason: 'Throwing Error',
    error: 'SS'
  },
  {
    type: 'runnerMovement',
    runner: 3,
    to: '3B',
    reason: 'Throwing Error',
    error: '3B'
  },
  {
    type: 'runnerMovement',
    runner: 2,
    to: '2B',
    reason: 'Throwing Error',
    error: 'SS',
    errorEvent: 0
  }
] as const
const earlierCharge = foldFinal(game(), {
  setupBefore: setupOf(game()),
  actions: [...interleaved],
  liveScoring: true
})
const unmarked = {
  ...earlierCharge,
  teamStation: {
    ...(earlierCharge.teamStation as Record<string, unknown>),
    requiredFeatures: undefined
  }
}
const keptOverride = {
  type: 'gameFlow',
  kind: 'override',
  outs: 2,
  keepBases: true
} as const
const keptFinal = foldFinal(game(), {
  setupBefore: setupOf(game()),
  actions: [keptOverride],
  liveScoring: true
})
const clearedFinal = foldFinal(game(), {
  setupBefore: setupOf(game()),
  actions: [{ type: 'gameFlow', kind: 'override', outs: 2 }],
  liveScoring: true
})
const row = {
  id: 'g1',
  home_team_id: TEAMS.home.id,
  away_team_id: TEAMS.away.id,
  currentPlay: null,
  pregame: null,
  lineups_digest: 'lineups',
  status: 'live',
  scoringOwner: 'teamstation'
}

async function request(
  db: Kysely<Database>,
  method: 'GET' | 'POST',
  features: string,
  body?: unknown,
  resource: 'events' | 'playback' | 'board' | 'line' = 'events',
  protocol = GAME_SOCKET_PROTOCOL,
  actor: Partial<Actor> = {}
): Promise<unknown> {
  const headers = new Map([
    [SCORING_FEATURE_HEADER, features],
    [PROTOCOL_HEADER, String(protocol)]
  ])
  const get = (header: string): string | undefined => headers.get(header)
  const router =
    resource === 'events'
      ? eventRoutes(db)
      : teamRoutes(db, Object.create(null) as MediaContext)
  return await new Promise((resolve, reject) =>
    router(
      {
        url: resource === 'events' ? '/games/g1/events' : '/games/g1/box-score',
        method,
        query: resource === 'events' ? {} : { view: resource },
        body,
        get,
        header: get,
        actor: {
          userId: userIdOfGumbo(1),
          isAdmin: false,
          scopes: [],
          ...actor
        }
      } as unknown as Request,
      { locals: {}, json: resolve } as unknown as Response,
      reject
    )
  )
}

describe('scoring record versions at the events route', () => {
  beforeEach(() => {
    mock.method(visibility, 'requireVisibleGame', async () => undefined)
  })
  afterEach(() => {
    mock.restoreAll()
  })

  const installed = 'deferred-lineups-v1,live-scoring-v1'
  const chainOnly = `${installed},runner-chain-v1`
  const isProbe = (text: string): boolean =>
    text.includes("'{teamStation,requiredFeatures}'")

  it('refuses a reader without kept-bases-v1 on one probe, before any play is read', async () => {
    mock.method(access, 'visibleScopes', async () => ({ isAdmin: true }))
    const statisticsCall = mock.method(
      statistics,
      'gameStatistics',
      async () => ({ source: { plays: [keptFinal], currentPlay: null } })
    )
    for (const [resource, refusal] of [
      ['events', { status: 409, message: /Update TeamStation to open/ }],
      ['playback', { status: 503, message: /Update TeamStation to replay/ }]
    ] as const) {
      const sent: string[] = []
      await withQueryReplies(
        query => {
          sent.push(query.sql)
          if (isProbe(query.sql)) return [{ held: true }]
          return query.sql.includes('from "games"') ? [row] : []
        },
        async db => {
          await assert.rejects(
            request(db, 'GET', chainOnly, undefined, resource),
            refusal
          )
        }
      )
      expect(sent.filter(isProbe), resource).length(1)
      expect(
        sent.filter(text => text.includes('from "events"')),
        resource
      ).deep.equals([])
    }
    expect(statisticsCall.mock.callCount()).equals(0)
  })

  it('probes neither for a reader with kept-bases-v1, an API key or a machine, nor for the board or the line', async () => {
    mock.method(access, 'visibleScopes', async () => ({ isAdmin: true }))
    const answer = { source: { plays: [keptFinal], currentPlay: null } }
    mock.method(statistics, 'gameStatistics', async () => answer)
    mock.method(statistics, 'playbackBoard', async () => ({ steps: [] }))
    mock.method(statistics, 'playbackLine', async () => ({ steps: [] }))
    const sent: string[] = []
    await withQueryReplies(
      query => {
        sent.push(query.sql)
        return query.sql.includes('from "games"') ? [row] : []
      },
      async db => {
        const read = async (
          features: string,
          resource: 'playback' | 'board' | 'line',
          actor: Partial<Actor> = {}
        ): Promise<unknown> =>
          await request(
            db,
            'GET',
            features,
            undefined,
            resource,
            GAME_SOCKET_PROTOCOL,
            actor
          )
        expect(await read(SCORING_FEATURES, 'playback')).deep.equals(answer)
        for (const actor of [
          { apiKey: { id: 'key_1', permissions: new Set() } },
          { apiTokenId: 'tok_1' },
          { viaTess: true }
        ] as Array<Partial<Actor>>)
          expect(await read('', 'playback', actor)).deep.equals(answer)
        for (const view of ['board', 'line'] as const)
          expect(await read(chainOnly, view)).deep.equals({ steps: [] })
      }
    )
    expect(sent.filter(isProbe)).deep.equals([])
  })

  it('checks a save against the plays the post has read, with no query of its own', async () => {
    const sent: string[] = []
    await withQueryReplies(
      query => {
        sent.push(query.sql)
        if (query.sql.includes('from "events"'))
          return [{ id: 'final', gameId: 'g1', gumbo: keptFinal }]
        return query.sql.includes('from "games"') ? [row] : []
      },
      async db => {
        await assert.rejects(
          request(db, 'POST', chainOnly, {
            mode: 'live',
            source: { system: 'teamstation' },
            plays: []
          }),
          { status: 409, message: /Update TeamStation to score this game/ }
        )
      }
    )
    // The refusal follows the post's own read of the plays directly.
    expect(sent.filter(text => text.includes('from "events"'))).length(1)
    expect(sent.at(-1)).includes('from "events"')
  })

  it('checks the replay reader’s capabilities against the action documents in playback', async () => {
    mock.method(access, 'visibleScopes', async () => ({ isAdmin: true }))
    for (const source of [
      { plays: [chainFinal], currentPlay: null },
      { plays: [], currentPlay: unmarked }
    ]) {
      const answer = { source }
      const statisticsCall = mock.method(
        statistics,
        'gameStatistics',
        async () => answer
      )
      await withQueryReplies(
        query => (query.sql.includes('from "games"') ? [row] : []),
        async db => {
          await assert.rejects(
            request(db, 'GET', installed, undefined, 'playback'),
            {
              status: 503,
              message: /Update TeamStation to replay/
            }
          )
          expect(
            await request(db, 'GET', SCORING_FEATURES, undefined, 'playback')
          ).deep.equals(answer)
        }
      )
      statisticsCall.mock.restore()
    }
  })
  it('refuses an events or playback read below protocol 7 before reading the game, and answers one at 7', async () => {
    expect(GAME_SOCKET_PROTOCOL).equals(8)
    mock.method(eventTags, 'eventTagsNeedRepair', async () => false)
    mock.method(
      naming,
      'namedScoringGame',
      async (_db: unknown, stored: unknown) => ({
        game: stored,
        names: { digest: 'names' }
      })
    )
    const scopes = mock.method(access, 'visibleScopes', async () => ({
      isAdmin: true
    }))
    const answer = { source: { plays: [final], currentPlay: null } }
    const statisticsCall = mock.method(
      statistics,
      'gameStatistics',
      async () => answer
    )
    let queries = 0
    await withQueryReplies(
      query => {
        queries++
        if (query.sql.includes('from "events"'))
          return [{ id: 'final', gameId: 'g1', gumbo: final }]
        if (query.sql.includes('from "games"')) return [row]
        return []
      },
      async db => {
        for (const resource of ['events', 'playback'] as const)
          await assert.rejects(
            request(db, 'GET', SCORING_FEATURES, undefined, resource, 6),
            { status: 503, message: /Update TeamStation to replay/ }
          )
        // Refused on the header alone: nothing was read.
        expect(queries).equals(0)
        expect(scopes.mock.callCount()).equals(0)
        expect(statisticsCall.mock.callCount()).equals(0)
        const events = (await request(
          db,
          'GET',
          SCORING_FEATURES,
          undefined,
          'events',
          7
        )) as { plays: Array<{ gumbo: GumboPlay }> }
        expect(events.plays.map(play => play.gumbo)).deep.equals([final])
        expect(
          await request(db, 'GET', SCORING_FEATURES, undefined, 'playback', 7)
        ).deep.equals(answer)
      }
    )
  })
  for (const [features, stored, supported] of [
    [previous, final, false],
    [installed, final, true],
    [installed, chainFinal, false],
    [installed, unmarked, false],
    [SCORING_FEATURES, unmarked, true],
    [SCORING_FEATURES, chainFinal, true],
    [chainOnly, keptFinal, false],
    [chainOnly, clearedFinal, true],
    [SCORING_FEATURES, keptFinal, true]
  ] as const)
    it(`checks an interrupted final against ${features}, supported ${supported}`, async () => {
      mock.method(eventTags, 'eventTagsNeedRepair', async () => false)
      mock.method(
        naming,
        'namedScoringGame',
        async (_db: unknown, stored: unknown) => ({
          game: stored,
          names: { digest: 'names' }
        })
      )
      await withQueryReplies(
        query => {
          if (query.sql.includes('from "events"'))
            return [{ id: 'final', gameId: 'g1', gumbo: stored }]
          if (query.sql.includes('from "games"')) return [row]
          return []
        },
        async db => {
          const response = request(db, 'GET', features)
          if (!supported)
            await assert.rejects(response, {
              status: 409,
              message: /Update TeamStation to open scoring/
            })
          else {
            const answer = (await response) as {
              plays: Array<{ gumbo: GumboPlay }>
            }
            expect(answer.plays.map(play => play.gumbo)).deep.equals([stored])
          }
        }
      )
    })

  for (const source of ['stored', 'posted', 'history', 'pregame'])
    it(`refuses an old client's write with an unsupported record in ${source}`, async () => {
      let locked = false
      await withQueryReplies(
        query => {
          expect(query.sql).matches(/^select /i)
          if (query.sql.includes('for update')) locked = true
          if (query.sql.includes('from "games"'))
            return [
              source === 'pregame' ? { ...row, pregame: { version: 4 } } : row
            ]
          if (source === 'stored' && query.sql.includes('from "events"'))
            return [{ id: 'final', gameId: 'g1', gumbo: final }]
          return []
        },
        async db => {
          await assert.rejects(
            request(db, 'POST', source === 'pregame' ? '' : previous, {
              mode: 'live',
              source: { system: 'teamstation' },
              plays: source === 'posted' ? [final] : [],
              ...(source === 'history' ? { scoringHistory: [final] } : {})
            }),
            { status: 409, message: /Update TeamStation to score this game/ }
          )
          expect(locked).equals(true)
        }
      )
    })

  it('refuses to save a game with an intervening error on the preceding client', async () => {
    expect(earlierCharge.teamStation).to.have.deep.property(
      'requiredFeatures',
      ['runner-chain-v1']
    )
    await withQueryReplies(
      query => (query.sql.includes('from "games"') ? [row] : []),
      async db => {
        await assert.rejects(
          request(db, 'POST', installed, {
            mode: 'live',
            source: { system: 'teamstation' },
            plays: [unmarked]
          }),
          { status: 409, message: /Update TeamStation to score/ }
        )
      }
    )
  })

  it('rejects an unknown version before writing any play', async () => {
    // The one read is whether the game has a side open (`seenOpen`), which
    // a game read named before in this process skips.
    forgetNamedGames()
    const sides = 'select "home_team_id", "away_team_id" from "games"'
    await withQueryReplies([[sides, [row]]], async db => {
      await assert.rejects(
        request(db, 'POST', SCORING_FEATURES, {
          mode: 'live',
          source: { system: 'teamstation' },
          plays: [{ ...final, teamStation: { version: 6 } }]
        }),
        {
          status: 400,
          message: /Play 9999: teamStation must be a valid version/
        }
      )
    })
  })
})
